import type { ChangeRow } from '@noergo/core';
import { apiError } from './api';
import { subscribe } from './live';

/** Below Cloudflare's 100 s idle cut, with margin. */
const HEARTBEAT_MS = 25_000;
/** Streams end and reconnect hourly, which spreads them over restarted processes. */
const LIFETIME_MS = 60 * 60_000;
/**
 * What may wait in memory for one client. Past it the stream stops reading the change log
 * until the client reads; a client that stops reading holds this much (and one event), and
 * its slot, until its connection ends, so the caps on streams bound that memory too.
 */
export const QUEUE_BYTES = 256 * 1024;

/** One read of the change log: the next changes, "start over from a snapshot", or "no longer yours". */
export type StreamPage = { kind: 'changes'; seq: number; changes: ChangeRow[]; more: boolean } | { kind: 'reset' } | { kind: 'gone' };

export interface StreamSource {
  workspaceId: string;
  /** Whose streams count together: a person (MAX_STREAMS_PER_USER), or keys with their own caps. */
  holder: string | ReadonlyArray<readonly [key: string, max: number]>;
  /** The event id of a change, which EventSource sends back on reconnect; the seq by default. */
  eventId?: (seq: number) => string;
  read: (since: number) => Promise<StreamPage>;
  /** Still allowed to read? Asked every `recheckMs`; false ends the stream with `signed-out`. */
  recheck: () => Promise<boolean>;
  recheckMs: number;
}

/** The seq a stream starts after: Last-Event-ID on a reconnect, ?since= on the first open. */
export function streamStart(req: Request): number | null {
  const raw = req.headers.get('last-event-id') ?? new URL(req.url).searchParams.get('since') ?? '';
  return /^\d{1,15}$/.test(raw) ? Number(raw) : null;
}

/**
 * Live changes as Server-Sent Events, for one's own workspace and for a shared link:
 *
 *   event: change   id: <seq>   data: one change-log row (effects in their public shape)
 *   event: reset                the client is too far behind: reload its snapshot
 *   event: signed-out           the session was revoked, or the link turned off
 *
 * The client starts from the seq of its snapshot (?since=) and resumes with
 * Last-Event-ID, which EventSource sends by itself on reconnect.
 */
export function changeStream(req: Request, since: number, source: StreamSource): Response {
  let last = since;
  const encoder = new TextEncoder();
  let pulled = () => {};
  let gone = () => {};

  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        // open: sending. ending: nothing more to send; the client reads what is queued. over.
        let state: 'open' | 'ending' | 'over' = 'open';
        let busy = false;
        let again = false;
        let room: (() => void) | null = null;

        const queued = () => QUEUE_BYTES - (controller.desiredSize ?? 0);
        const send = (text: string) => {
          if (state === 'open') controller.enqueue(encoder.encode(text));
        };
        /** Once the client has read below QUEUE_BYTES, or the stream is no longer open. */
        const roomToSend = () => (queued() < QUEUE_BYTES ? Promise.resolve() : new Promise<void>((resolve) => (room = resolve)));

        // Reads every change after `last`; a wake-up during a read triggers one more pass.
        const pump = async () => {
          if (busy) {
            again = true;
            return;
          }
          busy = true;
          try {
            do {
              again = false;
              for (;;) {
                await roomToSend();
                if (state !== 'open') return;
                const page = await source.read(last);
                if (state !== 'open') return;
                if (page.kind === 'reset') {
                  send('event: reset\ndata: {}\n\n');
                  end();
                  return;
                }
                if (page.kind === 'gone') {
                  send('event: signed-out\ndata: {}\n\n');
                  end();
                  return;
                }
                // Past QUEUE_BYTES the rest of the page is let go, and read again once there is room.
                let cut = false;
                for (const change of page.changes) {
                  send(`id: ${source.eventId ? source.eventId(change.seq) : change.seq}\nevent: change\ndata: ${JSON.stringify(change)}\n\n`);
                  last = change.seq;
                  if ((cut = queued() >= QUEUE_BYTES)) break;
                }
                if (cut) continue;
                last = page.seq;
                if (!page.more) break;
              }
            } while (again && state === 'open');
          } catch (err) {
            console.error(`[stream] ${(err as Error).message}`);
            end();
          } finally {
            busy = false;
          }
        };

        const unsubscribe = subscribe(source.holder, source.workspaceId, () => void pump());
        if (!unsubscribe) {
          send('event: error\ndata: {"code":"too_many_streams"}\n\n');
          state = 'over';
          controller.close();
          return;
        }

        // A ping only into an empty queue: one waiting behind data adds nothing.
        const heartbeat = setInterval(() => {
          if (queued() === 0) send(': ping\n\n');
        }, HEARTBEAT_MS);
        const recheck = setInterval(() => {
          source
            .recheck()
            .then((ok) => {
              if (!ok) {
                send('event: signed-out\ndata: {}\n\n');
                end();
              }
            })
            .catch(() => {});
        }, source.recheckMs);
        const lifetime = setTimeout(() => end(), LIFETIME_MS);

        const stop = (next: 'ending' | 'over') => {
          state = next;
          clearInterval(heartbeat);
          clearInterval(recheck);
          clearTimeout(lifetime);
          room?.();
          room = null;
        };
        // The slot (subscribe) is let go only once the client has read everything, or left:
        // a client that stops reading keeps counting against the caps of its holders.
        const finish = () => {
          state = 'over';
          unsubscribe();
          try {
            controller.close();
          } catch {
            // already closed by the client
          }
        };
        const end = () => {
          if (state !== 'open') return;
          stop('ending');
          if (queued() === 0) finish();
        };
        pulled = () => {
          if (state === 'ending' && queued() === 0) finish();
          else if (room && queued() < QUEUE_BYTES) {
            const resume = room;
            room = null;
            resume();
          }
        };
        gone = () => {
          if (state === 'over') return;
          stop('over');
          finish();
        };
        req.signal.addEventListener('abort', () => gone());
        // Gone before we got here: Next will never read this body, nor abort again.
        if (req.signal.aborted) return gone();

        // Reconnect delay with jitter, so a restart does not bring every client back at once.
        send(`retry: ${1000 + Math.floor(Math.random() * 14_000)}\n\n`);
        void pump();
      },
      // The client read: below QUEUE_BYTES again (the pump goes on), or empty (an ending stream ends).
      pull() {
        pulled();
      },
      cancel() {
        gone();
      },
    },
    { highWaterMark: QUEUE_BYTES, size: (chunk) => chunk.byteLength },
  );

  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      // Nginx must not buffer the stream.
      'X-Accel-Buffering': 'no',
    },
  });
}

export const badStart = () => apiError('invalid', 'since must be the seq of a snapshot');
