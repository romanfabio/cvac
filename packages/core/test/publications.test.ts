import { strFromU8, unzipSync } from "fflate";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { loadBundledFonts } from "../../fonts/src/index.ts";
import {
  buildDocx,
  buildHtml,
  buildMarkdown,
  buildPdf,
  buildText,
  layout,
  lint,
  parseContent,
  parseTheme,
} from "../src/index.ts";
import { KEPT_SPACE } from "../src/layout/ir.ts";
import { ownAuthor } from "../src/layout/ownName.ts";
import { fillTemplate, parseTemplate } from "../src/layout/template.ts";
import { resolveTheme } from "../src/theme/resolve.ts";

const fill = (source: string, values: Parameters<typeof fillTemplate>[1] = {}) => {
  const parsed = parseTemplate(source);
  if ("error" in parsed) throw new Error(parsed.error);
  return fillTemplate(parsed.nodes, values);
};
const text = (source: string, values: Record<string, string> = {}) =>
  fill(source, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, [{ text: v }]])))
    .map((line) => line.map((p) => p.text).join(""))
    .join("\n");

describe("citation templates", () => {
  const venue = "[ {venue}[ {volume}][({issue})][, {pages}].]";

  it("drops the groups with a missing field, each nested group on its own", () => {
    expect(text(venue, { venue: "J", volume: "1", issue: "2", pages: "3" })).toBe("J 1(2), 3.");
    expect(text(venue, { venue: "J", pages: "3" })).toBe("J, 3.");
    expect(text(venue, { volume: "1" })).toBe("");
  });

  it("drops a group of groups when all of them drop", () => {
    expect(text("a[ ([{venue}][{pages}])]")).toBe("a");
    expect(text("a[ ([{venue}][{pages}])]", { pages: "3" })).toBe("a (3)");
  });

  it("leaves no stray spaces or second full stop", () => {
    const t = "[{authors}. ][{venue}.][ {status}.]";
    expect(text(t, { authors: "Doe, J.", status: "In press" })).toBe("Doe, J. In press.");
    expect(text("{title}.", { title: "Why?" })).toBe("Why?");
    const quoted = "[“{title}”]. {year}";
    expect(text(quoted, { title: "Why?", year: "2024" })).toBe("“Why?” 2024");
    expect(text(quoted, { title: "Because", year: "2024" })).toBe("“Because”. 2024");
    expect(text("[“{title}”]")).toBe("");
  });

  it("takes the first alternative that has its fields", () => {
    const t = "V[ {volume}({issue})| {volume}| ({issue})]";
    expect(text(t, { volume: "1", issue: "2" })).toBe("V 1(2)");
    expect(text(t, { volume: "1" })).toBe("V 1");
    expect(text(t, { issue: "2" })).toBe("V (2)");
    expect(text(t)).toBe("V");
    expect(text("a|b [c\\|d]")).toBe("a|b c|d");
  });

  it("reads emphasis, escapes and line breaks", () => {
    const [line] = fill("***a*** **b *c*** \\[\\*\\{\\}\\]");
    expect(line?.map((p) => [p.text, p.bold, p.italic])).toEqual([
      ["a", true, true],
      [" ", false, false],
      ["b ", true, false],
      ["c", true, true],
      [" [*{}]", false, false],
    ]);
    expect(text("a\n[{venue}]\nb")).toBe("a\nb");
  });

  it("never reads a value as template syntax", () => {
    expect(text("{title}", { title: "*[{venue}]*" })).toBe("*[{venue}]*");
  });

  it.each(["{nope}", "{title", "a}", "[a", "a]", "*a", "**a*", "[*a]*"])("rejects %s", (bad) => {
    expect(parseTemplate(bad)).toHaveProperty("error");
    const theme = parseTheme(`format:\n  publications:\n    entries: ${JSON.stringify(bad)}\n`);
    expect(theme.diagnostics).toMatchObject([{ path: ["format", "publications", "entries"] }]);
  });
});

