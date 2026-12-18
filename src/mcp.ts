// A minimal stateless MCP server over Streamable HTTP, answering with plain JSON.
// Hand-rolled rather than using an SDK so every step of the sign-in test is visible in one file.

import { RUNNERS } from "./tools";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

type JsonRpcRequest = { jsonrpc: "2.0"; id?: string | number; method: string; params?: any };

// The JSON-only tools of stef7/mcp-tools' mcp-righttoknow worker: everything it reads without
// loading a challenged page. Descriptions are kept close to the originals.

const SINCE = {
  type: "string",
  description:
    "Only events after this ISO date or date-time, e.g. '2026-11-20T00:00:00+11:00'. Lets a " +
    "scheduled check report just what is new.",
} as const;

const STATES =
  "waiting_response, waiting_clarification, gone_postal, not_held, rejected, successful, " +
  "partially_successful, internal_review, error_message, requires_admin, user_withdrawn, " +
  "attention_requested, vexatious, not_foi";

const READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;
const READ_LOCAL = { ...READ, openWorldHint: false } as const;

const TOOLS = [
  {
    name: "search",
    title: "Search requests",
    description:
      "Search Right To Know requests and responses. Returns the newest ~25 matching events, " +
      "each with its request (slug, title, status), authority, requester and a snippet. The " +
      "query takes Alaveteli's operators alongside words and quoted phrases: " +
      "requested_from:<authority slug>, requested_by:<user slug>, " +
      `status:<state> (one of: ${STATES}), variety:<sent|response|comment|followup_sent>, ` +
      "tag:<tag>, and a date range written YYYYMMDD..YYYYMMDD. Example: " +
      "'\"Royal Commission\" requested_from:anu 20260301..20261127'.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Search terms and operators." },
        since: SINCE,
      },
    },
    annotations: READ,
  },
  {
    name: "request",
    title: "Get a request",
    description:
      "One Right To Know request: title, authority, requester, status, and its dated event " +
      "history with the site's ~150-character snippet of each message. Accepts a slug " +
      "('correspondence_about_procuremen'), a numeric request id, or a request URL.",
    inputSchema: {
      type: "object",
      required: ["request"],
      properties: { request: { type: "string", description: "Slug, numeric id or URL." } },
    },
    annotations: READ,
  },
  {
    name: "feed",
    title: "Get a feed",
    description:
      "The latest ~25 events, newest first, from one Right To Know feed: a search, an " +
      "authority, a user, a single request, or the site-wide list of new or successful " +
      "requests. With `since`, only what is new, which suits a scheduled watch.",
    inputSchema: {
      type: "object",
      required: ["kind", "value"],
      properties: {
        kind: {
          type: "string",
          enum: ["search", "body", "user", "request", "list"],
          description:
            "Which feed: a search, an authority (body), a user, one request, or a site-wide list.",
        },
        value: {
          type: "string",
          description:
            "Search query, authority slug, user slug, request slug/id/URL, or for `list`: " +
            "'recent' (every new request) or 'successful'.",
        },
        since: SINCE,
      },
    },
    annotations: READ,
  },
  {
    name: "authority",
    title: "Get an authority",
    description:
      "An authority's Right To Know record: name, notes, home page, disclosure log, " +
      "information publication scheme, tags, and request counts (total, successful, not " +
      "held, overdue). Pass recent: true for its latest ~25 events as well. Accepts a slug " +
      "('oaic', 'home_affairs') or a /body/ URL.",
    inputSchema: {
      type: "object",
      required: ["authority"],
      properties: {
        authority: { type: "string", description: "Authority slug or URL." },
        recent: { type: "boolean", description: "Also return its latest events." },
        since: SINCE,
      },
    },
    annotations: READ,
  },
  {
    name: "authorities",
    title: "Find authorities",
    description:
      "Find authorities on Right To Know by name and tag, from a copy of the site's full list. " +
      "Every word of `query` must match the name, short name, slug or notes, and the last word " +
      "also matches as a prefix ('educ' finds Education). Name matches rank first, as on the site. " +
      "`tags` keeps only authorities carrying all of them, e.g. ['federal'], ['university'], " +
      "['council', 'vic'], ['foi_no']. Defunct authorities are left out unless include_defunct is " +
      "true; defunct_hidden says how many were. Returns each one's slug (for `authority`, and " +
      "requested_from: in `search`), names, tags, home page and disclosure log. With neither " +
      "query nor tags, returns the tags in use and how many authorities carry each.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to match, e.g. 'health' or 'home affairs'." },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Tags every result must carry (without any ':value' part).",
        },
        limit: { type: "integer", description: "Most results to return. Default 50." },
        notes: { type: "boolean", description: "Include each authority's notes. Default false." },
        include_defunct: {
          type: "boolean",
          description: "Include authorities tagged defunct. Default false.",
        },
      },
    },
    annotations: READ_LOCAL,
  },
  {
    name: "user",
    title: "Get a requester",
    description:
      "A requester's public Right To Know profile and their latest ~25 events (requests " +
      "made, responses received). Accepts a user slug or a /user/ URL.",
    inputSchema: {
      type: "object",
      required: ["user"],
      properties: { user: { type: "string", description: "User slug or URL." }, since: SINCE },
    },
    annotations: READ,
  },
  {
    name: "site",
    title: "Site statistics",
    description:
      "Right To Know's own numbers: totals (authorities, requests, users, annotations, " +
      "citations, Alaveteli version), the authorities with the most requests, the most and " +
      "fewest successful requests, the most overdue and the most 'not held' replies, and " +
      "the most active requesters and annotators, all time and the last 28 days.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  {
    name: "citations",
    title: "Citations",
    description:
      "Where Right To Know requests have been cited: news stories, research and the like, " +
      "newest first, 10 a page, each with its source URL and the request or batch it cites.",
    inputSchema: {
      type: "object",
      properties: { page: { type: "integer", description: "Page number, from 1. Default 1." } },
    },
    annotations: READ,
  },
  {
    name: "draft_request",
    title: "Draft a new request",
    description:
      "Build a link that opens Right To Know's new-request form to `authority`, filled in with " +
      "`title`, and `default_letter` (the site adds its own 'Dear…' and sign-off) or `body` (the " +
      "whole letter), plus `tags`. Nothing is sent: the human checks it and sends it on the site. " +
      "Other links (reply, annotate, track, download) come with the request, authority, user " +
      "and search results.",
    inputSchema: {
      type: "object",
      required: ["authority"],
      properties: {
        authority: { type: "string", description: "Authority slug or URL." },
        title: { type: "string", description: "The request's summary." },
        default_letter: {
          type: "string",
          description: "The letter's text, without salutation or sign-off.",
        },
        body: {
          type: "string",
          description: "The whole letter instead, salutation and sign-off included.",
        },
        tags: { type: "string", description: "Space-separated tags, machine tags as key:value." },
      },
    },
    annotations: READ_LOCAL,
  },
];

