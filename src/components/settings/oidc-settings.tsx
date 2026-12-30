'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction
} from '@/components/ui/alert-dialog';
import { getCSRFToken } from '@/lib/client-session-csrf';
import { useEffectiveFormatLocale } from '@/contexts/config-context';
import { formatDateTime } from '@/lib/date-format';

const ACCOUNT_URL = '/api/auth/oidc/link';
const SETTINGS_URL = '/api/configuration/oidc';
const MANAGE_URL = '/api/configuration/oidc/identities';

interface Identity {
  userId: string;
  username: string;
  issuer: string;
  subject: string;
}

interface PendingIdentity extends Identity {
  requestId: string;
  expiresAt: number;
}

interface AssociationTarget {
  userId: string;
  username: string;
  isAdmin: boolean;
}

interface Associations {
  identities: Identity[];
  pending: PendingIdentity[];
  eligibleUsers?: AssociationTarget[];
}

interface Account extends Associations {
  enabled: boolean;
  canRequest: boolean;
}

interface Configuration {
  enabled: boolean;
  configured: boolean;
  issuer?: string;
  clientId?: string;
  redirectUri?: string;
  signingAlgorithm?: string;
  sessionHours?: number;
}

type Confirmation =
  | { action: 'disable' }
  | { action: 'approve' | 'reject'; identity: PendingIdentity }
  | { action: 'revoke' | 'associate'; identity: Identity };

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', credentials: 'include' });
  if (!response.ok) throw new Error('OIDC settings request failed');
  return response.json() as Promise<T>;
}

// Use the existing session/CSRF helper, but never automatically repeat a
// password submission, identity approval, revocation or configuration mutation.
async function mutate(url: string, method: 'POST' | 'PATCH', body: object): Promise<Response> {
  const token = await getCSRFToken();
  return fetch(url, {
    method, credentials: 'include', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
    body: JSON.stringify(body)
  });
}

function IdentityDetails({ identity }: { identity: Identity }) {
  const { t } = useTranslation();
  return (
    <dl className="space-y-1 text-sm">
      <div><dt className="inline font-medium">{t("Issuer")} </dt><dd className="inline break-all text-muted-foreground">{identity.issuer}</dd></div>
      <div><dt className="inline font-medium">{t("Subject identifier")} </dt><dd className="inline break-all font-mono text-muted-foreground">{identity.subject}</dd></div>
    </dl>
  );
}