describe("review findings", () => {
  const publications = (items: string) => cv(`  - type: publications\n    items:\n${items}`);
  const doiOnly = (style: "entries" | "numbered") => ({
    format: { publications: { style, numbered: "[{doi}]" } },
  });

  it("keeps an item whose template comes out empty, so numbers have no holes", async () => {
    const c = publications(
      "      - { title: No DOI }\n      - { title: Has one, doi: 10.5555/x }\n",
    );
    const theme = doiOnly("numbered");
    expect(buildText(c, { theme }).text).toContain("[1] No DOI\n\n[2] doi.org/10.5555/x");
    const r = await buildDocx(c, { theme });
    const xml = strFromU8(unzipSync(r.docx as Uint8Array)["word/document.xml"] as Uint8Array);
    expect(xml).not.toContain("{cvac");
  });

  it("keeps unquoted pages and article numbers as written", () => {
    const c = publications("      - { title: T, volume: 007, issue: 3, pages: 012301 }\n");
    expect(c.sections[0]?.items[0]).toMatchObject({ volume: "007", issue: "3", pages: "012301" });
  });

  it("prints an encoded DOI once in plain text, also from a later template line", () => {
    const c = publications("      - { title: T, doi: '10.1002/a<1::b>3#4' }\n");
    for (const style of ["entries", "numbered"] as const) {
      const theme = { format: { publications: { style, numbered: "{title}\n{doi}" } } };
      expect(buildText(c, { theme }).text).not.toContain("(https://");
    }
  });

  it("lints the characters of the template in use only", () => {
    const c = publications("      - { title: T }\n");
    const found = (style: "entries" | "numbered") =>
      lint(c, {
        theme: { format: { publications: { style, numbered: "📄 \u{4e00}{title}" } } },
        fonts,
      })
        .filter((d) => d.code === "lint/emoji" || d.code === "lint/missing-glyphs")
        .map((d) => d.code)
        .sort();
    expect(found("numbered")).toEqual(["lint/emoji", "lint/missing-glyphs"]);
    expect(found("entries")).toEqual([]);
  });
});

describe("own name in an author list", () => {
  const find = (authors: string[], aliases?: string[], name = "Jane Mary Doe") =>
    authors[ownAuthor(authors, name, aliases)];

  it("takes explicit names in order, then the full name, then its parts", () => {
    const all = ["J. Doe", "JMD", "Jane Mary Doe"];
    expect(find(all, ["JMD", "J. Doe"])).toBe("JMD");
    expect(find(all, ["Nobody"])).toBe("Jane Mary Doe");
    expect(find(["Bo Chu", "Doe, J."])).toBe("Doe, J.");
    expect(find(["J.Doe", "Bo Chu"])).toBe("J.Doe");
  });

  it("tries the last part first", () => {
    expect(find(["Jane Roe", "J. Doe"])).toBe("J. Doe");
    expect(find(["Mary Roe", "Jane Chu"])).toBe("Mary Roe");
  });

  it("marks nobody once the first matching alias is ambiguous", () => {
    expect(find(["J. Doe", "K. Doe", "Jane"])).toBeUndefined();
    expect(find(["JD", "JD", "Jane Mary Doe"], ["JD"])).toBeUndefined();
    expect(find(["Jane Mary Doe", "Jane Mary Doe"])).toBeUndefined();
  });

  it("does not take a suffix or degree for a surname", () => {
    for (const name of ["John Smith Jr.", "John Smith III", "John Smith, Ph.D."]) {
      expect(find(["A. Other Jr. III PhD", "J. Smith"], undefined, name)).toBe("J. Smith");
    }
  });

  it("matches whole words only, and no lone initial", () => {
    expect(find(["Doeman", "Bo Chu"])).toBeUndefined();
    expect(find(["F. Chu"], undefined, "Jane F. Doe")).toBeUndefined();
  });
});

const fonts = loadBundledFonts();

const cv = (sections: string) => {
  const r = parseContent(`basics: { name: Ann Lee, email: a@example.com }\nsections:\n${sections}`);
  if (!r.value) throw new Error(JSON.stringify(r.diagnostics));
  return r.value;
};
const two = cv(`  - type: publications
    items:
      - { title: One, authors: [Ann Lee, Bo Chu], doi: 10.5555/x }
      - { title: Two, authors: [Cy Lee, { name: AL, self: true }] }
  - type: publications
    id: talks
    title: Selected publications
    items:
      - { title: Three, venue: V }
`);
const numbered = { extends: "academic" };

