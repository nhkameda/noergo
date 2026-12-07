import type { NoteDto } from '@noergo/core/dto';
import { newId } from '@noergo/core/ids';
import { LIMITS } from '@noergo/core/limits';
import type { Op } from '@noergo/core/ops/schema';
import { diff_match_patch } from 'diff-match-patch';
import type { Outcome, WorkspaceStore } from './store';

/**
 * Body edits travel as diff-match-patch patches against the version the editor started
 * from, so a person typing and an agent appending to the same note both keep their words.
 * The server applies the patch exactly, then fuzzily; the editor rebases what is still
 * unsent onto whatever body comes back. A patch too long for the schema (a long paste in
 * Chinese) goes as the whole body, which applies only over the version it names.
 */
const dmp = new diff_match_patch();

/** The patch text that turns `from` into `to`; empty when they are equal. */
export function makePatch(from: string, to: string): string {
  if (from === to) return '';
  return dmp.patch_toText(dmp.patch_make(from, to));
}

/**
 * Carries the local edits (`base` → `local`) over to a newer body. When the remote and the
 * local edits touch different places this is exact; when they overlap, diff-match-patch
 * keeps what it can and `clean` is false.
 */
export function rebase(base: string, local: string, remote: string): { text: string; clean: boolean } {
  if (base === local) return { text: remote, clean: true };
  if (base === remote) return { text: local, clean: true };
  const [text, applied] = dmp.patch_apply(dmp.patch_make(base, local), remote);
  return { text, clean: applied.every(Boolean) };
}

/** Where a caret at `pos` in `before` ends up in `after`. */
export function mapCaret(before: string, after: string, pos: number): number {
  if (before === after) return pos;
  return dmp.diff_xIndex(dmp.diff_main(before, after), pos);
}

// ───────────────────────────── the body editor's saves

export const SAVE_AFTER_MS = 700;

/** What saving a body needs from the store. */
export type BodyStore = Pick<WorkspaceStore, 'dispatch' | 'revise' | 'notify' | 'note'>;

/** The text being edited (a textarea), and a way to change it that keeps the caret in place. */
export interface BodyField {
  readonly value: string;
  replace(before: string, after: string): void;
}

/** An edit queued and not answered yet, and the text it should leave the body in. */
interface Queued {
  opId: string;
  to: string;
}

/**
 * The saves of one open body editor (BodyEditor in NoteDrawer.tsx).
 *
 * A save never waits on the network: it goes to the store's queue at once, and the queue
 * lives in IndexedDB, so a long time offline, a reload or a closed tab keeps what was
 * typed. While an earlier save waits, a new one replaces it in place if it has not gone
 * out yet: one patch from the same text to the newest. A patch that has gone out is never
 * changed, answered or not (the server may have applied it, and its opId would then answer
 * for the old text): the next save is a new patch from the text that one leads to.
 *
 * Answers come in the order the edits were queued. Each says what the body holds after
 * that edit; any difference from what the edit expected is someone else's (an agent,
 * another tab), and it is merged into the text on screen and into what the edits still
 * out expect. A conflict merges every local edit since the last confirmed body.
 */
export class BodySync {
  /** The body as the server last confirmed it to this editor, and its version. */
  body: string;
  version: number;
  composing = false;
  private out: Queued[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: BodyStore,
    private readonly noteId: string,
    private readonly field: BodyField,
    start: { body: string; version: number },
    /** After each answer (the preview stops showing its own copy of the text). */
    private readonly onAnswer: () => void = () => {},
  ) {
    this.body = start.body;
    this.version = start.version;
  }

  /** Saves once typing pauses. */
  schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), SAVE_AFTER_MS);
  }

  /** Queues the text as it is now. */
  save(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.composing) return;
    const text = this.field.value;
    const last = this.out.at(-1);
    if (text === (last?.to ?? this.body)) return;
    if (last && this.store.revise(last.opId, this.edit(this.out.at(-2)?.to ?? this.body, text), { body: text })) {
      last.to = text;
      return;
    }
    const entry: Queued = { opId: newId(), to: text };
    const [outcome] = this.store.dispatch(this.edit(last?.to ?? this.body, text), { local: { body: text }, quiet: true, opId: entry.opId });
    this.out.push(entry);
    void outcome!.then((r) => this.answered(entry, r));
  }

  /** A newer body from elsewhere (an agent, another tab): carries the unsaved edits over to it. */
  catchUp(note: Pick<NoteDto, 'body' | 'version'> | undefined): void {
    if (!note || this.out.length || this.composing || note.body === undefined || note.version <= this.version) return;
    const local = this.field.value;
    const { text } = rebase(this.body, local, note.body);
    this.version = note.version;
    this.body = note.body;
    if (text !== local) this.field.replace(local, text);
  }

  /**
   * The op that takes the body from `from` to `to`: a patch, or the whole text when the
   * patch is longer than the schema takes (it percent-encodes every character past ASCII,
   * so a long Chinese paste makes one). The whole text goes against the version this editor
   * last saw confirmed, never a guess at what the edits still out will make it: if anything
   * changed the note since, even those edits, the answer is a conflict, merged as any.
   */
  private edit(from: string, to: string): Op {
    const bodyPatch = makePatch(from, to);
    // A note still being created is at 0, which the schema refuses: the create makes it 1.
    if (bodyPatch.length > LIMITS.bodyPatch) return { type: 'note.update', id: this.noteId, baseVersion: Math.max(1, this.version), body: to };
    // The server reads baseVersion only for a whole body.
    return { type: 'note.update', id: this.noteId, ...(this.version > 0 ? { baseVersion: this.version } : {}), bodyPatch };
  }

  private answered(entry: Queued, r: Outcome): void {
    const at = this.out.indexOf(entry);
    if (at < 0) return;
    this.out.splice(at, 1);
    const local = this.field.value;
    let text = local;
    const current = r.status === 'conflict' ? (r.error.details?.current as NoteDto | undefined) : undefined;
    if (r.status === 'applied') {
      const after = r.effects.find((e): e is Extract<typeof e, { kind: 'note' }> => e.kind === 'note' && e.data.id === this.noteId)?.data;
      // No body in the answer: the edit changed nothing, so the body is what it expected.
      const body = after?.body ?? entry.to;
      text = rebase(entry.to, local, body).text;
      this.carry(at, entry.to, body);
      this.body = body;
      this.version = after?.version ?? (typeof r.result.version === 'number' ? r.result.version : this.version);
    } else if (current?.body !== undefined) {
      // Not applied: every local edit since the last confirmed body goes over the current one.
      const merged = rebase(this.body, local, current.body);
      text = merged.text;
      this.carry(at, entry.to, current.body);
      // Only the version moved (a whole body sent against an older one, a move): nothing to tell.
      if (current.body !== this.body) this.store.notify({ tone: merged.clean ? 'info' : 'error', key: merged.clean ? 'merged' : 'conflict' });
      this.body = current.body;
      this.version = current.version;
    } else {
      // Refused or dropped: the body stays as it was, and the text stays on screen.
      this.carry(at, entry.to, this.out[at - 1]?.to ?? this.body);
    }
    if (text !== local) this.field.replace(local, text);
    this.onAnswer();
    if (this.out.length) return;
    this.catchUp(this.store.note(this.noteId));
    if (r.status !== 'rejected' && r.status !== 'dropped' && this.field.value !== this.body) this.schedule();
  }

  /** The edits after `at` expected `expected` before them; the body holds `actual`. */
  private carry(at: number, expected: string, actual: string): void {
    for (const q of this.out.slice(at)) q.to = rebase(expected, q.to, actual).text;
  }
}
