import { db, ensureDatabaseInitialized } from '@/lib/db';
import { acquireAutomaticCollectionLease } from '@/lib/collection-lease';
import { collectBackupLogs } from '@/lib/backup-collection';
import { clearRequestCache, getAutomaticCollectionConfig } from '@/lib/db-utils';
import { AuditLogger } from '@/lib/audit-logger';

interface AutomaticCollectionStatistics {
  serversSucceeded: number;
  serversFailed: number;
  serversBusy: number;
  processed: number;
  skipped: number;
  errors: number;
}

export async function runAutomaticCollection() {
  const statistics: AutomaticCollectionStatistics = {
    serversSucceeded: 0, serversFailed: 0, serversBusy: 0, processed: 0, skipped: 0, errors: 0,
  };
  await ensureDatabaseInitialized();
  if (!getAutomaticCollectionConfig().enabled) {
    return { success: true, message: 'Automatic collection disabled', statistics };
  }
  const lease = await acquireAutomaticCollectionLease();
  if (!lease) return { success: true, message: 'Automatic collection already running', statistics };
  try {
    const servers = db.prepare(
      'SELECT id FROM servers WHERE gateway_profile IS NOT NULL ORDER BY id',
    ).all() as { id: string }[];
    for (const server of servers) {
      lease.assertHeld();
      // A configuration change can stop subsequent servers without interrupting an in-flight collection.
      if (!getAutomaticCollectionConfig().enabled) break;
      clearRequestCache();
      try {
        const result = await collectBackupLogs(async () => ({ serverId: server.id }), {
          access: { unrestricted: false, serverIds: new Set([server.id]) },
          userId: null,
          username: 'system',
          userAgent: 'duplistatus automatic collection',
          automatic: true,
        });
        const body = await result.json() as {
          success?: boolean;
          errorCode?: string;
          stats?: { processed: number; skipped: number; errors: number };
        };
        if (result.status === 409 && body.errorCode === 'COLLECTION_IN_PROGRESS') {
          statistics.serversBusy++;
          console.log('[AutomaticCollection] Skipped server with collection already in progress.');
          continue;
        }
        if (body.stats) {
          statistics.processed += body.stats.processed;
          statistics.skipped += body.stats.skipped;
          statistics.errors += body.stats.errors;
        }
        if (!result.ok || body.success !== true || !body.stats || body.stats.errors > 0) {
          statistics.serversFailed++;
          console.error('[AutomaticCollection] Collection failed for a configured gateway server.');
        } else {
          statistics.serversSucceeded++;
        }
      } catch {
        statistics.serversFailed++;
        console.error('[AutomaticCollection] Collection failed for a configured gateway server.');
      }
    }
    const success = statistics.serversFailed === 0;
    const message = `Automatic collection completed: ${statistics.serversSucceeded} succeeded, ${statistics.serversFailed} failed, ${statistics.serversBusy} busy; ${statistics.processed} imported, ${statistics.skipped} duplicate results`;
    await AuditLogger.log({
      username: 'system',
      action: 'automatic_collection_completed',
      category: 'backup',
      status: success ? 'success' : 'error',
      details: { ...statistics },
      userAgent: 'duplistatus automatic collection',
    });
    return { success, message, statistics };
  } finally {
    lease.release();
  }
}
