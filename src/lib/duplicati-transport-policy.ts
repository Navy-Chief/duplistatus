import { db, ensureDatabaseInitialized } from '@/lib/db';
import { setConfiguration } from '@/lib/db-utils';

const CONFIG_KEY = 'duplicati_require_https';

export async function isDuplicatiHttpsRequired(): Promise<boolean> {
  await ensureDatabaseInitialized();
  // A missing setting is compatible with existing HTTP installations.
  // Database errors must propagate rather than silently permit HTTP.
  const row = db.prepare('SELECT value FROM configurations WHERE key = ?')
    .get(CONFIG_KEY) as { value: string } | undefined;
  return row !== undefined && row.value !== 'false';
}

export async function setDuplicatiHttpsRequired(required: boolean): Promise<void> {
  await ensureDatabaseInitialized();
  setConfiguration(CONFIG_KEY, String(required));
}
