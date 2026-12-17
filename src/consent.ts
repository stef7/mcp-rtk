// The one extra screen: who is asking, where the tokens go, and Allow or Cancel.

import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function consentPage(d: ConsentDescription, handle: string) {
  const who = d.clientDomain
    ? `<strong>${escapeHtml(d.clientName)}</strong> (from ${escapeHtml(d.clientDomain)})`
    : `<strong>${escapeHtml(d.clientName)}</strong> (name not verified)`;
  const loopback = d.redirectIsLoopback
    ? `<p class="warn">This sends you back to an app on your own computer. Only allow it if you started this.</p>`
    : "";
  return `<!DOCTYPE html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Allow access to Right To Know data</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 30rem; margin: 3rem auto; padding: 0 1rem; color: #222; }
  h1 { font-size: 1.4rem; }
  .warn { background: #fff4e5; padding: .75rem; border-radius: 6px; }
  label { display: block; margin: 1rem 0 .25rem; }
  input[type=password] { width: 100%; padding: .5rem; font: inherit; box-sizing: border-box; }
  .buttons { display: flex; gap: .75rem; margin-top: 1.25rem; }
  button { font: inherit; padding: .6rem 1.2rem; border-radius: 6px; border: 1px solid #888; background: #fff; cursor: pointer; }
  button[value=allow] { background: #1a5f7a; border-color: #1a5f7a; color: #fff; }
</style>
</head>
<body>
<h1>Allow access to Right To Know data?</h1>
<p>${who} wants to read public FOI requests and authorities through this test server.</p>
<p>It will be sent back to <strong>${escapeHtml(d.redirectHost)}</strong>.</p>
${loopback}
<form method="post" action="/authorize">
  <input type="hidden" name="handle" value="${escapeHtml(handle)}">
  <label for="access_code">Access code</label>
  <input type="password" id="access_code" name="access_code" autocomplete="off">
  <div class="buttons">
    <button type="submit" name="decision" value="allow">Allow</button>
    <button type="submit" name="decision" value="cancel">Cancel</button>
  </div>
</form>
</body>
</html>`;
}
