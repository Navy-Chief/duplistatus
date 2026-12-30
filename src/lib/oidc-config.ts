import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export const OIDC_CALLBACK_PATH = '/api/auth/oidc/callback';
export const OIDC_BINDING_COOKIE = '__Host-duplistatus-oidc';
export const OIDC_TRANSACTION_SECONDS = 300;

export interface OidcDeployment {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  signingAlgorithm: 'ES256' | 'RS256' | 'PS256';
  sessionSeconds: number;
  fingerprint: string;
}

export function hashOidcValue(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function strictHttpsUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid OIDC HTTPS URL');
  }
  return url;
}

// The deployment owns the issuer, callback and secret file. The web API can
// enable or disable this profile but cannot change its destination or secrets.
export function readOidcDeployment(): OidcDeployment {
  try {
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error();
    const path = process.env.DUPLISTATUS_OIDC_CONFIG_FILE;
    if (!path || !isAbsolute(path)) throw new Error();
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!data || typeof data !== 'object') throw new Error();
    const v = data as Record<string, unknown>;
    if (typeof v.issuer !== 'string' || typeof v.clientId !== 'string' || !v.clientId.trim() ||
        typeof v.redirectUri !== 'string' || typeof v.clientSecretFile !== 'string' || !isAbsolute(v.clientSecretFile)) {
      throw new Error();
    }
    const issuerUrl = strictHttpsUrl(v.issuer);
    const callback = strictHttpsUrl(v.redirectUri);
    if (callback.pathname !== OIDC_CALLBACK_PATH) throw new Error();
    // The issuer identifier is compared exactly, including its path and any trailing slash.
    const issuer = v.issuer;
    if (issuerUrl.href !== issuer && !(issuerUrl.pathname === '/' && issuerUrl.origin === issuer)) throw new Error();
    const signingAlgorithm = v.signingAlgorithm ?? 'ES256';
    if (signingAlgorithm !== 'ES256' && signingAlgorithm !== 'RS256' && signingAlgorithm !== 'PS256') throw new Error();
    const hours = v.sessionHours ?? 8;
    if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 2160) throw new Error();
    const clientSecret = readFileSync(v.clientSecretFile, 'utf8').replace(/\r?\n$/, '');
    if (!clientSecret || /[\r\n\0]/.test(clientSecret)) throw new Error();
    const sessionSeconds = hours * 3600;
    const fingerprint = hashOidcValue(JSON.stringify([issuer, v.clientId, callback.href, signingAlgorithm, sessionSeconds, clientSecret]));
    return { issuer, clientId: v.clientId, clientSecret, redirectUri: callback.href, signingAlgorithm, sessionSeconds, fingerprint };
  } catch {
    throw new Error('OIDC deployment configuration is invalid or unavailable');
  }
}

// Preserve safe application deep links while rejecting external URLs and
// authentication/API loop destinations. The validated path is bound to state.
export function oidcReturnPath(value: string | null | undefined, redirectUri: string): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') || Array.from(value).some((character) => character.charCodeAt(0) <= 32)) return '/';
  try {
    const target = new URL(value, redirectUri);
    if (target.origin !== new URL(redirectUri).origin || /^\/(?:login|api)(?:\/|$)/.test(target.pathname)) return '/';
    return target.pathname + target.search + target.hash;
  } catch {
    return '/';
  }
}
