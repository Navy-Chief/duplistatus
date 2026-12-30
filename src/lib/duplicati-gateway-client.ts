import { readFileSync } from 'node:fs';
import { makeDuplicatiRequest, type DuplicatiRequestOptions, type DuplicatiRequestResponse, type DuplicatiConnection } from '@/lib/duplicati-client';
import type { GatewayProfile } from '@/lib/duplicati-gateway-profile';

// The request is constructed from the deployment-controlled origin, never a caller-supplied URL.
export async function gatewayRequest(profile: GatewayProfile, path: string, options: DuplicatiRequestOptions = {}): Promise<DuplicatiRequestResponse> {
  const endpoint = new URL(path, profile.apiUrl);
  if (endpoint.origin !== profile.apiUrl || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
    throw new Error('Duplicati gateway request does not match the configured HTTPS origin.');
  }
  let identity: { cert: Buffer; key: Buffer };
  try {
    identity = { cert: readFileSync(profile.certificateFile), key: readFileSync(profile.keyFile) };
  } catch {
    throw new Error('Duplicati gateway client identity is unavailable.');
  }
  try {
    return await makeDuplicatiRequest(endpoint.href, { ...options, headers: { Accept: 'application/json', 'Content-Type': 'application/json' } }, identity);
  } catch (error) {
    if (error instanceof Error && /^(TLS certificate verification failed|Duplicati connection failed|Duplicati server redirected)/.test(error.message)) {
      throw error;
    }
    throw new Error('Duplicati gateway TLS request failed.');
  }
}

export function isGatewayInventory(value: unknown): boolean {
  return Array.isArray(value) && value.every(entry =>
    entry && typeof entry === 'object' && entry.Backup &&
    typeof entry.Backup.Name === 'string' &&
    ((typeof entry.Backup.ID === 'string' && entry.Backup.ID.length > 0) ||
      (typeof entry.Backup.ID === 'number' && Number.isFinite(entry.Backup.ID)))
  );
}

export function createGatewayConnection(profile: GatewayProfile): DuplicatiConnection {
  return {
    baseUrl: profile.apiUrl,
    protocol: 'https',
    requestOptions: {},
    request: (path, options) => gatewayRequest(profile, path, options),
  };
}
