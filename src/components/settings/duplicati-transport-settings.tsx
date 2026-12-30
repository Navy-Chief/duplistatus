"use client";

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/use-toast';
import { authenticatedRequestWithRecovery } from '@/lib/client-session-csrf';

const SETTINGS_URL = '/api/configuration/duplicati-transport';

export function DuplicatiTransportSettings() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [required, setRequired] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const response = await authenticatedRequestWithRecovery(SETTINGS_URL);
        if (!response.ok) throw new Error('Could not load Duplicati transport settings');
        const data = await response.json();
        if (typeof data.requireHttps !== 'boolean') throw new Error('Invalid transport settings');
        if (active) setRequired(data.requireHttps);
      } catch {
        if (active) setLoadFailed(true);
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  async function save(next: boolean) {
    setSaving(true);
    try {
      const response = await authenticatedRequestWithRecovery(SETTINGS_URL, {
        method: 'PATCH',
        body: JSON.stringify({ requireHttps: next }),
      });
      if (!response.ok) throw new Error('Could not save Duplicati transport settings');
      const data = await response.json();
      if (typeof data.requireHttps !== 'boolean') throw new Error('Invalid transport settings');
      setRequired(data.requireHttps);
    } catch {
      toast({ title: t("Could not save Duplicati transport settings"), variant: 'destructive' });
      setRequired(null);
      setLoadFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card variant="modern">
      <CardHeader>
        <CardTitle>{t("Duplicati Connection Security")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex items-center gap-3">
          <Switch
            id="duplicati-require-https"
            checked={required === true}
            disabled={required === null || saving}
            onCheckedChange={save}
          />
          <Label htmlFor="duplicati-require-https">{t("Require HTTPS for Duplicati Connections")}</Label>
        </div>
        <p className="text-sm text-muted-foreground">
          {t("When enabled, all outbound Duplicati connections require HTTPS. Existing HTTP server URLs must be updated before connecting. Disabled by default.")}
        </p>
        {loadFailed && (
          <p role="alert" className="text-sm text-destructive">
            {t("Could not confirm Duplicati transport settings. Reload this page to try again.")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
