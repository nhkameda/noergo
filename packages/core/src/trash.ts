import { sql, type Db, type NodeKind, type Tx } from './db';
import { LIMITS } from './limits';

/** What one run of purgeTrash removed. */
export interface TrashPurged {
  notes: number;
  lanes: number;
  boards: number;
  links: number;
  layouts: number;
  shares: number;
  attachments: number;
  /** Storage given back, in bytes. */
  bytes: number;
}

const none = (): TrashPurged => ({ notes: 0, lanes: 0, boards: 0, links: 0, layouts: 0, shares: 0, attachments: 0, bytes: 0 });

/**
 * Empties the trash: what has been in it longer than LIMITS.trashDays goes for good, with
 * everything that hangs from it. Live rows, and rows trashed inside the window, stay, unless
 * the lane or board they are in goes (below).
 *
 * Runs as the jobs role, which bypasses row-level security, so every statement names its
 * workspace. Each batch is one transaction that takes the workspace row lock first, like
 * every write (ops/execute.ts): no op of that workspace restores, creates or moves anything
 * between the choice of what goes and its removal.
 *
 * Deleting a note, lane or board only sets its own deleted_at: the notes of a trashed lane
 * and the lanes of a trashed board keep theirs NULL. They go with their container, whatever
 * their own date, because nothing can bring them back once it is gone (a note is restored
 * only into a live lane).
 *
 * Order, leaves first: notes, then lanes left empty, then boards left empty, then links
 * deleted on their own, then the files nothing points at any more. The foreign keys would
 * cascade a board to its lanes and a lane to its notes, but a cascade does not say which
 * notes or files went, and the counters must drop by exactly that. Links, map places and
 * share links have no foreign key (their ends are notes, lanes or boards), so they go by
 * the ids removed. Revisions and pending [[wikilinks]] cascade with their note. A file goes
 * only when no note or lane, live or in the trash, still points at it.
 */
export async function purgeTrash(db: Db, batch = 5_000): Promise<TrashPurged> {
  const total = none();
  // One cutoff for the whole run: what crosses it meanwhile waits for the next one.
  const { rows } = await sql<{ cutoff: Date }>`SELECT now() - make_interval(days => ${LIMITS.trashDays}) AS cutoff`.execute(db);
  const cutoff = rows[0]!.cutoff;
  const { rows: workspaces } = await sql<{ workspace_id: string }>`
    SELECT workspace_id FROM notes WHERE deleted_at < ${cutoff}
    UNION SELECT workspace_id FROM lanes WHERE deleted_at < ${cutoff}
    UNION SELECT workspace_id FROM boards WHERE deleted_at < ${cutoff}
    UNION SELECT workspace_id FROM links WHERE deleted_at < ${cutoff}`.execute(db);
  // A workspace whose batch fails does not hold back the others' trash; the first error is
  // thrown at the end, for the worker to log.
  let failure: unknown;
  for (const { workspace_id } of workspaces) {
    try {
      for (;;) {
        const { purged, more } = await db.transaction().execute((tx) => purgeBatch(tx, workspace_id, cutoff, batch));
        for (const k of Object.keys(total) as (keyof TrashPurged)[]) total[k] += purged[k];
        if (!more) break;
      }
    } catch (e) {
      failure ??= e;
    }
  }
  if (failure) throw failure;
  return total;
}

const anyOf = (column: string, ids: string[]) => sql<boolean>`${sql.ref(column)} = ANY(${ids}::uuid[])`;

