'use client';

import { useTranslations } from 'next-intl';
import { Component, memo, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { NOTE_HREF, noteTitle, withWikilinks } from './wikilink';

/**
 * A note body as HTML. Notes are written by agents too, so the body is untrusted:
 *
 * - raw HTML is dropped (skipHtml), never rendered;
 * - links keep react-markdown's protocol filter (no javascript:, data:) and open apart,
 *   without referrer;
 * - images are not loaded: an external image URL would tell its server who read the note
 *   (the CSP blocks them too). They show as a link;
 * - a body that still fails to render shows a line in its place: an error nobody catches
 *   unmounts the whole page, for the owner and for everyone on a shared link.
 *
 * [[Title]] and [[Title|alias]] become buttons that open the note, as in the editor's links.
 */
export const Markdown = memo(function Markdown({ text, onWikilink }: { text: string; onWikilink: (target: string) => void }) {
  const t = useTranslations('app');
  return (
    <div className="w-md">
      <Contained text={text} fallback={<p className="w-muted">{t('note.unreadable')}</p>}>
        <Body text={text} onWikilink={onWikilink} />
      </Contained>
    </div>
  );
});

function Body({ text, onWikilink }: { text: string; onWikilink: (target: string) => void }) {
  const t = useTranslations('app');
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      components={{
        a: ({ href, children }) => {
          if (href?.startsWith(NOTE_HREF)) {
            // Written by hand, a link to a note may not decode (`#nr-note=%E0`): then it is only text.
            const target = noteTitle(href);
            if (target === null) return <span>{children}</span>;
            return (
              <button type="button" className="w-wikilink" onClick={() => onWikilink(target)}>
                {children}
              </button>
            );
          }
          if (!href) return <span>{children}</span>;
          return (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc">
              {children}
            </a>
          );
        },
        img: ({ src, alt }) =>
          typeof src === 'string' && src ? (
            <a href={src} target="_blank" rel="noopener noreferrer nofollow ugc" className="w-md__img">
              {t('note.image', { alt: alt || src })}
            </a>
          ) : null,
      }}
    >
      {withWikilinks(text)}
    </ReactMarkdown>
  );
}

/** Shows `fallback` in place of what fails to render, until the text changes. */
class Contained extends Component<{ text: string; fallback: ReactNode; children: ReactNode }, { failed: boolean; text: string }> {
  override state = { failed: false, text: this.props.text };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: { text: string }, state: { text: string }) {
    return props.text === state.text ? null : { failed: false, text: props.text };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
