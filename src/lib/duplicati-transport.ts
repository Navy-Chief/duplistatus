export type DuplicatiProtocol = 'http' | 'https';

export interface DuplicatiEndpoint {
  hostname: string;
  port: number;
  protocol: DuplicatiProtocol;
}

export function isDuplicatiProtocol(value: unknown): value is DuplicatiProtocol {
  return value === 'https' || value === 'http';
}

// Stored server URLs may include a UI path, but API calls use the same origin.
export function parseDuplicatiServerUrl(value: string): DuplicatiEndpoint | null {
  try {
    const url = new URL(value);
    const protocol = url.protocol.slice(0, -1);
    if (!isDuplicatiProtocol(protocol) || url.username || url.password || !url.hostname) {
      return null;
    }
    return {
      hostname: url.hostname,
      port: Number(url.port || (protocol === 'https' ? 443 : 80)),
      protocol,
    };
  } catch {
    return null;
  }
}
