// The authorities tool over a local D1 loaded with the same SQL the deploy loads, and then that
// SQL loading a changed CSV over it. Both share one file because test files share local storage.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { findAuthorities, ftsQuery } from "../src/authorities";

const db = env.AUTHORITIES;

// D1 batches have a size limit, so load in slices.
async function load(statements: string[]) {
  for (let i = 0; i < statements.length; i += 500)
    await db.batch(statements.slice(i, i + 500).map((s) => db.prepare(s)));
}

beforeAll(() => load(env.AUTHORITIES_SQL));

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
    expect("tags" in result && result.tags?.["federal"]).toBeGreaterThan(100);
  });
});

const row = (slug: string) =>
  db
    .prepare("SELECT * FROM authorities WHERE url_name = ?")
    .bind(slug)
    .first<Record<string, unknown>>();
const tags = async (slug: string) =>
  (
    await db
      .prepare(
        "SELECT tag FROM authority_tags t JOIN authorities a ON a.internal_id = t.authority_id WHERE a.url_name = ? ORDER BY tag",
      )
      .bind(slug)
      .all<{ tag: string }>()
  ).results.map((t) => t.tag);
const count = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())?.n;

// Last, since it changes the data the tests above search. vitest.config.ts lists what changed.
describe("loading a later CSV", () => {
  let before: { ahl: Record<string, unknown> | null; total: number | undefined };

  beforeAll(async () => {
    // A column the CSV doesn't have, added straight to D1.
    await db.batch([
      db.prepare("ALTER TABLE authorities ADD COLUMN local_note TEXT"),
      db.prepare(
        "UPDATE authorities SET local_note = 'kept' WHERE url_name IN ('ahl', 'aba_advisory_committee')",
      ),
    ]);
    before = { ahl: await row("ahl"), total: await count("SELECT count(*) AS n FROM authorities") };
    await load(env.AUTHORITIES_SQL_LATER);
  });

  it("updates a changed value in place", async () => {
    const ahl = await row("ahl");
    expect(ahl?.["name"]).toBe("Aboriginal Hostels Ltd");
    expect(ahl?.["internal_id"]).toBe(before.ahl?.["internal_id"]);
  });

  it("adds a column for a new header, and fills it", async () => {
    expect((await row("ahl"))?.["extra_note"]).toBe("new");
    expect((await row("example_test_authority"))?.["extra_note"]).toBe("made up");
    expect((await row("aba_advisory_committee"))?.["extra_note"]).toBeNull();
  });

  it("leaves columns the CSV doesn't have alone", async () => {
    expect((await row("ahl"))?.["local_note"]).toBe("kept");
    expect((await row("aba_advisory_committee"))?.["local_note"]).toBe("kept");
    expect((await row("ahl"))?.["version"]).toBe(before.ahl?.["version"]);
  });

  it("removes rows gone from the CSV and adds new ones", async () => {
    expect(await row("administration_of_norfolk_island")).toBeNull();
    expect(await row("example_test_authority")).toMatchObject({ internal_id: 99999 });
    expect(await count("SELECT count(*) AS n FROM authorities")).toBe(before.total);
  });

  it("removes and adds tags the same way, leaving none behind", async () => {
    expect(await tags("ahl")).not.toContain("wikidata");
    expect(await tags("example_test_authority")).toEqual(["federal", "foi_yes"]);
    expect(
      await count(
        "SELECT count(*) AS n FROM authority_tags WHERE authority_id NOT IN (SELECT internal_id FROM authorities)",
      ),
    ).toBe(0);
  });

  it("keeps the search index in step", async () => {
    const slugs = async (match: string) =>
      (
        await db
          .prepare(
            "SELECT a.url_name FROM authorities_fts f JOIN authorities a ON a.internal_id = f.rowid WHERE authorities_fts MATCH ?",
          )
          .bind(match)
          .all<{ url_name: string }>()
      ).results.map((r) => r.url_name);
    expect(await slugs('name:"example test authority"')).toEqual(["example_test_authority"]);
    expect(await slugs('name:"hostels ltd"')).toEqual(["ahl"]);
    expect(await slugs('name:"hostels limited"')).toEqual([]);
    expect(await slugs("url_name:administration_of_norfolk_island")).toEqual([]);
  });

  it("changes nothing when loaded again", async () => {
    const snapshot = async () => [
      (await db.prepare("SELECT * FROM authorities ORDER BY internal_id").all()).results,
      (await db.prepare("SELECT * FROM authority_tags ORDER BY authority_id, tag").all()).results,
    ];
    const first = await snapshot();
    await load(env.AUTHORITIES_SQL_AGAIN);
    expect(await snapshot()).toEqual(first);
  });
});
