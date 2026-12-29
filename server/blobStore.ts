import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';

export const BLOBS_DIR = path.resolve(process.cwd(), 'data', 'blobs');
fs.mkdirSync(BLOBS_DIR, { recursive: true });

function extFromMime(mime: string): string {
  const lower = mime.toLowerCase().split(';')[0].trim();
  if (lower === 'image/png') return 'png';
  if (lower === 'image/jpeg') return 'jpg';
  if (lower === 'image/gif') return 'gif';
  if (lower === 'image/webp') return 'webp';
  if (lower === 'video/webm') return 'webm';
  if (lower === 'video/mp4') return 'mp4';
  return 'bin';
}

export function writeBlobFile(
  prefix: string,
  mime: string,
  data: Uint8Array
): string {
  const safePrefix = prefix.replace(/[^a-z0-9_-]/gi, '') || 'blob';
  const ext = extFromMime(mime);
  const id = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const fileName = `${safePrefix}-${id}.${ext}`;
  const finalPath = path.join(BLOBS_DIR, fileName);
  const tmpPath = `${finalPath}.tmp`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, finalPath);
  return fileName;
}

export function resolveBlobFilePath(storagePath: string | null | undefined): string | null {
  if (!storagePath) return null;
  const full = path.join(BLOBS_DIR, path.basename(storagePath));
  return fs.existsSync(full) ? full : null;
}

export function deleteBlobFile(storagePath: string | null | undefined): void {
  if (!storagePath) return;
  const full = path.join(BLOBS_DIR, path.basename(storagePath));
  try {
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch {
    // ignore unlink errors
  }
}

export function streamProtectedBlobFile(
  req: Request,
  res: Response,
  filePath: string,
  mime: string
): void {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.status(404).end();
    return;
  }

  const total = stat.size;
  res.setHeader('Content-Type', mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Cache-Control', 'private, no-store');

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
    if (!match || (!match[1] && !match[2])) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      return;
    }
    let start: number;
    let end: number;
    if (!match[1] && match[2]) {
      // Suffix byte range: bytes=-N (last N bytes)
      const suffix = parseInt(match[2], 10);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = parseInt(match[1], 10);
      end = match[2] ? parseInt(match[2], 10) : total - 1;
    }
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end < start ||
      start >= total ||
      end >= total
    ) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      return;
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', String(end - start + 1));
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.setHeader('Content-Length', String(total));
  fs.createReadStream(filePath).pipe(res);
}
