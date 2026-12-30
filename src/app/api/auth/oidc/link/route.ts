import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth-middleware';
import { withCSRF } from '@/lib/csrf-middleware';
import { verifyPassword } from '@/lib/auth';
import { dbOps } from '@/lib/db';
import { readOidcDeployment, OIDC_BINDING_COOKIE, OIDC_TRANSACTION_SECONDS } from '@/lib/oidc-config';
import { beginOidcTransaction, canRequestOidcLink, getOidcState, listOidcAssociations } from '@/lib/oidc-store';
import { discoverOidc, oidcAuthorizationUrl } from '@/lib/oidc-client';
import { oidcFailure, protectOidcResponse } from '@/lib/oidc-http';
import { checkRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withCSRF(requireAuth(async (request, auth) => {
  const state = await getOidcState();
  return protectOidcResponse(NextResponse.json({
    ...await listOidcAssociations(auth.userId),
    enabled: state.enabled,
    canRequest: state.enabled && !auth.mustChangePassword &&
      await canRequestOidcLink(request.cookies.get('sessionId')?.value ?? null, auth.userId),
  }));
}));

export const POST = withCSRF(requireAuth(async (request: NextRequest, auth) => {
  try {
    if (!(await getOidcState()).enabled) return oidcFailure(request, 'disabled', 404);
    const config = readOidcDeployment();
    if (request.headers.get('host') !== new URL(config.redirectUri).host) return oidcFailure(request, 'invalid_callback_host');
    const sessionId = request.cookies.get('sessionId')?.value ?? null;
    if (auth.mustChangePassword || !await canRequestOidcLink(sessionId, auth.userId)) {
      return oidcFailure(request, 'local_account_required', 403);
    }
    if (!checkRateLimit('oidc-link:' + auth.userId, 5, 20).allowed) return oidcFailure(request, 'rate_limited', 429);
    const body: unknown = await request.json().catch(() => null);
    const password = body && typeof body === 'object' && 'currentPassword' in body ? body.currentPassword : null;
    const user = dbOps.getUserByIdWithPassword.get(auth.userId) as { password_hash: string } | undefined;
    if (typeof password !== 'string' || !user || !await verifyPassword(password, user.password_hash)) {
      return oidcFailure(request, 'local_password_required', 401);
    }
    const provider = await discoverOidc(config);
    const transaction = await beginOidcTransaction(config, sessionId, auth.userId);
    const destination = await oidcAuthorizationUrl(provider, config, transaction);
    const response = protectOidcResponse(NextResponse.json({ authorizationUrl: destination.href }));
    response.cookies.set(OIDC_BINDING_COOKIE, transaction.browserBinding, {
      httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: OIDC_TRANSACTION_SECONDS
    });
    return response;
  } catch {
    return oidcFailure(request, 'link_initiation_failed', 503);
  }
}));
