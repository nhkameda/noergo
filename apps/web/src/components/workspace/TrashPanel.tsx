'use client';

import { LIMITS } from '@noergo/core/limits';
import type { Op } from '@noergo/core/ops/schema';
import type { TrashItem, TrashList } from '@noergo/core/trash';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { useWorkspace } from './context';
import { IconBoard, IconClose, IconColumns, IconNote } from './icons';
import type { Data } from './model';
import './trash.css';

type Load = { state: 'loading' } | { state: 'failed' } | ({ state: 'ready' } & TrashList);
type Said = { tone: 'info' | 'error'; text: string; boardId?: string };

const DAY = 86_400_000;

const live = (row: { deletedAt: string | null } | undefined) => !!row && row.deletedAt === null;

/**
 * The trash: what the person or an agent removed in the last LIMITS.trashDays days, and a
 * way to bring each back. Restoring is the ordinary restore op through the store (queued,
 * receipted, undone with ⌘Z like any change). Its answer and the live stream bring the
 * thing back on every open tab: the snapshot keeps the ideas of a trashed thought and the
 * thoughts of a trashed board (only their container's deleted_at is set), so the restored
 * container finds its content already in the browser. Nothing here deletes for good: only
 * the worker does.
 *
 * What the browser holds is newer than the list: a row whose thing is live again (restored
 * here, in another tab, or by ⌘Z) leaves, and "restore the thought first" follows the
 * thought as it comes back.
 */
