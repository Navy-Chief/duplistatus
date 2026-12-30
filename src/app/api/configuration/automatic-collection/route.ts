import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth-middleware';
import { withCSRF } from '@/lib/csrf-middleware';
import { getAutomaticCollectionConfig, setAutomaticCollectionConfig } from '@/lib/db-utils';
import { parseAutomaticCollectionConfig } from '@/lib/automatic-collection-config';
import { reloadCronServiceConfiguration } from '@/lib/daily-summary';
import { AuditLogger } from '@/lib/audit-logger';
import { getClientIpAddress } from '@/lib/ip-utils';

export const GET = withCSRF(requireAdmin(async () =>
  NextResponse.json(getAutomaticCollectionConfig(), { headers: { 'Cache-Control': 'no-store' } })
));

export const PATCH = withCSRF(requireAdmin(async (request: NextRequest, auth) => {
  if (auth.mustChangePassword) return NextResponse.json({ error: 'Password change required' }, { status: 403 });
  const config = parseAutomaticCollectionConfig(await request.json().catch(() => null));
  if (!config) return NextResponse.json({ error: 'Invalid automatic collection settings' }, { status: 400 });
  const previous = getAutomaticCollectionConfig();
  setAutomaticCollectionConfig(config);
  let scheduleReloaded = true;
  try {
    await reloadCronServiceConfiguration();
  } catch {
    scheduleReloaded = false;
    console.warn('[AutomaticCollection] Settings saved but cron reload failed; retry or restart the service.');
  }
  await AuditLogger.logConfigChange('automatic_collection_updated', auth.userId, auth.username,
    'automatic_backup_collection', { previous, ...config }, getClientIpAddress(request),
    request.headers.get('user-agent') || 'unknown');
  return NextResponse.json({ ...config, scheduleReloaded }, { headers: { 'Cache-Control': 'no-store' } });
}));
