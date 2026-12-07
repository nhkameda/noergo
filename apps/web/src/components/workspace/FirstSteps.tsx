'use client';

import type { FirstSteps as Steps } from '@noergo/core';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { CopyButton } from '@/components/agents/Copy';
import { useAgentSeen } from './agent-marks';
import { IconCheck } from './icons';
import { fullestLane, type Data } from './model';
import { firstStepsPrefs } from './view-prefs';

const TOTAL = 3;
/** The panel opens by itself, once, only on a window at least this wide. */
const AUTO_OPEN_MIN_WIDTH = 900;
/** As in workspace.css: the panel's width, and the width below which it spans the window. */
const PANEL_WIDTH = 352;
const NARROW = '(max-width: 640px)';

/**
 * "First steps", in the top bar: open a mind map, connect an agent, ask it for ideas. The
 * person's own list, so none of it is uva. It is not drawn once an agent of the account has
 * written (known at load), nor after "Hide this list". What it remembers stays on this
 * device (view-prefs.ts): a map opened here, and whether the panel was shown or hidden.
 */
export function FirstSteps({ userId, steps, data, boardId, agentsHref, onOpenMap }: { userId: string; steps: Steps; data: Data; boardId: string | null; agentsHref: string; onOpenMap: (laneId: string) => void }) {
  const t = useTranslations('app.firstSteps');
  const tAgents = useTranslations('agents');
  const prefs = firstStepsPrefs(userId);
  const panelState = prefs.panel.use();
  const mapOpened = prefs.mapOpened.use() === 'yes';
  // An agent's change arrived while the page is open: it is connected, and it wrote.
  const agentSeen = useAgentSeen();
  const id = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const opening = useRef<'auto' | 'button'>('button');

  const wrote = steps.agentWrote || agentSeen;
  const done = { map: mapOpened, connect: steps.connected || wrote, ask: wrote };
  const count = Object.values(done).filter(Boolean).length;
  const next = !done.map ? 'map' : !done.connect ? 'connect' : !done.ask ? 'ask' : null;
  const lane = useMemo(() => (done.map ? null : fullestLane(data, boardId)), [done.map, data, boardId]);
  const drawn = !steps.agentWrote && panelState !== 'hidden';

  // Placed before it shows, from the button and the capture bar alone (nothing to measure on
  // the panel): under the button, right edges together, and below the capture bar whenever
  // the two would meet, so it never covers the bar or the board tabs.
  useEffect(() => {
    const p = panel.current;
    if (!drawn || !p) return;
    const place = () => {
      const b = button.current?.getBoundingClientRect();
      if (!b) return;
      const narrow = window.matchMedia(NARROW).matches;
      const right = narrow ? 8 : Math.max(8, window.innerWidth - b.right);
      const left = narrow ? 8 : window.innerWidth - right - Math.min(PANEL_WIDTH, window.innerWidth - 16);
      let top = b.bottom + 6;
      const bar = document.querySelector('.w-capture__bar')?.getBoundingClientRect();
      if (bar && bar.height > 0 && bar.left < window.innerWidth - right && bar.right > left) top = Math.max(top, bar.bottom + 8);
      p.style.setProperty('--w-steps-top', `${Math.round(top)}px`);
      p.style.setProperty('--w-steps-right', `${Math.round(right)}px`);
    };
    const onBefore = (e: Event) => {
      if ((e as ToggleEvent).newState === 'open') place();
    };
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState !== 'open') {
        window.removeEventListener('resize', place);
        return;
      }
      window.addEventListener('resize', place);
      if (prefs.panel.read() === 'new') prefs.panel.write('shown');
      // Opened by the person: focus goes in, to the first thing to do. Opened by itself: it stays where it was.
      if (opening.current === 'button') p.querySelector<HTMLElement>('.w-step__action, .w-step__say button, .w-steps__hide')?.focus();
      opening.current = 'button';
    };
    p.addEventListener('beforetoggle', onBefore);
    p.addEventListener('toggle', onToggle);
    return () => {
      p.removeEventListener('beforetoggle', onBefore);
      p.removeEventListener('toggle', onToggle);
      window.removeEventListener('resize', place);
    };
  }, [drawn, prefs]);

  // The first time the list is shown on a wide window, the panel opens by itself, once.
  useEffect(() => {
    const p = panel.current;
    if (!drawn || panelState !== 'new' || !p || window.innerWidth < AUTO_OPEN_MIN_WIDTH) return;
    prefs.panel.write('shown');
    if (p.matches(':popover-open')) return;
    opening.current = 'auto';
    p.showPopover();
  }, [drawn, panelState, prefs]);

  if (!drawn) return null;

  const hide = () => {
    // Focus goes on to what followed the button (the account menu), not to the page's start.
    const after = wrapper.current?.nextElementSibling;
    panel.current?.hidePopover();
    prefs.panel.write('hidden');
    if (after instanceof HTMLElement) after.focus();
  };

  const step = (key: 'map' | 'connect' | 'ask', n: number, action: ReactNode) => (
    <li className="w-step" data-done={done[key] ? '' : undefined} data-next={next === key ? '' : undefined}>
      <span className="w-step__mark" aria-hidden="true">
        {done[key] ? <IconCheck /> : n}
      </span>
      <div className="w-step__body">
        <h3 className="w-step__title">
          {t(`${key}.title`)}
          {done[key] && <span className="w-sr">. {t('done')}</span>}
        </h3>
        <p className="w-step__hint">{t(`${key}.hint`)}</p>
        {!done[key] && action}
      </div>
    </li>
  );
  const actionClass = (key: string) => `nr-btn nr-btn--sm w-step__action${next === key ? ' nr-btn--primario' : ''}`;

  return (
    <div ref={wrapper} className="w-steps">
      <button ref={button} type="button" className="nr-btn nr-btn--sm nr-btn--fantasma w-steps__button" popoverTarget={id} aria-label={t('button', { done: count, total: TOTAL })} title={t('button', { done: count, total: TOTAL })}>
        <svg className="w-steps__ring" viewBox="0 0 20 20" aria-hidden="true">
          <circle className="w-steps__track" cx="10" cy="10" r="8" />
          <circle className="w-steps__arc" cx="10" cy="10" r="8" pathLength={TOTAL} strokeDasharray={`${count} ${TOTAL}`} transform="rotate(-90 10 10)" />
        </svg>
        <span className="w-steps__label">{t('label')}</span>
        <span className="w-steps__count">{t('progress', { done: count, total: TOTAL })}</span>
        <span className="w-steps__short">{t('progressShort', { done: count, total: TOTAL })}</span>
      </button>
      <div ref={panel} id={id} popover="auto" className="w-steps__panel" role="dialog" aria-labelledby={`${id}-title`}>
        <div className="w-steps__head">
          <h2 id={`${id}-title`} className="w-steps__title">
            {t('label')}
          </h2>
          <span className="w-steps__of">{t('progress', { done: count, total: TOTAL })}</span>
        </div>
        <p className="w-steps__lead">{t('lead')}</p>
        <ol className="w-steps__list">
          {step(
            'map',
            1,
            lane && (
              <button
                type="button"
                className={actionClass('map')}
                onClick={() => {
                  panel.current?.hidePopover();
                  onOpenMap(lane.id);
                }}
              >
                {t('map.action')}
              </button>
            ),
          )}
          {step(
            'connect',
            2,
            <a className={actionClass('connect')} href={agentsHref}>
              {t('connect.action')}
            </a>,
          )}
          {step(
            'ask',
            3,
            <div className="w-step__say">
              <p id={`${id}-prompt`} className="w-step__prompt">
                {tAgents('prompts.map.text')}
              </p>
              <CopyButton value={tAgents('prompts.map.text')} describedBy={`${id}-prompt`} />
            </div>,
          )}
        </ol>
        <button type="button" className="w-steps__hide" onClick={hide}>
          {t('hide')}
        </button>
      </div>
    </div>
  );
}