export function TrashPanel({ data, onClose }: { data: Data; onClose: () => void }) {
  const t = useTranslations('trash');
  const format = useFormatter();
  const { store, showBoard } = useWorkspace();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState<Said | null>(null);
  const [now] = useState(() => Date.now());

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch('/api/trash', { credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        setLoad({ state: 'ready', ...((await res.json()) as TrashList) });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLoad({ state: 'failed' });
      });
    return () => ctrl.abort();
  }, [attempt]);

  const titleOf = (i: TrashItem) => i.title.trim() || i.excerpt || (i.picture ? t('untitled.picture') : t(`untitled.${i.kind}`));

  /** What still keeps it from coming back, as the browser sees it now. */
  const blockedBy = (i: TrashItem): TrashItem['blockedBy'] => {
    if (i.kind === 'note' && i.lane && !live(data.lanes.get(i.lane.id))) return 'lane';
    if (i.kind !== 'board' && i.board && !live(data.boards.get(i.board.id))) return 'board';
    return null;
  };

  const isBack = (i: TrashItem) => live(i.kind === 'note' ? data.notes.get(i.id) : i.kind === 'lane' ? data.lanes.get(i.id) : data.boards.get(i.id));

  const restore = async (i: TrashItem) => {
    const title = titleOf(i);
    setBusy((b) => new Set(b).add(i.id));
    setSaid(null);
    const op = { type: `${i.kind}.restore`, id: i.id } as Op;
    const undo = [{ type: `${i.kind}.delete`, id: i.id } as Op];
    const [outcome] = store.dispatch(op, { undo });
    const o = await outcome!;
    setBusy((b) => {
      const next = new Set(b);
      next.delete(i.id);
      return next;
    });
    if (o.status === 'applied') {
      setGone((g) => new Set(g).add(i.id));
      const boardId = i.kind === 'board' ? i.id : i.board?.id;
      const text =
        i.kind === 'note'
          ? t('restored.note', { title, thought: i.lane?.title || t('untitled.lane'), board: i.board?.title || t('untitled.board') })
          : i.kind === 'lane'
            ? t('restored.lane', { title, board: i.board?.title || t('untitled.board') })
            : t('restored.board', { title });
      setSaid({ tone: 'info', text, ...(boardId ? { boardId } : {}) });
    } else if (o.status === 'rejected' && o.error.code === 'not_found') {
      // Purged meanwhile, or restored elsewhere and then trashed for good: it is not coming back.
      setGone((g) => new Set(g).add(i.id));
      setSaid({ tone: 'error', text: t('gone', { title }) });
    } else {
      setSaid({ tone: 'error', text: t('restoreFailed', { title }) });
    }
  };

  const items = load.state === 'ready' ? load.items.filter((i) => !gone.has(i.id) && !isBack(i)) : [];

  const who = (i: TrashItem) => {
    const when = format.relativeTime(new Date(i.deletedAt), now);
    if (!i.by) return t('byNobody', { when });
    if (i.by.self) return t('byYou', { when });
    const agent = i.by.kind === 'agent' || i.by.kind === 'token';
    const name = i.by.label || '?';
    return t.rich('by', {
      name,
      when,
      who: (chunks) => (
        <span className="w-trash__who" data-agent={agent ? '' : undefined}>
          {agent && (
            <span className="w-trash__avatar" aria-hidden="true">
              {name.trim().charAt(0).toUpperCase() || '✦'}
            </span>
          )}
          {chunks}
        </span>
      ),
    });
  };

  return (
    <dialog ref={dialog} className="w-trash" aria-labelledby={heading} onClose={onClose} onClick={(e) => e.target === dialog.current && dialog.current?.close()}>
      <div className="w-trash__box">
        <header className="w-trash__top">
          <div className="w-trash__heading">
            <h2 id={heading} className="w-trash__title">
              {t('title')}
            </h2>
            <p className="w-trash__intro">{t('intro', { days: LIMITS.trashDays })}</p>
          </div>
          <button type="button" className="w-icon-btn" aria-label={t('close')} title={t('close')} onClick={() => dialog.current?.close()}>
            <IconClose />
          </button>
        </header>

        <div className="w-trash__said" role="status" aria-live="polite">
          {said && (
            <p className="w-trash__notice" data-tone={said.tone}>
              <span>{said.text}</span>
              {said.boardId && (
                <button
                  type="button"
                  className="nr-btn nr-btn--sm nr-btn--fantasma"
                  onClick={() => {
                    dialog.current?.close();
                    showBoard(said.boardId!);
                  }}
                >
                  {t('show')}
                </button>
              )}
            </p>
          )}
        </div>

        {load.state === 'loading' && (
          <p className="w-trash__state" aria-busy="true">
            {t('loading')}
          </p>
        )}
        {load.state === 'failed' && (
          <div className="w-trash__state">
            <p>{t('failed')}</p>
            <button
              type="button"
              className="nr-btn nr-btn--sm"
              onClick={() => {
                setLoad({ state: 'loading' });
                setAttempt((n) => n + 1);
              }}
            >
              {t('retry')}
            </button>
          </div>
        )}
        {load.state === 'ready' && items.length === 0 && <p className="w-trash__state">{t('empty', { days: LIMITS.trashDays })}</p>}
        {items.length > 0 && (
          <ul className="w-trash__list" aria-labelledby={heading}>
            {items.map((i) => {
              const title = titleOf(i);
              const blocked = blockedBy(i);
              const left = Math.max(0, Math.ceil((Date.parse(i.purgeAt) - now) / DAY));
              const where =
                i.kind === 'note'
                  ? t('where.note', { thought: i.lane?.title || t('untitled.lane'), board: i.board?.title || t('untitled.board') })
                  : i.kind === 'lane'
                    ? t('where.lane', { board: i.board?.title || t('untitled.board') })
                    : null;
              return (
                <li key={`${i.kind}:${i.id}`} className="w-trash__item" data-kind={i.kind} data-id={i.id}>
                  <span className="w-trash__icon" aria-hidden="true">
                    {i.kind === 'board' ? <IconBoard /> : i.kind === 'lane' ? <IconColumns /> : <IconNote />}
                  </span>
                  <div className="w-trash__body">
                    <p className="w-trash__name">
                      <span className="w-trash__kind">{t(`kind.${i.kind}`)}</span>
                      <span className="w-trash__label" data-untitled={i.title.trim() ? undefined : ''}>
                        {title}
                      </span>
                    </p>
                    {where && <p className="w-trash__where">{where}</p>}
                    <p className="w-trash__meta">
                      <span>{who(i)}</span>
                      <span>{t('daysLeft', { count: left })}</span>
                      {i.contains !== undefined && i.kind !== 'note' && <span>{t(`contains.${i.kind}`, { count: i.contains })}</span>}
                    </p>
                  </div>
                  <div className="w-trash__act">
                    {blocked ? (
                      <p className="w-trash__blocked">{t(`blocked.${blocked}`)}</p>
                    ) : (
                      <button type="button" className="nr-btn nr-btn--sm" aria-label={t('restoreLabel', { title })} disabled={busy.has(i.id)} onClick={() => void restore(i)}>
                        {busy.has(i.id) ? t('restoring') : t('restore')}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {load.state === 'ready' && load.more && <p className="w-trash__more">{t('more', { count: load.items.length })}</p>}
      </div>
    </dialog>
  );
}
