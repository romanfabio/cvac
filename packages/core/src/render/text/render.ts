import {
  type Block,
  KEPT_SPACE,
  type LayoutDocument,
  type Paragraph,
  type Run,
} from "../../layout/ir.ts";

/**
 * Markdown and plain-text renderers. Both read the linear layout (one column
 * in CV order, like the DOCX), so they carry the same text, labels, dates
 * and heading case as the other formats, in the same reading order. The
 * output is a pure function of the layout: no wrapping, `\n` line endings,
 * one trailing newline.
 */

/** Paragraph text as one line (a CV text never needs a hard break). */
const oneLine = (s: string) => s.replaceAll(KEPT_SPACE, " ").replace(/\s*\n\s*/g, " ");

const blocksOf = (doc: LayoutDocument): (Paragraph | Paragraph[])[] =>
  doc.blocks.map((b: Block) => (b.kind === "group" ? b.blocks : b));

const finish = (chunks: string[]) => `${chunks.filter(Boolean).join("\n\n")}\n`;

// --- Markdown -------------------------------------------------------------

/** Escape characters that would start Markdown (CommonMark + GFM) syntax. */
function mdEscape(s: string): string {
  return oneLine(s)
    .replace(/[\\`*_[\]<>~]/g, "\\$&")
    .replace(/&(?=#?\w+;)/g, "&amp;");
}

/** Escape what would make a line a heading, quote, list or rule. */
function mdLineStart(line: string): string {
  return line.replace(/^([#>+\-=|])/, "\\$1").replace(/^(\d+)([.)])/, "$1\\$2");
}

function mdUrl(url: string): string {
  return /[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, encodeURIComponent)}>` : url;
}

/** Bold and italic markers go around the text, never around its edge spaces. */
function mdRun(r: Run, styled: boolean): string {
  const text = mdEscape(r.text);
  const [, lead = "", core = "", trail = ""] = /^(\s*)(.*?)(\s*)$/s.exec(text) ?? [];
  if (!core) return text;
  let out = core;
  if (styled && !r.separator) {
    if (r.style.italic) out = `*${out}*`;
    if (r.style.weight >= 600) out = `**${out}**`;
  }
  if (r.link) out = `[${out}](${mdUrl(r.link)})`;
  return lead + out + trail;
}

const mdRuns = (runs: Run[], styled = true) => runs.map((r) => mdRun(r, styled)).join("");

/** Render a layout as Markdown (CommonMark, with GFM-safe escaping). */
export function renderMarkdown(doc: LayoutDocument): string {
  const chunks: string[] = [];
  let refs: string[] = [];
  const flushRefs = () => {
    if (refs.length) chunks.push(refs.join("\n"));
    refs = [];
  };
  for (const b of blocksOf(doc)) {
    if (!Array.isArray(b) && b.role === "reference") {
      const line = mdRuns(b.runs);
      // Further lines of a reference stay inside its list item.
      if (b.number === undefined) refs.push(`${refs.pop()}\\\n   ${mdLineStart(line)}`);
      else refs.push(`${b.number}. ${mdLineStart(line)}`);
      continue;
    }
    flushRefs();
    if (!Array.isArray(b)) {
      chunks.push(mdBlock(b));
      continue;
    }
    // One CV entry: title, then its dates and subtitles as one paragraph of
    // lines, then text and a list of highlights.
    let meta: string[] = [];
    let bullets: string[] = [];
    const flush = () => {
      if (meta.length) chunks.push(meta.map(mdLineStart).join("\\\n"));
      if (bullets.length) chunks.push(bullets.join("\n"));
      meta = [];
      bullets = [];
    };
    for (const p of b) {
      if (p.role === "item-title") {
        flush();
        chunks.push(mdHeading(3, p));
        if (p.aside?.length) meta.push(mdRuns(p.aside));
      } else if (p.role === "item-subtitle") {
        if (bullets.length) flush();
        meta.push(mdRuns(p.runs));
      } else if (p.role === "bullet") {
        if (meta.length) {
          chunks.push(meta.map(mdLineStart).join("\\\n"));
          meta = [];
        }
        bullets.push(`- ${mdLineStart(mdRuns(p.runs))}`);
      } else {
        flush();
        chunks.push(mdBlock(p));
      }
    }
    flush();
  }
  flushRefs();
  return finish(chunks);
}

/** An ATX heading; a trailing ` #` would otherwise read as its closing sequence. */
const mdHeading = (level: number, p: Paragraph) =>
  `${"#".repeat(level)} ${mdRuns(p.runs, false).replace(/(\s)#+$/, (m) => m.replace(/#/g, "\\#"))}`;

function mdBlock(p: Paragraph): string {
  switch (p.role) {
    case "name":
      return mdHeading(1, p);
    case "heading":
      return mdHeading(2, p);
    case "item-title":
      return mdHeading(3, p);
    case "bullet":
      return `- ${mdLineStart(mdRuns(p.runs))}`;
    default:
      return mdLineStart(mdRuns([...p.runs, ...(p.aside ?? [])]));
  }
}

// --- Plain text -------------------------------------------------------------

/** An address as a reader sees it: no scheme, no percent-encoding. */
function bare(s: string): string {
  const short = s.replace(/^https?:\/\//i, "").replace(/\/$/, "");
  try {
    return decodeURIComponent(short);
  } catch {
    return short; // a literal `%`
  }
}

/**
 * Run text, plus the address of a link whose text does not already show it.
 * `shown` holds addresses printed elsewhere in the same entry (a title linked
 * to the DOI that is printed below it).
 */
function txtRun(r: Run, shown: Set<string>): string {
  const text = oneLine(r.text);
  const link = r.link;
  if (!link || /^(mailto|tel):/i.test(link)) return text;
  const address = bare(link);
  return address === bare(text.trim()) || shown.has(address) ? text : `${text} (${link})`;
}

/** Links printed as their own address. */
const printedLinks = (paragraphs: Paragraph[]) =>
  new Set(
    paragraphs
      .flatMap((p) => p.runs)
      .flatMap((r) => (r.link && bare(r.link) === bare(r.text.trim()) ? [bare(r.link)] : [])),
  );

function txtRuns(runs: Run[], shown = new Set<string>()): string {
  let out = "";
  let held = ""; // a link's address, waiting for the closing quote
  runs.forEach((r, i) => {
    const text = txtRun(r, shown);
    const [, quotes = "", rest = ""] = /^([”’»]*)(.*)$/s.exec(text) ?? [];
    out += quotes + held + rest;
    held = "";
    if (/^[”’»]/.test(runs[i + 1]?.text ?? "") && text !== oneLine(r.text)) {
      held = text.slice(oneLine(r.text).length);
      out = out.slice(0, -held.length);
    }
  });
  return out;
}

/** Render a layout as plain text: headings underlined, highlights as `- ` lines. */
export function renderText(doc: LayoutDocument): string {
  const chunks: string[] = [];
  let header: string[] = [];
  const blocks = blocksOf(doc);
  let shownInReference = new Set<string>();
  for (const [i, b] of blocks.entries()) {
    if (!Array.isArray(b) && (b.role === "name" || b.role === "headline" || b.role === "contact")) {
      header.push(txtRuns(b.runs));
      continue;
    }
    if (header.length) {
      chunks.push(header.join("\n"));
      header = [];
    }
    if (Array.isArray(b)) {
      // One CV entry, as a block of lines.
      const shown = printedLinks(b);
      chunks.push(
        b
          .flatMap((p) => {
            const line = txtRuns(p.runs, shown);
            if (p.role === "bullet") return [`- ${line}`];
            return p.aside?.length ? [line, txtRuns(p.aside)] : [line];
          })
          .join("\n"),
      );
    } else if (b.role === "heading") {
      const text = txtRuns(b.runs);
      chunks.push(`${text}\n${"-".repeat([...text].length)}`);
    } else if (b.role === "reference") {
      if (b.number !== undefined) {
        // This reference's lines: up to the next number or the next block.
        const lines = [b];
        for (const next of blocks.slice(i + 1)) {
          if (Array.isArray(next) || next.role !== "reference" || next.number !== undefined) break;
          lines.push(next);
        }
        shownInReference = printedLinks(lines);
      }
      const line = txtRuns(b.runs, shownInReference);
      if (b.number === undefined) chunks.push(`${chunks.pop()}\n    ${line}`);
      else chunks.push(`[${b.number}] ${line}`);
    } else {
      chunks.push(b.role === "bullet" ? `- ${txtRuns(b.runs)}` : txtRuns(b.runs));
    }
  }
  if (header.length) chunks.push(header.join("\n"));
  return finish(chunks);
}
