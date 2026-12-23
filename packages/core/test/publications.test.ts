import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { loadBundledFonts } from "../../fonts/src/index.ts";
import {
  buildDocx,
  buildHtml,
  buildMarkdown,
  buildText,
  layout,
  parseContent,
  parseTheme,
} from "../src/index.ts";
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

const cv = (sections: string) => {
  const r = parseContent(`basics: { name: Ann Lee, email: a@example.com }\nsections:\n${sections}`);
  if (!r.value) throw new Error(JSON.stringify(r.diagnostics));
  return r.value;
};
const two = cv(`  - type: publications
    items:
      - { title: One, authors: [Ann Lee, { name: A. Lee, self: true }, Bo Chu], doi: 10.5555/x }
      - { title: Two }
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
      .map((r) => r.text);
    expect(bold).toEqual(["Ann Lee", "A. Lee"]);
  });

  it("numbers each section from 1 in numbered style", () => {
    expect(paragraphs(numbered).flatMap((p) => p.bullet ?? [])).toEqual(["[1]", "[2]", "[1]"]);
    expect(paragraphs().some((p) => p.role === "reference")).toBe(false);
  });

  it("writes the numbers in every linear format", () => {
    const opts = { theme: numbered };
    expect(buildMarkdown(two, opts).text).toContain("1. **Ann Lee**, **A. Lee**, Bo Chu. [One]");
    expect(buildMarkdown(two, opts).text).toContain("\n2. Two.\n");
    expect(buildText(two, opts).text).toContain("[2] Two.");
    const fonts = loadBundledFonts();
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
