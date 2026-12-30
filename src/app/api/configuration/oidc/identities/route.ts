import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth-middleware';
import { withCSRF } from '@/lib/csrf-middleware';
import { approveOidcLink, associateOidcIdentity, isValidOidcSubject, listAdminOidcAssociationTargets, listOidcAssociations, rejectOidcLink, revokeOidcLink } from '@/lib/oidc-store';
import { protectOidcResponse } from '@/lib/oidc-http';
import { AuditLogger } from '@/lib/audit-logger';
import { getClientIpAddress } from '@/lib/ip-utils';

export const GET = withCSRF(requireAdmin(async () =>
  protectOidcResponse(NextResponse.json({ ...await listOidcAssociations(), eligibleUsers: await listAdminOidcAssociationTargets() }))
));

export const PATCH = withCSRF(requireAdmin(async (request: NextRequest, auth) => {
  if (auth.mustChangePassword) return NextResponse.json({ error: 'Password change required' }, { status: 403 });
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || !('userId' in body) || typeof body.userId !== 'string' ||
      !('action' in body) || (body.action !== 'approve' && body.action !== 'reject' && body.action !== 'revoke' && body.action !== 'associate')) {
    return NextResponse.json({ error: 'Invalid association action' }, { status: 400 });
  }
  const action = body.action;
  const userId = body.userId;
  try {
    const requestId = 'requestId' in body && typeof body.requestId === 'string' ? body.requestId : null;
    if ((action === 'approve' || action === 'reject') && !requestId) {
      return NextResponse.json({ error: 'Verified request ID required' }, { status: 400 });
    }
    let result;
    if (action === 'associate') {
      if (!('issuer' in body) || typeof body.issuer !== 'string' || !('subject' in body) ||
          typeof body.subject !== 'string' || !isValidOidcSubject(body.subject)) {
        return protectOidcResponse(NextResponse.json({ error: 'Exact issuer and subject required' }, { status: 400 }));
      }
      result = await associateOidcIdentity(userId, body.issuer, body.subject);
    } else if (action === 'revoke') {
      result = await revokeOidcLink(userId);
    } else if (action === 'approve') {
      result = await approveOidcLink(userId, requestId!);
    } else {
      result = await rejectOidcLink(userId, requestId!);
    }
    if (result.status !== 'ok') {
      return protectOidcResponse(NextResponse.json({ errorCode: result.status === 'recovery_required'
        ? 'OIDC_RECOVERY_ADMIN_REQUIRED' : 'OIDC_ASSOCIATION_NOT_AVAILABLE' }, { status: result.status === 'not_found' ? 404 : 409 }));
    }
    await AuditLogger.logUserManagement(action === 'approve' || action === 'associate' ? 'oidc_identity_associated' : action === 'reject' ? 'oidc_link_rejected' : 'oidc_identity_revoked',
      auth.userId, auth.username, userId, result.username, action === 'associate' ? { method: 'administrator' } : undefined,
      getClientIpAddress(request), request.headers.get('user-agent') || 'unknown');
    return protectOidcResponse(NextResponse.json({ success: true }));
  } catch {
    return protectOidcResponse(NextResponse.json({ error: 'OIDC association operation failed' }, { status: 503 }));
  }
}));
