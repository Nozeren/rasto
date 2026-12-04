/**
 * The few pixel operations the compose stage needs, in plain TypeScript: no native image library to install on three
 * operating systems, and the output is the same everywhere.
 *
 * Images are RGBA, 8 bits per channel, premultiplied alpha (so scaling and blending don't fringe at soft edges).
 */
import { inflateSync } from 'zlib';

export interface Image {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export function createImage(width: number, height: number): Image {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

export function cloneImage(image: Image): Image {
  return { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) };
}

/** Decodes an 8-bit, non-interlaced PNG (what Chrome writes) to premultiplied RGBA. */
export function decodePng(png: Buffer): Image {
  if (png.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const chunks: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const body = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8];
      colorType = body[9];
      if (depth !== 8 || body[12] !== 0 || ![2, 6].includes(colorType)) throw new Error('unsupported PNG (8-bit RGB/RGBA only)');
    } else if (type === 'IDAT') {
      chunks.push(body);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    const out = y * stride;
    const prev = out - stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[line + x];
      const left = x >= channels ? pixels[out + x - channels] : 0;
      const up = y > 0 ? pixels[prev + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[prev + x - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      pixels[out + x] = (value + predicted) & 0xff;
    }
  }
  const image = createImage(width, height);
  const data = image.data;
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    const a = channels === 4 ? pixels[j + 3] : 255;
    data[i * 4] = (pixels[j] * a + 127) / 255;
    data[i * 4 + 1] = (pixels[j + 1] * a + 127) / 255;
    data[i * 4 + 2] = (pixels[j + 2] * a + 127) / 255;
    data[i * 4 + 3] = a;
  }
  return image;
}

/** Per output pixel along one axis: the source pixels it reads and their weights (a triangle filter as wide as the scale). */
function weights(srcSize: number, dstSize: number): { start: Int32Array; count: Int32Array; w: Float32Array; taps: number } {
  const scale = srcSize / dstSize;
  const support = Math.max(1, scale);
  const taps = Math.ceil(support) * 2 + 1;
  const start = new Int32Array(dstSize);
  const count = new Int32Array(dstSize);
  const w = new Float32Array(dstSize * taps);
  for (let i = 0; i < dstSize; i++) {
    const center = (i + 0.5) * scale - 0.5;
    const first = Math.max(0, Math.floor(center - support + 1));
    const last = Math.min(srcSize - 1, Math.ceil(center + support - 1));
    let total = 0;
    let n = 0;
    for (let s = first; s <= last && n < taps; s++, n++) {
      const value = Math.max(0, 1 - Math.abs(s - center) / support);
      w[i * taps + n] = value;
      total += value;
    }
    for (let k = 0; k < n; k++) w[i * taps + k] /= total || 1;
    start[i] = first;
    count[i] = n;
  }
  return { start, count, w, taps };
}

/** A filtered resize (no aliasing when shrinking): what the levels of a frame are made with. */
export function resize(src: Image, width: number, height: number): Image {
  const horizontal = weights(src.width, width);
  const temp = new Float32Array(width * src.height * 4);
  for (let y = 0; y < src.height; y++) {
    const row = y * src.width;
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      const base = x * horizontal.taps;
      for (let k = 0; k < horizontal.count[x]; k++) {
        const weight = horizontal.w[base + k];
        const p = (row + horizontal.start[x] + k) * 4;
        r += src.data[p] * weight;
        g += src.data[p + 1] * weight;
        b += src.data[p + 2] * weight;
        a += src.data[p + 3] * weight;
      }
      const o = (y * width + x) * 4;
      temp[o] = r;
      temp[o + 1] = g;
      temp[o + 2] = b;
      temp[o + 3] = a;
    }
  }
  const vertical = weights(src.height, height);
  const out = createImage(width, height);
  for (let y = 0; y < height; y++) {
    const base = y * vertical.taps;
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < vertical.count[y]; k++) {
        const weight = vertical.w[base + k];
        const p = ((vertical.start[y] + k) * width + x) * 4;
        r += temp[p] * weight;
        g += temp[p + 1] * weight;
        b += temp[p + 2] * weight;
        a += temp[p + 3] * weight;
      }
      const o = (y * width + x) * 4;
      out.data[o] = r;
      out.data[o + 1] = g;
      out.data[o + 2] = b;
      out.data[o + 3] = a;
    }
  }
  return out;
}

