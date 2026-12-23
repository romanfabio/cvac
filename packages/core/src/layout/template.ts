/**
 * Citation templates (`format.publications.entries` / `.numbered`).
 *
 * - `{field}` is replaced by the publication's value.
 * - `[...]` is left out when a field directly inside it is empty, or when it
 *   only holds other groups and all of them are left out.
 * - `[a|b]` is the first of `a` and `b` that is not left out.
 * - `*italic*` and `**bold**` set emphasis.
 * - A backslash makes the next character literal.
 *
 * Field values are inserted as they are, never read as template syntax.
 */

export const TEMPLATE_FIELDS = [
  "authors",
  "title",
  "venue",
  "volume",
  "issue",
  "pages",
  "date",
  "year",
  "status",
  "doi",
  "url",
] as const;
export type TemplateField = (typeof TEMPLATE_FIELDS)[number];

export type TemplateNode =
  | { kind: "text"; text: string }
  | { kind: "field"; name: TemplateField }
  | { kind: "group"; alternatives: TemplateNode[][] }
  | { kind: "bold" | "italic"; children: TemplateNode[] };

export type ParsedTemplate = { nodes: TemplateNode[] } | { error: string };

/** One piece of a field's value, e.g. one author's name. */
export interface FieldPart {
  text: string;
  link?: string;
  bold?: boolean;
}

export interface Piece {
  text: string;
  bold: boolean;
  italic: boolean;
  link?: string;
}

const isField = (name: string): name is TemplateField =>
  (TEMPLATE_FIELDS as readonly string[]).includes(name);

export function parseTemplate(source: string): ParsedTemplate {
  const root: TemplateNode[] = [];
  const stack: {
    closer: "]" | "*" | "**";
    children: TemplateNode[];
    /** Of a group: `|` adds another. */
    alternatives?: TemplateNode[][];
  }[] = [];
  const out = () => stack.at(-1)?.children ?? root;
  const literal = (text: string) => {
    const list = out();
    const last = list.at(-1);
    if (last?.kind === "text") last.text += text;
    else list.push({ kind: "text", text });
  };
  const open = (kind: "bold" | "italic", closer: "*" | "**") => {
    const children: TemplateNode[] = [];
    out().push({ kind, children });
    stack.push({ closer, children });
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i] as string;
    const top = stack.at(-1)?.closer;
    if (ch === "\\" && i + 1 < source.length) {
      literal(source[++i] as string);
    } else if (ch === "{") {
      const end = source.indexOf("}", i + 1);
      if (end < 0) return { error: "'{' has no matching '}' (write \\{ for a literal brace)" };
      const name = source.slice(i + 1, end);
      if (!isField(name)) {
        return {
          error: `Unknown placeholder {${name}}. Placeholders: ${TEMPLATE_FIELDS.map((f) => `{${f}}`).join(" ")}`,
        };
      }
      out().push({ kind: "field", name });
      i = end;
    } else if (ch === "}") {
      return { error: "'}' has no matching '{' (write \\} for a literal brace)" };
    } else if (ch === "[") {
      const children: TemplateNode[] = [];
      const alternatives = [children];
      out().push({ kind: "group", alternatives });
      stack.push({ closer: "]", children, alternatives });
    } else if (ch === "|" && top === "]") {
      const group = stack.at(-1) as (typeof stack)[number];
      group.children = [];
      group.alternatives?.push(group.children);
    } else if (ch === "]") {
      if (top !== "]") {
        return { error: "']' has no matching '[', or emphasis inside the brackets is not closed" };
      }
      stack.pop();
    } else if (ch === "*") {
      // In `***`, the italic opened last closes first.
      const double = source[i + 1] === "*" && !(top === "*" && source[i + 2] === "*");
      const marker = double ? "**" : "*";
      if (top === marker) stack.pop();
      else open(double ? "bold" : "italic", marker);
      if (double) i++;
    } else {
      literal(ch);
    }
  }
  const unclosed = stack.at(-1)?.closer;
  if (unclosed) {
    return {
      error:
        unclosed === "]"
          ? "'[' has no matching ']' (write \\[ for a literal bracket)"
          : `'${unclosed}' is not closed (write \\* for a literal asterisk)`,
    };
  }
  return { nodes: root };
}

