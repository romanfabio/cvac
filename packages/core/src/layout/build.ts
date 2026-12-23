import { formatDate, formatRange } from "../i18n/dates.ts";
import { type Labels, labelsFor } from "../i18n/labels.ts";
import type { ImageInfo } from "../images.ts";
import type { ResolvedContent } from "../resolve/locale.ts";
import type { FontSpec, ResolvedTheme } from "../theme/resolve.ts";
import {
  type Block,
  type BlockRole,
  type Group,
  KEPT_SPACE,
  type LayoutDocument,
  type Paragraph,
  type PhotoBox,
  type Run,
  type TextStyle,
} from "./ir.ts";
import { ownAuthor } from "./ownName.ts";
import { type FieldPart, fillTemplate, parseTemplate, type TemplateField } from "./template.ts";

type Section = ResolvedContent["sections"][number];
type Publication = Extract<Section, { type: "publications" }>["items"][number];
type Highlight = string | { text: string; tags?: string[] | undefined };

const SEP = " · ";

type Region = "header" | "main" | "sidebar";

export interface BuildLayoutOptions {
  /** Ignore the theme's columns: one column in CV order (used for DOCX). */
  linear?: boolean;
  /** Photo bytes and their probed format/size. */
  photo?: { data: Uint8Array; info: ImageInfo };
}

/**
 * Build the layout. Blocks go into regions (header, main, sidebar); within
 * each region they keep the CV's order. `blocks` lists them in reading
 * order (header, main, sidebar), which is what ATS parsers should extract.
 */
export function buildLayout(
  content: ResolvedContent,
  theme: ResolvedTheme,
  locale: string,
  opts: BuildLayoutOptions = {},
): LayoutDocument {
  const b = new Builder(theme, labelsFor(locale));
  const basics = content.basics;
  const columns = theme.layout.type === "sidebar" && !opts.linear ? theme.layout : undefined;
  const regionOf = (id: string): Region => (columns?.sidebar.includes(id) ? "sidebar" : "main");

  b.region = "header";
  b.header(content);
  if (basics.summary) {
    b.region = regionOf("summary");
    b.sectionHeading(b.labels.sections.summary);
    for (const p of paragraphs(basics.summary)) b.push(b.body(p));
  }
  for (const s of content.sections) {
    b.region = regionOf(s.id ?? s.type);
    b.section(s, basics);
  }

  const reading = [...b.buckets.header, ...b.buckets.main, ...b.buckets.sidebar];
  const doc: LayoutDocument = {
    meta: {
      title: basics.title ? `${basics.name} – ${basics.title}` : `${basics.name} – ${b.labels.cv}`,
      author: basics.name,
      lang: locale,
      ...(basics.title ? { subject: basics.title } : {}),
      keywords: keywordsOf(content),
    },
    page: theme.page,
    blocks: reading,
  };
  doc.regions = { header: b.buckets.header, main: b.buckets.main, sidebar: b.buckets.sidebar };
  if (columns) {
    doc.regions.columns = {
      side: columns.side,
      sidebarWidth: columns.width,
      gap: columns.gap,
      headerSpan: columns.header,
      ...(theme.colors.sidebarBackground
        ? { sidebarBackground: theme.colors.sidebarBackground }
        : {}),
    };
  }
  if (opts.photo && theme.photo.show) {
    const photo: PhotoBox = {
      data: opts.photo.data,
      format: opts.photo.info.format,
      pixelWidth: opts.photo.info.width,
      pixelHeight: opts.photo.info.height,
      size: theme.photo.size,
      shape: theme.photo.shape,
      // Linear documents have no sidebar to put it in.
      position:
        theme.photo.position === "sidebar" && !columns ? "header-right" : theme.photo.position,
      alt: basics.name,
    };
    doc.photo = photo;
  }
  return doc;
}

class Builder {
  readonly buckets: Record<Region, Block[]> = { header: [], main: [], sidebar: [] };
  region: Region = "main";
  readonly theme: ResolvedTheme;
  readonly labels: Labels;
  constructor(theme: ResolvedTheme, labels: Labels) {
    this.theme = theme;
    this.labels = labels;
  }

  push(block: Block) {
    this.buckets[this.region].push(block);
  }

  /** The sidebar is narrow: dates get their own line instead of an aside. */
  get narrow() {
    return this.region === "sidebar";
  }

  style(font: FontSpec, over: Partial<TextStyle> = {}): TextStyle {
    return {
      family: font.family,
      weight: font.weight,
      italic: font.italic,
      size: font.size,
      color: this.theme.colors.text,
      ...over,
    };
  }

