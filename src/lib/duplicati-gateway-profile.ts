import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { db, ensureDatabaseInitialized } from '@/lib/db';
import { isProvisionalServerId } from '@/lib/duplicati-identity';

export interface GatewayProfile {
  id: string;
  serverId: string;
  apiUrl: string;
  certificateFile: string;
  keyFile: string;
}

function validProfile(value: unknown): value is GatewayProfile {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<GatewayProfile>;
  if (typeof p.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(p.id) ||
      typeof p.serverId !== 'string' || !p.serverId || isProvisionalServerId(p.serverId) ||
      typeof p.apiUrl !== 'string' || typeof p.certificateFile !== 'string' ||
      typeof p.keyFile !== 'string' || !isAbsolute(p.certificateFile) || !isAbsolute(p.keyFile)) return false;
  try {
    const url = new URL(p.apiUrl);
    return url.protocol === 'https:' && !url.username && !url.password &&
      url.pathname === '/' && !url.search && !url.hash;
  } catch {
    return false;
  }
}

// Deployment-controlled configuration. The web API never accepts a certificate path or arbitrary origin.
export function gatewayProfiles(): GatewayProfile[] {
  const configFile = process.env.DUPLICATI_GATEWAY_PROFILES_FILE;
  if (!configFile) return [];
  try {
    if (!isAbsolute(configFile)) throw new Error();
    const data: unknown = JSON.parse(readFileSync(configFile, 'utf8'));
    if (!Array.isArray(data) || !data.every(validProfile)) throw new Error();
    if (new Set(data.map(p => p.id)).size !== data.length ||
        new Set(data.map(p => new URL(p.apiUrl).origin)).size !== data.length) throw new Error();
    return data.map(p => ({ ...p, apiUrl: new URL(p.apiUrl).origin }));
  } catch {
    throw new Error('Duplicati gateway profile configuration is invalid or unreadable.');
  }
}

export async function getGatewayProfileId(serverId: string): Promise<string | null> {
  await ensureDatabaseInitialized();
  const row = db.prepare('SELECT gateway_profile FROM servers WHERE id = ?')
    .get(serverId) as { gateway_profile: string | null } | undefined;
  return row?.gateway_profile ?? null;
}

export async function getGatewayProfile(serverId: string): Promise<GatewayProfile | null> {
  const id = await getGatewayProfileId(serverId);
  if (id === null) return null;
  const profile = gatewayProfiles().find(p => p.id === id && p.serverId === serverId);
  if (!profile) throw new Error('Configured Duplicati gateway profile is unavailable.');
  return profile;
}

export async function setGatewayProfile(serverId: string, profileId: string | null): Promise<boolean> {
  await ensureDatabaseInitialized();
  if (profileId !== null && !gatewayProfiles().some(p => p.id === profileId && p.serverId === serverId)) {
    throw new Error('Gateway profile is not assigned to this server.');
  }
  // Clear the encrypted native password atomically when enabling gateway authentication.
  const result = profileId === null
    ? db.prepare('UPDATE servers SET gateway_profile = NULL WHERE id = ?').run(serverId)
    : db.prepare("UPDATE servers SET gateway_profile = ?, server_password = '' WHERE id = ?").run(profileId, serverId);
  return result.changes === 1;
}
