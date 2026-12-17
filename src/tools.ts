// What each tool does: the JSON-only tools of stef7/mcp-tools' mcp-righttoknow worker.

import {
  ORIGIN, anchorOf, cleanSnippet, findAuthorities, parseAuthorities, requestRef, slugOf, tagCounts, toEntry,
  type Authority, type RawEvent,
} from "./alaveteli";
import authoritiesCsv from "../data/authorities.csv";
import { getJson } from "./rtk";

type RequestJson = {
  id: number;
  url_title: string;
  title: string;
  law_used?: string;
  created_at: string;
  updated_at: string;
  described_state?: string;
  display_status?: string;
  awaiting_description?: boolean;
  tags?: unknown;
  user?: { url_name: string; name: string };
  public_body?: { url_name: string; name: string; short_name?: string };
  info_request_events?: RawEvent[];
};

const FEEDS = {
  // Alaveteli strips a trailing `.json` off the query and answers in JSON.
  search: (v: string) => `/feed/search/${encodeURIComponent(v)}.json`,
  body: (v: string) => `/feed/body/${slugOf(v, "body")}.json`,
  user: (v: string) => `/feed/user/${slugOf(v, "user")}.json`,
  list: (v: string) => `/feed/list/${v === "successful" ? "successful" : "recent"}.json`,
  // /feed/request/<slug> answers with a 301 to this.
  request: (v: string) => `/request/${v}/feed.json`,
};
type FeedKind = keyof typeof FEEDS;

/** The request's details, by slug or by numeric id (which the site redirects). */
function requestMeta(input: string, ctx: ExecutionContext) {
  const ref = requestRef(input);
  return getJson<RequestJson>(`/request/${"slug" in ref ? ref.slug : ref.id}.json`, ctx);
}

async function feed(kind: FeedKind, value: string, ctx: ExecutionContext, since?: string) {
  let v = value;
  if (kind === "request") {
    const ref = requestRef(value);
    v = "slug" in ref ? ref.slug : (await requestMeta(ref.id, ctx)).url_title;
  }
  const entries = (await getJson<RawEvent[]>(FEEDS[kind](v), ctx)).map(toEntry);
  const after = since ? Date.parse(since) : NaN;
  return Number.isNaN(after) ? entries : entries.filter((e) => Date.parse(e.at) > after);
}

/** Query string from the set values only, `+` for spaces as the site's own examples write it. */
const qs = (params: Record<string, string | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};

const need = <T>(v: T | undefined, what: string, action: string): T => {
  if (!v) throw new Error(`${action} needs \`${what}\`.`);
  return v;
};

type Args = Record<string, any>;

// Parsed once per isolate from the copy in the repo.
let authorityList: Authority[] | undefined;
const allAuthorities = () => (authorityList ??= parseAuthorities(authoritiesCsv));

/** What a human can do next on the site, attached to each response. Every form needs them signed in there. */
const requestLinks = (slug: string) => ({
  page: `${ORIGIN}/request/${slug}`,
  reply: `${ORIGIN}/request/${slug}/followups/new`,
  internal_review: `${ORIGIN}/request/${slug}/followups/new?internal_review=1`,
  annotate: `${ORIGIN}/request/${slug}/annotate`,
  add_citation: `${ORIGIN}/request/${slug}/citations/new`,
  download_zip: `${ORIGIN}/request/${slug}/download`,
  track: `${ORIGIN}/request/${slug}/track`,
  report: `${ORIGIN}/request/${slug}/report/new`,
});
const authorityLinks = (slug: string) => ({
  page: `${ORIGIN}/body/${slug}`,
  new_request: `${ORIGIN}/new/${slug}`,
  track: `${ORIGIN}/track/body/${slug}`,
  change_request: `${ORIGIN}/change_request/new/${slug}`,
});
const userLinks = (slug: string) => ({ page: `${ORIGIN}/user/${slug}`, track: `${ORIGIN}/track/user/${slug}` });
const searchLinks = (query: string) => ({
  page: `${ORIGIN}/search/${encodeURIComponent(query)}`,
  track: `${ORIGIN}/track/search/${encodeURIComponent(query)}`,
});

