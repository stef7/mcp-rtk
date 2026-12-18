# mcp-rtk

A small test MCP server over Right To Know's public JSON pages.  
It tests the sign-in flow a Right To Know MCP server would use: the client signs in once, when the connector is added.

## How it works

- Every request to `/mcp` without a token gets `401` with a `WWW-Authenticate` challenge that names the protected resource metadata.  
- Sign-in is OAuth 2.1 with PKCE, from [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider).  
  Clients can identify themselves with a client ID metadata document or register dynamically.  
- The one extra screen is the consent page in `src/consent.ts`: it names the client and where the tokens go, with Allow and Cancel.  
  Anyone can get a token, as every tool reads public data.  
- 9 tools, ported from the JSON-only tools of `stef7/mcp-tools`' mcp-righttoknow worker: `search`, `request`, `feed`, `authority`, `user`, `site`, `citations`, `authorities` and `draft_request`.  
  Instead of a separate `link` tool, request, authority, user and search results carry the site links a human needs next.  
  They read the site's public `.json` pages with a named User-Agent, and cache each answer for an hour.

Every step is logged as one JSON line (`challenge`, `mcp`, `consent_shown`, `consent_approved`, `tool_call`), visible in Workers Logs.

## Authorities list

`authorities` searches a D1 database (`mcp-rtk-authorities`) loaded from `data/authorities.csv`, a copy of the site's export.  
The export sits behind a Cloudflare challenge, so refresh it by hand: download https://www.righttoknow.org.au/body/all-authorities.csv in a browser and commit it over the old one.  
The deploy workflow turns the CSV into SQL with `scripts/authorities-sql.ts` and runs it only when the CSV or that script has changed.  
Each column is named after the CSV's header in snake_case ("URL name" is `url_name`), and holds the CSV's text as it is.  
That SQL only adds rows, removes rows, copies the CSV's values into D1 and adds a column for a new header, matching rows by Internal ID.  
It never removes or renames a column, so a column the CSV doesn't fill keeps its values.  
Besides Internal ID, it assumes only the Tags column (split into a table for tag search) and the Name, Short name, URL name and Notes columns (for full-text search).  
Search uses SQLite's FTS5: a match in the name or short name ranks above one only in the notes, and defunct authorities are left out unless asked for.

To load it locally for `wrangler dev`:

```
pnpm exec wrangler d1 execute mcp-rtk-authorities --local --json --command "SELECT name FROM pragma_table_info('authorities')" | jq -r '.[0].results[].name' > columns.txt
node scripts/authorities-sql.ts columns.txt > authorities.sql
pnpm exec wrangler d1 execute mcp-rtk-authorities --local --file authorities.sql
```

## Deploy

Every push to `main` deploys through `.github/workflows/deploy.yml`.  
It needs 2 repository secrets: `CLOUDFLARE_API_TOKEN` (the "Edit Cloudflare Workers" template plus Account, D1, Edit, which the template leaves out) and `CLOUDFLARE_ACCOUNT_ID`.  
Wrangler creates the KV namespace on the first deploy.

Then add `https://<worker>/mcp` as a custom connector in your MCP client.

## Checks

`pnpm check` runs every check, as each pull request and each deploy do.  
The tests run alongside the quicker checks, whose output prints in one block per check once each finishes:

- `pnpm typecheck`: TypeScript.
- `pnpm lint`: oxlint, where a warning fails.
- `pnpm format:check`: oxfmt (`pnpm format` fixes it).
- `pnpm test`: Vitest inside the Workers runtime, with local KV and D1.

Dependabot proposes updates to the pinned actions and packages once a week.

The tests load the authorities list into a local D1, and answer Right To Know calls with a stub of `fetch`, so they never reach the live site.

## Licence

MIT, see `LICENSE`.  
`data/authorities.csv` is Right To Know's own public export of its authorities list.

## Run locally

```bash
pnpm exec wrangler dev
```
