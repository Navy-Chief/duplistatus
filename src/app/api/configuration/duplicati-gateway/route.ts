import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth-middleware';
import { withCSRF } from '@/lib/csrf-middleware';
import { gatewayProfiles, setGatewayProfile } from '@/lib/duplicati-gateway-profile';
import { AuditLogger } from '@/lib/audit-logger';
import { getClientIpAddress } from '@/lib/ip-utils';
import { clearRequestCache, invalidateDataCache } from '@/lib/db-utils';

export const GET = withCSRF(requireAdmin(async () => {
  try {
    return NextResponse.json({ profiles: gatewayProfiles().map(({ id, serverId, apiUrl }) => ({ id, serverId, apiUrl })) });
  } catch {
    return NextResponse.json({ error: 'Duplicati gateway profiles are unavailable.' }, { status: 503 });
  }
}));

export const PATCH = withCSRF(requireAdmin(async (request: NextRequest, auth) => {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || !('serverId' in body) || typeof body.serverId !== 'string' ||
      !('profileId' in body) || (body.profileId !== null && typeof body.profileId !== 'string')) {
    return NextResponse.json({ error: 'A server ID and profile ID or null are required.' }, { status: 400 });
  }
  try {
    if (!await setGatewayProfile(body.serverId, body.profileId)) {
      return NextResponse.json({ error: 'Server not found' }, { status: 404 });
    }
    clearRequestCache();
    invalidateDataCache();
    await AuditLogger.logConfigChange('duplicati_gateway_updated', auth.userId, auth.username,
      'duplicati_gateway', { serverId: body.serverId, profileId: body.profileId },
      getClientIpAddress(request), request.headers.get('user-agent') || 'unknown');
    return NextResponse.json({ gatewayProfile: body.profileId });
  } catch {
    return NextResponse.json({ error: 'Gateway profile could not be assigned to this server.' }, { status: 400 });
  }
}));
