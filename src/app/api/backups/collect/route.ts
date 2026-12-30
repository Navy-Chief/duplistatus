import { NextRequest, NextResponse } from 'next/server';
import { withCSRF } from '@/lib/csrf-middleware';
import { requireAuth } from '@/lib/auth-middleware';
import { getServerAccess } from '@/lib/server-access';
import { getClientIpAddress } from '@/lib/ip-utils';
import { collectBackupLogs } from '@/lib/backup-collection';

export const POST = withCSRF(requireAuth(async (request: NextRequest, authContext) => {
  const result = await collectBackupLogs(() => request.json(), {
    access: getServerAccess(authContext),
    userId: authContext.userId,
    username: authContext.username,
    ipAddress: getClientIpAddress(request),
    userAgent: request.headers.get('user-agent') || 'unknown',
    automatic: false,
  });
  return new NextResponse(result.body, { status: result.status, headers: result.headers });
}));
