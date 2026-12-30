import { NextRequest, NextResponse } from 'next/server';
import { withCSRF } from '@/lib/csrf-middleware';
import { requireAuth } from '@/lib/auth-middleware';
import { getServerAccess, serverAllowed } from '@/lib/server-access';
import { getGatewayProfile } from '@/lib/duplicati-gateway-profile';
import { gatewayRequest, isGatewayInventory } from '@/lib/duplicati-gateway-client';
import { createDuplicatiConnection, DUPLICATI_LOGIN_ENDPOINT, makeDuplicatiRequest } from '@/lib/duplicati-client';
import { parseDuplicatiServerUrl } from '@/lib/duplicati-transport';

export const POST = withCSRF(requireAuth(async (request: NextRequest, auth) => {
  try {
    const { server_url, serverId } = await request.json();
    if (typeof serverId === 'string') {
      if (!serverAllowed(getServerAccess(auth), serverId)) {
        return NextResponse.json({ error: 'Server not found' }, { status: 404 });
      }
      try {
        const gateway = await getGatewayProfile(serverId);
        if (gateway) {
          const response = await gatewayRequest(gateway, '/api/v1/backups');
          const success = response.ok && isGatewayInventory(await response.json());
          return NextResponse.json({ success, message: success ? 'Connection successful' : 'Gateway authentication or inventory request failed' });
        }
      } catch (error) {
        return NextResponse.json({ success: false, message: error instanceof Error ? error.message : 'Gateway connection failed' });
      }
    }
    if (typeof server_url !== 'string' || !server_url.trim()) {
      return NextResponse.json({ error: 'Server URL is required' }, { status: 400 });
    }

    const endpoint = parseDuplicatiServerUrl(server_url);
    if (!endpoint) {
      return NextResponse.json({ error: 'Invalid HTTP or HTTPS server URL' }, { status: 400 });
    }

    try {
      const connection = createDuplicatiConnection(endpoint.hostname, endpoint.port, endpoint.protocol);
      const response = await makeDuplicatiRequest(`${connection.baseUrl}${DUPLICATI_LOGIN_ENDPOINT}`, {
        ...connection.requestOptions,
        method: 'POST',
        body: JSON.stringify({ Password: 'x', RememberMe: true }),
      });

      if (response.status === 401) {
        const data = await response.json();
        // An anonymous 401 establishes connectivity. Retain compatibility with
        // versions returning a non-JSON authentication error.
        if (data === null || typeof data === 'string' ||
          (typeof data === 'object' && 'Error' in data && 'Code' in data &&
            data.Error === 'Failed to log in' && data.Code === 401)) {
          return NextResponse.json({ success: true, message: 'Connection successful' });
        }
      }

      return NextResponse.json({ success: false, message: `Server responded with status ${response.status}` });
    } catch (error) {
      return NextResponse.json({
        success: false,
        message: error instanceof Error ? error.message : 'Connection failed',
      });
    }
  } catch {
    return NextResponse.json({ error: 'Failed to test connection' }, { status: 500 });
  }
}));
