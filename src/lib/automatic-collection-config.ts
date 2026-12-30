export const AUTOMATIC_COLLECTION_INTERVALS = [5, 15, 30, 60, 120, 240] as const;
export type AutomaticCollectionInterval = (typeof AUTOMATIC_COLLECTION_INTERVALS)[number];

export interface AutomaticCollectionConfig {
  enabled: boolean;
  intervalMinutes: AutomaticCollectionInterval;
}

export function parseAutomaticCollectionConfig(value: unknown): AutomaticCollectionConfig | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Partial<AutomaticCollectionConfig>;
  if (typeof input.enabled !== 'boolean' ||
      !AUTOMATIC_COLLECTION_INTERVALS.includes(input.intervalMinutes as AutomaticCollectionInterval)) {
    return null;
  }
  return { enabled: input.enabled, intervalMinutes: input.intervalMinutes! };
}

export function buildAutomaticCollectionCronExpression(minutes: AutomaticCollectionInterval): string {
  if (minutes < 60) return `*/${minutes} * * * *`;
  return minutes === 60 ? '0 * * * *' : `0 */${minutes / 60} * * *`;
}
