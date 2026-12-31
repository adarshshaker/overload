import type pg from 'pg';

import { uuidv7 } from '../ids.js';
import { applyChanges, type EngineChange } from '../sync/engine.js';
import { fieldWrites } from '../sync/store.js';

/** Standard plates (lbs), loaded in pairs. */
export const DEFAULT_PLATES_LBS = [45, 35, 25, 10, 5, 2.5];
/** Dumbbells from 5 to 120 lb in 5 lb steps: a typical commercial rack. */
export const DEFAULT_DUMBBELLS_LBS = Array.from({ length: 24 }, (_, i) => (i + 1) * 5);

/**
 * Creates a new account's equipment through the sync engine (so the rows carry field stamps
 * and sync like any other). Runs inside the registration transaction.
 */
export async function createDefaultEquipment(client: pg.PoolClient, userId: string): Promise<void> {
  const now = Date.now();
  const changes: EngineChange[] = [
    { equipmentType: 'barbell', incrementsLbs: DEFAULT_PLATES_LBS },
    { equipmentType: 'dumbbell', incrementsLbs: DEFAULT_DUMBBELLS_LBS },
  ].map((fields, i) => ({
    table: 'user_equipment',
    id: uuidv7(),
    op: 'upsert',
    fields: fieldWrites('user_equipment', fields, now),
    expect: 'new',
    path: `defaults.${i}`,
  }));
  await applyChanges(client, userId, changes, now, { uniqueConflicts: 'reject' });
}
