// Turns data/authorities.csv into SQL that brings the D1 authorities tables up to date.
// Run: node scripts/authorities-sql.ts [columns.txt] > authorities.sql
// columns.txt lists the columns the live authorities table already has, one per line; without it
// the SQL assumes the table is new. The deploy workflow reads them from D1, runs this, then loads
// the file with `wrangler d1 execute`. The tests load the same statements into a local D1 through
// authoritiesSql().

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseCsv, parseTags } from "../src/alaveteli.ts";

const HERE = fileURLToPath(import.meta.url);
export const CSV_PATH = join(dirname(HERE), "../data/authorities.csv");

/** A CSV header as a column name: "URL name" is `url_name`. */
export const columnName = (header: string) =>
  header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

// The only columns this assumes, by name:
// - KEY identifies a row from one load to the next. It is Right To Know's own id for an
//   authority, so it stays put when the authority is renamed, and the search index follows it.
// - TAGS is split into the authority_tags table, for tag search and for telling defunct ones.
// - SEARCHED are indexed for full-text search, and src/authorities.ts reads them by name.
export const KEY = "internal_id";
export const TAGS = "tags";
const SEARCHED = ["name", "short_name", "url_name", "notes"];

const q = (v: string | undefined) =>
  v === undefined || v === "" ? "NULL" : `'${v.replaceAll("'", "''")}'`;

// The statement that adds or removes one row's entry in the search index.
const ftsRow = (row: "new" | "old", del = false) =>
  `INSERT INTO authorities_fts(${del ? "authorities_fts, " : ""}rowid, ${SEARCHED.join(", ")}) VALUES (${del ? "'delete', " : ""}${[KEY, ...SEARCHED].map((c) => `${row}.${c}`).join(", ")});`;

/**
 * One SQL statement per entry, each ending in `;`.
 *
 * The rule: a load only adds rows, removes rows, copies values from the CSV into D1, and adds a
 * column for a header D1 doesn't have yet.
 * - Every column comes from the CSV's header row, in snake_case, and holds the CSV's text as it
 *   is (an empty value is NULL).
 * - A row is matched on KEY; rows gone from the CSV are deleted and new ones are added.
 * - Values are written one column at a time, and only where they differ.
 * - It never removes or renames a column: one the CSV no longer has keeps its values.
 *
 * It loads the CSV into staging tables first, so the live tables are never empty, and triggers
 * keep the search index in step.
 *
 * @param existing The columns the live authorities table has now. A table that has columns but
 *   not KEY predates this layout, so it is dropped and loaded afresh.
 */
