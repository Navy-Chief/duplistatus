import { NextRequest, NextResponse } from 'next/server';
import { readOidcDeployment, OIDC_BINDING_COOKIE, oidcReturnPath } from '@/lib/oidc-config';
import { consumeOidcTransaction, createOidcLocalSession, getOidcState, recordOidcLinkRequest } from '@/lib/oidc-store';
import { discoverOidc, redeemOidcCode } from '@/lib/oidc-client';
import { clearOidcBinding, oidcFailure, protectOidcResponse, isOidcBrowserNavigation, oidcBrowserResponse } from '@/lib/oidc-http';
import { getClientIpAddress } from '@/lib/ip-utils';
import { AuditLogger } from '@/lib/audit-logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  let consumed = false;
  let linking = false;
  try {
    if (!(await getOidcState()).enabled) return oidcFailure(request, 'disabled', 404);
    const config = readOidcDeployment();
    if (request.headers.get('host') !== new URL(config.redirectUri).host) {
      return oidcFailure(request, 'invalid_callback_host');
    }
    const params = request.nextUrl.searchParams;
    const state = params.get('state');
    const code = params.get('code');
    const binding = request.cookies.get(OIDC_BINDING_COOKIE)?.value;
    const previousSession = request.cookies.get('sessionId')?.value ?? null;
    if (!state || !binding || params.getAll('state').length !== 1 ||
        params.getAll('code').length > 1 || params.getAll('error').length > 1 ||
        (code !== null && (!code || code.length > 16384)) ||
        (!code && !params.has('error')) || (code && params.has('error'))) {
      return oidcFailure(request, 'malformed_callback');
    }
    const transaction = await consumeOidcTransaction(config, state, binding, previousSession, code);
    if (!transaction) return oidcFailure(request, 'invalid_or_consumed_transaction');
    consumed = true;
    linking = Boolean(transaction.linkUserId);
    if (!code) return oidcFailure(request, 'provider_denied', 401, true, linking);
    const provider = await discoverOidc(config);
    const subject = await redeemOidcCode(provider, config, params, transaction, state);
    const ipAddress = getClientIpAddress(request);
    const userAgent = request.headers.get('user-agent') || 'unknown';
    if (transaction.linkUserId) {
      const linked = await recordOidcLinkRequest(config, transaction.generation, subject, previousSession, transaction.linkUserId);
      if (!linked) return oidcFailure(request, 'link_not_authorized', 401, true, true);
      await AuditLogger.logAuth('oidc_link_requested', transaction.linkUserId, null, true, undefined, ipAddress, userAgent);
      const response = isOidcBrowserNavigation(request)
        ? oidcBrowserResponse('/settings?tab=oidc&oidc=pending')
        : protectOidcResponse(NextResponse.json({ pending: true }));
      clearOidcBinding(response);
      return response;
    }
    const local = await createOidcLocalSession(config, transaction.generation, subject, previousSession, ipAddress, userAgent);
    if (!local) return oidcFailure(request, 'identity_not_authorized', 401, true);
    await AuditLogger.logAuth('oidc_login', local.userId, local.username, true,
      { is_admin: local.isAdmin }, ipAddress, userAgent);
    const response = protectOidcResponse(NextResponse.redirect(new URL(oidcReturnPath(transaction.returnPath, config.redirectUri), config.redirectUri), 303));
    response.cookies.set('sessionId', local.sessionId, {
      httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: config.sessionSeconds
    });
    clearOidcBinding(response);
    return response;
  } catch {
    return oidcFailure(request, 'callback_failed', 400, consumed, linking);
  }
}
