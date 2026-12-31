import type { Db } from './client.js';

/**
 * Keeps what `compute` returned until something is written to the database, by this process
 * (`total_changes`) or by another, such as the CLI (`data_version`). For answers that read whole tables.
 * The value is shared between callers: it must not be modified.
 */
export function memoByData<T>(db: Db, compute: () => T): () => T {
  const changes = db.$client.prepare('SELECT total_changes()').pluck();
  let kept: { at: string; value: T } | undefined;
  return () => {
    // What a transaction reads may still be rolled back, and that does not count as a change.
    if (db.$client.inTransaction) return compute();
    const at = `${String(db.$client.pragma('data_version', { simple: true }))}:${String(changes.get())}`;
    if (kept?.at !== at) kept = { at, value: compute() };
    return kept.value;
  };
}
