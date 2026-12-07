'use client';

import type { FirstSteps as Steps } from '@noergo/core';
import { LIMITS } from '@noergo/core/limits';
import { languageNames, locales } from '@noergo/i18n';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from 'react';
import { PREFIX } from '@/i18n/routing';
import { Actions } from './actions';
import { Board } from './Board';
import { BoardLookPanel, useBoardLook, type BoardLookTarget } from './BoardLook';
import { BoardStrip } from './BoardStrip';
import { CommandPalette } from './CommandPalette';
import { takePicture } from './cover-client';
import { Contained } from './Contained';
import { CustomizePanel, type CustomizeTarget } from './Customize';
import { Gallery } from './Gallery';
import { isComposing, isEditable, OWNER, useWorkspace, WorkspaceContext, type Abilities, type ShareTarget, type WorkspaceApi } from './context';
import { DueList } from './DueList';
import { FirstSteps } from './FirstSteps';
import { useFocusHeartbeat } from './focus';
import { IconCards, IconCheck, IconChevronDown, IconClock, IconColumns, IconEye, IconPencil, IconPlus, IconRedo, IconSearch, IconUndo, IconUser } from './icons';
import { LaneMap } from './LaneMap';
import { isIdeario, planIdeario } from './import-ideario';
import { boardsOf, captureLane, locate, type Data } from './model';
import { BoardItem, BoardTab } from './MoveToBoard';
import { NoteDrawer } from './NoteDrawer';
import { focusNote } from './NoteCard';
import { SharePanel, type ShareTargetAt } from './SharePanel';
import { WorkspaceStore, type WorkspaceState } from './store';
import { TrashPanel } from './TrashPanel';
import { Confirm, InlineEdit, Menu } from './ui';
import { firstStepsPrefs, LAYOUT } from './view-prefs';
import './workspace.css';

const MAX_IMPORT_BYTES = 200 * 1024 * 1024;

/** How Next.js marks the redirect a server action answers with (its own isRedirectError is not public). */
const isRedirect = (e: unknown) => typeof (e as { digest?: unknown } | null)?.digest === 'string' && (e as { digest: string }).digest.startsWith('NEXT_REDIRECT');
const boardKey = (userId: string) => `noergo:board:${userId}`;

/** What a click lands on to do something: a note, a control, a field. Anywhere else is blank. */
const BUSY = 'a, button, input, textarea, select, label, summary, [role="button"], [role="menu"], [role="menuitem"], [role="slider"], [contenteditable="true"], [data-note-id], [popover]';

/** `#map=<column id>`: a map survives a reload and Back closes it. */
function mapInUrl(): string | null {
  if (typeof window === 'undefined') return null;
  return /^#map=([0-9a-f-]{36})$/i.exec(window.location.hash)?.[1] ?? null;
}

/** /app#note=<id>: the link agents hand out (search, fetch). */
function noteInUrl(): string | null {
  return /^#note=([0-9a-f-]{36})$/i.exec(window.location.hash)?.[1] ?? null;
}

function readStoredBoard(userId: string): string | null {
  try {
    return localStorage.getItem(boardKey(userId));
  } catch {
    return null;
  }
}

/** A board or thought opened by link (app/[locale]/s/[token]). */
export interface SharedView {
  token: string;
  kind: 'board' | 'lane';
  /** The board on screen: the board's id, or for a thought its own (core shares.ts, laneBoard). */
  boardId: string;
  access: 'view' | 'edit';
  /** Signed in on an edit link: what it opens may be changed. */
  canEdit: boolean;
  signedIn: boolean;
  /** Back here once signed in, to edit. */
  signInHref: string;
  /** The visitor's own workspace, or where to start one (the app, by way of sign-in). */
  appHref: string;
}

/**
 * The signed-in workspace: boards, the capture bar, the open note and search. With
 * `shared`, the same screen shows what a link opens, and only lets change what it allows.
 */