async function purgeBatch(tx: Tx, ws: string, cutoff: Date, batch: number): Promise<{ purged: TrashPurged; more: boolean }> {
  const purged = none();
  // First, as in every op of this workspace (ops/execute.ts).
  const locked = await tx.selectFrom('workspaces').select('id').where('id', '=', ws).forUpdate().executeTakeFirst();
  if (!locked) return { purged, more: false };
  const files = new Set<string>();

  // Notes past the window, or in a lane or on a board that is.
  const notes = await tx
    .selectFrom('notes as n')
    .innerJoin('lanes as l', (j) => j.onRef('l.id', '=', 'n.lane_id').onRef('l.workspace_id', '=', 'n.workspace_id'))
    .innerJoin('boards as b', (j) => j.onRef('b.id', '=', 'l.board_id').onRef('b.workspace_id', '=', 'l.workspace_id'))
    .select(['n.id', 'n.attachment_id'])
    .where('n.workspace_id', '=', ws)
    .where((eb) => eb.or([eb('n.deleted_at', '<', cutoff), eb('l.deleted_at', '<', cutoff), eb('b.deleted_at', '<', cutoff)]))
    .limit(batch)
    .execute();
  if (notes.length) {
    const ids = notes.map((n) => n.id);
    await dropEdges(tx, ws, 'note', ids, purged);
    const res = await tx.deleteFrom('notes').where('workspace_id', '=', ws).where(anyOf('id', ids)).executeTakeFirst();
    purged.notes = Number(res.numDeletedRows);
    for (const n of notes) if (n.attachment_id) files.add(n.attachment_id);
  }
  let more = notes.length === batch;

  if (!more) {
    // Lanes past the window, or on a board that is, once no note is left in them: deleting
    // one that still held notes would cascade them past the counter.
    const lanes = await tx
      .selectFrom('lanes as l')
      .innerJoin('boards as b', (j) => j.onRef('b.id', '=', 'l.board_id').onRef('b.workspace_id', '=', 'l.workspace_id'))
      .select(['l.id', 'l.cover_id'])
      .where('l.workspace_id', '=', ws)
      .where((eb) => eb.or([eb('l.deleted_at', '<', cutoff), eb('b.deleted_at', '<', cutoff)]))
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom('notes as n').select('n.id').where('n.workspace_id', '=', ws).whereRef('n.lane_id', '=', 'l.id'))))
      .limit(batch)
      .execute();
    if (lanes.length) {
      const ids = lanes.map((l) => l.id);
      await dropEdges(tx, ws, 'lane', ids, purged);
      const res = await tx.deleteFrom('lanes').where('workspace_id', '=', ws).where(anyOf('id', ids)).executeTakeFirst();
      purged.lanes = Number(res.numDeletedRows);
      for (const l of lanes) if (l.cover_id) files.add(l.cover_id);
    }
    more = lanes.length === batch;
  }

  if (!more) {
    const boards = await tx
      .selectFrom('boards as b')
      .select('b.id')
      .where('b.workspace_id', '=', ws)
      .where('b.deleted_at', '<', cutoff)
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom('lanes as l').select('l.id').where('l.workspace_id', '=', ws).whereRef('l.board_id', '=', 'b.id'))))
      .limit(batch)
      .execute();
    if (boards.length) {
      const ids = boards.map((b) => b.id);
      await dropEdges(tx, ws, 'board', ids, purged);
      const res = await tx.deleteFrom('boards').where('workspace_id', '=', ws).where(anyOf('id', ids)).executeTakeFirst();
      purged.boards = Number(res.numDeletedRows);
    }
    more = boards.length === batch;
  }

  // Links deleted on their own (link.delete, a [[wikilink]] taken out of a body).
  const links = await tx
    .deleteFrom('links')
    .where('workspace_id', '=', ws)
    .where('id', 'in', (eb) => eb.selectFrom('links').select('id').where('workspace_id', '=', ws).where('deleted_at', '<', cutoff).limit(batch))
    .executeTakeFirst();
  const ownLinks = Number(links.numDeletedRows);
  purged.links += ownLinks;
  more ||= ownLinks === batch;

  if (files.size) {
    const gone = await tx
      .deleteFrom('attachments as a')
      .where('a.workspace_id', '=', ws)
      .where(anyOf('a.id', [...files]))
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom('notes as n').select('n.id').where('n.workspace_id', '=', ws).whereRef('n.attachment_id', '=', 'a.id'))))
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom('lanes as l').select('l.id').where('l.workspace_id', '=', ws).whereRef('l.cover_id', '=', 'a.id'))))
      .returning('a.size_bytes')
      .execute();
    purged.attachments = gone.length;
    // storeImage charged each stored file its size_bytes once, when it was inserted.
    purged.bytes = gone.reduce((sum, f) => sum + Number(f.size_bytes), 0);
  }

  // GREATEST: a counter that drifted must not make the CHECK (>= 0) refuse the purge forever.
  if (purged.notes || purged.bytes) {
    await tx
      .updateTable('workspaces')
      .set({
        note_count: sql<number>`GREATEST(0, note_count - ${purged.notes})`,
        storage_bytes: sql<number>`GREATEST(0, storage_bytes - ${purged.bytes})`,
      })
      .where('id', '=', ws)
      .execute();
  }
  return { purged, more };
}

/**
 * What points at notes, lanes or boards about to go and has no foreign key to go with
 * them: links at either end, places on maps (theirs, and those on the lane's or board's own
 * map) and share links.
 */
async function dropEdges(tx: Tx, ws: string, kind: NodeKind, ids: string[], purged: TrashPurged): Promise<void> {
  const links = await tx
    .deleteFrom('links')
    .where('workspace_id', '=', ws)
    .where((eb) => eb.or([eb.and([eb('from_kind', '=', kind), anyOf('from_id', ids)]), eb.and([eb('to_kind', '=', kind), anyOf('to_id', ids)])]))
    .executeTakeFirst();
  purged.links += Number(links.numDeletedRows);

  const view = kind === 'lane' ? 'lane_map' : kind === 'board' ? 'board_map' : null;
  const layouts = await tx
    .deleteFrom('node_layouts')
    .where('workspace_id', '=', ws)
    .where((eb) => {
      const own = eb.and([eb('node_kind', '=', kind), anyOf('node_id', ids)]);
      return view ? eb.or([own, eb.and([eb('view_kind', '=', view), anyOf('view_id', ids)])]) : own;
    })
    .executeTakeFirst();
  purged.layouts += Number(layouts.numDeletedRows);

  if (kind !== 'note') {
    const shares = await tx.deleteFrom('shares').where('workspace_id', '=', ws).where('target_kind', '=', kind).where(anyOf('target_id', ids)).executeTakeFirst();
    purged.shares += Number(shares.numDeletedRows);
  }
}
