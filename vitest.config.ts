// Tests run inside the Workers runtime (workerd, through Miniflare) with this repo's wrangler.jsonc,
// so the Worker, its KV and its D1 database are the real thing, only local.

import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { authoritiesSql, CSV_PATH } from "./scripts/authorities-sql.ts";

// The same statements the deploy loads, handed to the tests as a binding.
const csv = readFileSync(CSV_PATH, "utf8");
const { statements } = authoritiesSql(csv, "test");

// A later copy of the CSV for the sync tests: one authority renamed and a tag dropped, one slug
// changed (so one row goes and another comes), and a made-up authority added at the end.
const later = csv
  .replace(
    "663,Aboriginal Hostels Limited,AHL,ahl,wikidata:Q114875078 ",
    "663,Aboriginal Hostels Ltd,AHL,ahl,",
  )
  .replace(",administration_of_norfolk_island,", ",norfolk_island_administration,")
  .concat("99999,Example Test Authority,,example_test_authority,federal foi_yes,,,,,,,1\n");
const { statements: laterStatements } = authoritiesSql(later, "test later");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: { AUTHORITIES_SQL: statements, AUTHORITIES_SQL_LATER: laterStatements },
      },
    }),
  ],
});
