import { z } from "zod";
import { EndDate, LocaleCode, LocalizedText, PartialDate, Tags, Url } from "./common.ts";
import { LintConfig } from "./lint.ts";

// ---------------------------------------------------------------------------
// Basics
// ---------------------------------------------------------------------------

export const Location = z.strictObject({
  city: LocalizedText.optional(),
  region: LocalizedText.optional(),
  country: LocalizedText.optional(),
});

export const Profile = z.strictObject({
  network: z.string().min(1).describe("e.g. LinkedIn, GitHub"),
  username: z.string().optional(),
  url: Url,
});

export const Basics = z
  .strictObject({
    name: z.string().min(1),
    authorNames: z
      .array(z.string().min(1))
      .optional()
      .describe("How you appear in author lists, e.g. 'J. Doe'; tried before your name"),
    title: LocalizedText.optional().describe("Headline, e.g. 'Senior Software Engineer'"),
    email: z.email().optional(),
    phone: z.string().min(1).optional(),
    url: Url.optional(),
    location: z.union([LocalizedText, Location]).optional(),
    photo: z.string().min(1).optional().describe("Path to an image, relative to the CV file"),
    summary: LocalizedText.optional(),
    profiles: z.array(Profile).optional(),
  })
  .describe("Who you are and how to reach you. `name` and at least one contact are required.");

// ---------------------------------------------------------------------------
// Section items
// ---------------------------------------------------------------------------

const itemBase = {
  tags: Tags.optional(),
};

const dated = {
  start: PartialDate.optional(),
  end: EndDate.optional(),
};

/**
 * A bullet point: plain (localized) text, or `{ text, tags }` so a bullet
 * appears only in matching variants.
 */
export const Highlight = z.union([
  LocalizedText,
  z.strictObject({ text: LocalizedText, tags: Tags.optional() }),
]);
export type Highlight = z.output<typeof Highlight>;
const Highlights = z.array(Highlight);

export const ExperienceItem = z.strictObject({
  ...itemBase,
  ...dated,
  company: LocalizedText,
  role: LocalizedText,
  location: LocalizedText.optional(),
  url: Url.optional(),
  summary: LocalizedText.optional(),
  highlights: Highlights.optional(),
});

export const EducationItem = z.strictObject({
  ...itemBase,
  ...dated,
  institution: LocalizedText,
  degree: LocalizedText.optional(),
  field: LocalizedText.optional(),
  location: LocalizedText.optional(),
  grade: z.string().optional(),
  url: Url.optional(),
  highlights: Highlights.optional(),
});

export const SkillItem = z.strictObject({
  ...itemBase,
  name: LocalizedText,
  level: LocalizedText.optional(),
  keywords: z.array(LocalizedText).optional(),
});

export const LanguageItem = z.strictObject({
  ...itemBase,
  language: LocalizedText,
  fluency: LocalizedText.optional().describe("e.g. Native, C1, Professional"),
});

export const ProjectItem = z.strictObject({
  ...itemBase,
  ...dated,
  name: LocalizedText,
  description: LocalizedText.optional(),
  url: Url.optional(),
  highlights: Highlights.optional(),
  keywords: z.array(LocalizedText).optional(),
});

export const CertificationItem = z.strictObject({
  ...itemBase,
  name: LocalizedText,
  issuer: LocalizedText.optional(),
  date: PartialDate.optional(),
  url: Url.optional(),
});

const Author = z.union([
  z.string().min(1),
  z.strictObject({
    name: z.string().min(1),
    self: z.boolean().optional().describe("This author is you: print the name in bold"),
  }),
]);

/** Volume, issue and pages: `12` and `"45-67"` are both fine. */
const Locator = z.union([z.string().min(1), z.number().int()]).transform((v) => String(v));

