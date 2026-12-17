// mcp-rtk: anyone can connect and list the tools; calling one asks the client to sign in.
//
// Requests to /mcp with no Authorization header are answered directly unless their method is in
// SIGN_IN_METHODS. Those go to OAuthProvider, which answers a missing token with
// 401 and a WWW-Authenticate challenge pointing at the protected resource metadata. That
// challenge, arriving on a tool call instead of at connect, is what this server tests.

import OAuthProvider, { AuthorizationError } from "@cloudflare/workers-oauth-provider";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { handleMcp, SIGN_IN_METHODS } from "./mcp";
import { consentPage, escapeHtml } from "./consent";

interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  /** Shared code the consent screen asks for, so only invited testers get tokens. */
  ACCESS_CODE: string;
}

const SCOPES = ["read"];

function log(fields: Record<string, unknown>) {
  console.log(JSON.stringify(fields));
}

const apiHandler = {
  async fetch(request: Request, _env: Env, ctx: ExecutionContext) {
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
    const message = await request.json<any>().catch(() => null);
    if (!message?.method) return new Response("Expected a JSON-RPC message", { status: 400 });
    const user = (ctx.props as { user?: string } | undefined)?.user ?? null;
    log({ event: "mcp", method: message.method, signed_in: true, user });
    return handleMcp(message, user, ctx);
  },
};

const defaultHandler = {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      return new Response("mcp-rtk: a test MCP server. Connect to /mcp.\n", { headers: { "Content-Type": "text/plain" } });
    }
    if (url.pathname !== "/authorize") return new Response("Not found", { status: 404 });

    const oauth = env.OAUTH_PROVIDER;
    try {
      if (request.method === "GET") {
        const authRequest = await oauth.parseAuthRequest(request);
        const description = await oauth.describeConsent(authRequest);
        const { handle, headers } = await oauth.beginConsent(authRequest);
        headers.set("Content-Type", "text/html; charset=utf-8");
        log({ event: "consent_shown", client: description.clientName, domain: description.clientDomain ?? null });
        return new Response(consentPage(description, handle), { headers });
      }

      if (request.method === "POST") {
        const form = await request.formData();
        const handle = String(form.get("handle") ?? "");
        if (form.get("decision") !== "allow") {
          const denied = await oauth.denyConsent(request, handle);
          return new Response(null, { status: 302, headers: denied.headers });
        }
        if (!env.ACCESS_CODE || form.get("access_code") !== env.ACCESS_CODE) {
          // The handle works once, so a wrong code means starting again from the client.
          const denied = await oauth.denyConsent(request, handle, { description: "Wrong access code" });
          return new Response(null, { status: 302, headers: denied.headers });
        }
        const approved = await oauth.approveConsent(request, handle, { scope: SCOPES });
        const { redirectTo } = await oauth.completeAuthorization({
          request: approved.request,
          userId: "tester",
          metadata: {},
          scope: SCOPES,
          props: { user: "tester" },
        });
        log({ event: "consent_approved", client: approved.request.clientId });
        approved.headers.set("Location", redirectTo);
        return new Response(null, { status: 302, headers: approved.headers });
      }
    } catch (e) {
      if (e instanceof AuthorizationError) {
        if (e.redirectTo) return Response.redirect(e.redirectTo, 302);
        return new Response(escapeHtml(e.description ?? e.message), { status: 400 });
      }
      throw e;
    }
    return new Response("Method Not Allowed", { status: 405 });
  },
};

// The protected resource's URL has to name this Worker's own host, so build the provider per origin.
const providers = new Map<string, OAuthProvider<Env>>();
function providerFor(origin: string) {
  let provider = providers.get(origin);
  if (!provider) {
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler,
      defaultHandler,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: SCOPES,
      requiredScopes: SCOPES,
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
    });
    providers.set(origin, provider);
  }
  return provider;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const signedIn = request.headers.has("Authorization");

    if (url.pathname === "/mcp" && !signedIn) {
      if (request.method === "POST") {
        const message = await request.clone().json<any>().catch(() => null);
        if (message?.method && !SIGN_IN_METHODS.has(message.method)) {
          log({ event: "mcp", method: message.method, signed_in: false, ua: request.headers.get("User-Agent") });
          return handleMcp(message, null, ctx);
        }
        log({ event: "challenge", method: message?.method ?? null, ua: request.headers.get("User-Agent") });
      } else if (request.method === "GET" || request.method === "DELETE") {
        // No server-sent event stream and no sessions: say so instead of challenging,
        // so a client probing with GET doesn't start sign-in at connect.
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
      }
    }

    return providerFor(url.origin).fetch(request, env, ctx);
  },
};
