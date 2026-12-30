"use client";

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';
import { useConfiguration } from '@/contexts/configuration-context';
import { authenticatedRequestWithRecovery } from '@/lib/client-session-csrf';
import type { ServerAddress } from '@/lib/types';

type Profile = { id: string; serverId: string; apiUrl: string };
const SETTINGS_URL = '/api/configuration/duplicati-gateway';

export function DuplicatiGatewaySettings({ servers }: { servers: ServerAddress[] }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { refreshConfigSilently } = useConfiguration();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const response = await authenticatedRequestWithRecovery(SETTINGS_URL);
        if (!response.ok) throw new Error();
        const data = await response.json() as { profiles: Profile[] };
        if (active) setProfiles(data.profiles);
      } catch {
        if (active) setFailed(true);
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  const eligible = servers.filter(server => server.gatewayProfile || profiles.some(p => p.serverId === server.id));
  if (!eligible.length && !failed) return null;

  async function save(server: ServerAddress, profileId: string) {
    setBusy(true);
    try {
      const response = await authenticatedRequestWithRecovery(SETTINGS_URL, {
        method: 'PATCH', body: JSON.stringify({ serverId: server.id, profileId: profileId || null })
      });
      if (!response.ok) throw new Error();
      await refreshConfigSilently();
      setPending(previous => {
        const next = { ...previous };
        delete next[server.id];
        return next;
      });
      toast({ title: t("Duplicati authentication saved") });
    } catch {
      toast({ title: t("Could not save Duplicati authentication"), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  async function synchronize(serverId: string) {
    setBusy(true);
    try {
      const response = await authenticatedRequestWithRecovery('/api/backups/sync-schedule', {
        method: 'POST', body: JSON.stringify({ serverId })
      });
      const result = await response.json();
      if (!response.ok || !result.success || result.stats?.errors) throw new Error(result.error || t("Schedule synchronization failed"));
      await refreshConfigSilently();
      toast({ title: t("Schedule synchronization completed") });
    } catch (error) {
      toast({ title: t("Schedule synchronization failed"), description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card variant="modern">
      <CardHeader><CardTitle>{t("Duplicati Gateway Authentication")}</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {failed && <p role="alert">{t("Gateway profiles are unavailable.")}</p>}
        {eligible.map(server => {
          const available = profiles.filter(profile => profile.serverId === server.id);
          const selected = pending[server.id] ?? server.gatewayProfile ?? '';
          const profile = available.find(p => p.id === selected);
          return (
            <div key={server.id} className="space-y-2 border-b pb-4">
              <Label htmlFor={'gateway-' + server.id}>{server.alias || server.name}</Label>
              <div className="flex flex-wrap items-center gap-2">
                <select id={'gateway-' + server.id} className="rounded-md border bg-background p-2 text-sm"
                  disabled={busy} value={selected}
                  onChange={event => setPending(previous => ({ ...previous, [server.id]: event.target.value }))}>
                  <option value="">{t("Native password authentication")}</option>
                  {server.gatewayProfile && !available.some(p => p.id === server.gatewayProfile) &&
                    <option value={server.gatewayProfile}>{t("Unavailable gateway profile")}</option>}
                  {available.map(p => <option key={p.id} value={p.id}>{p.id} — {t("Gateway mTLS")}</option>)}
                </select>
                <Button disabled={busy || selected === (server.gatewayProfile ?? '')} onClick={() => save(server, selected)}>
                  {t("Save authentication")}
                </Button>
                {server.gatewayProfile && <Button variant="outline" disabled={busy} onClick={() => synchronize(server.id)}>
                  {t("Synchronize schedules")}
                </Button>}
              </div>
              {profile && <p className="text-sm text-muted-foreground">{t("Gateway API address")}: {profile.apiUrl}</p>}
              {selected && selected !== (server.gatewayProfile ?? '') &&
                <p className="text-sm text-muted-foreground">{t("Enabling gateway authentication removes the stored Duplicati password. The browser management address is retained.")}</p>}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
