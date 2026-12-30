import { randomBytes } from 'node:crypto';
import { db, dbOps, ensureDatabaseInitialized } from '@/lib/db';
import { encryptData, decryptData } from '@/lib/secrets';
import { createSession } from '@/lib/session-csrf';
import { hashOidcValue, OIDC_TRANSACTION_SECONDS, readOidcDeployment, type OidcDeployment } from '@/lib/oidc-config';

const CONFIG_KEY = 'oidc_authentication';
const CODE_RETENTION_SECONDS = 24 * 60 * 60;
const RANDOM_VALUE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface OidcState {
  enabled: boolean;
  generation: string;
}

interface OidcTransaction {
  state: string;
  browserBinding: string;
  nonce: string;
  verifier: string;
}

interface ConsumedTransaction {
  nonce: string;
  verifier: string;
  generation: string;
  linkUserId?: string;
  returnPath?: string;
}

function randomValue(): string {
  return randomBytes(32).toString('base64url');
}

function readState(): OidcState {
  const row = db.prepare('SELECT value FROM configurations WHERE key = ?').get(CONFIG_KEY) as { value: string } | undefined;
  if (!row) return { enabled: false, generation: '' };
  const value = JSON.parse(row.value) as Partial<OidcState>;
  if (typeof value.enabled !== 'boolean' || typeof value.generation !== 'string') throw new Error('Invalid OIDC state');
  return { enabled: value.enabled, generation: value.generation };
}

export async function getOidcState(): Promise<OidcState> {
  await ensureDatabaseInitialized();
  return readState();
}

export async function setOidcEnabled(enabled: boolean): Promise<void> {
  await ensureDatabaseInitialized();
  db.transaction(() => {
    const current = readState();
    if (current.enabled === enabled) return;
    const next: OidcState = { enabled, generation: randomValue() };
    db.prepare('INSERT OR REPLACE INTO configurations (key, value) VALUES (?, ?)').run(CONFIG_KEY, JSON.stringify(next));
    db.prepare('DELETE FROM oidc_transactions').run();
    db.prepare('DELETE FROM oidc_link_requests').run();
    // Disabling OIDC invalidates existing OIDC sessions without affecting local sessions.
    if (!enabled) db.prepare("DELETE FROM sessions WHERE auth_method = 'oidc'").run();
  }).immediate();
}

function cleanup(now: number): void {
  db.prepare('DELETE FROM oidc_transactions WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM oidc_consumed_codes WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM oidc_link_requests WHERE expires_at <= ?').run(now);
}

