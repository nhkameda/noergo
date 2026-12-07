import { sql, withWorkspace, type Db, type Tx } from './db';
import type { ActorKind } from './db/types';
import { excerptOf } from './dto';
import { notFound } from './errors';
import { LIMITS } from './limits';

/**
 * The earlier versions of an idea, as `maybeRevision` (ops/revision.ts) saved them: the
 * title, body and tags as they were just before a change replaced them. Only the person
 * whose workspace it is reads them; nothing here is reachable through a shared link, whose
 * visitors must never read what a text said before the link was made (CLAUDE.md).
 */

/** Who wrote a text, or replaced it, as the screen names them: a person (user) or an agent (agent, token). */
export interface RevisionActor {
  kind: ActorKind;
  label: string;
}

export interface RevisionHead {
  version: number;
  savedAt: string;
  /** Who had last written this text, before it was replaced. Null when no actor is known. */
  author: RevisionActor | null;
  /**
   * Who made the change that replaced it: the author of the next version saved, or of the
   * idea as it is now for the newest. Read from what is stored, not recorded at the time: a
   * change that saves no version (a move, a colour) in between can make it name that one.
   */
  replacedBy: RevisionActor | null;
  title: string;
  excerpt: string;
  /** The body's length in characters. */
  bodyLength: number;
}

export interface RevisionList {
  revisions: RevisionHead[];
  /** There are older versions than the ones listed. */
  more: boolean;
}

export interface Revision extends RevisionHead {
  body: string;
  tags: string[];
}

/** How many versions one list carries, newest first. Nothing is cut from the table: how many are kept is decided elsewhere. */
export const REVISIONS_LISTED = 50;

/** How much of a body the list reads, to cut its excerpt from (excerptOf flattens whitespace first). */
const EXCERPT_SOURCE = 2 * LIMITS.excerpt;

/** The live idea, or not_found: one in another workspace, in the trash or unknown answers the same. */
async function liveNote(tx: Tx, workspaceId: string, noteId: string) {
  const note = await tx.selectFrom('notes').select(['id', 'updated_by']).where('workspace_id', '=', workspaceId).where('id', '=', noteId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!note) throw notFound('note');
  return note;
}

async function actorsById(tx: Tx, workspaceId: string, ids: Array<string | null>): Promise<Map<string, RevisionActor>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  const out = new Map<string, RevisionActor>();
  if (!wanted.length) return out;
  const rows = await tx.selectFrom('actors').select(['id', 'kind', 'label']).where('workspace_id', '=', workspaceId).where('id', 'in', wanted).execute();
  for (const r of rows) out.set(r.id, { kind: r.kind, label: r.label });
  return out;
}

const actorOf = (actors: Map<string, RevisionActor>, id: string | null | undefined) => (id ? (actors.get(id) ?? null) : null);

/** The versions of an idea saved before changes replaced them, newest first, at most REVISIONS_LISTED. */
export async function listRevisions(workspaceId: string, noteId: string, db?: Db): Promise<RevisionList> {
  return withWorkspace(
    workspaceId,
    async (tx) => {
      const note = await liveNote(tx, workspaceId, noteId);
      const rows = await tx
        .selectFrom('note_revisions')
        .select(['version', 'created_at', 'title', 'actor_id', sql<string>`left(body, ${EXCERPT_SOURCE})`.as('head'), sql<number>`char_length(body)`.as('body_length')])
        .where('workspace_id', '=', workspaceId)
        .where('note_id', '=', noteId)
        .orderBy('version', 'desc')
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(REVISIONS_LISTED + 1)
        .execute();
      const more = rows.length > REVISIONS_LISTED;
      const listed = rows.slice(0, REVISIONS_LISTED);
      const actors = await actorsById(tx, workspaceId, [note.updated_by, ...listed.map((r) => r.actor_id)]);
      return {
        revisions: listed.map((r, i) => ({
          version: r.version,
          savedAt: new Date(r.created_at).toISOString(),
          author: actorOf(actors, r.actor_id),
          // The list is newest first: the version after this one is the row before it.
          replacedBy: actorOf(actors, i === 0 ? note.updated_by : listed[i - 1]!.actor_id),
          title: r.title,
          excerpt: excerptOf(r.head, r.body_length > EXCERPT_SOURCE),
          bodyLength: r.body_length,
        })),
        more,
      };
    },
    { db, snapshot: true },
  );
}

/** One saved version of an idea, whole: its title, body and tags. */
export async function getRevision(workspaceId: string, noteId: string, version: number, db?: Db): Promise<Revision> {
  return withWorkspace(
    workspaceId,
    async (tx) => {
      const note = await liveNote(tx, workspaceId, noteId);
      const r = await tx
        .selectFrom('note_revisions')
        .select(['version', 'created_at', 'title', 'body', 'tags', 'actor_id', sql<number>`char_length(body)`.as('body_length')])
        .where('workspace_id', '=', workspaceId)
        .where('note_id', '=', noteId)
        .where('version', '=', version)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(1)
        .executeTakeFirst();
      if (!r) throw notFound('revision');
      const next = await tx
        .selectFrom('note_revisions')
        .select('actor_id')
        .where('workspace_id', '=', workspaceId)
        .where('note_id', '=', noteId)
        .where('version', '>', version)
        .orderBy('version', 'asc')
        .limit(1)
        .executeTakeFirst();
      const replacer = next ? next.actor_id : note.updated_by;
      const actors = await actorsById(tx, workspaceId, [r.actor_id, replacer]);
      return {
        version: r.version,
        savedAt: new Date(r.created_at).toISOString(),
        author: actorOf(actors, r.actor_id),
        replacedBy: actorOf(actors, replacer),
        title: r.title,
        excerpt: excerptOf(r.body),
        bodyLength: r.body_length,
        body: r.body,
        tags: r.tags,
      };
    },
    { db, snapshot: true },
  );
}
