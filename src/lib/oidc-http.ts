import { NextRequest, NextResponse } from 'next/server';
import { getClientIpAddress } from '@/lib/ip-utils';
import { AuditLogger } from '@/lib/audit-logger';
import { OIDC_BINDING_COOKIE } from '@/lib/oidc-config';

export function protectOidcResponse(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}

export function clearOidcBinding(response: NextResponse): void {
  response.cookies.set(OIDC_BINDING_COOKIE, '', {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0
  });
}

export function isOidcBrowserNavigation(request: NextRequest): boolean {
  return request.method === 'GET' && (request.headers.get('accept') ?? '').split(',')
    .some((entry) => entry.trim().split(';')[0] === 'text/html');
}

export function oidcBrowserResponse(path: '/login?oidc=failed' | '/settings?tab=oidc&oidc=pending' | '/settings?tab=oidc&oidc=failed'): NextResponse {
  // Fixed same-origin relative destinations. No provider values or request URL.
  return protectOidcResponse(new NextResponse(null, { status: 303, headers: { Location: path } }));
}

export async function oidcFailure(request: NextRequest, reason: string, status = 400, clearBinding = false, linking = false): Promise<NextResponse> {
  // Do not log the URL, query, provider errors, claims, credentials or tokens.
  await AuditLogger.logAuth('oidc_login', null, null, false, { reason },
    getClientIpAddress(request), request.headers.get('user-agent') || 'unknown');
  const response = isOidcBrowserNavigation(request)
    ? oidcBrowserResponse(linking ? '/settings?tab=oidc&oidc=failed' : '/login?oidc=failed')
    : protectOidcResponse(NextResponse.json({
      error: 'OIDC authentication failed', errorCode: 'OIDC_AUTHENTICATION_FAILED'
    }, { status }));
  if (clearBinding) clearOidcBinding(response);
  return response;
}