export async function beginOidcTransaction(config: OidcDeployment, browserSession: string | null, linkUserId?: string, returnPath?: string): Promise<OidcTransaction> {
  await ensureDatabaseInitialized();
  const transaction: OidcTransaction = {
    state: randomValue(), browserBinding: randomValue(), nonce: randomValue(), verifier: randomValue()
  };
  const payload = encryptData(JSON.stringify({ nonce: transaction.nonce, verifier: transaction.verifier, linkUserId, returnPath }));
  db.transaction(() => {
    const current = readState();
    if (!current.enabled) throw new Error('OIDC is disabled');
    if (linkUserId && !eligibleLocalSession(browserSession, linkUserId)) throw new Error('Local session required');
    const now = Date.now();
    cleanup(now);
    db.prepare(`
      INSERT INTO oidc_transactions
      (state_hash, browser_hash, session_hash, config_hash, generation, encrypted_payload, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      hashOidcValue(transaction.state), hashOidcValue(transaction.browserBinding),
      browserSession ? hashOidcValue(browserSession) : null, config.fingerprint, current.generation,
      payload, now + OIDC_TRANSACTION_SECONDS * 1000
    );
  }).immediate();
  return transaction;
}

// Claim both the initiating transaction and the provider code before the token
// request. An unsuccessful, interrupted or ambiguous exchange is never retried.
export async function consumeOidcTransaction(
  config: OidcDeployment, state: string, browserBinding: string, browserSession: string | null, code: string | null
): Promise<ConsumedTransaction | null> {
  if (!RANDOM_VALUE_PATTERN.test(state) || !RANDOM_VALUE_PATTERN.test(browserBinding)) return null;
  await ensureDatabaseInitialized();
  const claimed = db.transaction(() => {
    const now = Date.now();
    cleanup(now);
    const current = readState();
    if (!current.enabled) return null;
    const row = db.prepare(`
      DELETE FROM oidc_transactions
      WHERE state_hash = ? AND browser_hash = ? AND session_hash IS ?
        AND config_hash = ? AND generation = ? AND expires_at > ?
      RETURNING encrypted_payload, generation
    `).get(
      hashOidcValue(state), hashOidcValue(browserBinding), browserSession ? hashOidcValue(browserSession) : null,
      config.fingerprint, current.generation, now
    ) as { encrypted_payload: string; generation: string } | undefined;
    if (!row) return null;
    if (code) {
      const codeHash = hashOidcValue(JSON.stringify([config.issuer, config.clientId, code]));
      const inserted = db.prepare('INSERT OR IGNORE INTO oidc_consumed_codes (code_hash, expires_at) VALUES (?, ?)')
        .run(codeHash, now + CODE_RETENTION_SECONDS * 1000);
      if (inserted.changes !== 1) return null;
    }
    return row;
  }).immediate();
  // Decryption is deliberately outside the transaction. Even if it fails, the
  // transaction and code remain consumed.
  if (!claimed) return null;
  const payload = JSON.parse(decryptData(claimed.encrypted_payload)) as { nonce: string; verifier: string; linkUserId?: string; returnPath?: string };
  if (!RANDOM_VALUE_PATTERN.test(payload.nonce) || !RANDOM_VALUE_PATTERN.test(payload.verifier)) return null;
  return { ...payload, generation: claimed.generation };
}

export async function createOidcLocalSession(
  config: OidcDeployment, generation: string, subject: string, oldSession: string | null, ipAddress: string, userAgent: string
): Promise<{ sessionId: string; userId: string; username: string; isAdmin: boolean } | null> {
  await ensureDatabaseInitialized();
  return db.transaction(() => {
    const current = readState();
    if (!current.enabled || current.generation !== generation || readOidcDeployment().fingerprint !== config.fingerprint) return null;
    // Only a verified, administrator-approved issuer/subject association resolves a user.
    const user = db.prepare(`
      SELECT u.id, u.username, u.is_admin, u.must_change_password, u.locked_until
      FROM oidc_identities i JOIN users u ON u.id = i.user_id
      WHERE i.issuer = ? AND i.subject = ?
    `).get(config.issuer, subject) as {
      id: string; username: string; is_admin: number; must_change_password: number; locked_until: string | null
    } | undefined;
    if (!user || user.must_change_password || (user.locked_until && new Date(user.locked_until).getTime() > Date.now())) return null;
    const sessionId = createSession(user.id, ipAddress, userAgent, { authMethod: 'oidc', durationSeconds: config.sessionSeconds });
    if (oldSession) dbOps.deleteSession.run(oldSession);
    dbOps.updateUserLoginInfo.run(ipAddress, user.id);
    return { sessionId, userId: user.id, username: user.username, isAdmin: Boolean(user.is_admin) };
  }).immediate();
}

const LINK_REQUEST_MS = 15 * 60 * 1000;

interface LinkRequest {
  id: string;
  user_id: string;
  issuer: string;
  subject: string;
  config_hash: string;
  generation: string;
  expires_at: number;
}

function eligibleLocalSession(sessionId: string | null, userId: string): boolean {
  if (!sessionId) return false;
  const row = db.prepare(`
    SELECT s.expires_at, u.must_change_password, u.locked_until
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND u.id = ? AND s.auth_method = 'local'
  `).get(sessionId, userId) as {
    expires_at: string; must_change_password: number; locked_until: string | null
  } | undefined;
  return Boolean(row && !row.must_change_password && new Date(row.expires_at).getTime() > Date.now() &&
    (!row.locked_until || new Date(row.locked_until).getTime() <= Date.now()));
}

export async function canRequestOidcLink(sessionId: string | null, userId: string): Promise<boolean> {
  await ensureDatabaseInitialized();
  return eligibleLocalSession(sessionId, userId) &&
    !db.prepare('SELECT 1 FROM oidc_identities WHERE user_id = ?').get(userId);
}

export async function recordOidcLinkRequest(
  config: OidcDeployment, generation: string, subject: string, sessionId: string | null, userId: string
): Promise<boolean> {
  await ensureDatabaseInitialized();
  return db.transaction(() => {
    const current = readState();
    if (!current.enabled || current.generation !== generation || readOidcDeployment().fingerprint !== config.fingerprint ||
        !eligibleLocalSession(sessionId, userId)) return false;
    if (db.prepare('SELECT 1 FROM oidc_identities WHERE user_id = ? OR (issuer = ? AND subject = ?)')
      .get(userId, config.issuer, subject)) return false;
    db.prepare(`
      INSERT INTO oidc_link_requests (id, user_id, issuer, subject, config_hash, generation, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET id = excluded.id, issuer = excluded.issuer,
        subject = excluded.subject, config_hash = excluded.config_hash,
        generation = excluded.generation, expires_at = excluded.expires_at
    `).run(randomValue(), userId, config.issuer, subject, config.fingerprint, generation, Date.now() + LINK_REQUEST_MS);
    return true;
  }).immediate();
}

export async function listOidcAssociations(userId?: string) {
  await ensureDatabaseInitialized();
  const current = readState();
  const filters = userId ? ' AND u.id = ?' : '';
  const args = userId ? [userId] : [];
  let fingerprint = '';
  try { fingerprint = readOidcDeployment().fingerprint; } catch { /* Recovery remains available. */ }
  const identities = db.prepare(`
    SELECT u.id AS userId, u.username, i.issuer, i.subject
    FROM oidc_identities i JOIN users u ON u.id = i.user_id WHERE 1 = 1${filters}
    ORDER BY u.username
  `).all(...args);
  const pending = db.prepare(`
    SELECT u.id AS userId, u.username, r.id AS requestId, r.issuer, r.subject, r.expires_at AS expiresAt
    FROM oidc_link_requests r JOIN users u ON u.id = r.user_id
    WHERE r.expires_at > ? AND r.generation = ? AND r.config_hash = ?${filters} ORDER BY u.username
  `).all(Date.now(), current.generation, fingerprint, ...args);
  return { identities, pending };
}

// Maintain an independent, unassociated local administrator for provider outages.
export function wouldRemoveRecoveryAdmin(userId: string): boolean {
  const target = db.prepare(`
    SELECT EXISTS (SELECT 1 FROM oidc_identities i WHERE i.user_id = u.id) AS linked
    FROM users u WHERE u.id = ? AND u.is_admin = 1
  `).get(userId) as { linked: number } | undefined;
  if (!target) return false;
  if (!db.prepare('SELECT 1 FROM users WHERE id <> ? AND is_admin = 1').get(userId)) return true;
  return !target.linked && !db.prepare(`
    SELECT 1 FROM users u WHERE u.id <> ? AND u.is_admin = 1
      AND NOT EXISTS (SELECT 1 FROM oidc_identities i WHERE i.user_id = u.id)
  `).get(userId);
}

type LinkResult = { status: 'ok'; username: string } | { status: 'not_found' | 'conflict' | 'recovery_required' };
interface AssociationTarget {
  id: string;
  username: string;
  is_admin: number;
  must_change_password: number;
  locked_until: string | null;
}

function isAssociationTargetEligible(user: AssociationTarget): boolean {
  return !user.must_change_password &&
    !(user.locked_until && new Date(user.locked_until).getTime() > Date.now());
}

export async function listAdminOidcAssociationTargets() {
  await ensureDatabaseInitialized();
  const users = db.prepare(`
    SELECT id, username, is_admin, must_change_password, locked_until FROM users u
    WHERE NOT EXISTS (SELECT 1 FROM oidc_identities i WHERE i.user_id = u.id)
    ORDER BY username
  `).all() as AssociationTarget[];
  return users.filter(user => isAssociationTargetEligible(user) && !wouldRemoveRecoveryAdmin(user.id))
    .map(user => ({ userId: user.id, username: user.username, isAdmin: Boolean(user.is_admin) }));
}

function insertOidcAssociation(userId: string, issuer: string, subject: string, username: string): LinkResult {
  if (wouldRemoveRecoveryAdmin(userId)) return { status: 'recovery_required' };
  const inserted = db.prepare('INSERT OR IGNORE INTO oidc_identities (issuer, subject, user_id) VALUES (?, ?, ?)')
    .run(issuer, subject, userId);
  if (inserted.changes !== 1) return { status: 'conflict' };
  db.prepare('DELETE FROM oidc_link_requests WHERE user_id = ? OR (issuer = ? AND subject = ?)').run(userId, issuer, subject);
  return { status: 'ok', username };
}

// An administrator can pre-authorize a specific subject obtained from the
// identity provider's authoritative directory. This is an access grant, not
// proof of authentication: the first (and every) SSO login still requires the
// exact issuer/subject in a cryptographically verified ID token.
export async function associateOidcIdentity(userId: string, issuer: string, subject: string): Promise<LinkResult> {
  await ensureDatabaseInitialized();
  return db.transaction((): LinkResult => {
    const current = readState();
    const config = readOidcDeployment();
    if (!current.enabled || issuer !== config.issuer || !isValidOidcSubject(subject)) {
      return { status: 'conflict' };
    }
    const user = dbOps.getUserById.get(userId) as AssociationTarget | undefined;
    if (!user) return { status: 'not_found' };
    if (!isAssociationTargetEligible(user)) return { status: 'conflict' };
    return insertOidcAssociation(userId, config.issuer, subject, user.username);
  }).immediate();
}

export function isValidOidcSubject(subject: string): boolean {
  // OIDC subject identifiers are case-sensitive ASCII strings, at most 255 characters.
  // Preserve the precise identifier, and reject accidental surrounding whitespace.
  return subject === subject.trim() && /^[\x20-\x7e]{1,255}$/.test(subject);
}


export async function approveOidcLink(userId: string, requestId: string): Promise<LinkResult> {
  await ensureDatabaseInitialized();
  return db.transaction((): LinkResult => {
    const current = readState();
    const pending = db.prepare('SELECT * FROM oidc_link_requests WHERE user_id = ? AND id = ?')
      .get(userId, requestId) as LinkRequest | undefined;
    const user = dbOps.getUserById.get(userId) as { username: string; must_change_password: number; locked_until: string | null } | undefined;
    if (!pending || !user || pending.expires_at <= Date.now()) return { status: 'not_found' };
    if (!current.enabled || current.generation !== pending.generation || readOidcDeployment().fingerprint !== pending.config_hash ||
        user.must_change_password || (user.locked_until && new Date(user.locked_until).getTime() > Date.now())) return { status: 'conflict' };
    return insertOidcAssociation(userId, pending.issuer, pending.subject, user.username);
  }).immediate();
}

export async function revokeOidcLink(userId: string): Promise<LinkResult> {
  await ensureDatabaseInitialized();
  return db.transaction((): LinkResult => {
    const user = dbOps.getUserById.get(userId) as { username: string } | undefined;
    if (!user) return { status: 'not_found' };
    db.prepare('DELETE FROM oidc_identities WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM oidc_link_requests WHERE user_id = ?').run(userId);
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND auth_method = 'oidc'").run(userId);
    // Cancel outstanding grants and consumed-but-not-yet-completed callbacks.
    const current = readState();
    db.prepare('INSERT OR REPLACE INTO configurations (key, value) VALUES (?, ?)')
      .run(CONFIG_KEY, JSON.stringify({ ...current, generation: randomValue() }));
    db.prepare('DELETE FROM oidc_transactions').run();
    db.prepare('DELETE FROM oidc_link_requests').run();
    return { status: 'ok', username: user.username };
  }).immediate();
}

export async function rejectOidcLink(userId: string, requestId: string): Promise<LinkResult> {
  await ensureDatabaseInitialized();
  return db.transaction((): LinkResult => {
    const user = dbOps.getUserById.get(userId) as { username: string } | undefined;
    if (!user) return { status: 'not_found' };
    const deleted = db.prepare('DELETE FROM oidc_link_requests WHERE user_id = ? AND id = ?')
      .run(userId, requestId);
    return deleted.changes === 1 ? { status: 'ok', username: user.username } : { status: 'not_found' };
  }).immediate();
}