export const PublicationItem = z.strictObject({
  ...itemBase,
  title: LocalizedText,
  authors: z.array(Author).optional().describe("In order; your own name (basics.name) is bold"),
  venue: LocalizedText.optional().describe("Journal, conference or publisher"),
  volume: Locator.optional(),
  issue: Locator.optional(),
  pages: Locator.optional().describe("e.g. 45-67, or an article number"),
  date: PartialDate.optional(),
  status: LocalizedText.optional().describe("e.g. Preprint, Submitted, In press"),
  doi: z
    .string()
    .regex(
      /^10\.\d{4,9}\/\S+$/,
      "Expected a bare DOI like 10.1000/xyz123, without https://doi.org/",
    )
    .optional(),
  url: Url.optional(),
  highlightSelf: z
    .boolean()
    .optional()
    .describe("false: print no author of this publication in bold"),
});

export const CustomItem = z.strictObject({
  ...itemBase,
  ...dated,
  title: LocalizedText.optional(),
  subtitle: LocalizedText.optional(),
  date: PartialDate.optional(),
  description: LocalizedText.optional(),
  url: Url.optional(),
  highlights: Highlights.optional(),
});

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

const sectionBase = {
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/, "Section ids are lowercase, e.g. 'side-projects'")
    .optional()
    .describe("Stable id used by themes to place the section. Defaults to the type."),
  title: LocalizedText.optional().describe("Overrides the default localized heading"),
  tags: Tags.optional(),
};

function section<T extends string, I extends z.ZodType>(type: T, item: I) {
  return z.strictObject({ type: z.literal(type), ...sectionBase, items: z.array(item) });
}

export const ExperienceSection = section("experience", ExperienceItem);
export const EducationSection = section("education", EducationItem);
export const SkillsSection = section("skills", SkillItem);
export const LanguagesSection = section("languages", LanguageItem);
export const ProjectsSection = section("projects", ProjectItem);
export const CertificationsSection = section("certifications", CertificationItem);
export const PublicationsSection = section("publications", PublicationItem);
export const CustomSection = z.strictObject({
  type: z.literal("custom"),
  ...sectionBase,
  title: LocalizedText.describe("Heading of the custom section (required)"),
  items: z.array(CustomItem),
});

export const Section = z.discriminatedUnion("type", [
  ExperienceSection,
  EducationSection,
  SkillsSection,
  LanguagesSection,
  ProjectsSection,
  CertificationsSection,
  PublicationsSection,
  CustomSection,
]);
export type Section = z.output<typeof Section>;
export type SectionType = Section["type"];
export const SECTION_TYPES = [
  "experience",
  "education",
  "skills",
  "languages",
  "projects",
  "certifications",
  "publications",
  "custom",
] as const satisfies readonly SectionType[];

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

/** Variant names end up in file names (`cv.backend.pdf`). */
export const VariantName = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]*$/,
    "Variant names are lowercase letters, digits and dashes, e.g. 'backend'",
  );

export const Variant = z.strictObject({
  description: z.string().optional(),
  tags: Tags.optional().describe(
    "Keep tagged items that have any of these tags. Untagged items are always kept. Omit to keep all.",
  ),
  exclude: Tags.optional().describe("Drop items that have any of these tags"),
  sections: z
    .array(z.string().min(1))
    .optional()
    .describe("Section ids to include, in this order (default: all, in file order)"),
  title: LocalizedText.optional().describe("Replaces basics.title in this variant"),
  summary: LocalizedText.optional().describe("Replaces basics.summary in this variant"),
});
export type Variant = z.output<typeof Variant>;

export const ContentMeta = z.strictObject({
  defaultLocale: LocaleCode.optional().describe("Locale used when --lang is not given"),
  locales: z.array(LocaleCode).optional().describe("Locales this CV is written in"),
  lint: LintConfig.optional(),
  variants: z
    .record(VariantName, Variant)
    .optional()
    .describe("Named variants built with `cvac build --variant <name>`"),
});

export const Content = z.strictObject({
  $schema: z.string().optional(),
  version: z.literal(1).optional().describe("cvac content format version"),
  meta: ContentMeta.optional(),
  basics: Basics,
  sections: z.array(Section).default([]),
});
export type Content = z.output<typeof Content>;
export type ContentInput = z.input<typeof Content>;
