# mcp-rtk

A small test MCP server over Right To Know's public JSON pages.  
It exists to test one sign-in pattern: anyone can connect and list the tools, and calling a tool asks the client to sign in.

## How it works

- `initialize`, `ping` and `tools/list` on `/mcp` work without a token.  
- `tools/call` without a token gets `401` with a `WWW-Authenticate` challenge that names the protected resource metadata.  
- Sign-in is OAuth 2.1 with PKCE, from [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider).  
  Clients can identify themselves with a client ID metadata document or register dynamically.  
- The one extra screen is the consent page in `src/consent.ts`.  
  It asks for a shared access code, so only invited testers get tokens.  
- Tools fetch `https://www.righttoknow.org.au/{request,body}/<url_name>.json` with a named User-Agent, and cache each answer for an hour.

Every step is logged as one JSON line (`mcp`, `challenge`, `consent_shown`, `consent_approved`, `tool_call`), visible in Workers Logs.

## Deploy

Every push to `main` deploys through `.github/workflows/deploy.yml`.  
It needs 3 repository secrets: `CLOUDFLARE_API_TOKEN` (the "Edit Cloudflare Workers" template), `CLOUDFLARE_ACCOUNT_ID` and `ACCESS_CODE`.  
Wrangler creates the KV namespace on the first deploy.

Then add `https://<worker>/mcp` as a custom connector in your MCP client.

## Run locally

```bash
npx wrangler dev --var ACCESS_CODE:test
```
