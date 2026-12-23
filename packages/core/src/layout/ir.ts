import type { ImageFormat } from "../images.ts";

/**
 * Layout IR: a *flow-level* description of the document, shared by all
 * renderers. It says what text appears, in which (semantic, reading) order and
 * with which styles, but not where it lands on a page. The PDF renderer
 * breaks lines and paginates; the DOCX renderer maps blocks to native Word
 * paragraphs and lets Word paginate. Keep it plain data (serializable).
 */

export interface TextStyle {
  family: string;
  /** 100-900 */
  weight: number;
  italic: boolean;
  /** Points. */
  size: number;
  /** `#rrggbb` */
  color: string;
}

/**
 * In run text: a space where the line may not break (inside a venue or an
 * author's name). A private-use character, so that it cannot be confused with
 * a no-break space the CV's author typed. Every renderer replaces it: the PDF
 * and the text formats with a space, DOCX and HTML with a no-break space.
 */
export const KEPT_SPACE = "\uE000";

export interface Run {
  text: string;
  style: TextStyle;
  link?: string;
  /**
   * A decorative separator between items (" · "). Renderers keep it off the
   * start and end of lines: the PDF drops it at a line break, the DOCX binds
   * it to the item before.
   */
  separator?: boolean;
}

/** What a block *is*: renderers map roles to PDF structure tags / Word styles. */
export type BlockRole =
  | "name"
  | "headline"
  | "contact"
  | "heading"
  | "item-title"
  | "item-subtitle"
  | "body"
  | "bullet"
  | "reference";

export interface Paragraph {
  kind: "paragraph";
  role: BlockRole;
  /** 1 = document title (name), 2 = section heading, 3 = item title. */
  headingLevel?: 1 | 2 | 3;
  runs: Run[];
  /** Right-aligned text on the first line (e.g. dates), read after `runs`. */
  aside?: Run[];
  /** Left indent in points (bullets hang inside the indent). */
  indent: number;
  /** Marker hanging left of the first line: a bullet, or `[3]`. */
  bullet?: string;
  /** Style of the marker (default: the first run's). */
  markerStyle?: TextStyle;
  /** Position in a numbered list (role `reference`, first line of an item). */
  number?: number;
  /** Points. */
  spaceBefore: number;
  spaceAfter: number;
  /** Line height as a multiple of the largest font size on the line. */
  lineHeight: number;
  keepWithNext?: boolean;
  /** Horizontal alignment of the lines (default left). */
  align?: "center";
  /** Draw a rule under the paragraph (section headings). */
  ruleBelow?: { color: string; thickness: number; gap: number };
  /**
   * Draw a vertical bar left of the text, as tall as each line. The text
   * starts `width + gap` points in (included in `indent`).
   */
  bar?: { color: string; width: number; gap: number };
}

/** Blocks that should stay on one page if they fit (one CV entry). */
export interface Group {
  kind: "group";
  keepTogether: boolean;
  blocks: Paragraph[];
}

export type Block = Paragraph | Group;

/** A placed photo (PDF and DOCX embed the original bytes). */
export interface PhotoBox {
  data: Uint8Array;
  format: ImageFormat;
  /** Pixel size of the image (for the crop). */
  pixelWidth: number;
  pixelHeight: number;
  /** Rendered width and height in points (always square, cropped to fill). */
  size: number;
  shape: "square" | "rounded" | "circle";
  position: "header-right" | "header-left" | "sidebar";
  /** Alternative text (the person's name). */
  alt: string;
}

/** Where blocks go on the page. */
export interface Regions {
  header: Block[];
  main: Block[];
  sidebar: Block[];
  /** Column geometry of a sidebar layout; absent for one column. */
  columns?: {
    side: "left" | "right";
    /** Sidebar width and column gap, in points. */
    sidebarWidth: number;
    gap: number;
    /** Header across the page, or only above the main column. */
    headerSpan: "full" | "main";
    sidebarBackground?: string;
  };
}

export interface LayoutDocument {
  meta: {
    title: string;
    author: string;
    /** BCP 47, e.g. `en`. */
    lang: string;
    subject?: string;
    keywords?: string[];
  };
  page: {
    width: number;
    height: number;
    margins: { top: number; right: number; bottom: number; left: number };
  };
  /**
   * Every block in semantic reading order: header, main, then sidebar. This is
   * the order ATS parsers should see; linear renderers (DOCX) use it as is.
   */
  blocks: Block[];
  /** Blocks by page region (the PDF places them; DOCX reads `blocks`). */
  regions?: Regions;
  photo?: PhotoBox;
}