export function OidcSettings({ isAdmin, callbackResult }: { isAdmin: boolean; callbackResult: string | null }) {
  const { t } = useTranslation();
  const formatLocale = useEffectiveFormatLocale();
  const [account, setAccount] = useState<Account | null>(null);
  const [configuration, setConfiguration] = useState<Configuration | null>(null);
  const [associations, setAssociations] = useState<Associations | null>(null);
  const [password, setPassword] = useState('');
  const [associationUserId, setAssociationUserId] = useState('');
  const [associationSubject, setAssociationSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const own = await read<Account>(ACCOUNT_URL);
      setAccount(own);
      if (isAdmin) {
        const [settings, identities] = await Promise.all([
          read<Configuration>(SETTINGS_URL), read<Associations>(MANAGE_URL)
        ]);
        setConfiguration(settings);
        setAssociations(identities);
      }
    } catch {
      setAccount(null);
      setConfiguration(null);
      setAssociations(null);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => { void load(); }, [load]);

  async function refreshAfterMutation() {
    // Disabling OIDC or revoking the identity used by this session can log
    // the current administrator out. Recheck before displaying stale controls.
    const response = await fetch('/api/auth/me', { cache: 'no-store', credentials: 'include' });
    if (response.status === 401 || response.status === 403) {
      window.location.replace('/login?oidc=local-required');
      return;
    }
    if (!response.ok) throw new Error('Could not confirm session');
    const auth = await response.json() as { authenticated: boolean };
    if (!auth.authenticated) {
      window.location.replace('/login?oidc=local-required');
      return;
    }
    await load();
  }

  async function toggle(enabled: boolean) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await mutate(SETTINGS_URL, 'PATCH', { enabled });
      if (!response.ok) throw new Error('OIDC settings update failed');
      setNotice(enabled ? t("Single sign-on enabled") : t("Single sign-on disabled"));
      await refreshAfterMutation();
    } catch {
      setError(t("Could not update single sign-on settings"));
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function requestAssociation(event: FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await mutate(ACCOUNT_URL, 'POST', { currentPassword: password });
      setPassword('');
      if (!response.ok) {
        setError(response.status === 401 ? t("Current password is incorrect") :
          response.status === 429 ? t("Too many association attempts. Try again later.") :
          t("Could not start single sign-on association"));
        return;
      }
      const result = await response.json() as { authorizationUrl?: string };
      // The server verifies the provider destination; ensure navigation remains
      // an ordinary HTTPS URL even if the response is unexpectedly malformed.
      const destination = new URL(result.authorizationUrl ?? '');
      if (destination.protocol !== 'https:' || destination.username || destination.password) {
        throw new Error('Invalid OIDC authorization URL');
      }
      window.location.assign(destination.href);
    } catch {
      setPassword('');
      setError(t("Could not start single sign-on association"));
    } finally {
      setBusy(false);
    }
  }

  function requestAdminAssociation(event: FormEvent) {
    event.preventDefault();
    const target = associations?.eligibleUsers?.find(user => user.userId === associationUserId);
    if (!target || !configuration?.enabled || !configuration.issuer || !associationSubject || busy) return;
    setConfirmation({
      action: 'associate',
      identity: { userId: target.userId, username: target.username, issuer: configuration.issuer, subject: associationSubject }
    });
  }
  async function confirm() {
    const selected = confirmation;
    setConfirmation(null);
    if (!selected) return;
    if (selected.action === 'disable') {
      await toggle(false);
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await mutate(MANAGE_URL, 'PATCH', {
        action: selected.action,
        userId: selected.identity.userId,
        ...(selected.action === 'associate' ? { issuer: selected.identity.issuer, subject: selected.identity.subject } :
          (selected.action === 'approve' || selected.action === 'reject') ? { requestId: selected.identity.requestId } : {})
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        setError(body.errorCode === 'OIDC_RECOVERY_ADMIN_REQUIRED'
          ? t("At least one administrator must remain independent of single sign-on.")
          : t("Could not update the identity association. Refresh and try again."));
        await load();
        return;
      }
      if (selected.action === 'associate') {
        setAssociationUserId('');
        setAssociationSubject('');
      }
      setNotice(selected.action === 'associate' ? t("Identity association saved") :
        selected.action === 'approve' ? t("Identity association approved") :
        selected.action === 'reject' ? t("Association request rejected") : t("Identity association revoked"));
      await refreshAfterMutation();
    } catch {
      setError(t("Could not update the identity association. Refresh and try again."));
      await load();
    } finally {
      setBusy(false);
    }
  }

  const locked = busy || loading;
  const linked = account?.identities[0];
  const pending = account?.pending[0];
  const confirmationTitle = confirmation?.action === 'disable' ? t("Disable single sign-on?") :
    confirmation?.action === 'associate' ? t("Associate sign-on identity?") :
    confirmation?.action === 'approve' ? t("Approve identity association?") :
    confirmation?.action === 'reject' ? t("Reject association request?") : t("Revoke identity association?");

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{t("Single sign-on")}</h1>
        <Button variant="outline" size="sm" disabled={locked} onClick={() => void load()}>{t("Refresh")}</Button>
      </div>
      {callbackResult === 'failed' && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
        {t("Single sign-on failed. Try again or use your local password.")}
      </p>}
      {callbackResult === 'pending' && pending && <p role="status" className="rounded-md bg-muted p-3 text-sm">
        {t("Identity verified. Waiting for administrator approval.")}
      </p>}
      {loadFailed && <p role="alert" className="text-sm text-destructive">{t("Could not load single sign-on settings. Refresh to try again.")}</p>}
      {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="rounded-md bg-muted p-3 text-sm">{notice}</p>}

      {isAdmin && (
        <Card variant="modern">
          <CardHeader>
            <CardTitle>{t("OpenID Connect settings")}</CardTitle>
            <CardDescription>{t("The identity provider and client credentials are configured by your deployment.")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-3">
              <Switch id="oidc-enabled" checked={configuration?.enabled === true}
                disabled={locked || !configuration || (!configuration.configured && !configuration.enabled)}
                onCheckedChange={(enabled) => enabled ? void toggle(true) : setConfirmation({ action: 'disable' })} />
              <Label htmlFor="oidc-enabled">{t("Enable single sign-on")}</Label>
            </div>
            {configuration?.configured ? (
              <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[max-content_minmax(0,1fr)]">
                <dt>{t("Issuer")}</dt><dd className="break-all text-muted-foreground">{configuration.issuer}</dd>
                <dt>{t("Client ID")}</dt><dd className="break-all text-muted-foreground">{configuration.clientId}</dd>
                <dt>{t("Callback URL")}</dt><dd className="break-all text-muted-foreground">{configuration.redirectUri}</dd>
                <dt>{t("Signing algorithm")}</dt><dd className="text-muted-foreground">{configuration.signingAlgorithm}</dd>
                <dt>{t("Session lifetime (hours)")}</dt><dd className="text-muted-foreground">{configuration.sessionHours}</dd>
              </dl>
            ) : configuration && <p className="text-sm text-muted-foreground">{t("OpenID Connect deployment configuration is unavailable.")}</p>}
            <p className="text-sm text-muted-foreground">{t("Local password login remains available. Keep at least one local administrator independent of single sign-on.")}</p>
          </CardContent>
        </Card>
      )}

      <Card variant="modern">
        <CardHeader><CardTitle>{t("My single sign-on account")}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {loading && !account && <p className="text-sm text-muted-foreground">{t("Loading...")}</p>}
          {account && !account.enabled && <p className="text-sm text-muted-foreground">{t("Single sign-on is disabled.")}</p>}
          {linked && (
            <div className="space-y-2">
              <p className="font-medium text-sm">{t("Identity associated")}</p>
              <IdentityDetails identity={linked} />
              <p className="text-sm text-muted-foreground">{t("An administrator can revoke your association.")}</p>
            </div>
          )}
          {pending && (
            <div className="space-y-2">
              <p className="font-medium text-sm">{t("Waiting for administrator approval")}</p>
              <IdentityDetails identity={pending} />
              <p className="text-sm text-muted-foreground">{t("Request expires at")} {formatDateTime(new Date(pending.expiresAt).toISOString(), formatLocale)}</p>
            </div>
          )}
          {account?.enabled && !linked && !pending && <p className="text-sm">{t("No identity associated")}</p>}
          {account?.canRequest && (
            <form onSubmit={requestAssociation} className="space-y-3 max-w-md">
              <p className="text-sm text-muted-foreground">{t("Confirm your local password and sign in to your identity provider. An administrator must approve the verified identity.")}</p>
              <div className="space-y-2">
                <Label htmlFor="oidc-local-password">{t("Current Password")}</Label>
                <Input id="oidc-local-password" type="password" autoComplete="current-password" value={password}
                  onChange={(event) => setPassword(event.target.value)} required disabled={locked} />
              </div>
              <Button type="submit" disabled={locked || !password}>{pending ? t("Request association again") : t("Request identity association")}</Button>
            </form>
          )}
          {account?.enabled && !account.canRequest && !linked && !pending &&
            <p className="text-sm text-muted-foreground">{t("Sign in with your local password to request an association.")}</p>}
        </CardContent>
      </Card>

      {isAdmin && (
        <Card variant="modern">
          <CardHeader>
            <CardTitle>{t("Identity associations")}</CardTitle>
            <CardDescription>{t("Manage sign-on associations and verified user requests. Existing user and server permissions apply.")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {configuration?.enabled && configuration.configured && (
              <section className="space-y-3">
                <h2 className="text-sm font-semibold">{t("Administrator-managed association")}</h2>
                <p className="text-sm text-muted-foreground">{t("Select an existing local account and enter its exact subject identifier from the configured identity provider. The user can sign in directly with single sign-on.")}</p>
                <form onSubmit={requestAdminAssociation} className="space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="oidc-association-user">{t("Local user")}</Label>
                    <Select value={associationUserId} onValueChange={setAssociationUserId} disabled={locked || !associations?.eligibleUsers?.length}>
                      <SelectTrigger id="oidc-association-user">
                        <SelectValue placeholder={t("Select a local user")} />
                      </SelectTrigger>
                      <SelectContent>
                        {associations?.eligibleUsers?.map(user => (
                          <SelectItem key={user.userId} value={user.userId}>{user.username}{user.isAdmin ? ' (' + t("Admin") + ')' : ''}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {associations?.eligibleUsers?.length === 0 && (
                      <p className="text-xs text-muted-foreground">{t("No eligible local accounts. Create a user without a required password change, or unlock an existing user.")}</p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <Label>{t("Issuer")}</Label>
                    <p className="break-all text-sm text-muted-foreground">{configuration.issuer}</p>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="oidc-association-subject">{t("Subject identifier")}</Label>
                    <Input id="oidc-association-subject" value={associationSubject} maxLength={255}
                      onChange={e => setAssociationSubject(e.target.value)} disabled={locked || !associations?.eligibleUsers?.length} />
                    <p className="text-xs text-muted-foreground">{t("Use the authoritative subject identifier from the identity provider. The signed identity must match exactly at sign-in.")}</p>
                  </div>
                  <Button type="submit" disabled={locked || !associationUserId || !associationSubject || !associations?.eligibleUsers?.some(user => user.userId === associationUserId)}>{t("Associate identity")}</Button>
                </form>
              </section>
            )}
            <section className="space-y-3">
              <h2 className="text-sm font-semibold">{t("Pending requests")}</h2>
              {associations?.pending.length === 0 && <p className="text-sm text-muted-foreground">{t("No pending association requests")}</p>}
              {associations?.pending.map((identity) => (
                <div className="rounded-md border p-3 space-y-2" key={identity.requestId}>
                  <p className="font-medium">{identity.username}</p>
                  <IdentityDetails identity={identity} />
                  <p className="text-sm text-muted-foreground">{t("Request expires at")} {formatDateTime(new Date(identity.expiresAt).toISOString(), formatLocale)}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={locked || !configuration?.enabled} size="sm" onClick={() => setConfirmation({ action: 'approve', identity })}>{t("Approve")}</Button>
                    <Button disabled={locked} variant="outline" size="sm" onClick={() => setConfirmation({ action: 'reject', identity })}>{t("Reject")}</Button>
                  </div>
                </div>
              ))}
            </section>
            <section className="space-y-3">
              <h2 className="text-sm font-semibold">{t("Associated identities")}</h2>
              {associations?.identities.length === 0 && <p className="text-sm text-muted-foreground">{t("No associated identities")}</p>}
              {associations?.identities.map((identity) => (
                <div className="rounded-md border p-3 space-y-2" key={identity.userId}>
                  <p className="font-medium">{identity.username}</p>
                  <IdentityDetails identity={identity} />
                  <Button disabled={locked} variant="destructive" size="sm" onClick={() => setConfirmation({ action: 'revoke', identity })}>{t("Revoke association")}</Button>
                </div>
              ))}
            </section>
          </CardContent>
        </Card>
      )}

      <AlertDialog open={confirmation !== null} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmationTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation?.action === 'disable' ? t("Disabling single sign-on ends all single sign-on sessions and cancels pending requests. Local password login remains available.") :
                confirmation?.action === 'associate' ? t("Allow the exact configured issuer and subject to sign in to this local account. Confirm that the subject was obtained from the authoritative identity provider directory.") :
                confirmation?.action === 'approve' ? t("Allow this verified identity to sign in to the selected local account.") :
                confirmation?.action === 'reject' ? t("Reject this verified request. The user may request a new association.") :
                t("Revoking this identity ends its single sign-on sessions and cancels pending requests. Local password login remains available.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmation && confirmation.action !== 'disable' && (
            <div className="space-y-2"><p className="font-medium">{confirmation.identity.username}</p><IdentityDetails identity={confirmation.identity} /></div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={(event) => { event.preventDefault(); void confirm(); }}>{t("Confirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
