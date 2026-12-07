'use client';

import type { NoteDto } from '@noergo/core/dto';
import type { Revision, RevisionActor, RevisionHead, RevisionList } from '@noergo/core/revisions';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { IconChevronLeft, IconClock } from './icons';
import { Markdown } from './Markdown';
import './versions.css';

/**
 * Earlier versions of an idea, in its drawer: the texts the server saved before a change
 * replaced them (packages/core/src/revisions.ts). Only in one's own workspace: a shared link
 * never reads them. Restoring is not a write of its own: the drawer puts the old text in the
 * body editor as a person replacing it would (NoteDrawer.tsx), so it queues, waits offline,
 * conflicts and is undone like any edit.
 */

type Load<T> = { status: 'loading'; value?: T } | { status: 'ready'; value: T } | { status: 'failed'; value?: T };

/** Versions are read from one's own workspace only, never from `store.api` (a link's prefix). */
const url = (noteId: string, version?: number) => `/api/notes/${encodeURIComponent(noteId)}/revisions${version ? `/${version}` : ''}`;

async function read<T>(href: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(href, { credentials: 'same-origin', cache: 'no-store', signal });
  if (!res.ok) throw new Error(`${res.status}`);
  return (await res.json()) as T;
}

/** After the idea changes, how long to wait before asking again: typing changes it at every pause. */
const SETTLE_MS = 2000;

/**
 * The list of an idea's earlier versions, asked for when the drawer opens and again once its
 * version has stopped moving (an agent's write saves one). `enabled` is false on a shared link.
 */
