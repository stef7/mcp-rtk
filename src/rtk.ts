// Reads Right To Know's public JSON, which the site serves without a challenge.
// Each answer is cached for an hour so repeated tool calls cost the site nothing.

import { homepage, name, version } from "../package.json";
import { ORIGIN } from "./alaveteli";

const USER_AGENT = `${name}/${version} (+${homepage})`;
const CACHE_SECONDS = 3600;

export async function getJson<T = any>(path: string, ctx: ExecutionContext): Promise<T> {
  const url = new URL(path, ORIGIN).href;
  const cache = caches.default;
  const cached = await cache.match(url);
  if (cached) return cached.json() as Promise<T>;

  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });
  if (response.status === 404) throw new Error(`Not found on Right To Know: ${url}`);
  if (!response.ok) throw new Error(`Right To Know answered ${response.status} for ${url}`);

  const body = await response.text();
  ctx.waitUntil(
    cache.put(
      url,
      new Response(body, {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${CACHE_SECONDS}`,
        },
      }),
    ),
  );
  return JSON.parse(body) as T;
}