export const RUNNERS = {
  async search({ query, since }: Args, ctx: ExecutionContext) {
    const entries = await feed("search", need(query, "query", "search"), ctx, since);
    return { query, count: entries.length, entries, links: searchLinks(query) };
  },

  async request({ request }: Args, ctx: ExecutionContext) {
    const meta = await requestMeta(need(request, "request", "request"), ctx);
    const events = await getJson<RawEvent[]>(FEEDS.request(meta.url_title), ctx);
    const snippets = new Map(events.map((e) => [e.id, e.snippet]));
    return {
      url: `${ORIGIN}/request/${meta.url_title}`,
      slug: meta.url_title,
      id: meta.id,
      title: meta.title,
      law_used: meta.law_used,
      created_at: meta.created_at,
      updated_at: meta.updated_at,
      status: meta.described_state,
      display_status: meta.display_status,
      awaiting_description: meta.awaiting_description,
      tags: meta.tags,
      authority: meta.public_body && {
        slug: meta.public_body.url_name,
        name: meta.public_body.name,
        short_name: meta.public_body.short_name || undefined,
      },
      requester: meta.user && { slug: meta.user.url_name, name: meta.user.name },
      // Reply to one response with followups/new/<n>, the number in an event's `incoming-<n>`.
      links: requestLinks(meta.url_title),
      events: (meta.info_request_events ?? []).map((e) => {
        const snippet = snippets.get(e.id);
        return {
          id: e.id,
          type: e.event_type,
          at: e.created_at,
          status: e.described_state ?? e.calculated_state ?? undefined,
          message: anchorOf(e),
          snippet: snippet ? cleanSnippet(snippet) : undefined,
        };
      }),
    };
  },

  async feed({ kind, value, since }: Args, ctx: ExecutionContext) {
    if (!(kind in FEEDS)) throw new Error(`kind must be one of: ${Object.keys(FEEDS).join(", ")}`);
    const entries = await feed(kind, need(value, "value", "feed"), ctx, since);
    return { kind, value, count: entries.length, entries };
  },

  async authority({ authority, recent = false, since }: Args, ctx: ExecutionContext) {
    const slug = slugOf(need(authority, "authority", "authority"), "body");
    const [body, events] = await Promise.all([
      getJson(`/body/${slug}.json`, ctx),
      recent || since ? feed("body", slug, ctx, since) : undefined,
    ]);
    return {
      url: `${ORIGIN}/body/${slug}`,
      slug: body.url_name,
      name: body.name,
      short_name: body.short_name,
      home_page: body.home_page,
      disclosure_log: body.disclosure_log,
      publication_scheme: body.publication_scheme,
      notes: body.notes,
      tags: Object.fromEntries(((body.tags ?? []) as [string, string | null][]).map(([k, v]) => [k, v ?? true])),
      counts: body.info,
      links: authorityLinks(slug),
      ...(events ? { events } : {}),
    };
  },

  async authorities({ query = "", tags = [], limit = 50, notes = false }: Args) {
    const all = allAuthorities();
    if (!all.length) throw new Error("The authorities list is empty: data/authorities.csv needs the site's export.");
    if (!String(query).trim() && !tags.length) return { total: all.length, tags: tagCounts(all) };
    const found = findAuthorities(all, query, tags);
    return {
      total: all.length,
      matched: found.length,
      authorities: found.slice(0, Math.max(1, limit)).map(({ notes: n, ...a }) => ({
        ...a,
        url: `${ORIGIN}/body/${a.slug}`,
        ...(notes && n ? { notes: n } : {}),
      })),
    };
  },

  async user({ user, since }: Args, ctx: ExecutionContext) {
    const slug = slugOf(need(user, "user", "user"), "user");
    const [profile, events] = await Promise.all([getJson(`/user/${slug}.json`, ctx), feed("user", slug, ctx, since)]);
    return { url: `${ORIGIN}/user/${slug}`, profile, links: userLinks(slug), events };
  },

  async site(_args: Args, ctx: ExecutionContext) {
    type Chart = {
      id: string;
      title: string;
      y_axis: string;
      y_values: number[];
      totals: number[];
      public_bodies: { name: string; url: string }[];
    };
    type Board = { user: { url_name: string; name: string }; count: number }[];
    const [version, stats] = await Promise.all([
      getJson<Record<string, unknown>>("/version.json", ctx),
      getJson<{ public_bodies: Chart[]; users: Record<string, Board> }>("/statistics.json", ctx),
    ]);
    const { alaveteli_git_commit: _commit, ruby_version: _ruby, ...totals } = version;
    return {
      totals,
      authorities: stats.public_bodies.map((c) => ({
        id: c.id,
        title: c.title,
        measure: c.y_axis,
        ranking: c.public_bodies.map((b, i) => ({
          slug: b.url.split("/body/")[1],
          name: b.name,
          value: Math.round((c.y_values[i] ?? 0) * 10) / 10,
          requests: c.totals[i],
        })),
      })),
      users: Object.fromEntries(
        Object.entries(stats.users).map(([k, board]) => [
          k,
          board.map((r) => ({ slug: r.user.url_name, name: r.user.name, count: r.count })),
        ]),
      ),
    };
  },

  async citations({ page = 1 }: Args, ctx: ExecutionContext) {
    type Citation = {
      source_url: string;
      type: string;
      created_at: string;
      title: string | null;
      description: string | null;
      citable_path: string;
    };
    const list = await getJson<Citation[]>(`/citations.json${page > 1 ? `?page=${page}` : ""}`, ctx);
    return {
      page,
      citations: list.map((c) => ({
        source_url: c.source_url,
        type: c.type,
        at: c.created_at,
        title: c.title ?? undefined,
        description: c.description ?? undefined,
        cites: ORIGIN + c.citable_path,
      })),
    };
  },

  // The one link that needs input: a new request with its text filled in.
  async draft_request(a: Args) {
    if (a.default_letter && a.body) throw new Error("Give `default_letter` or `body`, not both.");
    const slug = slugOf(need(a.authority, "authority", "draft_request"), "body");
    const url = `${ORIGIN}/new/${slug}${qs({ title: a.title, default_letter: a.default_letter, body: a.body, tags: a.tags })}`;
    return { url, note: "Nothing is sent: the human opens this, checks the text and sends it from Right To Know." };
  },
};
