'use client';

// Self-hosted settings read at runtime from /app-config.json, which the Docker
// image's nginx fills in from the container's environment (SHOW_SERVER_CLIPS,
// SHOW_DROP_ZONE, SHOW_FEATURE_CARDS). Unset, or no such file (the hosted site):
// the defaults below, which match the hosted site.

import { useEffect, useState } from 'react';

export interface AppConfig {
  showServerClips: boolean;
  showDropZone: boolean;
  showFeatures: boolean;
}

const DEFAULTS: AppConfig = { showServerClips: false, showDropZone: true, showFeatures: true };

function flag(v: unknown, fallback: boolean): boolean {
  if (typeof v !== 'string') return fallback;
  const s = v.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(s)) return true;
  if (['false', '0', 'no', 'off'].includes(s)) return false;
  return fallback; // unset: nginx leaves "${VAR}" as is
}

// null until /app-config.json has been read, so optional sections are never
// drawn and then hidden (no flash on load).
export function useAppConfig(): AppConfig | null {
  const [config, setConfig] = useState<AppConfig | null>(null);
  useEffect(() => {
    fetch('/app-config.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : {}))
      .then((j: Record<string, unknown>) =>
        setConfig({
          showServerClips: flag(j.showServerClips, DEFAULTS.showServerClips),
          showDropZone: flag(j.showDropZone, DEFAULTS.showDropZone),
          showFeatures: flag(j.showFeatures, DEFAULTS.showFeatures),
        })
      )
      .catch(() => setConfig(DEFAULTS));
  }, []);
  return config;
}
