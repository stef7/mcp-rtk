// Turns data/authorities.csv into SQL that brings the D1 authorities tables up to date.
// Run: node scripts/authorities-sql.ts > authorities.sql
// The deploy workflow runs it, then loads the file with `wrangler d1 execute`.
// The tests load the same statements into a local D1 through authoritiesSql().

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseAuthorities } from "../src/alaveteli.ts";

export const CSV_PATH = join(dirname(fileURLToPath(import.meta.url)), "../data/authorities.csv");

const q = (v: string | number | undefined | null) =>
  v === undefined || v === null
    ? "NULL"
    : typeof v === "number"
      ? String(v)
      : `'${v.replaceAll("'", "''")}'`;

// The columns copied from the CSV, in table order after `id`.
const COLUMNS = [
  "slug",
  "name",
  "short_name",
  "tags",
  "home_page",
  "publication_scheme",
  "disclosure_log",
  "notes",
  "updated_at",
  "defunct",
] as const;

// Each row's id stays the same from load to load, so the search index can follow it.
const AUTHORITIES = `authorities (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  short_name TEXT,
  tags TEXT NOT NULL,
  home_page TEXT,
  publication_scheme TEXT,
  disclosure_log TEXT,
  notes TEXT,
  updated_at TEXT,
  defunct INTEGER NOT NULL DEFAULT 0
)`;

// The search index's columns, and the statement that adds or removes one row's entry.
const FTS = "name, short_name, slug, notes";
const ftsRow = (row: "new" | "old", del = false) =>
  `INSERT INTO authorities_fts(${del ? "authorities_fts, " : ""}rowid, ${FTS}) VALUES (${del ? "'delete', " : ""}${row}.id, ${row}.name, ${row}.short_name, ${row}.slug, ${row}.notes);`;

/**
 * One SQL statement per entry, each ending in `;`.
 * It loads the CSV into staging tables, then changes only what differs in the live tables.
 *
 * The rule: a load only adds rows, removes rows, and copies values from the CSV into D1.
 * - A row is matched by slug; rows gone from the CSV are deleted and new ones are added.
 * - Only the columns in COLUMNS are written, one at a time, and only where the value differs.
 * - It never changes the tables' shape: a column in D1 that the CSV doesn't fill keeps its values.
 *
 * Triggers keep the search index in step, so the live tables are never empty.
 */
export function authoritiesSql(csv: string, loadedAt = new Date().toISOString()) {
  const all = parseAuthorities(csv).filter((a) => a.slug && a.name);
  if (!all.length) throw new Error("data/authorities.csv has no authorities.");

  const out: string[] = [
    // The live tables, created the first time only.
    `CREATE TABLE IF NOT EXISTS ${AUTHORITIES};`,
    "CREATE TABLE IF NOT EXISTS authority_tags (authority_id INTEGER NOT NULL, tag TEXT NOT NULL, value TEXT, PRIMARY KEY (authority_id, tag));",
    "CREATE INDEX IF NOT EXISTS authority_tags_tag ON authority_tags (tag);",
    // Full-text index over the authorities table itself (no second copy of the text).
    `CREATE VIRTUAL TABLE IF NOT EXISTS authorities_fts USING fts5(${FTS}, content='authorities', content_rowid='id', tokenize='unicode61 remove_diacritics 2');`,
    `CREATE TRIGGER IF NOT EXISTS authorities_fts_insert AFTER INSERT ON authorities BEGIN ${ftsRow("new")} END;`,
    `CREATE TRIGGER IF NOT EXISTS authorities_fts_delete AFTER DELETE ON authorities BEGIN ${ftsRow("old", true)} END;`,
    `CREATE TRIGGER IF NOT EXISTS authorities_fts_update AFTER UPDATE OF ${FTS} ON authorities BEGIN ${ftsRow("old", true)} ${ftsRow("new")} END;`,
    "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);",
    // Staging tables for this load, keyed by slug.
    "DROP TABLE IF EXISTS authorities_incoming;",
    "DROP TABLE IF EXISTS authority_tags_incoming;",
    `CREATE TABLE ${AUTHORITIES.replace("authorities (", "authorities_incoming (")};`,
    "CREATE TABLE authority_tags_incoming (slug TEXT NOT NULL, tag TEXT NOT NULL, value TEXT, PRIMARY KEY (slug, tag));",
  ];

  for (const [i, a] of all.entries()) {
    out.push(
      `INSERT INTO authorities_incoming VALUES (${[
        i + 1,
        a.slug,
        a.name,
        a.short_name,
        JSON.stringify(a.tags),
        a.home_page,
        a.publication_scheme,
        a.disclosure_log,
        a.notes,
        a.updated_at,
        "defunct" in a.tags ? 1 : 0,
      ]
        .map(q)
        .join(", ")});`,
    );
    for (const [tag, value] of Object.entries(a.tags))
      out.push(
        `INSERT OR IGNORE INTO authority_tags_incoming VALUES (${q(a.slug)}, ${q(tag)}, ${value === true ? "NULL" : q(value)});`,
      );
  }

  // Each staged tag with the live id of its authority.
  const incomingTags =
    "(SELECT a.id AS authority_id, i.tag, i.value FROM authority_tags_incoming i JOIN authorities a ON a.slug = i.slug)";
  const cols = COLUMNS.join(", ");
  out.push(
    // Gone from the CSV. Their tags go with the tag step below.
    "DELETE FROM authorities WHERE slug NOT IN (SELECT slug FROM authorities_incoming);",
    // Changed, one column at a time, only where the value differs.
    ...COLUMNS.filter((c) => c !== "slug").map(
      (c) =>
        `UPDATE authorities SET ${c} = i.${c} FROM authorities_incoming i WHERE i.slug = authorities.slug AND authorities.${c} IS NOT i.${c};`,
    ),
    // New in the CSV.
    `INSERT INTO authorities (${cols}) SELECT ${cols} FROM authorities_incoming WHERE slug NOT IN (SELECT slug FROM authorities) ORDER BY id;`,
    // Tags the same way: removed, changed, added.
    `DELETE FROM authority_tags WHERE NOT EXISTS (SELECT 1 FROM ${incomingTags} i WHERE i.authority_id = authority_tags.authority_id AND i.tag = authority_tags.tag);`,
    `UPDATE authority_tags SET value = i.value FROM ${incomingTags} i WHERE i.authority_id = authority_tags.authority_id AND i.tag = authority_tags.tag AND authority_tags.value IS NOT i.value;`,
    `INSERT INTO authority_tags (authority_id, tag, value) SELECT authority_id, tag, value FROM ${incomingTags} i WHERE NOT EXISTS (SELECT 1 FROM authority_tags t WHERE t.authority_id = i.authority_id AND t.tag = i.tag);`,
    "DROP TABLE authorities_incoming;",
    "DROP TABLE authority_tags_incoming;",
  );

  const sha = createHash("sha256").update(csv).digest("hex");
  out.push(
    `INSERT OR REPLACE INTO meta VALUES ('csv_sha256', ${q(sha)}), ('loaded_at', ${q(loadedAt)});`,
  );
  return { statements: out, count: all.length, sha };
}

// Only when run as a script, not when the tests import it.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { statements, count, sha } = authoritiesSql(readFileSync(CSV_PATH, "utf8"));
  process.stdout.write(statements.join("\n") + "\n");
  process.stderr.write(`${count} authorities, csv sha256 ${sha}\n`);
}
