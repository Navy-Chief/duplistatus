import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth-middleware';
import { withCSRF } from '@/lib/csrf-middleware';
import { AuditLogger } from '@/lib/audit-logger';
import { getClientIpAddress } from '@/lib/ip-utils';
import { isDuplicatiHttpsRequired, setDuplicatiHttpsRequired } from '@/lib/duplicati-transport-policy';

export const GET = withCSRF(requireAdmin(async () => {
  return NextResponse.json({ requireHttps: await isDuplicatiHttpsRequired() });
}));

export const PATCH = withCSRF(requireAdmin(async (request: NextRequest, authContext) => {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || !('requireHttps' in body) ||
      typeof body.requireHttps !== 'boolean') {
    return NextResponse.json({ error: 'requireHttps must be a boolean' }, { status: 400 });
  }

  await setDuplicatiHttpsRequired(body.requireHttps);
  await AuditLogger.logConfigChange(
    'duplicati_transport_updated',
    authContext.userId,
    authContext.username,
    'duplicati_require_https',
    { requireHttps: body.requireHttps },
    getClientIpAddress(request),
    request.headers.get('user-agent') || 'unknown'
  );
  return NextResponse.json({ requireHttps: body.requireHttps });
}));
