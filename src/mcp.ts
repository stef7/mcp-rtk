// A minimal stateless MCP server over Streamable HTTP, answering with plain JSON.
// Hand-rolled rather than using an SDK so every step of the sign-in test is visible in one file.

import { fetchRtkJson } from "./rtk";

export const PROTOCOL_VERSION = "2025-11-25";

// Methods that read data, so need a signed-in caller. Everything else, including methods this
// server doesn't know (claude.ai tries `server/discover` before `initialize`), is answered without
// a token, so a client can connect and list the tools without signing in.
export const SIGN_IN_METHODS = new Set(["tools/call", "resources/read", "prompts/get"]);

type JsonRpcRequest = { jsonrpc: "2.0"; id?: string | number; method: string; params?: any };

const TOOLS = [
  {
    name: "get_request",
    title: "Get a Right To Know request",
    description:
      "Get one FOI request from Right To Know: its authority, status and events. " +
      "Pass the request's URL name, the part after /request/ in its address.",
    inputSchema: {
      type: "object",
      properties: { url_title: { type: "string", description: "For example: cabinet_documents_2024" } },
      required: ["url_title"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_authority",
    title: "Get a Right To Know authority",
    description:
      "Get one public authority from Right To Know: its name, tags and request counts. " +
      "Pass the authority's URL name, the part after /body/ in its address.",
    inputSchema: {
      type: "object",
      properties: { url_name: { type: "string", description: "For example: attorney_generals_department" } },
      required: ["url_name"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
] as const;

function result(id: JsonRpcRequest["id"], value: unknown) {
  return Response.json({ jsonrpc: "2.0", id, result: value });
}

function error(id: JsonRpcRequest["id"], code: number, message: string) {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

export async function handleMcp(message: JsonRpcRequest, user: string | null, ctx: ExecutionContext) {
  // Notifications have no id and get no answer.
  if (message.id === undefined) return new Response(null, { status: 202 });

  switch (message.method) {
    case "initialize":
      return result(message.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "mcp-rtk", version: "0.1.0" },
        instructions:
          "Reads public FOI requests and authorities from Right To Know (righttoknow.org.au). " +
          "Listing the tools is open; calling one asks you to sign in.",
      });
    case "ping":
      return result(message.id, {});
    case "tools/list":
      return result(message.id, { tools: TOOLS });
    case "tools/call":
      return callTool(message, user, ctx);
    default:
      return error(message.id, -32601, `Method not found: ${message.method}`);
  }
}

async function callTool(message: JsonRpcRequest, user: string | null, ctx: ExecutionContext) {
  const { name, arguments: args = {} } = message.params ?? {};
  try {
    let fetched;
    if (name === "get_request") fetched = await fetchRtkJson("request", String(args.url_title ?? ""), ctx);
    else if (name === "get_authority") fetched = await fetchRtkJson("body", String(args.url_name ?? ""), ctx);
    else return error(message.id, -32602, `Unknown tool: ${name}`);

    console.log(JSON.stringify({ event: "tool_call", tool: name, user, url: fetched.url, cached: fetched.cached }));
    return result(message.id, {
      content: [{ type: "text", text: JSON.stringify(fetched.json, null, 2) }],
    });
  } catch (e) {
    return result(message.id, { isError: true, content: [{ type: "text", text: (e as Error).message }] });
  }
}
