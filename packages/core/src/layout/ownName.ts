/** The words of a name: `Doe, J.` is `Doe` and `J.`. */
const words = (name: string) =>
  name
    .replace(/\bPh\.\s?D\./g, "PhD")
    .split(/[\s,]+|(?<=\.)/)
    .filter(Boolean);

/** Suffixes, titles and degrees: they are not parts that identify anyone. */
const NOT_A_NAME = new Set("jr sr ii iii iv dr prof phd dphil md msc bsc meng beng mba".split(" "));

const identifies = (part: string) => {
  const bare = part.replace(/\./g, "");
  return bare.length > 1 && !NOT_A_NAME.has(bare.toLowerCase());
};

/**
 * Which author of a publication is the CV's owner, if the names tell.
 *
 * Aliases are tried in order: `basics.authorNames`, the full name (both as
 * whole author names), then each word of the name, last (usually the surname)
 * first, as a word of an author's name. Initials, suffixes and degrees are not
 * tried on their own.
 * The first alias that matches any author decides: with exactly one match it
 * is that author, with more it is nobody.
 */
export function ownAuthor(authors: string[], name: string, aliases: string[] = []): number {
  const tests = [
    ...[...aliases, name].map((alias) => (author: string) => author === alias),
    ...words(name)
      .reverse()
      .filter(identifies)
      .map((part) => (author: string) => words(author).includes(part)),
  ];
  for (const test of tests) {
    const hits = authors.flatMap((author, i) => (test(author) ? [i] : []));
    if (hits.length) return hits.length === 1 ? (hits[0] as number) : -1;
  }
  return -1;
}
