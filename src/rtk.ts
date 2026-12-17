// Reads Right To Know's public JSON pages, the same ones its .json links serve.
// Each answer is cached for an hour so repeated tool calls cost the site nothing.

const SITE = "https://www.righttoknow.org.au";
const USER_AGENT = "mcp-rtk/0.1 (sign-in flow test; +https://github.com/stef7/mcp-rtk)";
const CACHE_SECONDS = 3600;

// Alaveteli URL names are lower case letters, digits and underscores.
const URL_NAME = /^[a-z0-9_]{1,200}$/;

export async function fetchRtkJson(kind: "request" | "body", urlName: string, ctx: ExecutionContext) {
  if (!URL_NAME.test(urlName)) {
    throw new Error(`"${urlName}" isn't a Right To Know URL name: use the part after /${kind}/ in the page's address.`);
  }
  const url = `${SITE}/${kind}/${urlName}.json`;
  const cache = caches.default;
  const cached = await cache.match(url);
  if (cached) return { url, json: await cached.json(), cached: true };

  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (response.status === 404) throw new Error(`Right To Know has no ${kind} at ${url}.`);
  if (!response.ok) throw new Error(`Right To Know answered ${response.status} for ${url}.`);

  const body = await response.text();
  ctx.waitUntil(
    cache.put(url, new Response(body, {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${CACHE_SECONDS}` },
    })),
  );
  return { url, json: JSON.parse(body), cached: false };
}