  get bodyStyle() {
    return this.style(this.theme.fonts.body);
  }
  get boldStyle() {
    return this.style(this.theme.fonts.body, { weight: 700 });
  }
  get mutedStyle() {
    return this.style(this.theme.fonts.body, { color: this.theme.colors.muted });
  }

  para(role: BlockRole, runs: Run[], over: Partial<Paragraph> = {}): Paragraph {
    return {
      kind: "paragraph",
      role,
      runs,
      indent: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      lineHeight: this.theme.spacing.line,
      ...over,
    };
  }

  body(text: string, over: Partial<Paragraph> = {}): Paragraph {
    return this.para("body", [{ text, style: this.bodyStyle }], { spaceAfter: 2, ...over });
  }

  header(content: ResolvedContent) {
    const { basics } = content;
    const t = this.theme;
    const align = t.header.align === "center" ? ({ align: "center" } as const) : {};
    const nameColor = t.header.nameColor === "accent" ? t.colors.accent : t.colors.text;
    this.push(
      this.para(
        "name",
        [{ text: basics.name, style: this.style(t.fonts.name, { color: nameColor }) }],
        {
          headingLevel: 1,
          lineHeight: 1.1,
          spaceAfter: 2,
          ...align,
        },
      ),
    );
    if (basics.title) {
      this.push(
        this.para(
          "headline",
          [
            {
              text: basics.title,
              style: this.style(t.fonts.body, {
                size: t.fonts.body.size + 2,
                color: t.colors.muted,
              }),
            },
          ],
          { spaceAfter: 4, ...align },
        ),
      );
    }

    // Contact details stay in the body as plain text (never in a PDF/Word
    // header), so ATS parsers can find email and phone.
    const contact: Run[] = [];
    const add = (text: string, link?: string) => {
      if (contact.length) contact.push({ text: SEP, style: this.mutedStyle, separator: true });
      contact.push(
        link ? { text, style: this.mutedStyle, link } : { text, style: this.mutedStyle },
      );
    };
    if (basics.email) add(basics.email, `mailto:${basics.email}`);
    if (basics.phone) add(basics.phone, `tel:${basics.phone.replace(/[^\d+]/g, "")}`);
    const loc = locationText(basics.location);
    if (loc) add(loc);
    if (basics.url) add(stripProtocol(basics.url), basics.url);
    for (const p of basics.profiles ?? []) add(stripProtocol(p.url), p.url);
    if (contact.length) this.push(this.para("contact", contact, { spaceAfter: 0, ...align }));
  }

  sectionHeading(label: string) {
    const t = this.theme;
    // Uppercase the text itself (not a font effect), so every format and
    // every text extractor sees the same characters. toUpperCase is
    // locale-independent, hence deterministic.
    const text = t.headings.case === "upper" ? label.toUpperCase() : label;
    const decoration: Partial<Paragraph> =
      t.headings.rule === "underline"
        ? { ruleBelow: { color: t.colors.accent, thickness: 0.6, gap: 2 } }
        : t.headings.rule === "bar"
          ? { bar: { color: t.colors.accent, width: 3, gap: 6 }, indent: 9 }
          : {};
    this.push(
      this.para(
        "heading",
        [{ text, style: this.style(t.fonts.heading, { color: t.colors.accent }) }],
        {
          headingLevel: 2,
          spaceBefore: t.spacing.section,
          spaceAfter: 5,
          lineHeight: 1.15,
          keepWithNext: true,
          ...decoration,
        },
      ),
    );
  }

  /** One CV entry: title line (+ right-aligned dates), subtitle, text, bullets. */
  entry(e: {
    title: string;
    titleLink?: string | undefined;
    dates?: string | undefined;
    subtitle?: string | undefined;
    /** Already styled lines below the title. */
    lines?: Run[][] | undefined;
    text?: string | undefined;
    highlights?: Highlight[] | undefined;
    footer?: string | undefined;
    first: boolean;
  }) {
    const blocks: Paragraph[] = [];
    const titleRun: Run = { text: e.title, style: this.boldStyle };
    if (e.titleLink) titleRun.link = e.titleLink;
    blocks.push(
      this.para("item-title", [titleRun], {
        headingLevel: 3,
        spaceBefore: e.first ? 0 : this.theme.spacing.item,
        keepWithNext: true,
        ...(e.dates && !this.narrow ? { aside: [{ text: e.dates, style: this.mutedStyle }] } : {}),
      }),
    );
    if (e.dates && this.narrow) {
      blocks.push(this.para("item-subtitle", [{ text: e.dates, style: this.mutedStyle }]));
    }
    if (e.subtitle) {
      blocks.push(
        this.para(
          "item-subtitle",
          [
            {
              text: e.subtitle,
              style: this.style(this.theme.fonts.body, {
                italic: true,
                color: this.theme.colors.muted,
              }),
            },
          ],
          {
            spaceAfter: 1,
          },
        ),
      );
    }
    for (const runs of e.lines ?? []) {
      blocks.push(this.para("item-subtitle", runs, { spaceAfter: 1 }));
    }
    for (const p of e.text ? paragraphs(e.text) : []) blocks.push(this.body(p));
    for (const item of e.highlights ?? []) {
      const h = typeof item === "string" ? item : item.text;
      blocks.push(
        this.para("bullet", [{ text: h, style: this.bodyStyle }], {
          indent: 11,
          bullet: "•",
          spaceAfter: 1,
        }),
      );
    }
    if (e.footer)
      blocks.push(
        this.para("body", [{ text: e.footer, style: this.mutedStyle }], { spaceAfter: 1 }),
      );
    const group: Group = { kind: "group", keepTogether: true, blocks };
    this.push(group);
  }