function result(id: JsonRpcRequest["id"], value: unknown) {
  return Response.json({ jsonrpc: "2.0", id, result: value });
}

function error(id: JsonRpcRequest["id"], code: number, message: string) {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

export async function handleMcp(
  message: JsonRpcRequest,
  user: string | null,
  ctx: ExecutionContext,
) {
  // Notifications have no id and get no answer.
  if (message.id === undefined) return new Response(null, { status: 202 });

  switch (message.method) {
    case "initialize":
      return result(message.id, {
        // Answer with the client's version when we support it, as the spec asks.
        protocolVersion: SUPPORTED_VERSIONS.includes(message.params?.protocolVersion)
          ? message.params.protocolVersion
          : SUPPORTED_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "mcp-rtk", version: "0.1.0" },
        instructions:
          "Reads public FOI requests, authorities, requesters, feeds and statistics from Right To Know " +
          "(righttoknow.org.au), the OpenAustralia Foundation's FOI site, run by a small charity. " +
          "Sign in once when you add the connector.",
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
  // Own keys only, so `toString` and the like are not tools.
  if (typeof name !== "string" || !Object.hasOwn(RUNNERS, name))
    return error(message.id, -32602, `Unknown tool: ${name}`);
  try {
    const value = await RUNNERS[name as keyof typeof RUNNERS](args, ctx);
    console.log(JSON.stringify({ event: "tool_call", tool: name, user }));
    return result(message.id, {
      content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    });
  } catch (e) {
    return result(message.id, {
      isError: true,
      content: [{ type: "text", text: (e as Error).message }],
    });
  }
}
