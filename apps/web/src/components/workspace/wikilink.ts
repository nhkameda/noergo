/**
 * [[Title]] and [[Title|alias]] in a note body, as Markdown links to `#nr-note=<title>` that
 * open the note. The body is untrusted (agents write it, and people on edit links), and this
 * runs while the body renders: nothing here may throw on what a body holds.
 */
const WIKILINK = /\[\[([^[\]\n|]{1,300})(?:\|([^[\]\n]{0,300}))?\]\]/g;
const CODE = /(```[\s\S]*?```|`[^`\n]*`)/;
export const NOTE_HREF = '#nr-note=';

/**
 * The body with each [[wikilink]] outside code as a link to its note. A title that cannot be
 * encoded (a lone surrogate) stays as it was written.
 */
export function withWikilinks(body: string): string {
  return body
    .split(CODE)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(WIKILINK, (whole, target: string, alias?: string) => {
            const title = target.trim();
            let href: string;
            try {
              href = NOTE_HREF + encodeURIComponent(title);
            } catch {
              return whole;
            }
            return `[${(alias?.trim() || title).replace(/[\\*_`]/g, '\\$&')}](<${href}>)`;
          }),
    )
    .join('');
}

/**
 * The title a link to a note names, or null when it names none. A body may also hold such a
 * link written by hand, `[x](#nr-note=%E0)`: one that does not decode is null, never a throw.
 */
export function noteTitle(href: string): string | null {
  if (!href.startsWith(NOTE_HREF)) return null;
  try {
    return decodeURIComponent(href.slice(NOTE_HREF.length));
  } catch {
    return null;
  }
}
