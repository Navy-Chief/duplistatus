import { randomUUID } from 'node:crypto';
import { db, ensureDatabaseInitialized } from '@/lib/db';

// Leases are shared by the web and cron processes through the existing database.
// A short renewable lease survives a crashed process without permanently locking a server.
const LEASE_MS = 5 * 60 * 1000;
const RENEW_MS = 30 * 1000;

export interface CollectionLease {
  assertHeld(): void;
  release(): void;
}

async function acquireCollectionLease(key: string): Promise<CollectionLease | null> {
  await ensureDatabaseInitialized();
  const token = randomUUID();
  const now = Date.now();
  const value = () => JSON.stringify({ token, expiresAt: Date.now() + LEASE_MS });
  const result = db.prepare(`
    INSERT INTO configurations (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
    WHERE json_extract(configurations.value, '$.expiresAt') <= ?
  `).run(key, value(), now);
  if (result.changes !== 1) return null;

  let lost = false;
  const ownsLease = () => Boolean(db.prepare(`
    SELECT 1 FROM configurations WHERE key = ?
      AND json_extract(value, '$.token') = ?
      AND json_extract(value, '$.expiresAt') > ?
  `).get(key, token, Date.now()));

  const timer = setInterval(() => {
    try {
      const renewed = db.prepare(`
        UPDATE configurations SET value = ? WHERE key = ?
          AND json_extract(value, '$.token') = ?
          AND json_extract(value, '$.expiresAt') > ?
      `).run(value(), key, token, Date.now());
      if (renewed.changes !== 1) lost = true;
    } catch {
      lost = true;
    }
  }, RENEW_MS);
  timer.unref();

  return {
    assertHeld() {
      if (lost || !ownsLease()) throw new Error('Collection lease expired or was lost');
    },
    release() {
      clearInterval(timer);
      try {
        db.prepare(`
          DELETE FROM configurations WHERE key = ? AND json_extract(value, '$.token') = ?
        `).run(key, token);
      } catch {
        console.error('[Collection] Failed to release collection lease; it will expire.');
      }
    },
  };
}

export function acquireGatewayCollectionLease(serverId: string): Promise<CollectionLease | null> {
  return acquireCollectionLease('gateway_collection_lease:' + serverId);
}

export function acquireAutomaticCollectionLease(): Promise<CollectionLease | null> {
  return acquireCollectionLease('automatic_collection_run_lease');
}
