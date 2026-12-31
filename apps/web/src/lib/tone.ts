/** The colour of a cover, as the background of its book's page: dark enough for white text on it. */
import { useEffect, useState } from 'react';

const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const whiteOn = ([r, g, b]: readonly number[]) =>
  1.05 / (0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!) + 0.05);

/** Before the picture arrives, or when it cannot be read. */
export const NEUTRAL_TONE = '#26332e';
const MIN_CONTRAST = 7;

/** The most present colour of some RGBA pixels, vivid ones first, darkened until white reads well on it. */
export function toneOf(px: ArrayLike<number>): string {
  const bins = new Map<number, { w: number; r: number; g: number; b: number }>();
  for (let i = 0; i + 3 < px.length; i += 4) {
    const [r, g, b, a] = [px[i]!, px[i + 1]!, px[i + 2]!, px[i + 3]!];
    if (a < 128) continue;
    const w = 1 + (Math.max(r, g, b) - Math.min(r, g, b)) / 64;
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const bin = bins.get(key) ?? { w: 0, r: 0, g: 0, b: 0 };
    bins.set(key, { w: bin.w + w, r: bin.r + r * w, g: bin.g + g * w, b: bin.b + b * w });
  }
  let best: { w: number; r: number; g: number; b: number } | undefined;
  for (const bin of bins.values()) if (!best || bin.w > best.w) best = bin;
  if (!best) return NEUTRAL_TONE;
  let rgb = [best.r / best.w, best.g / best.w, best.b / best.w].map(Math.round);
  while (whiteOn(rgb) < MIN_CONTRAST) rgb = rgb.map((v) => Math.floor(v * 0.94));
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

const known = new Map<string, string>();

/** The tone of the picture at `src` (this server's: another site's pixels cannot be read). */
export function useCoverTone(src: string | null): string {
  const [, arrived] = useState('');
  useEffect(() => {
    if (!src || known.has(src)) return;
    let gone = false;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 24;
      canvas.height = 36;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 24, 36);
      known.set(src, toneOf(ctx.getImageData(0, 0, 24, 36).data));
      if (!gone) arrived(src);
    };
    img.src = src;
    return () => {
      gone = true;
    };
  }, [src]);
  return (src && known.get(src)) || NEUTRAL_TONE;
}
