/**
 * Plain-text / Markdown section derivation.
 *
 * The eval fixtures, and the eventual PDF path, hand us a single string rather
 * than a LaTeX tree. Section-aware checks (sample-size consistency, for one)
 * still need to know where the abstract ends and the methods begin, so this
 * recovers headings without touching the text itself: offsets must keep
 * pointing at the original string.
 *
 * Conventional Markdown rules apply: a single `#` heading is the document
 * title, `##` and deeper are sections.
 */

function slug(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'section';
}

/**
 * Return `{ title, sections }` for a Markdown-ish string.
 *
 * `text` on each section is a slice of the input, so a quote verified against
 * the section is verifiable against the document as well.
 */
export function deriveSections(text) {
  const headings = [];
  const re = /^(#{1,6})[ \t]+(.+?)[ \t]*$/gm;

  let match;
  while ((match = re.exec(text)) !== null) {
    headings.push({
      level: match[1].length,
      title: match[2].trim(),
      index: match.index,
    });
  }

  const titleHeading = headings.find(h => h.level === 1);
  const sectionHeadings = headings.filter(h => h.level >= 2);

  const sections = sectionHeadings.map((heading, i) => {
    const end = i + 1 < sectionHeadings.length ? sectionHeadings[i + 1].index : text.length;
    return {
      id: slug(heading.title),
      title: heading.title,
      start: heading.index,
      end,
      text: text.slice(heading.index, end),
    };
  });

  return { title: titleHeading?.title, sections };
}

/** Strip a Markdown heading marker so titles read cleanly. */
export function plainTitle(title) {
  return String(title).replace(/^#{1,6}\s+/, '').trim();
}
