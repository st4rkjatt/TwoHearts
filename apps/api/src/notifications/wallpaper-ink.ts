// RGB, brush width, big-endian point count, then interleaved 8-bit x/y coordinates.
// 2160 raw bytes leave room for the title and routing fields in one FCM data message.
export function encodeWallpaperInk(strokes: Array<Record<string, unknown>>): string {
  const ink = strokes.flatMap((stroke) => {
    const points = Array.isArray(stroke.points) ? stroke.points.filter(
      (p): p is { x: number; y: number } => p && Number.isFinite(p.x) && Number.isFinite(p.y),
    ) : [];
    if (!points.length) return [];
    const hex = String(stroke.color).replace(/^#/, '');
    const rgb = hex.length === 3 ? [...hex].map((s) => s + s).join('') : hex.slice(0, 6);
    const color = stroke.eraser === true ? 0xffffff : /^[0-9a-f]{6}$/i.test(rgb) ? parseInt(rgb, 16) : 0xb94f73;
    return [{ color, width: Math.max(1, Math.min(32, Math.round(Number(stroke.width) || 3))), points }];
  });
  // Save every stroke and both ends before distributing the remaining space.
  const bookends = ink.reduce((n, s) => n + Math.min(s.points.length, 2), 0);
  const interior = ink.reduce((n, s) => n + Math.max(0, s.points.length - 2), 0);
  const budget = Math.floor((2160 - ink.length * 6) / 2) - bookends;
  const ratio = interior ? Math.min(1, budget / interior) : 0;
  const bytes: number[] = [];
  const quantize = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  for (const { color, width, points } of ink) {
    const count = Math.min(points.length, 2) + Math.floor(Math.max(0, points.length - 2) * ratio);
    bytes.push(color >>> 16, (color >>> 8) & 255, color & 255, width, count >>> 8, count & 255);
    for (let i = 0; i < count; i++) {
      const point = points[count === 1 ? 0 : Math.round((i * (points.length - 1)) / (count - 1))]!;
      bytes.push(quantize(point.x), quantize(point.y));
    }
  }
  return Buffer.from(bytes).toString('base64');
}
