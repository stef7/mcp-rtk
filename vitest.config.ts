// Tests run inside the Workers runtime (workerd, through Miniflare) with this repo's wrangler.jsonc,
// so the Worker, its KV and its D1 database are the real thing, only local.

import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { authoritiesSql, columnName, CSV_PATH } from "./scripts/authorities-sql.ts";
import { parseCsv } from "./src/alaveteli.ts";

// The same statements the deploy loads, handed to the tests as a binding.
const csv = readFileSync(CSV_PATH, "utf8");
const { statements } = authoritiesSql(csv, [], "test");

// A later copy of the CSV for the sync tests:
// - Aboriginal Hostels Limited (663) renamed, and its wikidata tag dropped;
// - Administration of Norfolk Island (664) gone, and a made-up authority added;
// - the Version column gone, and an Extra note column added.
const [head = [], ...rows] = parseCsv(csv);
const at = (header: string) => head.indexOf(header);
const later = [
  [...head.filter((h) => h !== "Version"), "Extra note"],
  ...rows
    .filter((r) => r[at("Internal ID")] !== "664")
    .map((r) => {
      const row = [...r];
      if (row[at("Internal ID")] === "663") {
        row[at("Name")] = "Aboriginal Hostels Ltd";
        row[at("Tags")] = row[at("Tags")]!.replace("wikidata:Q114875078 ", "");
      }
      return [
        ...row.filter((_, i) => i !== at("Version")),
        row[at("Internal ID")] === "663" ? "new" : "",
      ];
    }),
  [
    "99999",
    "Example Test Authority",
    "",
    "example_test_authority",
    "federal foi_yes",
    "",
    "",
    "",
    "",
    "",
    "",
    "made up",
  ],
]
  .map((r) => r.map((f) => `"${f.replaceAll('"', '""')}"`).join(","))
  .join("\n");
// What D1 has after the first load, plus a column the tests add straight to D1.
const loaded = [...head.map(columnName), "local_note"];
const { statements: laterStatements } = authoritiesSql(later, loaded, "test later");
// The same later CSV again, once D1 has its new column too.
const { statements: againStatements } = authoritiesSql(
  later,
  [...loaded, "extra_note"],
  "test later",
);

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          AUTHORITIES_SQL: statements,
          AUTHORITIES_SQL_LATER: laterStatements,
          AUTHORITIES_SQL_AGAIN: againStatements,
        },
      },
    }),
  ],
});
