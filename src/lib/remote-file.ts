// A File whose bytes stay on the server: for clips the self-hosted image serves
// read-only under /clips/. Video elements play it straight from its URL (the
// browser fetches only the ranges it needs), and the few places that read bytes
// (telemetry, the encryption check) fetch just what they ask for. Nothing is
// copied into browser memory up front, so a 10-minute, six-camera event (2–3 GB)
// opens in seconds.

export class RemoteFile extends File {
  readonly url: string;

  constructor(url: string, name: string, size: number, type: string, lastModified?: number) {
    super([], name, { type, lastModified });
    this.url = url;
    // Blob.size is a read-only accessor; report the server file's size instead.
    Object.defineProperty(this, 'size', { value: size });
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return fetchRange(this.url);
  }

  async text(): Promise<string> {
    return new TextDecoder().decode(await this.arrayBuffer());
  }

  slice(start?: number, end?: number, contentType?: string): Blob {
    const size = this.size;
    const from = clamp(start ?? 0, size);
    const to = clamp(end ?? size, size);
    return new RemoteRange(this.url, from, Math.max(from, to), contentType ?? this.type);
  }

}

/** A byte range of a RemoteFile, read with an HTTP Range request. */
class RemoteRange extends Blob {
  constructor(private readonly url: string, private readonly from: number, private readonly to: number, type: string) {
    super([], { type });
    Object.defineProperty(this, 'size', { value: to - from });
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    if (this.to <= this.from) return new ArrayBuffer(0);
    return fetchRange(this.url, this.from, this.to);
  }

  async text(): Promise<string> {
    return new TextDecoder().decode(await this.arrayBuffer());
  }
}

function clamp(n: number, size: number): number {
  return n < 0 ? Math.max(0, size + n) : Math.min(n, size);
}

async function fetchRange(url: string, from?: number, to?: number): Promise<ArrayBuffer> {
  const ranged = from !== undefined && to !== undefined;
  const res = await fetch(url, ranged ? { headers: { Range: `bytes=${from}-${to - 1}` } } : undefined);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = await res.arrayBuffer();
  // A server that ignores Range sends the whole file: cut the part asked for.
  if (ranged && res.status === 200) return buf.slice(from, to);
  return buf;
}

/** A file's bytes; for a RemoteFile the download can be cancelled with signal. */
export async function readAll(file: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (!(file instanceof RemoteFile)) return file.arrayBuffer();
  const res = await fetch(file.url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${file.url}`);
  return res.arrayBuffer();
}

/**
 * URL a <video> can play a file from: the server URL for a RemoteFile, otherwise
 * an object URL. URL.revokeObjectURL on a server URL is a harmless no-op, so
 * callers can keep revoking whatever this returns.
 */
export function mediaUrl(file: Blob): string {
  return file instanceof RemoteFile ? file.url : URL.createObjectURL(file);
}
