// What the tests see: the Worker's bindings, the authorities SQL from vitest.config.ts, and the
// Worker's default export.
declare namespace Cloudflare {
  interface Env {
    OAUTH_KV: KVNamespace;
    AUTHORITIES: D1Database;
    AUTHORITIES_SQL: string[];
  }
  interface Exports {
    default: Fetcher;
  }
}
