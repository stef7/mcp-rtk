// Tests run inside the Workers runtime (workerd, through Miniflare) with this repo's wrangler.jsonc,
// so the Worker, its KV and its D1 database are the real thing, only local.

import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { authoritiesSql, CSV_PATH } from "./scripts/authorities-sql.ts";

// The same statements the deploy loads, handed to the tests as a binding.
const { statements } = authoritiesSql(readFileSync(CSV_PATH, "utf8"), "test");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { AUTHORITIES_SQL: statements } },
    }),
  ],
});