/**
 * Fills the rectangle (dx, dy, dw, dh) of `dst` with `src` seen through a camera: destination pixel (x, y) shows source
 * point (sx + x * step, sy + y * step), sampled bilinearly. With step 1 and whole-pixel offsets it is a plain copy.
 */
export function sampleInto(dst: Image, dx: number, dy: number, dw: number, dh: number, src: Image, sx: number, sy: number, step: number): void {
  const sd = src.data;
  const dd = dst.data;
  const sw = src.width;
  const sh = src.height;
  if (step === 1 && Number.isInteger(sx) && Number.isInteger(sy) && sx >= 0 && sy >= 0 && sx + dw <= sw && sy + dh <= sh) {
    for (let y = 0; y < dh; y++) {
      const from = ((sy + y) * sw + sx) * 4;
      dd.set(sd.subarray(from, from + dw * 4), ((dy + y) * dst.width + dx) * 4);
    }
    return;
  }
  const maxX = sw - 1;
  const maxY = sh - 1;
  // Source x for each destination column, computed once.
  const x0s = new Int32Array(dw);
  const x1s = new Int32Array(dw);
  const fxs = new Float32Array(dw);
  for (let x = 0; x < dw; x++) {
    let fx = sx + (x + 0.5) * step - 0.5;
    if (fx < 0) fx = 0;
    if (fx > maxX) fx = maxX;
    const x0 = Math.floor(fx);
    x0s[x] = x0 * 4;
    x1s[x] = Math.min(x0 + 1, maxX) * 4;
    fxs[x] = fx - x0;
  }
  for (let y = 0; y < dh; y++) {
    let fy = sy + (y + 0.5) * step - 0.5;
    if (fy < 0) fy = 0;
    if (fy > maxY) fy = maxY;
    const y0 = Math.floor(fy);
    const wy = fy - y0;
    const row0 = y0 * sw * 4;
    const row1 = Math.min(y0 + 1, maxY) * sw * 4;
    let o = ((dy + y) * dst.width + dx) * 4;
    for (let x = 0; x < dw; x++, o += 4) {
      const wx = fxs[x];
      const a = row0 + x0s[x];
      const b = row0 + x1s[x];
      const c = row1 + x0s[x];
      const d = row1 + x1s[x];
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;
      dd[o] = sd[a] * w00 + sd[b] * w10 + sd[c] * w01 + sd[d] * w11;
      dd[o + 1] = sd[a + 1] * w00 + sd[b + 1] * w10 + sd[c + 1] * w01 + sd[d + 1] * w11;
      dd[o + 2] = sd[a + 2] * w00 + sd[b + 2] * w10 + sd[c + 2] * w01 + sd[d + 2] * w11;
      dd[o + 3] = 255;
    }
  }
}

/** dst = dst * (1 - t) + src * t, over the whole image. */
export function mix(dst: Image, src: Image, t: number): void {
  const k = Math.round(Math.max(0, Math.min(1, t)) * 256);
  const a = dst.data;
  const b = src.data;
  for (let i = 0; i < a.length; i++) a[i] = (a[i] * (256 - k) + b[i] * k) >> 8;
}

/**
 * Draws `sprite` over `dst` with its top-left at (x, y), scaled by `scale`, at `opacity`. Positions may be fractional:
 * the sprite is resampled, so a gliding cursor moves smoothly instead of in whole-pixel jumps.
 */
