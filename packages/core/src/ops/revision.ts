import type { Tx } from '../db';
import type { Note } from '../db/types';
import { LIMITS } from '../limits';
import type { OpCtx } from './apply';

/**
 * Snapshot the note before it changes, so any edit can be undone from history. Writes by
 * agents always cut a revision first; consecutive edits by the same person within the
 * coalescing window share one. Every write to a note's text goes through here: the op's
 * own note (apply.ts) and the notes a rename rewrites (wikilinks.ts).
 */
export async function maybeRevision(tx: Tx, ctx: OpCtx, note: Note): Promise<void> {
  let cut = ctx.actorKind !== 'user' || note.updated_by !== ctx.actorId;
  if (!cut) {
    const last = await tx
      .selectFrom('note_revisions')
      .select('created_at')
      .where('workspace_id', '=', ctx.workspaceId)
      .where('note_id', '=', note.id)
      .orderBy('version', 'desc')
      .limit(1)
      .executeTakeFirst();
    const since = last ? new Date(last.created_at).getTime() : new Date(note.created_at).getTime();
    cut = Date.now() - since > LIMITS.revisionCoalesceMs;
  }
  if (!cut) return;
  await tx
    .insertInto('note_revisions')
    .values({
      workspace_id: ctx.workspaceId,
      note_id: note.id,
      version: note.version,
      title: note.title,
      body: note.body,
      tags: note.tags,
      actor_id: note.updated_by,
    })
    .execute();
}
