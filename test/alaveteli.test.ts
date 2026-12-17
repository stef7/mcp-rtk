import { describe, expect, it } from "vitest";
import {
  cleanSnippet,
  parseAuthorities,
  parseCsv,
  requestRef,
  slugOf,
  toEntry,
} from "../src/alaveteli";

describe("requestRef", () => {
  it("reads a slug, a numeric id and a request URL", () => {
    expect(requestRef("some_request")).toEqual({ slug: "some_request" });
    expect(requestRef(" 1234 ")).toEqual({ id: "1234" });
    expect(requestRef("https://www.righttoknow.org.au/request/some_request#incoming-5")).toEqual({
      slug: "some_request",
    });
    expect(requestRef("/request/1234")).toEqual({ id: "1234" });
  });

  it("explains why an event link can't be used", () => {
    expect(() => requestRef("https://www.righttoknow.org.au/request_event/99")).toThrow(
      /slug instead/,
    );
  });

  it("rejects other site links", () => {
    expect(() => requestRef("https://www.righttoknow.org.au/body/anu")).toThrow(
      /Not a Right to Know request/,
    );
  });
});

describe("slugOf", () => {
  it("takes the slug from a bare slug, a path or a URL", () => {
    expect(slugOf("anu", "body")).toBe("anu");
    expect(slugOf("/body/anu", "body")).toBe("anu");
    expect(slugOf("https://www.righttoknow.org.au/user/example_user?x=1", "user")).toBe(
      "example_user",
    );
  });
});

describe("parseCsv", () => {
  it("handles quoted commas, doubled quotes, line breaks and CRLF", () => {
    const csv = 'a,b,c\r\n1,"two, 2","say ""hi"""\n3,"line\nbreak",\n\n';
    expect(parseCsv(csv)).toEqual([
      ["a", "b", "c"],
      ["1", "two, 2", 'say "hi"'],
      ["3", "line\nbreak", ""],
    ]);
  });
});

describe("parseAuthorities", () => {
  it("finds columns by header and splits tags into flags and values", () => {
    const csv =
      "URL name,Name,Short name,Tags,Notes\n" +
      'example_body,Example Body,EB,federal wikidata:Q1 defunct,"Some notes"\n';
    expect(parseAuthorities(csv)).toEqual([
      expect.objectContaining({
        slug: "example_body",
        name: "Example Body",
        short_name: "EB",
        tags: { federal: true, wikidata: "Q1", defunct: true },
        notes: "Some notes",
      }),
    ]);
  });

  it("refuses a CSV without the Name or URL name column", () => {
    expect(() => parseAuthorities("Title\nx\n")).toThrow(/no Name or URL name/);
  });
});

describe("feed entries", () => {
  it("strips highlight spans and entities from snippets", () => {
    expect(cleanSnippet('a <span class="highlight">grant</span> &amp; <b>more</b>\n text')).toBe(
      "a grant & more text",
    );
  });

  it("links an entry to its message on the request page", () => {
    const entry = toEntry({
      id: 7,
      event_type: "response",
      created_at: "2026-12-01T10:00:00+11:00",
      incoming_message_id: 42,
      info_request: { id: 3, url_title: "example_request", title: "Example request" },
    });
    expect(entry.url).toBe("https://www.righttoknow.org.au/request/example_request#incoming-42");
    expect(entry.request).toMatchObject({ slug: "example_request", id: 3 });
  });
});