describe("publications section", () => {
  const paragraphs = (theme?: Parameters<typeof resolveTheme>[0]) =>
    layout(two, theme ? { theme } : {}).layout?.blocks.flatMap((b) =>
      b.kind === "group" ? b.blocks : [b],
    ) ?? [];

  it("prints your own name in bold, matched or marked", () => {
    const bold = paragraphs()
      .filter((p) => p.role === "item-subtitle")
      .flatMap((p) => p.runs)
      .filter((r) => r.style.weight >= 600)
      .map((r) => r.text.replaceAll(KEPT_SPACE, " "));
    // A marked author settles it: `Cy Lee` is not taken for you by surname.
    expect(bold).toEqual(["Ann Lee", "AL"]);
  });

  it("highlights nobody in a publication that opts out", () => {
    const off = cv(`  - type: publications
    items:
      - { title: T, authors: [Ann Lee, { name: AL, self: true }], highlightSelf: false }
`);
    const runs = layout(off).layout?.blocks.flatMap((b) =>
      b.kind === "group" ? b.blocks.filter((p) => p.role === "item-subtitle") : [],
    );
    expect(
      runs?.flatMap((p) => p.runs).map((r) => [r.text.replaceAll(KEPT_SPACE, " "), r.style.weight]),
    ).toEqual([["Ann Lee, AL.", 400]]);
  });

  it("shortens author lists longer than maxAuthors", () => {
    const long = cv(`  - type: publications
    items:
      - { title: T, authors: [Bo Chu, Ann Lee, Cy Roe] }
`);
    const authors = (maxAuthors: number) =>
      buildText(long, { theme: { format: { publications: { maxAuthors } } } }).text;
    expect(authors(1)).toContain("\nBo Chu et al.\n");
    expect(authors(2)).toContain("\nBo Chu, Ann Lee, et al.\n");
    expect(authors(3)).toContain("\nBo Chu, Ann Lee, Cy Roe.\n");
  });

  it("keeps short venues whole and initials with their word", async () => {
    const c = cv(`  - type: publications
    items:
      - { title: T, authors: [J. Q. Doe], venue: J. Chem. Phys. }
      - { title: U, venue: J. Extremely Long Invented Proceedings }
`);
    const venues = (keepTogether?: number) =>
      (
        layout(c, {
          theme: {
            format: { publications: keepTogether === undefined ? {} : { keepTogether } },
          },
        }).layout?.blocks.flatMap((b) => (b.kind === "group" ? b.blocks : [b])) ?? []
      )
        .flatMap((p) => p.runs)
        .map((r) => r.text.replaceAll(KEPT_SPACE, "~"))
        .filter((s) => s.startsWith("J."));
    expect(venues()).toEqual([
      "J.~Q.~Doe. ",
      "J.~Chem.~Phys.",
      "J.~Extremely Long Invented Proceedings",
    ]);
    expect(venues(0)).toEqual([
      "J.~Q.~Doe. ",
      "J.~Chem. Phys.",
      "J.~Extremely Long Invented Proceedings",
    ]);
    // No format shows the marker.
    expect(buildText(c).text).toContain("J. Chem. Phys.");
    expect(buildMarkdown(c).text).not.toContain(KEPT_SPACE);
    expect(buildHtml(c, { fonts }).text).toContain("J.\u00a0Chem.\u00a0Phys.");
  });

  it("breaks a kept phrase at its spaces, not inside words, in a narrow column", async () => {
    const venue = "Proceedings of the Imaginary Symposium on Entirely Invented Results";
    const c = cv(`  - type: publications
    items:
      - { title: T, venue: ${venue} }
`);
    const r = await buildPdf(c, {
      fonts,
      theme: {
        extends: "sidebar",
        layout: { sidebar: ["publications"] },
        format: { publications: { keepTogether: 200 } },
      },
    });
    const doc = await getDocument({ data: (r.pdf as Uint8Array).slice() }).promise;
    const items = (await (await doc.getPage(1)).getTextContent()).items;
    const lines = items.map((it) => ("str" in it ? it.str.trim() : "")).join(" ");
    expect(lines.replace(/\s+/g, " ")).toContain(venue);
  });

  it("numbers each section from 1 in numbered style", () => {
    expect(paragraphs(numbered).flatMap((p) => p.bullet ?? [])).toEqual(["[1]", "[2]", "[1]"]);
    expect(paragraphs().some((p) => p.role === "reference")).toBe(false);
  });

  it("writes the numbers in every linear format", () => {
    const opts = { theme: numbered };
    expect(buildMarkdown(two, opts).text).toContain("1. **Ann Lee**, Bo Chu. “[One]");
    expect(buildMarkdown(two, opts).text).toContain("\n2. Cy Lee, **AL**. “Two”.\n");
    expect(buildText(two, opts).text).toContain("[2] Cy Lee, AL. “Two”.");
    expect(buildHtml(two, { ...opts, fonts }).text).toContain('list-style-type:"[2] "');
  });

  it("restarts Word's numbering for each section", async () => {
    const r = await buildDocx(two, { theme: numbered });
    const xml = strFromU8(unzipSync(r.docx as Uint8Array)["word/document.xml"] as Uint8Array);
    const ids = [...xml.matchAll(/<w:numId w:val="(\d+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("does not repeat the DOI address in plain text", () => {
    expect(buildText(two).text).not.toContain("(https://doi.org/");
    expect(buildText(two, { theme: numbered }).text).not.toContain("(https://doi.org/");
  });

  it("keeps the other style's template when one is overridden through extends", () => {
    const { theme } = resolveTheme({
      extends: "academic",
      format: { publications: { entries: "{venue}" } },
    });
    expect(theme?.format.publications.style).toBe("numbered");
    expect(theme?.format.publications.entries).toBe("{venue}");
    expect(theme?.format.publications.numbered).toContain("{authors}");
  });

  it("rejects a DOI written as an address", () => {
    const r = parseContent(
      "basics: { name: J, email: j@example.com }\nsections:\n  - type: publications\n    items: [{ title: T, doi: https://doi.org/10.5555/x }]\n",
    );
    expect(r.value).toBeUndefined();
    expect(r.diagnostics[0]?.message).toContain("bare DOI");
  });
});