export function Workspace({
  userId,
  signInHref,
  homeHref,
  agentsHref,
  adminHref,
  sourceUrl,
  signOut,
  shared,
  steps = null,
}: {
  userId: string;
  signInHref: string;
  homeHref: string;
  agentsHref: string;
  adminHref?: string;
  sourceUrl: string;
  signOut?: () => Promise<void>;
  shared?: SharedView;
  /** The account's first steps with agents; null where it may not connect one (nothing is drawn). */
  steps?: Steps | null;
}) {
  const t = useTranslations('app');
  const [store] = useState(
    () =>
      new WorkspaceStore(
        userId,
        // A link turned off, or a session gone while editing: the page itself tells what is left.
        () => (shared ? window.location.reload() : window.location.assign(signInHref)),
        shared ? { api: `/api/shared/${shared.token}`, cache: false, readOnly: !shared.canEdit } : undefined,
        { offlineCopy: (title) => t('offlineCopyTitle', { title }) },
      ),
  );
  const [actions] = useState(() => new Actions(store));
  const sharedKind = shared?.kind;
  const sharedEdit = shared?.canEdit;
  const can = useMemo<Abilities>(() => (sharedKind ? { edit: !!sharedEdit, columns: !!sharedEdit && sharedKind === 'board', own: false } : OWNER), [sharedKind, sharedEdit]);
  const [sharing, setSharing] = useState<ShareTargetAt | null>(null);
  const share = useCallback((target: ShareTarget, anchor: DOMRect) => setSharing({ ...target, anchor }), []);
  const state: WorkspaceState = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const { data } = state;

  const [chosenBoard, setChosenBoard] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const [trash, setTrash] = useState(false);
  const [view, setView] = useState<'board' | 'due'>('board');
  const [hideDone, setHideDone] = useState(false);
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [renamingBoard, setRenamingBoard] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  // A shared thought opens on its map.
  const [mapLane, setMapLane] = useState<string | null>(() => mapInUrl() ?? (shared?.kind === 'lane' ? shared.boardId : null));
  const [customizing, setCustomizing] = useState<CustomizeTarget | null>(null);
  const [lookingAt, setLookingAt] = useState<BoardLookTarget | null>(null);
  const tabs = useRef<HTMLElement>(null);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const layout = LAYOUT.use();
  const capture = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<string | null>(null);
  const revealing = useRef<string | null>(null);

  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);

  const boards = useMemo(() => (data ? boardsOf(data.boards) : []), [data]);
  const mapOf = mapLane ? data?.lanes.get(mapLane) : undefined;
  const map = mapOf && mapOf.deletedAt === null && data?.boards.get(mapOf.boardId)?.deletedAt === null && view === 'board' ? mapOf : null;
  const wanted = data ? (map?.boardId ?? chosenBoard ?? readStoredBoard(userId)) : null;
  const boardId = boards.find((b) => b.id === wanted)?.id ?? boards[0]?.id ?? null;
  const board = boardId ? data?.boards.get(boardId) : undefined;
  const boardIndex = boards.findIndex((b) => b.id === boardId);
  const look = useBoardLook(board);
  // The board's colour behind its thoughts, as cards or columns; a map and the due dates
  // (every board at once) keep the plain canvas.
  const backdrop = view === 'board' && !map ? (look?.background ?? null) : null;
  // "Here", for an agent: the thought whose map or note is open, else the board on screen.
  const openLane = map?.id ?? (openId ? (data?.notes.get(openId)?.laneId ?? null) : null);
  useFocusHeartbeat(!!data && !shared, view === 'due' ? 'dates' : map ? 'map' : layout === 'cards' ? 'cards' : 'board', boardId, openLane);

  const showBoard = useCallback(
    (id: string) => {
      setChosenBoard(id);
      setView('board');
      // Another board: the map of a column of this one stays behind.
      setMapLane((cur) => (cur && store.getState().data?.lanes.get(cur)?.boardId !== id ? null : cur));
      try {
        localStorage.setItem(boardKey(userId), id);
      } catch {
        // storage disabled: the choice lasts for this page only
      }
    },
    [userId, store],
  );

  // The open note belongs to the view it was opened in: changing view closes it, as on the map.
  const openMap = useCallback((laneId: string) => {
    setOpenId(null);
    setMapLane(laneId);
    setView('board');
    const hash = `#map=${laneId}`;
    // Next.js keeps its router state in history.state: extend it, never replace it.
    if (window.location.hash !== hash) window.history.pushState({ ...window.history.state, noergoMap: laneId }, '', hash);
  }, []);

  const closeMap = useCallback(() => {
    returnFocus.current = mapLane;
    setOpenId(null);
    if (window.history.state?.noergoMap) {
      window.history.back();
      return;
    }
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    setMapLane(null);
  }, [mapLane]);

  const isShared = !!shared;
  // The signup label (?ref=…) did its work on the server when the page was asked for: it
  // leaves the address bar, and nothing else of the URL does (a map's #map= stays).
  useEffect(() => {
    if (isShared) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('ref')) return;
    url.searchParams.delete('ref');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, [isShared]);

  // "Open a mind map", the first of the first steps, is done once any map has been open here.
  const mapId = map?.id;
  useEffect(() => {
    if (!mapId || isShared) return;
    const opened = firstStepsPrefs(userId).mapOpened;
    if (opened.read() !== 'yes') opened.write('yes');
  }, [mapId, isShared, userId]);

  useEffect(() => {
    const onPop = () => {
      setMapLane(mapInUrl());
      setOpenId(null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Back on the board: focus returns to the column's map button (or its card).
  useEffect(() => {
    const id = returnFocus.current;
    if (map || !id) return;
    returnFocus.current = null;
    document.querySelector<HTMLElement>(`[data-lane-map="${CSS.escape(id)}"], [data-lane-tile="${CSS.escape(id)}"] .w-tile__open`)?.focus();
  }, [map]);

  const revealLane = useCallback((laneId: string) => {
    revealing.current = laneId;
    setOpenId(null);
    setView('board');
    LAYOUT.write('columns');
  }, []);

  // A card was opened: its column comes to the start of the board and lights up.
  useEffect(() => {
    const id = revealing.current;
    if (!id || layout !== 'columns' || view !== 'board') return;
    revealing.current = null;
    const el = document.querySelector<HTMLElement>(`[data-lane-id="${CSS.escape(id)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', inline: 'start' });
    el.focus({ preventScroll: true });
    el.dataset.flash = '';
    const done = () => delete el.dataset.flash;
    el.addEventListener('animationend', done, { once: true });
    setTimeout(done, 2000);
  }, [layout, view]);

  // Only the owner customises a thought: a shared link may show a cover but never add or
  // change one, and a file taken here would be stored in the visitor's own account first.
  const customize = useCallback(
    (laneId: string, anchor: DOMRect, file?: File) => {
      if (!can.own) return;
      setCustomizing({ laneId, anchor });
      if (file) void takePicture(laneId, file, actions, store);
    },
    [actions, store, can.own],
  );

  const openNote = useCallback(
    (id: string) => {
      const where = store.getState().data && locate(store.getState().data!, id);
      if (!where) return;
      showBoard(where.board.id);
      setOpenId(id);
      requestAnimationFrame(() => document.querySelector(`[data-note-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    },
    [store, showBoard],
  );

  // A link from an agent opens its note once, when the workspace first has data.
  useEffect(() => {
    const id = noteInUrl();
    if (!id) return;
    const off = store.subscribe(() => {
      const { data, connection } = store.getState();
      if (!data) return;
      const found = locate(data, id);
      // The cached snapshot comes first and may predate the note: wait for the server's.
      if (!found && connection !== 'live' && connection !== 'offline') return;
      off();
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      if (found) openNote(id);
    });
    return () => void off();
  }, [store, openNote]);

  const announce = useCallback((text: string) => {
    setAnnouncement('');
    requestAnimationFrame(() => setAnnouncement(text));
  }, []);

  const tabOf = (id: string) => document.querySelector<HTMLElement>(`[data-board-tab="${CSS.escape(id)}"]`);
  const lookAt = (id: string) => {
    const anchor = tabOf(id)?.getBoundingClientRect() ?? tabs.current?.getBoundingClientRect();
    if (anchor) setLookingAt({ boardId: id, anchor });
  };
  const closeLook = () => {
    // Back to the tab it was opened from, unless the person clicked somewhere else.
    if (lookingAt && (document.activeElement === document.body || document.activeElement === null)) tabOf(lookingAt.boardId)?.focus();
    setLookingAt(null);
  };
  const moveTab = (id: string, to: number) => {
    const moved = actions.moveBoard(id, to);
    if (moved) announce(t('a11y.movedBoard', { position: moved.index + 1, total: moved.total }));
    requestAnimationFrame(() => tabOf(id)?.focus());
  };

  const dismissNote = useCallback(() => setOpenId(null), []);
  // Another board, or back to it from the dates: what was open stays with the view it was in.
  const selectBoard = (id: string) => {
    if (id !== boardId || view !== 'board') setOpenId(null);
    showBoard(id);
  };
  const api = useMemo<WorkspaceApi>(
    () => ({ store, actions, can, share, openNote, dismissNote, showBoard, openMap, announce, customize, revealLane, foot }),
    [store, actions, can, share, openNote, dismissNote, showBoard, openMap, announce, customize, revealLane, foot],
  );

  /** Cards, columns or dates: from a map too, which the choice closes. */
  const switchView = (next: 'cards' | 'columns' | 'due') => {
    if (map || next !== (view === 'due' ? 'due' : layout)) setOpenId(null);
    if (map) closeMap();
    setView(next === 'due' ? 'due' : 'board');
    if (next !== 'due') LAYOUT.write(next);
  };

  // A click on nothing in particular closes the open note, as a click on the map's canvas
  // closes its panel. The map looks after its own canvas.
  useEffect(() => {
    if (!openId) return;
    const onClick = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el?.closest('.w-main') || el.closest('.w-map') || el.closest(BUSY)) return;
      setOpenId(null);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [openId]);

  const closeNote = useCallback(() => {
    if (map) document.querySelector<HTMLElement>('.w-map__canvas')?.focus();
    else if (openId) focusNote(openId);
    setOpenId(null);
  }, [openId, map]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'k') {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (isEditable(e.target) || e.defaultPrevented) return;
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (mod && key === 'y') {
        e.preventDefault();
        store.redo();
      } else if (!mod && !e.altKey && e.key === '/') {
        e.preventDefault();
        setPalette(true);
      } else if (!mod && !e.altKey && key === 'n') {
        e.preventDefault();
        capture.current?.focus();
      } else if (e.key === 'Escape') {
        // From anywhere but a field, as on the map: the open note closes.
        setOpenId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);

  const openNoteVisible = openId && data && locate(data, openId) ? openId : null;

  return (
    <WorkspaceContext.Provider value={api}>
      <div className={`w-app${openNoteVisible ? ' w-app--drawer' : ''}`} data-backdrop={backdrop ? '' : undefined} style={backdrop ? ({ '--backdrop': backdrop } as CSSProperties) : undefined}>
        <header className="w-top">
          <a className="w-logo" href={homeHref} aria-label="noergo">
            <img src="/favicon.svg" alt="" width={28} height={28} />
          </a>
          <BoardStrip
            label={t('boards')}
            current={view === 'board' ? boardId : null}
            stripRef={tabs}
            more={(hidden) => (
              <Menu
                label={t('allBoards', { hidden })}
                className="w-icon-btn w-tabs__more"
                panelClassName="w-tabs__list"
                icon={
                  <>
                    <IconChevronDown />
                    {hidden > 0 && <span className="w-tabs__count">{hidden}</span>}
                  </>
                }
              >
                {(close) => (
                  <>
                    {boards.map((b) => (
                      <BoardItem
                        key={b.id}
                        board={b}
                        current={b.id === boardId && view === 'board'}
                        onSelect={() => {
                          close();
                          selectBoard(b.id);
                        }}
                      />
                    ))}
                    {data && can.own && (
                      <button type="button" className="w-menu__item w-tabs__item w-tabs__add" onClick={() => { close(); setCreatingBoard(true); }}>
                        <IconPlus />
                        {t('newBoard')}
                      </button>
                    )}
                  </>
                )}
              </Menu>
            )}
            after={
              <>
                {creatingBoard ? (
                  <InlineEdit
                    value=""
                    label={t('boardName')}
                    placeholder={t('boardName')}
                    maxLength={LIMITS.boardTitle}
                    onSave={(title) => {
                      const id = actions.createBoard(title);
                      if (id) showBoard(id);
                      setCreatingBoard(false);
                    }}
                    onCancel={() => setCreatingBoard(false)}
                  />
                ) : (
                  data &&
                  can.own && (
                    <button type="button" className="w-icon-btn w-tabs__new" aria-label={t('newBoard')} title={t('newBoard')} onClick={() => setCreatingBoard(true)}>
                      <IconPlus />
                    </button>
                  )
                )}
                {board && can.own && (
                  <Menu label={t('boardMenu', { title: board.title })}>
                    {(close) => (
                      <>
                        <button
                          type="button"
                          className="w-menu__item"
                          onClick={() => {
                            close();
                            const anchor = tabOf(board.id)?.getBoundingClientRect() ?? tabs.current?.getBoundingClientRect();
                            if (anchor) share({ kind: 'board', id: board.id, title: board.title }, anchor);
                          }}
                        >
                          {t('share.menu')}
                        </button>
                        <button type="button" className="w-menu__item" onClick={() => { close(); setRenamingBoard(true); }}>
                          {t('rename')}
                        </button>
                        <button type="button" className="w-menu__item" onClick={() => { close(); lookAt(board.id); }}>
                          {t('boardLook.menu')}
                        </button>
                        <button type="button" className="w-menu__item" disabled={boardIndex <= 0} onClick={() => { close(); moveTab(board.id, boardIndex - 1); }}>
                          {t('moveLeft')}
                        </button>
                        <button type="button" className="w-menu__item" disabled={boardIndex >= boards.length - 1} onClick={() => { close(); moveTab(board.id, boardIndex + 1); }}>
                          {t('moveRight')}
                        </button>
                        <button type="button" className="w-menu__item w-menu__item--danger" onClick={() => { close(); actions.deleteBoard(board.id); }}>
                          {t('deleteBoard')}
                        </button>
                      </>
                    )}
                  </Menu>
                )}
              </>
            }
          >
            {boards.map((b, i) =>
              b.id === boardId && renamingBoard ? (
                <InlineEdit
                  key={b.id}
                  value={b.title}
                  label={t('boardName')}
                  maxLength={LIMITS.boardTitle}
                  onSave={(title) => {
                    actions.updateBoard(b.id, { title });
                    setRenamingBoard(false);
                  }}
                  onCancel={() => setRenamingBoard(false)}
                />
              ) : (
                <BoardTab key={b.id} board={b} index={i} current={b.id === boardId && view === 'board'} onSelect={() => selectBoard(b.id)} onRename={() => can.own && b.id === boardId && setRenamingBoard(true)} />
              ),
            )}
          </BoardStrip>
          {shared ? (
            <SharedBar shared={shared} />
          ) : (
            <>
              {steps && data && <FirstSteps userId={userId} steps={steps} data={data} boardId={boardId} agentsHref={agentsHref} onOpenMap={openMap} />}
              <AccountMenu store={store} data={data} agentsHref={agentsHref} adminHref={adminHref} sourceUrl={sourceUrl} signOut={signOut!} onImported={showBoard} onTrash={() => setTrash(true)} />
            </>
          )}
        </header>

        {data && can.edit && <Capture data={data} boardId={boardId} inputRef={capture} />}

        <main className="w-main" id="main">
          {!data ? (
            <div className="nr-vazio" role="status">
              <span>{state.connection === 'offline' ? t('offline') : t('loading')}</span>
            </div>
          ) : view === 'due' ? (
            <DueList data={data} />
          ) : map ? (
            // A map that fails to draw takes only itself down: the way back to the board stays.
            <Contained
              key={map.id}
              resetKey={map.id}
              fallback={
                <div className="nr-vazio" role="alert">
                  <span>{t('map.failed')}</span>
                  <button type="button" className="nr-btn nr-btn--sm" onClick={closeMap}>
                    {t('map.close')}
                  </button>
                </div>
              }
            >
              <LaneMap data={data} laneId={map.id} blocked={palette || trash || !!openNoteVisible || !!customizing || !!lookingAt} covered={palette || trash || !!customizing || !!lookingAt} onClose={closeMap} />
            </Contained>
          ) : boardId && layout === 'cards' ? (
            <Gallery data={data} boardId={boardId} hideDone={hideDone} onOpen={revealLane} />
          ) : boardId ? (
            <Board data={data} boardId={boardId} hideDone={hideDone} />
          ) : (
            <div className="nr-vazio">
              <strong>{t('emptyBoards')}</strong>
              <span>{t('emptyBoardsHint')}</span>
              {can.own && (
                <button type="button" className="nr-btn nr-btn--primario" onClick={() => setCreatingBoard(true)}>
                  <IconPlus />
                  {t('newBoard')}
                </button>
              )}
            </div>
          )}
        </main>

        {/* The bar along the bottom: how to look and what to do on the left, the view's own on the right. */}
        <div className="w-foot">
          <div className="w-foot__tools">
            <div className="nr-visoes" role="group" aria-label={t('viewLabel')}>
              <button type="button" aria-pressed={view === 'board' && layout === 'cards'} onClick={() => switchView('cards')}>
                <IconCards />
                <span className="w-xs-sr">{t('viewCards')}</span>
              </button>
              <button type="button" aria-pressed={view === 'board' && layout === 'columns'} onClick={() => switchView('columns')}>
                <IconColumns />
                <span className="w-xs-sr">{t('viewColumns')}</span>
              </button>
              <button type="button" aria-pressed={view === 'due'} onClick={() => switchView('due')}>
                <IconClock />
                <span className="w-xs-sr">{t('due')}</span>
              </button>
            </div>
            <button type="button" className="w-icon-btn w-hide-sm" aria-pressed={hideDone} aria-label={hideDone ? t('showDone') : t('hideDone')} title={hideDone ? t('showDone') : t('hideDone')} onClick={() => setHideDone(!hideDone)}>
              <span className={`w-check w-check--sm${hideDone ? '' : ' w-check--on'}`} aria-hidden="true">
                {!hideDone && <IconCheck />}
              </span>
            </button>
            {can.edit && (
              <>
                <button type="button" className="w-icon-btn w-hide-sm" aria-label={t('undo')} title={`${t('undo')} (⌘Z)`} disabled={!state.canUndo} onClick={() => store.undo()}>
                  <IconUndo />
                </button>
                <button type="button" className="w-icon-btn w-hide-sm" aria-label={t('redo')} title={`${t('redo')} (⇧⌘Z)`} disabled={!state.canRedo} onClick={() => store.redo()}>
                  <IconRedo />
                </button>
              </>
            )}
            <button type="button" className="nr-btn nr-btn--sm nr-btn--fantasma w-search-btn" onClick={() => setPalette(true)} aria-label={t('search')} aria-keyshortcuts="Meta+K Control+K">
              <IconSearch />
              <span className="w-hide-sm">{t('search')}</span>
              <kbd className="nr-kbd w-hide-sm">⌘K</kbd>
            </button>
            {state.agentWriting && <AgentPill name={state.agentWriting} />}
            <Status state={state} />
          </div>
          <div ref={setFoot} className="w-foot__view" />
        </div>

        {openNoteVisible && data && <NoteDrawer data={data} noteId={openNoteVisible} onClose={closeNote} />}
        {palette && data && <CommandPalette data={data} agentsHref={shared ? undefined : agentsHref} onTrash={shared ? undefined : () => setTrash(true)} onClose={() => setPalette(false)} />}
        {trash && data && !shared && <TrashPanel data={data} onClose={() => setTrash(false)} />}
        {customizing && can.own && data?.lanes.get(customizing.laneId) && <CustomizePanel key={customizing.laneId} data={data} target={customizing} onClose={() => setCustomizing(null)} />}
        {lookingAt && data?.boards.get(lookingAt.boardId) && <BoardLookPanel key={lookingAt.boardId} board={data.boards.get(lookingAt.boardId)!} anchor={lookingAt.anchor} onClose={closeLook} />}
        {sharing && <SharePanel key={`${sharing.kind}:${sharing.id}`} target={sharing} onClose={() => setSharing(null)} />}
        <Notices state={state} store={store} />

        <p id="w-card-help" className="w-sr">
          {t('a11y.keyboardHelp')}
        </p>
        <div className="w-sr" role="status" aria-live="polite">
          {announcement}
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}

/**
 * Where the account menu sits, on a shared link: what the link allows, and the way to the
 * visitor's own noergo (or to sign in, on an edit link opened without a session). For a
 * visitor without a session "Create yours" is the primary button: it leads to sign-in.
 */
function SharedBar({ shared }: { shared: SharedView }) {
  const t = useTranslations('app.shared');
  const editing = shared.canEdit;
  return (
    <div className="w-shared">
      <span className="w-shared__badge" data-access={editing ? 'edit' : 'view'} title={t('label')}>
        {editing ? <IconPencil /> : <IconEye />}
        <span className="w-hide-sm">{t(`badge.${editing ? 'edit' : 'view'}`)}</span>
      </span>
      {shared.access === 'edit' && !shared.signedIn ? (
        <a className="nr-btn nr-btn--sm nr-btn--primario" href={shared.signInHref}>
          {t('signInToEdit')}
        </a>
      ) : (
        <a className={`nr-btn nr-btn--sm ${shared.signedIn ? 'nr-btn--fantasma' : 'nr-btn--primario'}`} href={shared.appHref}>
          {shared.signedIn ? t('openMine') : t('makeYours')}
        </a>
      )}
    </div>
  );
}

/** "Grok is writing…": an agent is changing this workspace right now. Uva is the agents' colour. */
function AgentPill({ name }: { name: string }) {
  const t = useTranslations('app');
  return (
    <span className="w-agent-pill" role="status">
      <span className="w-agent-pill__avatar" aria-hidden="true">
        {name.trim().charAt(0).toUpperCase() || '✦'}
      </span>
      <span className="w-agent-pill__text">{t('agentWriting', { name })}</span>
    </span>
  );
}

function Status({ state }: { state: WorkspaceState }) {
  const t = useTranslations('app');
  const { connection, unsynced } = state;
  const label = connection === 'offline' ? t('offline') : connection === 'connecting' ? t('reconnecting') : connection === 'loading' ? t('loading') : unsynced > 0 ? t('saving', { count: unsynced }) : t('live');
  const tone = connection === 'offline' ? 'off' : connection === 'live' && unsynced === 0 ? 'on' : 'wait';
  return (
    <span className="w-status" data-tone={tone} role="status" title={label}>
      <span className="w-status__dot" aria-hidden="true" />
      <span className="w-status__text">{label}</span>
    </span>
  );
}

/** The capture bar: one line, Enter, and it is in the inbox column (where agents write too). */
function Capture({ data, boardId, inputRef }: { data: Data; boardId: string | null; inputRef: RefObject<HTMLInputElement | null> }) {
  const t = useTranslations('app');
  const { actions, store } = useWorkspace();
  const [text, setText] = useState('');
  const lane = captureLane(data, boardId);
  const submit = () => {
    if (!lane || !text.trim()) return;
    if (actions.createNote(lane.id, text, 'top')) {
      setText('');
      if (lane.boardId !== boardId) store.notify({ tone: 'info', key: 'captured', values: { column: lane.title } });
    }
  };
  return (
    <form
      className="w-capture"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="nr-captura w-capture__bar">
        <span className="nr-captura__faisca" aria-hidden="true" />
        <span className="w-sr">{t('captureLabel')}</span>
        <input
          ref={inputRef}
          value={text}
          maxLength={LIMITS.noteBody}
          disabled={!lane}
          placeholder={lane ? t('capture', { column: lane.title }) : t('captureNoColumn')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isComposing(e)) {
              e.preventDefault();
              submit();
            } else if (e.key === 'Escape') {
              e.currentTarget.blur();
            }
          }}
        />
        <kbd className="nr-kbd w-hide-sm">N</kbd>
      </label>
    </form>
  );
}

function Notices({ state, store }: { state: WorkspaceState; store: WorkspaceStore }) {
  const t = useTranslations('app');
  return (
    <div className="w-notices" aria-live="polite">
      {state.notices.map((n) => (
        <div key={n.id} className="nr-aviso w-notice" data-tone={n.tone}>
          <span className="nr-aviso__ponto" aria-hidden="true" />
          <span>{t(`notices.${n.key}`, n.values)}</span>
          {n.undo && (
            <button
              type="button"
              onClick={() => {
                n.undo?.();
                store.dismiss(n.id);
              }}
            >
              {t('undo')}
            </button>
          )}
          <button type="button" aria-label={t('close')} onClick={() => store.dismiss(n.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

function AccountMenu({
  store,
  data,
  agentsHref,
  adminHref,
  sourceUrl,
  signOut,
  onImported,
  onTrash,
}: {
  store: WorkspaceStore;
  data: Data | null;
  agentsHref: string;
  adminHref?: string;
  sourceUrl: string;
  signOut: () => Promise<void>;
  onImported: (boardId: string) => void;
  onTrash: () => void;
}) {
  const t = useTranslations('app');
  const tTrash = useTranslations('trash');
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const file = useRef<HTMLInputElement>(null);
  /** Changes not sent yet when the person asked to sign out: shown before anything is thrown away. */
  const [unsent, setUnsent] = useState<number | null>(null);
  const leave = async () => {
    // Nothing more goes out, comes in or is cached while the server forgets the session.
    store.stop();
    try {
      await signOut();
    } catch (e) {
      // Anything but its redirect home (offline): the session lives on, and nothing is deleted.
      if (!isRedirect(e)) throw e;
      // Only now, with the cookie gone: the other tabs sent to sign in find no session to come back with.
      await store.signOutHere();
      throw e;
    }
    await store.signOutHere();
  };

  const importFile = async (f: File) => {
    if (!data) return;
    if (f.size > MAX_IMPORT_BYTES) return store.notify({ tone: 'error', key: 'importFailed' });
    let json: unknown;
    try {
      json = JSON.parse(await f.text());
    } catch {
      return store.notify({ tone: 'error', key: 'importFailed' });
    }
    if (!isIdeario(json)) return store.notify({ tone: 'error', key: 'importFailed' });
    const last = boardsOf(data.boards).at(-1);
    const plan = planIdeario(
      json,
      { boardTitle: t('importBoardTitle'), untitledColumn: t('untitledColumn'), attachment: (name) => t('notices.attachmentPlaceholder', { name }) },
      last?.position ?? null,
    );
    store.dispatch(plan.ops);
    const first = plan.ops[0];
    if (first?.type === 'board.create') onImported(first.id);
    store.notify({ tone: 'info', key: 'imported', values: { columns: plan.columns, notes: plan.notes } });
    if (plan.skippedFiles) store.notify({ tone: 'info', key: 'importFiles', values: { count: plan.skippedFiles } });
  };

  return (
    <>
      <Menu label={t('account')} icon={<IconUser />}>
        {(close) => (
          <>
            <button
              type="button"
              className="w-menu__item"
              disabled={!data}
              onClick={() => {
                close();
                file.current?.click();
              }}
            >
              {t('import')}
            </button>
            <button
              type="button"
              className="w-menu__item"
              disabled={!data}
              onClick={() => {
                close();
                onTrash();
              }}
            >
              {tTrash('menu')}
            </button>
            <a className="w-menu__item" href={agentsHref}>
              {tNav('agents')}
            </a>
            {adminHref && (
              <a className="w-menu__item" href={adminHref}>
                {tNav('admin')}
              </a>
            )}
            <a className="w-menu__item" href={sourceUrl} target="_blank" rel="noopener noreferrer">
              {tNav('sourceCode')}
            </a>
            {/* A real navigation, not <Link>: the proxy writes the language cookie only then. */}
            <div className="w-menu__group" role="group" aria-label={tNav('language')}>
              <div className="w-menu__label" aria-hidden="true">
                {tNav('language')}
              </div>
              {locales.map((l) => (
                <a key={l} className="w-menu__item w-menu__item--lang" href={`/${PREFIX[l]}/app`} hrefLang={l} lang={l} aria-current={l === locale ? 'true' : undefined}>
                  <span className="w-menu__text">{languageNames[l]}</span>
                  {l === locale && <IconCheck />}
                </a>
              ))}
            </div>
            <form
              action={async () => {
                // Signing out drops every change still on this device: ask first, unless there is none.
                const count = await store.unsentCount();
                if (!count) return leave();
                close();
                setUnsent(count);
              }}
            >
              <button type="submit" className="w-menu__item">
                {tNav('signOut')}
              </button>
            </form>
          </>
        )}
      </Menu>
      {unsent !== null && (
        <Confirm label={tNav('signOut')} message={t('signOutUnsent.message', { count: unsent })} keep={t('signOutUnsent.stay')} proceed={t('signOutUnsent.leave')} onKeep={() => setUnsent(null)} onProceed={leave} />
      )}
      <input
        ref={file}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void importFile(f);
        }}
      />
    </>
  );
}
