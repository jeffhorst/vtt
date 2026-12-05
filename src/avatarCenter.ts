export interface AvatarFocus {
  x: number; // normalized 0..1 focal point X
  y: number; // normalized 0..1 focal point Y
  zoom: number; // >= 1
}

/**
 * Analyze an image to find the most important subject area (weighted toward
 * the upper-middle of the non-background bounding box, where faces/portraits
 * typically appear) and return normalized { x, y, zoom } for circular tokens.
 */
export function computeAutoCenter(img: HTMLImageElement): AvatarFocus {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return { x: 0.5, y: 0.38, zoom: 1 };

  try {
    const size = 48;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return { x: 0.5, y: 0.38, zoom: 1 };

    g.drawImage(img, 0, 0, size, size);
    const data = g.getImageData(0, 0, size, size).data;

    // Sample top-left corner pixel as background reference if opaque
    const bgR = data[0];
    const bgG = data[1];
    const bgB = data[2];
    const bgA = data[3];
    const cornerOpaque = bgA > 200;

    let minX = size;
    let maxX = -1;
    let minY = size;
    let maxY = -1;
    let weightSum = 0;
    let wxSum = 0;
    let wySum = 0;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        const r = data[i];
        const gv = data[i + 1];
        const b = data[i + 2];
        const a = data[i + 3];
        if (a < 32) continue;

        let fg = true;
        if (cornerOpaque) {
          const diff =
            Math.abs(r - bgR) + Math.abs(gv - bgG) + Math.abs(b - bgB);
          if (diff < 36) fg = false;
        }
        if (!fg) continue;

        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        // Edge/detail energy relative to left neighbor
        let detail = 1;
        if (x > 0) {
          const li = i - 4;
          detail +=
            (Math.abs(r - data[li]) +
              Math.abs(gv - data[li + 1]) +
              Math.abs(b - data[li + 2])) /
            120;
        }
        // Bias toward upper half of subject (head/face/torso)
        const upperBias = 1.4 - (y / size) * 0.7;
        const weight = detail * upperBias;
        weightSum += weight;
        wxSum += x * weight;
        wySum += y * weight;
      }
    }

    if (maxX < minX || weightSum <= 0) {
      return { x: 0.5, y: 0.38, zoom: 1 };
    }

    const boxW = (maxX - minX + 1) / size;
    const boxH = (maxY - minY + 1) / size;
    const boxCenterX = (minX + maxX + 1) / (2 * size);
    const boxUpperY = (minY + (maxY - minY) * 0.34) / size;

    const weightedX = wxSum / (weightSum * size);
    const weightedY = wySum / (weightSum * size);

    const x = Math.max(0.15, Math.min(0.85, (boxCenterX + weightedX) * 0.5));
    const y = Math.max(0.15, Math.min(0.85, boxUpperY * 0.65 + weightedY * 0.35));

    // Gently zoom in if the subject has generous padding around it
    const span = Math.max(boxW, boxH);
    const zoom = span < 0.7 ? Math.min(1.6, Math.max(1, 0.85 / Math.max(0.35, span))) : 1;

    return {
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
      zoom: Math.round(zoom * 100) / 100,
    };
  } catch {
    return { x: 0.5, y: 0.38, zoom: 1 };
  }
}

/**
 * Draw an image clipped inside a circle at (cx, cy, r) using normalized
 * focal point (avatarX, avatarY in 0..1) and zoom (>= 1).
 */
export function drawCircularAvatar(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  cx: number,
  cy: number,
  r: number,
  avatarX = 0.5,
  avatarY = 0.38,
  avatarZoom = 1
): void {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;

  const diam = r * 2;
  const baseScale = Math.max(diam / iw, diam / ih);
  const scale = baseScale * Math.max(0.5, avatarZoom || 1);
  const drawW = iw * scale;
  const drawH = ih * scale;

  const fx = Math.max(0, Math.min(1, avatarX ?? 0.5));
  const fy = Math.max(0, Math.min(1, avatarY ?? 0.38));

  const drawX = cx - fx * drawW;
  const drawY = cy - fy * drawH;

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(img, drawX, drawY, drawW, drawH);
  ctx.restore();
}
