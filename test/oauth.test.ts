// The whole sign-in flow against the real Worker: dynamic registration, the consent screen,
// the code exchange with PKCE, then a signed-in call to /mcp.

import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ORIGIN = "https://mcp.test";
const REDIRECT = "https://client.test/callback";
const worker = (path: string, init?: RequestInit) =>
  exports.default.fetch(new Request(ORIGIN + path, init));

const base64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** The consent screen's binding cookie, sent back with the decision as a browser would. */
const cookieFrom = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

describe("without a token", () => {
  it("challenges every request to /mcp, naming the protected resource metadata", async () => {
    const response = await worker("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("publishes the protected resource metadata for this host", async () => {
    const response = await worker("/.well-known/oauth-protected-resource/mcp");
    expect(await response.json()).toMatchObject({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [ORIGIN],
    });
  });
});

describe("signing in", () => {
  it("needs only Allow on the consent screen, then the token works on /mcp", async () => {
    const registered = await worker("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Test client",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
      }),
    });
    const { client_id } = await registered.json<{ client_id: string }>();

    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
    const challenge = base64url(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    );
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "read",
      state: "xyz",
      resource: `${ORIGIN}/mcp`,
    });
    const consent = await worker(`/authorize?${query}`);
    const page = await consent.text();
    expect(consent.status).toBe(200);
    expect(page).toContain("Test client");
    expect(page).not.toMatch(/access code/i);

    const handle = page.match(/name="handle" value="([^"]+)"/)?.[1] ?? "";
    const cookie = cookieFrom(consent);
    const approved = await worker("/authorize", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ handle, decision: "allow" }),
      redirect: "manual",
    });
    expect(approved.status).toBe(302);
    const back = new URL(approved.headers.get("Location") ?? "");
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("xyz");

    const token = await worker("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: back.searchParams.get("code") ?? "",
        redirect_uri: REDIRECT,
        client_id,
        code_verifier: verifier,
      }),
    });
    const { access_token } = await token.json<{ access_token: string }>();
    expect(access_token).toBeTruthy();

    const listed = await worker("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(listed.status).toBe(200);
    expect((await listed.json<any>()).result.tools).toHaveLength(9);
  });

  it("sends the client back with access_denied on Cancel", async () => {
    const registered = await worker("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
    });
    const { client_id } = await registered.json<{ client_id: string }>();
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: REDIRECT,
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      state: "abc",
    });
    const consent = await worker(`/authorize?${query}`);
    const handle = (await consent.text()).match(/name="handle" value="([^"]+)"/)?.[1] ?? "";
    const cookie = cookieFrom(consent);
    const denied = await worker("/authorize", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ handle, decision: "cancel" }),
      redirect: "manual",
    });
    expect(denied.status).toBe(302);
    expect(new URL(denied.headers.get("Location") ?? "").searchParams.get("error")).toBe(
      "access_denied",
    );
  });
});
