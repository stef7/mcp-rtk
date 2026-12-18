// The authorities tool's queries, over the D1 copy of data/authorities.csv.
// The deploy workflow loads it with scripts/authorities-sql.ts, which names each column after the
// CSV's header in snake_case ("URL name" is url_name) and keeps each value as the CSV's text.

import { env } from "cloudflare:workers";
import { ORIGIN, parseTags } from "./alaveteli";

const db = () => (env as unknown as { AUTHORITIES: D1Database }).AUTHORITIES;

/** Names count most, then the slug, then notes, as upstream Alaveteli weights its authority index.
 * A match in the name or short name always ranks above one only in the notes. */
const WEIGHTS = "10.0, 10.0, 5.0, 0.5"; // name, short_name, url_name, notes

type Row = {
  url_name: string;
  name: string;
  short_name: string | null;
  tags: string | null;
  home_page: string | null;
  publication_scheme: string | null;
  disclosure_log: string | null;
  notes: string | null;
  updated_at: string | null;
  defunct: number;
  matched: number;
};

/** True (1) for an authority tagged `defunct`, as a column of the row `a`. */
const DEFUNCT =
  "EXISTS (SELECT 1 FROM authority_tags d WHERE d.authority_id = a.internal_id AND d.tag = 'defunct')";

/**
 * Words of `query` as an FTS5 query: every word must match, and the last one also matches as a
 * prefix (so 'educ' finds 'Education'), as the site's own type-ahead does. Null when there are none.
 */
export const ftsQuery = (query: string) => {
  const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return null;
  return words
    .map((w, i) => `"${w}"${i === words.length - 1 && w.length >= 3 ? "*" : ""}`)
    .join(" ");
};

const notLoaded = (e: unknown) => {
  if (String((e as Error)?.message ?? e).includes("no such table"))
    throw new Error(
      "The authorities list isn't loaded yet: the next deploy loads it from data/authorities.csv.",
    );
  throw e;
};

export async function findAuthorities({
  query = "",
  tags = [] as string[] | string,
  limit = 50,
  notes = false,
  include_defunct = false,
}) {
  const fts = ftsQuery(String(query));
  // One tag given as a plain string works too.
  const tagList: unknown[] = Array.isArray(tags) ? tags : [tags];
  const wanted = [...new Set(tagList.map((t) => String(t).toLowerCase()).filter(Boolean))];
  const withDefunct = include_defunct || wanted.includes("defunct");

  try {
    const [total] = await db().prepare("SELECT count(*) AS n FROM authorities").raw<[number]>();
    if (!fts && !wanted.length) {
      const { results } = await db()
        .prepare("SELECT tag, count(*) AS n FROM authority_tags GROUP BY tag ORDER BY n DESC, tag")
        .all<{ tag: string; n: number }>();
      return { total: total?.[0] ?? 0, tags: Object.fromEntries(results.map((r) => [r.tag, r.n])) };
    }

    const where: string[] = [];
    const binds: unknown[] = [];
    // The name match is bound first: it sits in the inner query's select list, before WHERE.
    if (fts) {
      binds.push(`{name short_name} : (${fts})`);
      where.push("authorities_fts MATCH ?");
      binds.push(fts);
    }
    if (wanted.length) {
      where.push(
        `a.internal_id IN (SELECT authority_id FROM authority_tags WHERE tag COLLATE NOCASE IN (${wanted.map(() => "?").join(", ")})` +
          " GROUP BY authority_id HAVING count(DISTINCT lower(tag)) = ?)",
      );
      binds.push(...wanted, wanted.length);
    }
    if (!withDefunct) where.push(`NOT ${DEFUNCT}`);

    const q = String(query).trim().toLowerCase();
    // bm25() can't sit beside a window function, so rank in an inner query and count outside it.
    const sql = fts
      ? `SELECT *, count(*) OVER () AS matched FROM (
           SELECT a.*, ${DEFUNCT} AS defunct, bm25(authorities_fts, ${WEIGHTS}) AS rank,
             a.internal_id IN (SELECT rowid FROM authorities_fts WHERE authorities_fts MATCH ?) AS in_name
           FROM authorities_fts JOIN authorities a ON a.internal_id = authorities_fts.rowid
           WHERE ${where.join(" AND ")}
         )
         ORDER BY (lower(coalesce(short_name, '')) = ? OR lower(name) = ? OR url_name = ?) DESC, in_name DESC, rank, name
         LIMIT ?`
      : `SELECT a.*, ${DEFUNCT} AS defunct, count(*) OVER () AS matched FROM authorities a
         WHERE ${where.join(" AND ")} ORDER BY a.name LIMIT ?`;
    if (fts) binds.push(q, q, q);
    binds.push(Math.max(1, Math.min(Number(limit) || 50, 500)));

    const { results } = await db()
      .prepare(sql)
      .bind(...binds)
      .all<Row>();
    let hidden = 0;
    if (!withDefunct) {
      // Say how many defunct ones were left out, so a caller knows to ask for them.
      const again = await db()
        .prepare(sql.replace(`NOT ${DEFUNCT}`, DEFUNCT))
        .bind(...binds)
        .all<Row>();
      hidden = again.results[0]?.matched ?? 0;
    }

    return {
      total: total?.[0] ?? 0,
      matched: results[0]?.matched ?? 0,
      ...(hidden ? { defunct_hidden: hidden } : {}),
      authorities: results.map((r) => ({
        slug: r.url_name,
        name: r.name,
        ...(r.short_name ? { short_name: r.short_name } : {}),
        tags: parseTags(r.tags),
        ...(r.home_page ? { home_page: r.home_page } : {}),
        ...(r.publication_scheme ? { publication_scheme: r.publication_scheme } : {}),
        ...(r.disclosure_log ? { disclosure_log: r.disclosure_log } : {}),
        ...(r.updated_at ? { updated_at: r.updated_at } : {}),
        ...(r.defunct ? { defunct: true } : {}),
        url: `${ORIGIN}/body/${r.url_name}`,
        ...(notes && r.notes ? { notes: r.notes } : {}),
      })),
    };
  } catch (e) {
    return notLoaded(e);
  }
}
