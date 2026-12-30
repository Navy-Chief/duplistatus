import { NextResponse } from 'next/server';
import { getOidcState } from '@/lib/oidc-store';
import { protectOidcResponse } from '@/lib/oidc-http';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const state = await getOidcState();
    return protectOidcResponse(NextResponse.json({ enabled: state.enabled }));
  } catch {
    return protectOidcResponse(NextResponse.json({ enabled: false }));
  }
}