  /** Publications, as titled entries or as a numbered reference list. */
  publications(items: Publication[], owner: ResolvedContent["basics"]) {
    const { style, maxAuthors, keepTogether, ...templates } = this.theme.format.publications;
    const parsed = parseTemplate(templates[style]);
    // Themes are validated when parsed; a bad one built in code shows nothing.
    const nodes = "nodes" in parsed ? parsed.nodes : [];
    const fmt = this.theme.format.date;
    const base = style === "numbered" ? this.bodyStyle : this.mutedStyle;
    const digits = String(items.length).length;
    const indent = Math.round(this.theme.fonts.body.size * (0.6 * digits + 1.2) * 100) / 100;

    items.forEach((it, i) => {
      const doiUrl = it.doi
        ? `https://doi.org/${encodeURI(it.doi).replace(/#/g, "%23").replace(/\?/g, "%3F")}`
        : undefined;
      const titleLink = it.url ?? doiUrl;
      const date = it.date ? formatDate(it.date, fmt, this.labels) : undefined;
      const value = (text: string | undefined, link?: string): FieldPart[] =>
        text ? [link ? { text, link } : { text }] : [];
      const listed = it.authors ?? [];
      const names = listed.map((a) => (typeof a === "string" ? a : a.name));
      // An explicit `self: true` settles it: no guessing next to it.
      const marked = listed.map((a) => typeof a !== "string" && a.self === true);
      const guess = marked.includes(true) ? -1 : ownAuthor(names, owner.name, owner.authorNames);
      const authors: FieldPart[] = [];
      // Who is who is decided on the full list, before shortening it.
      const shown = names.slice(0, maxAuthors ?? names.length);
      shown.forEach((fullName, n) => {
        const name = keepSpaces(fullName, keepTogether);
        if (n > 0) authors.push({ text: ", " });
        const bold = it.highlightSelf !== false && (marked[n] || n === guess);
        authors.push(bold ? { text: name, bold: true } : { text: name });
      });
      if (shown.length < names.length) {
        // "Doe et al.", but "Doe, Roe, et al."
        authors.push({ text: `${shown.length > 1 ? "," : ""} ${this.labels.etAl}` });
      }
      const values: Record<TemplateField, FieldPart[]> = {
        authors,
        title: value(it.title, titleLink),
        venue: value(it.venue && keepSpaces(it.venue, keepTogether)),
        volume: value(it.volume),
        issue: value(it.issue),
        pages: value(it.pages),
        date: value(date),
        year: value(it.date?.slice(0, 4)),
        status: value(it.status),
        doi: value(it.doi ? `doi.org/${it.doi}` : undefined, doiUrl),
        url: value(it.url ? stripProtocol(it.url) : undefined, it.url),
      };
      // A template can come out empty (only `[{doi}]`, no DOI): the title
      // then stands in, so no publication vanishes and numbers stay 1..n.
      let filled = fillTemplate(nodes, values);
      if (style === "numbered" && !filled.length) {
        filled = [values.title.map((part) => ({ ...part, bold: false, italic: false }))];
      }
      const lines = filled.map((line) =>
        line.map((piece): Run => {
          const run: Run = {
            text: piece.text,
            style: {
              ...base,
              ...(piece.bold ? { weight: 700 } : {}),
              ...(piece.italic ? { italic: true } : {}),
            },
          };
          if (piece.link) run.link = piece.link;
          return run;
        }),
      );

      if (style === "entries") {
        this.entry({ first: i === 0, title: it.title, titleLink, dates: date, lines });
        return;
      }
      lines.forEach((runs, j) => {
        const last = j === lines.length - 1;
        this.push(
          this.para("reference", runs, {
            indent,
            spaceAfter: last ? 3 : 0,
            ...(j === 0 ? { bullet: `[${i + 1}]`, number: i + 1, markerStyle: base } : {}),
          }),
        );
      });
    });
  }

