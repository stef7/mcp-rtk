// Turns data/authorities.csv into SQL that reloads the D1 authorities tables.
// Run: node --experimental-strip-types scripts/authorities-sql.ts > authorities.sql
// The deploy workflow runs it, then loads the file with `wrangler d1 execute`.

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseAuthorities } from "../src/alaveteli.ts";

const csv = readFileSync(new URL("../data/authorities.csv", import.meta.url), "utf8");
const all = parseAuthorities(csv).filter((a) => a.slug && a.name);
if (!all.length) throw new Error("data/authorities.csv has no authorities.");

const q = (v: string | number | undefined | null) =>
  v === undefined || v === null
    ? "NULL"
    : typeof v === "number"
      ? String(v)
      : `'${v.replaceAll("'", "''")}'`;

const out: string[] = [
  // Drop in dependency order: the search index reads from authorities.
  "DROP TABLE IF EXISTS authorities_fts;",
  "DROP TABLE IF EXISTS authority_tags;",
  "DROP TABLE IF EXISTS authorities;",
  "DROP TABLE IF EXISTS meta;",
  `CREATE TABLE authorities (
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
);`,
  "CREATE TABLE authority_tags (authority_id INTEGER NOT NULL, tag TEXT NOT NULL, value TEXT, PRIMARY KEY (authority_id, tag));",
  "CREATE INDEX authority_tags_tag ON authority_tags (tag);",
  // Full-text index over the authorities table itself (no second copy of the text).
  "CREATE VIRTUAL TABLE authorities_fts USING fts5(name, short_name, slug, notes, content='authorities', content_rowid='id', tokenize='unicode61 remove_diacritics 2');",
  "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);",
];

all.forEach((a, i) => {
  const id = i + 1;
  out.push(
    `INSERT INTO authorities VALUES (${[
      id,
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
      `INSERT OR IGNORE INTO authority_tags VALUES (${id}, ${q(tag)}, ${value === true ? "NULL" : q(value)});`,
    );
});

out.push("INSERT INTO authorities_fts(authorities_fts) VALUES ('rebuild');");
const sha = createHash("sha256").update(csv).digest("hex");
out.push(
  `INSERT INTO meta VALUES ('csv_sha256', ${q(sha)}), ('loaded_at', ${q(new Date().toISOString())});`,
);

process.stdout.write(out.join("\n") + "\n");
process.stderr.write(`${all.length} authorities, csv sha256 ${sha}\n`);
