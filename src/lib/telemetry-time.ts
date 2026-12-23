import type { SeiData, SeiWithFrameIndex } from './dashcam-mp4';

export interface TimedSei {
  time: number;
  endTime: number;
  sei: SeiData;
}

// Tesla's MP4 sample durations are in milliseconds. Count every video sample,
// including those without SEI, and use the player's actual clip offsets.
export function timeSamples(
  messages: readonly SeiWithFrameIndex[],
  durations: readonly number[],
  offset: number,
  clipDuration: number
): TimedSei[] {
  const boundaries = [offset];
  let elapsedMs = 0;
  for (const ms of durations) {
    if (!Number.isFinite(ms) || ms < 0) throw new Error('Invalid MP4 sample duration');
    elapsedMs += ms;
    boundaries.push(offset + Math.min(elapsedMs / 1000, clipDuration));
  }

  const samples: TimedSei[] = [];
  for (const { frameIndex, sei } of messages) {
    const time = boundaries[frameIndex];
    const endTime = boundaries[frameIndex + 1];
    if (endTime > time) samples.push({ time, endTime, sei });
  }
  return samples;
}

// One lookup for preview and export. Never carry speed across a missing clip.
export function telemetryAt(samples: readonly TimedSei[], time: number): SeiData | null {
  let low = 0;
  let high = samples.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (samples[mid].time <= time) low = mid + 1;
    else high = mid;
  }

  const current = samples[low - 1];
  if (!current || time >= current.endTime) return null;
  const next = samples[low];
  const a = current.sei;
  const b = next?.sei;
  if (!next || next.time !== current.endTime || !a.latitude_deg || !a.longitude_deg ||
      !b.latitude_deg || !b.longitude_deg) return a;

  // Interpolate only position and heading between adjacent frames.
  const fraction = (time - current.time) / (next.time - current.time);
  const heading = a.heading_deg ?? 0;
  const delta = ((b.heading_deg ?? 0) - heading + 540) % 360 - 180;
  return {
    ...a,
    latitude_deg: a.latitude_deg + fraction * (b.latitude_deg - a.latitude_deg),
    longitude_deg: a.longitude_deg + fraction * (b.longitude_deg - a.longitude_deg),
    heading_deg: (heading + fraction * delta + 360) % 360,
  };
}
