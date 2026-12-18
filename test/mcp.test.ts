// The JSON-RPC handler, called directly. Calls to Right To Know are answered by a stub of fetch,
// so the tests never reach the live site; everything else is the real code.

import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleMcp } from "../src/mcp";

/** A request, or with `notification: true` a notification, which has no id. */
async function call(method: string, params?: unknown, notification = false) {
  const ctx = createExecutionContext();
  const message = { jsonrpc: "2.0" as const, method, params, ...(notification ? {} : { id: 1 }) };
  const response = await handleMcp(message, "tester", ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

const rpc = async (method: string, params?: unknown) => (await call(method, params)).json<any>();

afterEach(() => vi.restoreAllMocks());

describe("protocol", () => {
  it("answers initialize with the client's version when supported", async () => {
    const asked = await rpc("initialize", { protocolVersion: "2025-06-18" });
    expect(asked.result.protocolVersion).toBe("2025-06-18");
    const unknown = await rpc("initialize", { protocolVersion: "1999-01-01" });
    expect(unknown.result.protocolVersion).toBe("2025-11-25");
  });

  it("gives notifications 202 and no body", async () => {
    const response = await call("notifications/initialized", undefined, true);
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("answers an unknown method with a JSON-RPC error", async () => {
    expect((await rpc("server/discover")).error.code).toBe(-32601);
  });
});

describe("tools/list", () => {
  it("lists 9 read-only, non-destructive tools, each with a title and described parameters", async () => {
    const { tools } = (await rpc("tools/list")).result;
    expect(tools).toHaveLength(9);
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
      });
      for (const [param, schema] of Object.entries<any>(tool.inputSchema.properties))
        expect(schema.description, `${tool.name}.${param}`).toBeTruthy();
    }
  });
});

describe("tools/call", () => {
  it("does not treat inherited names such as toString as tools", async () => {
    const answer = await rpc("tools/call", { name: "toString", arguments: {} });
    expect(answer.error).toMatchObject({ code: -32602, message: "Unknown tool: toString" });
  });

  it("reports a bad feed kind as a tool error", async () => {
    const answer = await rpc("tools/call", {
      name: "feed",
      arguments: { kind: "toString", value: "x" },
    });
    expect(answer.result.isError).toBe(true);
    expect(answer.result.content[0].text).toMatch(/kind must be one of/);
  });

  it("builds a draft request link and sends nothing", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const answer = await rpc("tools/call", {
      name: "draft_request",
      arguments: {
        authority: "https://www.righttoknow.org.au/body/example_body",
        title: "Grant records",
      },
    });
    const value = JSON.parse(answer.result.content[0].text);
    expect(value.url).toBe("https://www.righttoknow.org.au/new/example_body?title=Grant+records");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads a request and its feed from the site's JSON, with a named User-Agent", async () => {
    const pages: Record<string, unknown> = {
      "https://www.righttoknow.org.au/request/example_request.json": {
        id: 3,
        url_title: "example_request",
        title: "Example request",
        created_at: "2026-12-01T10:00:00+11:00",
        updated_at: "2026-12-02T10:00:00+11:00",
        described_state: "waiting_response",
        public_body: { url_name: "example_body", name: "Example Body", short_name: "" },
        user: { url_name: "example_user", name: "Example Requester" },
        info_request_events: [
          { id: 11, event_type: "sent", created_at: "2026-12-01T10:00:00+11:00" },
        ],
      },
      "https://www.righttoknow.org.au/request/example_request/feed.json": [
        {
          id: 11,
          event_type: "sent",
          created_at: "2026-12-01T10:00:00+11:00",
          snippet: "Dear Example &amp; co",
        },
      ],
    };
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      return url in pages ? Response.json(pages[url]) : new Response("Not found", { status: 404 });
    });

    const answer = await rpc("tools/call", {
      name: "request",
      arguments: { request: "example_request" },
    });
    const value = JSON.parse(answer.result.content[0].text);
    expect(value).toMatchObject({
      slug: "example_request",
      status: "waiting_response",
      authority: { slug: "example_body", name: "Example Body" },
      events: [{ id: 11, type: "sent", snippet: "Dear Example & co" }],
      links: { reply: "https://www.righttoknow.org.au/request/example_request/followups/new" },
    });
    expect(value.authority.short_name).toBeUndefined();
    const init = fetch.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("User-Agent")).toMatch(/^mcp-rtk\//);
  });
});
