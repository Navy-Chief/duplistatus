"use client";

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { authenticatedRequestWithRecovery } from '@/lib/client-session-csrf';
import { AUTOMATIC_COLLECTION_INTERVALS, parseAutomaticCollectionConfig, type AutomaticCollectionConfig, type AutomaticCollectionInterval } from '@/lib/automatic-collection-config';

const SETTINGS_URL = '/api/configuration/automatic-collection';

export function AutomaticCollectionSettings() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<AutomaticCollectionConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const response = await authenticatedRequestWithRecovery(SETTINGS_URL);
        if (!response.ok) throw new Error();
        const config = parseAutomaticCollectionConfig(await response.json());
        if (!config) throw new Error();
        if (active) setSettings(config);
      } catch {
        if (active) setError(t("Could not load automatic collection settings"));
      }
    }
    void load();
    return () => { active = false; };
  }, [t]);

  async function save() {
    if (!settings || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await authenticatedRequestWithRecovery(SETTINGS_URL, {
        method: 'PATCH', body: JSON.stringify(settings),
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      const config = parseAutomaticCollectionConfig(data);
      if (!config) throw new Error();
      setSettings(config);
      if (data.scheduleReloaded === true) {
        setNotice(t("Automatic collection settings saved"));
      } else {
        setError(t("Settings saved, but the background service could not reload. Save again or restart the service."));
      }
    } catch {
      setError(t("Could not save automatic collection settings"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card variant="modern">
      <CardHeader><CardTitle>{t("Automatic backup collection")}</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {t("Automatically retrieve backup history and schedules from registered gateway-authenticated Duplicati servers. Disabled by default.")}
        </p>
        <div className="flex items-center gap-3">
          <Switch id="automatic-collection-enabled" checked={settings?.enabled === true}
            disabled={!settings || saving}
            onCheckedChange={enabled => setSettings(current => current ? { ...current, enabled } : null)} />
          <Label htmlFor="automatic-collection-enabled">{t("Enable automatic collection")}</Label>
        </div>
        <div className="space-y-1 max-w-xs">
          <Label htmlFor="automatic-collection-interval">{t("Collection interval")}</Label>
          <Select value={settings ? String(settings.intervalMinutes) : undefined}
            disabled={!settings || saving}
            onValueChange={value => setSettings(current => current ? { ...current, intervalMinutes: Number(value) as AutomaticCollectionInterval } : null)}>
            <SelectTrigger id="automatic-collection-interval"><SelectValue /></SelectTrigger>
            <SelectContent>
              {AUTOMATIC_COLLECTION_INTERVALS.map(minutes => (
                <SelectItem key={minutes} value={String(minutes)}>{t("{{minutes}} minutes", { minutes })}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button disabled={!settings || saving} onClick={() => void save()}>{t("Save")}</Button>
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}