/** The template's own text, without placeholders and syntax. */
export function templateLiterals(nodes: TemplateNode[]): string {
  return nodes
    .map((n) => {
      if (n.kind === "text") return n.text;
      if (n.kind === "field") return "";
      if (n.kind === "group") return n.alternatives.map(templateLiterals).join("");
      return templateLiterals(n.children);
    })
    .join("");
}

type Token = Piece & { fromField: boolean };
type Values = Partial<Record<TemplateField, FieldPart[]>>;

/** Tokens of a node list, or undefined when the group holding it drops out. */
function expand(
  nodes: TemplateNode[],
  values: Values,
  style: { bold: boolean; italic: boolean },
  seen: { empty: boolean; fields: number; groups: number; kept: number },
): Token[] {
  const out: Token[] = [];
  for (const node of nodes) {
    if (node.kind === "text") {
      out.push({ text: node.text, ...style, fromField: false });
    } else if (node.kind === "field") {
      seen.fields++;
      const parts = values[node.name];
      if (!parts?.length) seen.empty = true;
      for (const p of parts ?? []) {
        out.push({
          text: p.text.replace(/\s*\n\s*/g, " "),
          bold: style.bold || !!p.bold,
          italic: style.italic,
          ...(p.link ? { link: p.link } : {}),
          fromField: true,
        });
      }
    } else if (node.kind === "group") {
      seen.groups++;
      for (const children of node.alternatives) {
        const inner = { empty: false, fields: 0, groups: 0, kept: 0 };
        const tokens = expand(children, values, style, inner);
        if (inner.empty || (!inner.fields && inner.groups > 0 && !inner.kept)) continue;
        seen.kept++;
        out.push(...tokens);
        break;
      }
    } else {
      out.push(...expand(node.children, values, { ...style, [node.kind]: true }, seen));
    }
  }
  return out;
}

/** Fill a template: one list of styled pieces per non-empty line. */
export function fillTemplate(nodes: TemplateNode[], values: Values): Piece[][] {
  const tokens = expand(
    nodes,
    values,
    { bold: false, italic: false },
    {
      empty: false,
      fields: 0,
      groups: 0,
      kept: 0,
    },
  );

  const lines: Piece[][] = [[]];
  let previous: Token | undefined;
  const add = (t: Token, text: string) => {
    let line = lines.at(-1) as Piece[];
    let rest = text;
    // A literal full stop after a value that already ends a sentence, also
    // when a closing quote comes between: “Why?” takes none.
    if (!t.fromField && previous?.fromField && /[.?!]$/.test(previous.text)) {
      rest = rest.replace(/^(["”’»]*)\./, "$1");
    }
    // Groups that dropped out must not leave double or leading spaces.
    const last = line.at(-1);
    if (!last || last.text.endsWith(" ")) rest = rest.replace(/^ +/, "");
    if (!rest) return;
    // A closing quote leaves the sentence as ended as it was.
    if (!(previous && /^["”’»]+$/.test(rest))) previous = { ...t, text: rest };
    if (
      last &&
      last.bold === t.bold &&
      last.italic === t.italic &&
      (last.link ?? "") === (t.link ?? "")
    ) {
      last.text += rest;
    } else {
      line = lines.at(-1) as Piece[];
      line.push({
        text: rest,
        bold: t.bold,
        italic: t.italic,
        ...(t.link ? { link: t.link } : {}),
      });
    }
  };

  for (const t of tokens) {
    t.text.split("\n").forEach((part, i) => {
      if (i > 0) {
        lines.push([]);
        previous = undefined;
      }
      add(t, part);
    });
  }

  for (const line of lines) {
    const last = line.at(-1);
    if (last) last.text = last.text.trimEnd();
  }
  return lines.map((l) => l.filter((p) => p.text)).filter((l) => l.length);
}
