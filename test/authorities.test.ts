// The authorities tool over a local D1 loaded with the same SQL the deploy loads.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { findAuthorities, ftsQuery } from "../src/authorities";

beforeAll(async () => {
  const db = env.AUTHORITIES;
  // D1 batches have a size limit, so load in slices.
  for (let i = 0; i < env.AUTHORITIES_SQL.length; i += 500)
    await db.batch(env.AUTHORITIES_SQL.slice(i, i + 500).map((s) => db.prepare(s)));
});

describe("ftsQuery", () => {
  it("quotes every word and makes the last one a prefix", () => {
    expect(ftsQuery("home affairs")).toBe('"home" "affairs"*');
    expect(ftsQuery("educ")).toBe('"educ"*');
  });

  it("drops FTS5 syntax and short prefixes", () => {
    expect(ftsQuery('NEAR(a b) OR "x" -y')).toBe('"NEAR" "a" "b" "OR" "x" "y"');
    expect(ftsQuery("ab")).toBe('"ab"');
    expect(ftsQuery("  ")).toBeNull();
  });
});

describe("findAuthorities", () => {
  it("ranks an exact short name first", async () => {
    const result = await findAuthorities({ query: "home affairs" });
    expect("authorities" in result && result.authorities[0]?.slug).toBe("home_affairs");
  });

  it("accepts one tag as a plain string", async () => {
    const asString = await findAuthorities({ query: "health", tags: "federal" });
    const asList = await findAuthorities({ query: "health", tags: ["federal"] });
    expect(asString).toEqual(asList);
    expect("matched" in asString && asString.matched).toBeGreaterThan(0);
  });

  it("leaves defunct authorities out unless asked, and says how many", async () => {
    const live = await findAuthorities({ query: "parliamentary secretary" });
    const all = await findAuthorities({ query: "parliamentary secretary", include_defunct: true });
    if (!("authorities" in live) || !("authorities" in all))
      throw new Error("expected search results");
    expect(live.authorities.some((a) => a.defunct)).toBe(false);
    expect(live.defunct_hidden).toBeGreaterThan(0);
    expect(all.matched).toBe(live.matched + (live.defunct_hidden ?? 0));
  });

  it("caps the limit at 500", async () => {
    const result = await findAuthorities({ tags: ["federal"], limit: 100000 });
    expect("authorities" in result && result.authorities.length).toBeLessThanOrEqual(500);
  });

  it("lists the tags in use when given no query or tags", async () => {
    const result = await findAuthorities({});
    expect("tags" in result && result.tags?.federal).toBeGreaterThan(100);
  });
});
