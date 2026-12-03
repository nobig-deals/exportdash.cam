'use client';

// Self-hosted only (SHOW_SERVER_CLIPS=true): lists the TeslaCam events in a
// folder mounted into the container (nginx serves it read-only at /clips/),
// e.g. where TeslaUSB / Sentry USB archives to, and loads one with a click
// instead of browsing for files.

import { useCallback, useEffect, useRef, useState } from 'react';

interface Entry {
  name: string;
  type: 'directory' | 'file';
  size?: number;
}

interface EventInfo {
  folder: string;
  name: string;
  city?: string;
  street?: string;
  reason?: string;
  hasThumb: boolean;
  hasMeta: boolean;
  uploading: boolean; // no video yet, or Sentry USB is still copying files for it
}

const ROOT = '/clips/';
const FOLDERS = ['SentryClips', 'SavedClips'];

async function list(path: string): Promise<Entry[]> {
  const res = await fetch(ROOT + path, { cache: 'no-store' });
  if (!res.ok) return [];
  return (await res.json()) as Entry[];
}

// Folder/file names start with 2026-12-01_19-09-56 (car's local time).
function parseTime(name: string): number | null {
  const m = name.match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

// Sentry USB copies each file into .sentryusbtmp first, then moves it into the
// event folder. A temp file from the ~10 minutes before an event belongs to it.
const EVENT_SPAN_MS = 11 * 60 * 1000;

async function scan(): Promise<EventInfo[]> {
  const tmpTimes = (await list('.sentryusbtmp/'))
    .map((e) => parseTime(e.name))
    .filter((t): t is number => t !== null);
  const found: EventInfo[] = [];
  for (const folder of FOLDERS) {
    const dirs = (await list(folder + '/')).filter((e) => e.type === 'directory');
    await Promise.all(
      dirs.map(async (d) => {
        const files = await list(`${folder}/${d.name}/`);
        const t = parseTime(d.name);
        const copying =
          t !== null && tmpTimes.some((x) => x >= t - EVENT_SPAN_MS && x <= t + 60 * 1000);
        const info: EventInfo = {
          folder,
          name: d.name,
          hasThumb: files.some((f) => f.name === 'thumb.png'),
          hasMeta: files.some((f) => f.name === 'event.json'),
          uploading: copying || !files.some((f) => f.name.endsWith('.mp4')),
        };
        if (files.some((f) => f.name === 'event.json')) {
          try {
            const j = await (await fetch(`${ROOT}${folder}/${d.name}/event.json`, { cache: 'no-store' })).json();
            info.city = j.city; info.street = j.street; info.reason = j.reason;
          } catch { /* ignore */ }
        }
        found.push(info);
      })
    );
  }
  return found.sort((a, b) => b.name.localeCompare(a.name));
}

function label(name: string): string {
  // 2026-12-01_19-09-56 -> 1 Dec 2026, 7:09 pm
  const m = name.match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})$/);
  if (!m) return name;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return d.toLocaleString(undefined, {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}

function reasonText(r?: string): string {
  if (!r) return '';
  if (r.startsWith('user_interaction_dashcam')) return ''; // saved from the screen: "Saved" already says it
  if (r.includes('honk')) return 'honk';
  return r.replace(/^user_interaction_/, '').replace(/^sentry_aware_/, 'sentry ').replace(/_/g, ' ');
}

export function ServerClips({ onFilesAdded }: { onFilesAdded: (files: File[]) => void }) {
  const [events, setEvents] = useState<EventInfo[] | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0); // 0..1 of the clip being loaded
  const abortRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  // Re-scan every 30 s so new and finishing events appear without a refresh.
  // Paused while the tab is hidden; scans straight away when it comes back.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      if (!stopped && !document.hidden) timer = setTimeout(run, 30000);
    };
    const run = async () => {
      try {
        const found = await scan();
        if (stopped) return;
        setEvents(found);
        setError(null);
      } catch {
        if (!stopped) setError('Could not read the clips folder.');
      }
      schedule();
    };
    const onVisible = () => {
      if (document.hidden) {
        if (timer) clearTimeout(timer);
      } else {
        run();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    run();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Downloads every file of the event (reporting bytes as they arrive), then
  // hands them to the player. Cancel aborts all the downloads.
  const load = useCallback(
    async (ev: EventInfo) => {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(ev.folder + '/' + ev.name);
      setProgress(0);
      setError(null);
      try {
        const base = `${ROOT}${ev.folder}/${ev.name}/`;
        const entries = (await list(`${ev.folder}/${ev.name}/`)).filter(
          (e) => e.type === 'file' && (e.name.endsWith('.mp4') || e.name === 'event.json')
        );
        const total = entries.reduce((n, e) => n + (e.size ?? 0), 0) || 1;
        let received = 0;
        const files = await Promise.all(
          entries.map(async (e) => {
            const res = await fetch(base + encodeURIComponent(e.name), { signal: ctrl.signal });
            if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
            const reader = res.body.getReader();
            const chunks: Uint8Array[] = [];
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              chunks.push(value);
              received += value.length;
              setProgress(Math.min(received / total, 1));
            }
            return new File(chunks as BlobPart[], e.name, {
              type: e.name.endsWith('.mp4') ? 'video/mp4' : 'application/json',
            });
          })
        );
        if (ctrl.signal.aborted) return;
        onFilesAdded(files);
      } catch {
        if (!ctrl.signal.aborted) setError('Could not load that clip.');
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
        setLoading(null);
      }
    },
    [onFilesAdded]
  );

  if (events === null && !error) {
    return <p className="text-sm text-gray-400 mb-6">Looking for clips…</p>;
  }

  return (
    <div className="mb-8">
      <h2 className="text-lg font-semibold mb-3">
        {events?.some((e) => e.folder === 'SentryClips') ? 'Saved & Sentry Clips' : 'Saved Clips'}
      </h2>
      {error && <p className="text-sm text-red-400 mb-3">{error}</p>}
      {events && events.length === 0 && (
        <p className="text-sm text-gray-400">No clips yet.</p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {events?.map((ev) => {
          const key = ev.folder + '/' + ev.name;
          const isLoading = loading === key;
          const clickable = loading === null && !ev.uploading;
          return (
            <div
              key={key}
              role="button"
              tabIndex={clickable ? 0 : -1}
              aria-disabled={!clickable}
              onClick={() => clickable && load(ev)}
              onKeyDown={(e) => {
                if (clickable && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  load(ev);
                }
              }}
              className={`text-left bg-gray-900/60 border rounded-lg overflow-hidden ${
                isLoading
                  ? 'border-blue-500'
                  : clickable
                    ? 'border-gray-800 hover:border-blue-500 cursor-pointer'
                    : 'border-gray-800 opacity-50 cursor-default'
              }`}
            >
              <div className="relative">
                {ev.hasThumb ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`${ROOT}${key}/thumb.png`} alt="" className="w-full aspect-video object-cover bg-black" />
                ) : (
                  <div className="w-full aspect-video bg-gray-800 flex items-center justify-center text-sm text-gray-400">
                    {ev.uploading ? '' : 'No preview'}
                  </div>
                )}
                {ev.uploading && (
                  <div className="absolute inset-0 bg-black/60 flex items-center justify-center text-sm text-gray-200">
                    Waiting for clips…
                  </div>
                )}
                {/* Loading: progress and Cancel over the thumbnail, so the card keeps its size */}
                {isLoading && (
                  <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center gap-2 px-6">
                    <span className="text-sm text-blue-300">Loading… {Math.round(progress * 100)}%</span>
                    <div className="w-full h-1.5 rounded bg-gray-700 overflow-hidden">
                      <div className="h-full bg-blue-500" style={{ width: `${progress * 100}%` }} />
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        cancel();
                      }}
                      className="text-xs text-gray-200 hover:text-white underline underline-offset-2"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
              <div className="p-3">
                <div className="text-sm font-medium truncate">{label(ev.name)}</div>
                <div
                  className="text-xs text-gray-400 truncate"
                  title={[ev.street, ev.city].filter(Boolean).join(', ')}
                >
                  {ev.uploading && !ev.hasMeta ? 'Waiting for metadata…' : [
                    ev.folder === 'SentryClips' ? 'Sentry' : '',
                    reasonText(ev.reason),
                    [ev.street, ev.city].filter(Boolean).join(', '),
                  ].filter(Boolean).join(' · ') || '\u00a0'}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