export function useVersionList(noteId: string, version: number | undefined, enabled: boolean) {
  // What was read, and for which idea: another idea's list is no list at all.
  const [state, setState] = useState<{ of: string; load: Load<RevisionList> } | null>(null);
  const [asked, setAsked] = useState(0);
  // Ask at once when the drawer opens and when the list is opened; after a change, once it settles.
  const urgent = useRef(true);
  const shown = useRef(noteId);
  const reload = useCallback(() => {
    urgent.current = true;
    setAsked((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    if (shown.current !== noteId) {
      shown.current = noteId;
      urgent.current = true;
    }
    const ctrl = new AbortController();
    const go = () => {
      setState((s) => ({ of: noteId, load: { status: 'loading', value: s?.of === noteId ? s.load.value : undefined } }));
      read<RevisionList>(url(noteId), ctrl.signal).then(
        (value) => setState({ of: noteId, load: { status: 'ready', value } }),
        () => !ctrl.signal.aborted && setState((s) => ({ of: noteId, load: { status: 'failed', value: s?.of === noteId ? s.load.value : undefined } })),
      );
    };
    const timer = setTimeout(
      () => {
        urgent.current = false;
        go();
      },
      urgent.current ? 0 : SETTLE_MS,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [enabled, noteId, version, asked]);

  const load: Load<RevisionList> = state?.of === noteId ? state.load : { status: 'loading' };
  return { state: load, reload };
}

/** The quiet way in, under the body: only when the idea has an earlier version. */
export function VersionsButton({ list, onOpen }: { list: RevisionList | undefined; onOpen: () => void }) {
  const t = useTranslations('versions');
  if (!list?.revisions.length) return null;
  return (
    <button type="button" className="w-versions__open" onClick={onOpen} data-versions-open>
      <IconClock />
      {t('open')}
      <span className="w-versions__count">{list.more ? `${list.revisions.length}+` : list.revisions.length}</span>
    </button>
  );
}

/** An agent writes through a connection or a personal token (as the store tells them apart). */
const isAgent = (actor: RevisionActor | null) => actor?.kind === 'agent' || actor?.kind === 'token';

function When({ iso }: { iso: string }) {
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const at = new Date(iso);
  return (
    <time dateTime={iso} title={format.dateTime(at, { dateStyle: 'medium', timeStyle: 'short' })}>
      {format.relativeTime(at, now)}
    </time>
  );
}

/** Whose text it was, and who replaced it. */
function Byline({ rev }: { rev: RevisionHead }) {
  const t = useTranslations('versions');
  // An agent's name in uva; a person's never.
  const name = (actor: RevisionActor | null) => ({
    name: actor?.label || t('someone'),
    who: (chunks: ReactNode) => (
      <span className="w-versions__who" data-agent-name={isAgent(actor) ? '' : undefined}>
        {chunks}
      </span>
    ),
  });
  return (
    <span className="w-versions__byline">
      <span>{t.rich('writtenBy', name(rev.author))}</span>
      {rev.replacedBy && <span>{t.rich('replacedBy', name(rev.replacedBy))}</span>}
    </span>
  );
}

const sameTags = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * The drawer's page of versions: the list, then one version read-only, with the way to
 * restore it and the way back. Esc steps back one page before the drawer closes.
 */
export function VersionsPanel({
  note,
  list,
  onBack,
  onRetry,
  onRestore,
  onWikilink,
}: {
  note: NoteDto;
  list: Load<RevisionList>;
  onBack: () => void;
  onRetry: () => void;
  onRestore: (rev: Revision) => void;
  onWikilink: (target: string) => void;
}) {
  const t = useTranslations('versions');
  const [chosen, setChosen] = useState<number | null>(null);
  // The version read, and which one it is: until the one chosen arrives, it is loading.
  const [read1, setRead1] = useState<{ of: number; load: Load<Revision> } | null>(null);
  const [asked, setAsked] = useState(0);
  const head = useRef<HTMLHeadingElement>(null);
  const lastChosen = useRef<number | null>(null);

  useEffect(() => {
    if (chosen === null) return;
    const ctrl = new AbortController();
    read<Revision>(url(note.id, chosen), ctrl.signal).then(
      (value) => setRead1({ of: chosen, load: { status: 'ready', value } }),
      () => !ctrl.signal.aborted && setRead1({ of: chosen, load: { status: 'failed' } }),
    );
    return () => ctrl.abort();
  }, [note.id, chosen, asked]);

  // Each page starts at its heading; back on the list, at the version just read.
  useEffect(() => {
    if (chosen === null && lastChosen.current !== null) {
      const row = document.querySelector<HTMLElement>(`[data-version="${lastChosen.current}"]`);
      if (row) return void row.focus();
    }
    head.current?.focus();
  }, [chosen]);

  const back = () => {
    if (chosen === null) return onBack();
    lastChosen.current = chosen;
    setChosen(null);
  };

  const rev: Load<Revision> = read1 && read1.of === chosen ? read1.load : { status: 'loading' };
  const revisions = list.value?.revisions ?? [];
  const whole = rev.status === 'ready' ? rev.value : null;
  // What the idea holds now needs no restoring; nor can a body not loaded yet be replaced.
  const current = whole !== null && note.body !== undefined && whole.body === note.body && whole.title === note.title && sameTags(whole.tags, note.tags);

  let content: ReactNode;
  if (chosen === null) {
    if (!list.value && list.status === 'loading') content = <p className="w-muted" role="status">{t('loading')}</p>;
    else if (!list.value && list.status === 'failed') content = <Failed onRetry={onRetry} />;
    else if (!revisions.length) content = <p className="w-muted">{t('empty')}</p>;
    else
      content = (
        <>
          <p className="w-muted w-versions__hint">{t('hint')}</p>
          <ul className="w-versions__list">
            {revisions.map((r) => (
              <li key={`${r.version}`}>
                <button type="button" className="w-versions__item" data-version={r.version} onClick={() => setChosen(r.version)}>
                  <span className="w-versions__when">
                    <When iso={r.savedAt} />
                  </span>
                  <Byline rev={r} />
                  <span className="w-versions__title">{r.title || t('untitled')}</span>
                  {r.excerpt ? <span className="w-versions__excerpt">{r.excerpt}</span> : <span className="w-versions__excerpt w-muted">{t('noText')}</span>}
                </button>
              </li>
            ))}
          </ul>
          {list.value?.more && <p className="w-muted">{t('more', { count: revisions.length })}</p>}
          {list.status === 'failed' && <Failed onRetry={onRetry} />}
        </>
      );
  } else if (rev.status === 'failed') {
    content = (
      <Failed
        onRetry={() => {
          setRead1(null);
          setAsked((n) => n + 1);
        }}
      />
    );
  } else if (!whole) {
    content = <p className="w-muted" role="status">{t('loadingOne')}</p>;
  } else {
    content = (
      <article className="w-versions__read">
        <p className="w-versions__meta">
          <When iso={whole.savedAt} />
          <Byline rev={whole} />
        </p>
        <h4 className="w-versions__read-title">{whole.title || t('untitled')}</h4>
        {whole.tags.length > 0 && (
          <p className="w-versions__tags">
            {whole.tags.map((tag) => (
              <span key={tag} className="nr-tag nr-tag--sem-ponto">
                #{tag}
              </span>
            ))}
          </p>
        )}
        <div className="w-versions__body">{whole.body ? <Markdown text={whole.body} onWikilink={onWikilink} /> : <p className="w-muted">{t('noText')}</p>}</div>
        <div className="w-versions__actions">
          <button type="button" className="nr-btn nr-btn--sm nr-btn--primario" disabled={current || note.body === undefined} onClick={() => onRestore(whole)}>
            {t('restore')}
          </button>
          <button type="button" className="nr-btn nr-btn--sm nr-btn--fantasma" onClick={back}>
            {t('backToList')}
          </button>
        </div>
        {current && <p className="w-muted">{t('isCurrent')}</p>}
        {!current && <p className="w-muted">{t('restoreHint')}</p>}
      </article>
    );
  }

  return (
    <section
      className="w-versions"
      aria-labelledby="w-versions-head"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          back();
        }
      }}
    >
      <header className="w-versions__head">
        <button type="button" className="w-icon-btn" aria-label={chosen === null ? t('backToIdea') : t('backToList')} title={chosen === null ? t('backToIdea') : t('backToList')} onClick={back}>
          <IconChevronLeft />
        </button>
        <h3 id="w-versions-head" ref={head} tabIndex={-1} className="w-versions__heading">
          {t('title')}
        </h3>
      </header>
      {content}
    </section>
  );
}

function Failed({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('versions');
  return (
    <p className="w-versions__failed" role="alert">
      {t('failed')}{' '}
      <button type="button" className="nr-btn nr-btn--sm nr-btn--fantasma" onClick={onRetry}>
        {t('retry')}
      </button>
    </p>
  );
}