export function drawSprite(dst: Image, sprite: Image, x: number, y: number, opacity = 1, scale = 1, clip?: Rect): void {
  if (opacity <= 0) return;
  const w = sprite.width * scale;
  const h = sprite.height * scale;
  const left = Math.max(Math.floor(x), clip ? clip.x : 0, 0);
  const top = Math.max(Math.floor(y), clip ? clip.y : 0, 0);
  const right = Math.min(Math.ceil(x + w), clip ? clip.x + clip.w : dst.width, dst.width);
  const bottom = Math.min(Math.ceil(y + h), clip ? clip.y + clip.h : dst.height, dst.height);
  const sd = sprite.data;
  const dd = dst.data;
  const sw = sprite.width;
  const sh = sprite.height;
  const exact = scale === 1 && Number.isInteger(x) && Number.isInteger(y);
  for (let py = top; py < bottom; py++) {
    for (let px = left; px < right; px++) {
      let r: number, g: number, b: number, a: number;
      if (exact) {
        const s = ((py - y) * sw + (px - x)) * 4;
        r = sd[s]; g = sd[s + 1]; b = sd[s + 2]; a = sd[s + 3];
      } else {
        // Bilinear, treating outside the sprite as transparent.
        const fx = (px + 0.5 - x) / scale - 0.5;
        const fy = (py + 0.5 - y) / scale - 0.5;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const wx = fx - x0;
        const wy = fy - y0;
        r = g = b = a = 0;
        for (let k = 0; k < 4; k++) {
          const sx = x0 + (k & 1);
          const sy = y0 + (k >> 1);
          if (sx < 0 || sy < 0 || sx >= sw || sy >= sh) continue;
          const weight = (k & 1 ? wx : 1 - wx) * (k >> 1 ? wy : 1 - wy);
          const s = (sy * sw + sx) * 4;
          r += sd[s] * weight; g += sd[s + 1] * weight; b += sd[s + 2] * weight; a += sd[s + 3] * weight;
        }
      }
      if (a <= 0) continue;
      const o = (py * dst.width + px) * 4;
      const keep = 1 - (a / 255) * opacity;
      dd[o] = dd[o] * keep + r * opacity;
      dd[o + 1] = dd[o + 1] * keep + g * opacity;
      dd[o + 2] = dd[o + 2] * keep + b * opacity;
    }
  }
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Signed distance from (px, py) to a rounded rectangle's edge (negative inside). */
function roundedDistance(px: number, py: number, r: Rect, radius: number): number {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const qx = Math.abs(px - cx) - r.w / 2 + radius;
  const qy = Math.abs(py - cy) - r.h / 2 + radius;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - radius;
}

type Rgb = [number, number, number];

function paint(dst: Image, o: number, color: Rgb, alpha: number): void {
  const d = dst.data;
  d[o] = d[o] * (1 - alpha) + color[0] * alpha;
  d[o + 1] = d[o + 1] * (1 - alpha) + color[1] * alpha;
  d[o + 2] = d[o + 2] * (1 - alpha) + color[2] * alpha;
}

/**
 * A highlight around `rect`: the area outside it darkened by `dim` (a soft spotlight), a ring of `width` px in `color`
 * and a faint glow, all anti-aliased, only inside `clip`.
 */
export function drawHighlight(dst: Image, rect: Rect, radius: number, color: Rgb, width: number, opacity: number, dim: number, clip: Rect): void {
  if (opacity <= 0) return;
  const glow = 14;
  const x0 = Math.max(clip.x, 0);
  const y0 = Math.max(clip.y, 0);
  const x1 = Math.min(clip.x + clip.w, dst.width);
  const y1 = Math.min(clip.y + clip.h, dst.height);
  const reach = glow + width + 4;
  const flat = dim * opacity;
  const near = { x0: Math.floor(rect.x - reach), x1: Math.ceil(rect.x + rect.w + reach), y0: Math.floor(rect.y - reach), y1: Math.ceil(rect.y + rect.h + reach) };
  const d = dst.data;
  const shadeSpan = (row: number, from: number, to: number) => {
    if (flat <= 0) return;
    const keep = 1 - flat;
    for (let o = (row * dst.width + from) * 4, end = (row * dst.width + to) * 4; o < end; o += 4) {
      d[o] *= keep;
      d[o + 1] *= keep;
      d[o + 2] *= keep;
    }
  };
  for (let y = y0; y < y1; y++) {
    // Far from the element the spotlight is a flat shade: no distance to compute.
    if (y < near.y0 || y >= near.y1) {
      shadeSpan(y, x0, x1);
      continue;
    }
    const left = Math.max(x0, Math.min(x1, near.x0));
    const right = Math.max(left, Math.min(x1, near.x1));
    shadeSpan(y, x0, left);
    shadeSpan(y, right, x1);
    for (let x = left; x < right; x++) {
      const distance = roundedDistance(x + 0.5, y + 0.5, rect, radius);
      const o = (y * dst.width + x) * 4;
      if (dim > 0 && distance > 0) {
        const shade = dim * opacity * Math.min(1, distance / 3);
        d[o] *= 1 - shade;
        d[o + 1] *= 1 - shade;
        d[o + 2] *= 1 - shade;
      }
      if (distance > -width - 1 && distance < glow + width) {
        // Ring centred just outside the element's edge, so it never covers the element itself.
        const ring = Math.max(0, Math.min(1, width / 2 + 0.5 - Math.abs(distance - width / 2 - 1)));
        const halo = distance > 0 ? 0.22 * Math.max(0, 1 - distance / (glow + width)) ** 2 : 0;
        const alpha = Math.max(ring, halo) * opacity;
        if (alpha > 0) paint(dst, o, color, alpha);
      }
    }
  }
}

/** A ring of radius `radius` centred on (cx, cy): the click ripple. */
export function drawRing(dst: Image, cx: number, cy: number, radius: number, width: number, color: Rgb, opacity: number, fill = 0): void {
  if (opacity <= 0) return;
  const reach = radius + width + 2;
  for (let y = Math.max(0, Math.floor(cy - reach)); y < Math.min(dst.height, Math.ceil(cy + reach)); y++) {
    for (let x = Math.max(0, Math.floor(cx - reach)); x < Math.min(dst.width, Math.ceil(cx + reach)); x++) {
      const distance = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const ring = Math.max(0, Math.min(1, width / 2 + 0.5 - Math.abs(distance - radius)));
      const inside = fill * Math.max(0, Math.min(1, radius - distance + 0.5));
      const alpha = Math.max(ring, inside) * opacity;
      if (alpha > 0) paint(dst, (y * dst.width + x) * 4, color, alpha);
    }
  }
}

/** Copies `rect` of `src` onto `dst` where `mask` (rounded corners) allows: the content window's rounded bottom. */
export function roundedCorners(dst: Image, backdrop: Image, rect: Rect, radius: number, top: boolean, bottom: boolean): void {
  const corners: [number, number][] = [];
  if (top) corners.push([rect.x, rect.y], [rect.x + rect.w - radius, rect.y]);
  if (bottom) corners.push([rect.x, rect.y + rect.h - radius], [rect.x + rect.w - radius, rect.y + rect.h - radius]);
  for (const [cx, cy] of corners) {
    for (let y = cy; y < cy + radius; y++) {
      for (let x = cx; x < cx + radius; x++) {
        const distance = roundedDistance(x + 0.5, y + 0.5, rect, radius);
        if (distance <= -0.5) continue;
        const keep = Math.min(1, distance + 0.5);
        const o = (y * dst.width + x) * 4;
        for (let c = 0; c < 3; c++) dst.data[o + c] = dst.data[o + c] * (1 - keep) + backdrop.data[o + c] * keep;
      }
    }
  }
}

export function hexColor(hex: string): Rgb {
  const value = parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}