export function authoritiesSql(
  csv: string,
  existing: string[] = [],
  loadedAt = new Date().toISOString(),
) {
  const [head = [], ...rows] = parseCsv(csv);
  const columns = head.map(columnName);
  for (const c of [KEY, TAGS, ...SEARCHED])
    if (!columns.includes(c)) throw new Error(`data/authorities.csv has no column for ${c}.`);
  if (new Set(columns).size !== columns.length)
    throw new Error(
      `data/authorities.csv has two headers that make one column: ${columns.join(", ")}.`,
    );
  const key = columns.indexOf(KEY);
  const tags = columns.indexOf(TAGS);
  const all = rows.filter((r) => /^\d+$/.test(r[key]?.trim() ?? ""));
  if (!all.length) throw new Error("data/authorities.csv has no authorities.");

  const older = existing.length > 0 && !existing.includes(KEY);
  const known = older ? [] : existing;
  const others = columns.filter((c) => c !== KEY);
  const cols = columns.join(", ");

  const out: string[] = [
    // The layout from before the columns came from the CSV's header, dropped once.
    ...(older
      ? ["authorities_fts", "authority_tags", "authorities", "meta"].map(
          (t) => `DROP TABLE IF EXISTS ${t};`,
        )
      : []),
    // The live tables: created the first time, and given a column for each new header.
    `CREATE TABLE IF NOT EXISTS authorities (${KEY} INTEGER PRIMARY KEY);`,
    ...others
      .filter((c) => !known.includes(c))
      .map((c) => `ALTER TABLE authorities ADD COLUMN ${c} TEXT;`),
    "CREATE TABLE IF NOT EXISTS authority_tags (authority_id INTEGER NOT NULL, tag TEXT NOT NULL, value TEXT, PRIMARY KEY (authority_id, tag));",
    "CREATE INDEX IF NOT EXISTS authority_tags_tag ON authority_tags (tag);",
    // Full-text index over the authorities table itself (no second copy of the text).
    `CREATE VIRTUAL TABLE IF NOT EXISTS authorities_fts USING fts5(${SEARCHED.join(", ")}, content='authorities', content_rowid='${KEY}', tokenize='unicode61 remove_diacritics 2');`,
    `CREATE TRIGGER IF NOT EXISTS authorities_fts_insert AFTER INSERT ON authorities BEGIN ${ftsRow("new")} END;`,
    `CREATE TRIGGER IF NOT EXISTS authorities_fts_delete AFTER DELETE ON authorities BEGIN ${ftsRow("old", true)} END;`,
    `CREATE TRIGGER IF NOT EXISTS authorities_fts_update AFTER UPDATE OF ${SEARCHED.join(", ")} ON authorities BEGIN ${ftsRow("old", true)} ${ftsRow("new")} END;`,
    "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);",
    // Staging tables for this load.
    "DROP TABLE IF EXISTS authorities_incoming;",
    "DROP TABLE IF EXISTS authority_tags_incoming;",
    `CREATE TABLE authorities_incoming (${KEY} INTEGER PRIMARY KEY${others.map((c) => `, ${c} TEXT`).join("")});`,
    "CREATE TABLE authority_tags_incoming (authority_id INTEGER NOT NULL, tag TEXT NOT NULL, value TEXT, PRIMARY KEY (authority_id, tag));",
  ];

  for (const r of all) {
    const id = r[key]?.trim();
    const values = columns.map((_, i) => (i === key ? id : q(r[i]?.trim())));
    out.push(
      `INSERT OR REPLACE INTO authorities_incoming (${cols}) VALUES (${values.join(", ")});`,
    );
    for (const [tag, value] of Object.entries(parseTags(r[tags])))
      out.push(
        `INSERT OR IGNORE INTO authority_tags_incoming VALUES (${id}, ${q(tag)}, ${value === true ? "NULL" : q(value)});`,
      );
  }

  out.push(
    // Gone from the CSV.
    `DELETE FROM authorities WHERE ${KEY} NOT IN (SELECT ${KEY} FROM authorities_incoming);`,
    // Changed, one column at a time, only where the value differs.
    ...others.map(
      (c) =>
        `UPDATE authorities SET ${c} = i.${c} FROM authorities_incoming i WHERE i.${KEY} = authorities.${KEY} AND authorities.${c} IS NOT i.${c};`,
    ),
    // New in the CSV.
    `INSERT INTO authorities (${cols}) SELECT ${cols} FROM authorities_incoming WHERE ${KEY} NOT IN (SELECT ${KEY} FROM authorities) ORDER BY ${KEY};`,
    // Tags the same way: removed, changed, added.
    "DELETE FROM authority_tags WHERE NOT EXISTS (SELECT 1 FROM authority_tags_incoming i WHERE i.authority_id = authority_tags.authority_id AND i.tag = authority_tags.tag);",
    "UPDATE authority_tags SET value = i.value FROM authority_tags_incoming i WHERE i.authority_id = authority_tags.authority_id AND i.tag = authority_tags.tag AND authority_tags.value IS NOT i.value;",
    "INSERT INTO authority_tags SELECT * FROM authority_tags_incoming i WHERE NOT EXISTS (SELECT 1 FROM authority_tags t WHERE t.authority_id = i.authority_id AND t.tag = i.tag);",
    "DROP TABLE authorities_incoming;",
    "DROP TABLE authority_tags_incoming;",
  );

  const sha = sourceSha(csv);
  out.push(
    `INSERT OR REPLACE INTO meta VALUES ('source_sha256', ${q(sha)}), ('loaded_at', ${q(loadedAt)});`,
  );
  return { statements: out, count: all.length, sha };
}

/**
 * The hash of the CSV and this script together, as the deploy workflow takes it with
 * `cat data/authorities.csv scripts/authorities-sql.ts | sha256sum`. A change to either reloads.
 */
export const sourceSha = (csv: string) =>
  createHash("sha256").update(csv).update(readFileSync(HERE)).digest("hex");

// Only when run as a script, not when the tests import it.
if (process.argv[1] && HERE === process.argv[1]) {
  const columnsFile = process.argv[2];
  const existing = columnsFile ? readFileSync(columnsFile, "utf8").split("\n").filter(Boolean) : [];
  const { statements, count, sha } = authoritiesSql(readFileSync(CSV_PATH, "utf8"), existing);
  process.stdout.write(statements.join("\n") + "\n");
  process.stderr.write(`${count} authorities, source sha256 ${sha}\n`);
}
