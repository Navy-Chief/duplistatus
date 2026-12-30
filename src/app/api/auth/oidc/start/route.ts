import { NextRequest, NextResponse } from 'next/server';
import { readOidcDeployment, OIDC_BINDING_COOKIE, OIDC_TRANSACTION_SECONDS, oidcReturnPath } from '@/lib/oidc-config';
import { beginOidcTransaction, getOidcState } from '@/lib/oidc-store';
import { discoverOidc, oidcAuthorizationUrl } from '@/lib/oidc-client';
import { oidcFailure, protectOidcResponse } from '@/lib/oidc-http';
import { checkRateLimit } from '@/lib/rate-limit';
import { getClientIpAddress } from '@/lib/ip-utils';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    if (!(await getOidcState()).enabled) return oidcFailure(request, 'disabled', 404);
    const rate = checkRateLimit('oidc-start:' + getClientIpAddress(request), 30, 300);
    if (!rate.allowed) return oidcFailure(request, 'rate_limited', 429);
    const config = readOidcDeployment();
    if (request.headers.get('host') !== new URL(config.redirectUri).host) {
      return oidcFailure(request, 'invalid_callback_host');
    }
    const provider = await discoverOidc(config);
    const returnPath = oidcReturnPath(request.nextUrl.searchParams.get('redirect'), config.redirectUri);
    const transaction = await beginOidcTransaction(config, request.cookies.get('sessionId')?.value ?? null, undefined, returnPath);
    const destination = await oidcAuthorizationUrl(provider, config, transaction);
    const response = protectOidcResponse(NextResponse.redirect(destination, 303));
    response.cookies.set(OIDC_BINDING_COOKIE, transaction.browserBinding, {
      httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: OIDC_TRANSACTION_SECONDS
    });
    return response;
  } catch {
    return oidcFailure(request, 'initiation_failed', 503);
  }
}