  section(s: Section, owner: ResolvedContent["basics"]) {
    const L = this.labels;
    const fmt = this.theme.format.date;
    const range = (start?: string, end?: string) => formatRange(start, end, fmt, L);
    const heading = s.title ?? (s.type === "custom" ? "" : L.sections[s.type]);
    if (s.items.length === 0) return;
    this.sectionHeading(heading);

    switch (s.type) {
      case "experience":
        s.items.forEach((it, i) => {
          this.entry({
            first: i === 0,
            title: it.role,
            dates: range(it.start, it.end),
            subtitle: join([it.company, it.location]),
            titleLink: it.url,
            text: it.summary,
            highlights: it.highlights,
          });
        });
        return;
      case "education":
        s.items.forEach((it, i) => {
          this.entry({
            first: i === 0,
            title: join([it.degree, it.field], ", ") ?? it.institution,
            dates: range(it.start, it.end),
            subtitle: join([
              it.degree || it.field ? it.institution : undefined,
              it.location,
              it.grade,
            ]),
            titleLink: it.url,
            highlights: it.highlights,
          });
        });
        return;
      case "projects":
        s.items.forEach((it, i) => {
          this.entry({
            first: i === 0,
            title: it.name,
            titleLink: it.url,
            dates: range(it.start, it.end),
            text: it.description,
            highlights: it.highlights,
            footer: it.keywords?.length ? it.keywords.join(", ") : undefined,
          });
        });
        return;
      case "certifications":
        s.items.forEach((it, i) => {
          this.entry({
            first: i === 0,
            title: it.name,
            titleLink: it.url,
            subtitle: it.issuer,
            dates: it.date ? formatDate(it.date, fmt, L) : undefined,
          });
        });
        return;
      case "publications":
        this.publications(s.items, owner);
        return;
      case "custom":
        s.items.forEach((it, i) => {
          this.entry({
            first: i === 0,
            title: it.title ?? it.subtitle ?? "",
            titleLink: it.url,
            subtitle: it.title ? it.subtitle : undefined,
            dates: it.date ? formatDate(it.date, fmt, L) : range(it.start, it.end),
            text: it.description,
            highlights: it.highlights,
          });
        });
        return;
      case "skills":
        for (const it of s.items) {
          const runs: Run[] = [
            { text: it.level ? `${it.name} (${it.level})` : it.name, style: this.boldStyle },
          ];
          if (it.keywords?.length)
            runs.push({ text: `: ${it.keywords.join(", ")}`, style: this.bodyStyle });
          this.push(this.para("body", runs, { spaceAfter: 2 }));
        }
        return;
      case "languages": {
        const runs: Run[] = [];
        s.items.forEach((it, i) => {
          if (i > 0) runs.push({ text: SEP, style: this.mutedStyle, separator: true });
          runs.push({ text: it.language, style: this.boldStyle });
          if (it.fluency) runs.push({ text: ` (${it.fluency})`, style: this.bodyStyle });
        });
        this.push(this.para("body", runs, { spaceAfter: 2 }));
        return;
      }
    }
  }
}

/**
 * Keep a short value on one line. In a longer one, only keep a single-letter
 * initial with what follows it ("J. Chem.", "J. Doe").
 */
function keepSpaces(text: string, limit: number): string {
  return [...text].length <= limit
    ? text.replace(/ /g, KEPT_SPACE)
    : text.replace(/(?<![\p{L}\p{N}])(\p{Lu}\.) /gu, `$1${KEPT_SPACE}`);
}

function join(parts: (string | undefined)[], sep = SEP): string | undefined {
  const p = parts.filter((x): x is string => !!x);
  return p.length ? p.join(sep) : undefined;
}

function locationText(loc: ResolvedContent["basics"]["location"]): string | undefined {
  if (!loc) return undefined;
  if (typeof loc === "string") return loc;
  return join([loc.city, loc.region, loc.country], ", ");
}

function stripProtocol(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

/** Paragraphs separated by blank lines; single newlines fold into spaces. */
export function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
}

/** Skill keywords double as PDF keywords metadata (helps search & ATS). */
function keywordsOf(content: ResolvedContent): string[] {
  const out: string[] = [];
  for (const s of content.sections) {
    if (s.type === "skills") for (const it of s.items) out.push(...(it.keywords ?? []));
  }
  return [...new Set(out)];
}
