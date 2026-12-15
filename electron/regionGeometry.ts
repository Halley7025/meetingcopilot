import type { Point, Rectangle, Size } from 'electron';

/** Electron screen points are global DIPs. The crop is local to one display. */
export function cornerRect(a: Point, b: Point, bounds: Rectangle): Rectangle | null {
  const inside = (p: Point) => p.x >= bounds.x && p.x < bounds.x + bounds.width &&
    p.y >= bounds.y && p.y < bounds.y + bounds.height;
  if (!inside(a) || !inside(b)) return null;
  const width = Math.abs(a.x - b.x);
  const height = Math.abs(a.y - b.y);
  if (width <= 4 || height <= 4) return null;
  return { x: Math.min(a.x, b.x) - bounds.x, y: Math.min(a.y, b.y) - bounds.y, width, height };
}

/** Thumbnails may differ from the requested physical resolution. Round edges
 * separately so fractional scaling cannot push the crop past the last pixel. */
export function pixelRect(rect: Rectangle, bounds: Size, thumbnail: Size): Rectangle | null {
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
      width <= 4 || height <= 4 || x + width > bounds.width || y + height > bounds.height) return null;
  const px = (v: number) => Math.round(v * thumbnail.width / bounds.width);
  const py = (v: number) => Math.round(v * thumbnail.height / bounds.height);
  const w = px(x + width) - px(x);
  const h = py(y + height) - py(y);
  return w > 0 && h > 0 ? { x: px(x), y: py(y), width: w, height: h } : null;
}

/** Keep a released window reachable, including on monitors left of the primary. */
export function fitPosition(rect: Rectangle, area: Rectangle): Point {
  return {
    x: Math.max(area.x, Math.min(rect.x, area.x + Math.max(0, area.width - rect.width))),
    y: Math.max(area.y, Math.min(rect.y, area.y + Math.max(0, area.height - rect.height))),
  };
}
