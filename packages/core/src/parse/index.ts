import { isScalar, visit } from "yaml";
import type { Diagnostic as Diag, Diagnostic } from "../diagnostics.ts";
import { isLocalized } from "../model/common.ts";
import { type Content, Content as ContentSchema, SECTION_TYPES } from "../model/content.ts";
import { type Theme, Theme as ThemeSchema } from "../model/theme.ts";
import { usedTags } from "../resolve/variant.ts";
import { type ParseOptions, type ParseResult, parseYamlWith, SourceDoc } from "./yaml.ts";

export type { ParseOptions, ParseResult } from "./yaml.ts";

/** Parse and validate a CV content file (`cv.yaml`). */
export function parseContent(source: string, opts: ParseOptions = {}): ParseResult<Content> {
  const r = parseContentInner(source, opts);
  for (const d of r.diagnostics) d.origin = "content";
  return r;
}

function parseContentInner(source: string, opts: ParseOptions): ParseResult<Content> {
  const { result, src } = parseYamlWith(ContentSchema, source, opts, keepNumbersAsWritten);
  improveDiscriminatorMessages(result.diagnostics);
  if (!result.value) return result;

  const semantic = checkContent(result.value, src);
  result.diagnostics.push(...semantic);
  if (semantic.some((d) => d.severity === "error")) {
    return { diagnostics: result.diagnostics };
  }
  return result;
}

/**
 * Article numbers and pages are text: unquoted `012301` must not become the
 * number 12301.
 */
function keepNumbersAsWritten(
  doc: Parameters<NonNullable<Parameters<typeof parseYamlWith>[3]>>[0],
) {
  visit(doc, {
    Pair(_, { key, value }) {
      if (!isScalar(key) || !["volume", "issue", "pages"].includes(String(key.value))) return;
      if (isScalar(value) && typeof value.value === "number" && value.source) {
        value.value = value.source;
      }
    },
  });
}

/** Parse and validate a theme file (`theme.yaml`). */
export function parseTheme(source: string, opts: ParseOptions = {}): ParseResult<Theme> {
  const r = parseYamlWith(ThemeSchema, source, opts).result;
  for (const d of r.diagnostics) d.origin = "theme";
  return r;
}

/**
 * Give source locations to diagnostics produced after parsing (layout,
 * locale and theme resolution only know document paths). Diagnostics whose
 * `origin` matches get `file` and a `range` from the source text.
 */
export function locateDiagnostics(
  diagnostics: Diag[],
  source: string,
  opts: { origin: "content" | "theme"; file?: string },
): Diag[] {
  let src: SourceDoc | undefined;
  return diagnostics.map((d) => {
    if (d.origin !== opts.origin || d.range) return d;
    src ??= new SourceDoc(source, opts.file);
    const out: Diag = { ...d };
    if (opts.file !== undefined) out.file = opts.file;
    const range = d.path
      ? src.locate(d.path, { key: d.code === "missing-translation" })
      : undefined;
    if (range) out.range = range;
    return out;
  });
}

function improveDiscriminatorMessages(diagnostics: Diagnostic[]): void {
  for (const d of diagnostics) {
    if (d.code === "invalid-discriminator" && d.path?.[0] === "sections") {
      d.code = "unknown-section-type";
      d.message = `${d.message}. Valid section types: ${SECTION_TYPES.join(", ")}`;
    }
  }
}

/** Rules that the schema alone cannot express (the "minimum opinions"). */
function checkContent(content: Content, src: SourceDoc): Diagnostic[] {
  const out: Diagnostic[] = [];
  const b = content.basics;

  if (!b.email && !b.phone && !b.url && !(b.profiles && b.profiles.length > 0)) {
    out.push(
      src.diag(
        {
          code: "missing-contact",
          severity: "error",
          message: "basics needs at least one way to contact you: email, phone, url or profiles",
          path: ["basics"],
        },
        { key: true },
      ),
    );
  }

  const seen = new Map<string, number>();
  content.sections.forEach((s, i) => {
    const id = s.id ?? s.type;
    const prev = seen.get(id);
    if (prev !== undefined) {
      out.push(
        src.diag({
          code: "duplicate-section-id",
          severity: "error",
          message: `Section id '${id}' is already used by sections[${prev}]. Give one of them a distinct 'id'.`,
          path: s.id ? ["sections", i, "id"] : ["sections", i, "type"],
        }),
      );
    } else {
      seen.set(id, i);
    }
  });

  // Named variants: referenced sections must exist; unused tags are typos.
  const ids = new Set(content.sections.map((s) => s.id ?? s.type));
  const tags = usedTags(content);
  for (const [name, v] of Object.entries(content.meta?.variants ?? {})) {
    v.sections?.forEach((id, i) => {
      if (!ids.has(id)) {
        out.push(
          src.diag({
            code: "unknown-section",
            severity: "error",
            message: `Variant '${name}' lists section '${id}', but there is no such section`,
            help: `Section ids: ${[...ids].join(", ") || "none"} (a section's id defaults to its type)`,
            path: ["meta", "variants", name, "sections", i],
          }),
        );
      }
    });
    for (const field of ["tags", "exclude"] as const) {
      v[field]?.forEach((t, i) => {
        if (!tags.has(t)) {
          out.push(
            src.diag({
              code: "unused-tag",
              severity: "warning",
              message: `Variant '${name}' uses tag '${t}', but no section, item or bullet has it`,
              help: tags.size
                ? `Tags in use: ${[...tags].sort().join(", ")}`
                : "Add tags: [...] to the items this variant should keep",
              path: ["meta", "variants", name, field, i],
            }),
          );
        }
      });
    }
  }

  const declared = content.meta?.locales;
  if (declared) {
    const defaultLocale = content.meta?.defaultLocale;
    if (defaultLocale && !declared.includes(defaultLocale)) {
      out.push(
        src.diag({
          code: "unknown-locale",
          severity: "error",
          message: `defaultLocale '${defaultLocale}' is not listed in meta.locales (${declared.join(", ")})`,
          path: ["meta", "defaultLocale"],
        }),
      );
    }
    walkLocalized(content, [], (locale, path) => {
      if (!declared.includes(locale)) {
        out.push(
          src.diag(
            {
              code: "unknown-locale",
              severity: "warning",
              message: `Locale '${locale}' is not listed in meta.locales (${declared.join(", ")})`,
              path,
            },
            { key: true },
          ),
        );
      }
    });
  }

  return out;
}

/** Visit the locale keys of every localized value in parsed content. */
function walkLocalized(
  node: unknown,
  path: (string | number)[],
  visit: (locale: string, path: (string | number)[]) => void,
): void {
  if (isLocalized(node)) {
    for (const k of Object.keys(node.$l10n)) visit(k, [...path, k]);
    return;
  }
  if (Array.isArray(node)) {
    for (const [i, v] of node.entries()) walkLocalized(v, [...path, i], visit);
    return;
  }
  if (node === null || typeof node !== "object") return;
  for (const [k, v] of Object.entries(node)) walkLocalized(v, [...path, k], visit);
}
