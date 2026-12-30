import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth-middleware';
import { withCSRF } from '@/lib/csrf-middleware';
import { readOidcDeployment } from '@/lib/oidc-config';
import { discoverOidc } from '@/lib/oidc-client';
import { getOidcState, setOidcEnabled } from '@/lib/oidc-store';
import { protectOidcResponse } from '@/lib/oidc-http';
import { AuditLogger } from '@/lib/audit-logger';
import { getClientIpAddress } from '@/lib/ip-utils';

export const GET = withCSRF(requireAdmin(async () => {
  const state = await getOidcState();
  try {
    const { issuer, clientId, redirectUri, signingAlgorithm, sessionSeconds } = readOidcDeployment();
    return protectOidcResponse(NextResponse.json({ enabled: state.enabled, configured: true, issuer, clientId, redirectUri, signingAlgorithm, sessionHours: sessionSeconds / 3600 }));
  } catch {
    return protectOidcResponse(NextResponse.json({ enabled: state.enabled, configured: false }));
  }
}));

export const PATCH = withCSRF(requireAdmin(async (request: NextRequest, auth) => {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || !('enabled' in body) || typeof body.enabled !== 'boolean') {
    return NextResponse.json({ error: 'enabled must be a boolean' }, { status: 400 });
  }
  try {
    if (body.enabled) await discoverOidc(readOidcDeployment());
    await setOidcEnabled(body.enabled);
    await AuditLogger.logConfigChange('oidc_authentication_updated', auth.userId, auth.username,
      'oidc_authentication', { enabled: body.enabled }, getClientIpAddress(request),
      request.headers.get('user-agent') || 'unknown');
    return NextResponse.json({ enabled: body.enabled });
  } catch {
    return NextResponse.json({ error: 'OIDC setting could not be updated' }, { status: 503 });
  }
}));
