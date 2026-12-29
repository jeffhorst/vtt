import dns from 'node:dns/promises';
import net from 'node:net';
import type { NextFunction, Request, Response } from 'express';

interface RateBucket {
  timestamps: number[];
}

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  label?: string;
}) {
  const buckets = new Map<string, RateBucket>();

  // Periodically evict stale IP buckets so memory stays bounded
  const pruneIntervalMs = Math.max(60_000, options.windowMs * 2);
  setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [k, b] of buckets.entries()) {
      b.timestamps = b.timestamps.filter((t) => t > cutoff);
      if (b.timestamps.length === 0) {
        buckets.delete(k);
      }
    }
  }, pruneIntervalMs).unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${options.label ?? 'rl'}:${req.ip || 'local'}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [] };
      buckets.set(key, bucket);
    }

    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    if (bucket.timestamps.length >= options.maxRequests) {
      res.status(429).json({
        error: 'Too many requests, please wait before retrying.',
      });
      return;
    }

    bucket.timestamps.push(now);
    next();
  };
}

export function validateImageMagicBytes(buf: Buffer): {
  valid: boolean;
  mime: string | null;
} {
  if (!Buffer.isBuffer(buf) || buf.length < 12) {
    return { valid: false, mime: null };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { valid: true, mime: 'image/png' };
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { valid: true, mime: 'image/jpeg' };
  }

  // GIF: GIF87a or GIF89a
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return { valid: true, mime: 'image/gif' };
  }

  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { valid: true, mime: 'image/webp' };
  }

  return { valid: false, mime: null };
}

export function validateMapMediaMagicBytes(buf: Buffer): {
  valid: boolean;
  mime: string | null;
} {
  const imgCheck = validateImageMagicBytes(buf);
  if (imgCheck.valid) return imgCheck;

  if (!Buffer.isBuffer(buf) || buf.length < 12) {
    return { valid: false, mime: null };
  }

  // WebM / Matroska EBML: 1A 45 DF A3
  if (
    buf[0] === 0x1a &&
    buf[1] === 0x45 &&
    buf[2] === 0xdf &&
    buf[3] === 0xa3
  ) {
    return { valid: true, mime: 'video/webm' };
  }

  // MP4 / M4V ISO BMFF: ....ftyp at offset 4
  if (
    buf[4] === 0x66 &&
    buf[5] === 0x74 &&
    buf[6] === 0x79 &&
    buf[7] === 0x70
  ) {
    return { valid: true, mime: 'video/mp4' };
  }

  return { valid: false, mime: null };
}

export function sendProtectedBinary(
  res: Response,
  buf: Uint8Array,
  mime: string
): void {
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(Buffer.from(buf));
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const raw = ip.trim().toLowerCase();
  const mappedV4 = raw.startsWith('::ffff:') ? raw.slice(7) : null;
  if (mappedV4 && net.isIPv4(mappedV4)) {
    return isPrivateOrReservedIpv4(mappedV4);
  }
  if (net.isIPv4(raw)) {
    return isPrivateOrReservedIpv4(raw);
  }
  if (net.isIPv6(raw)) {
    if (raw === '::' || raw === '::1') return true;
    const firstHextet = parseInt(raw.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }
  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL must use http:// or https://');
  }
  const allowLanFetch = process.env.ALLOW_LAN_FETCH === 'true';
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new Error('Invalid hostname');
  }
  if (!allowLanFetch && (hostname === 'localhost' || hostname.endsWith('.localhost'))) {
    throw new Error('Localhost URLs are not allowed');
  }
  if (net.isIP(hostname)) {
    if (!allowLanFetch && isPrivateOrReservedIp(hostname)) {
      throw new Error('Private or reserved IP addresses are not allowed');
    }
    return parsed;
  }
  const resolved = await dns.lookup(hostname, { all: true });
  if (!resolved.length) {
    throw new Error('Could not resolve hostname');
  }
  if (!allowLanFetch) {
    for (const addr of resolved) {
      if (isPrivateOrReservedIp(addr.address)) {
        throw new Error('URL resolves to a private or reserved IP address');
      }
    }
  }
  return parsed;
}

export async function safeFetchExternal(
  rawUrl: string,
  options: { maxBytes: number; timeoutMs?: number; maxRedirects?: number }
): Promise<{ buffer: Buffer; contentType: string; finalUrl: string }> {
  const maxBytes = options.maxBytes;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRedirects = options.maxRedirects ?? 5;

  let currentUrl = (await assertSafeExternalUrl(rawUrl)).toString();
  let response: globalThis.Response | null = null;

  for (let i = 0; i <= maxRedirects; i++) {
    const resp = await fetch(currentUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (
      resp.status >= 300 &&
      resp.status < 400 &&
      resp.headers.has('location')
    ) {
      if (i === maxRedirects) {
        throw new Error('Too many redirects');
      }
      const nextUrl = new URL(resp.headers.get('location')!, currentUrl).toString();
      currentUrl = (await assertSafeExternalUrl(nextUrl)).toString();
      continue;
    }

    response = resp;
    break;
  }

  if (!response) {
    throw new Error('No response from remote server');
  }
  if (!response.ok) {
    throw new Error(`Could not fetch URL (${response.status})`);
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Remote file exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit`);
    }
  }

  const reader = response.body?.getReader();
  if (!reader) {
    return {
      buffer: Buffer.alloc(0),
      contentType: response.headers.get('content-type') ?? '',
      finalUrl: currentUrl,
    };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel error
      }
      throw new Error(`Remote file exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit`);
    }
    chunks.push(value);
  }

  return {
    buffer: Buffer.concat(chunks, total),
    contentType: response.headers.get('content-type') ?? '',
    finalUrl: currentUrl,
  };
}
