const MAX_INK_BYTES = 2160;
type Point = { x: number; y: number };

/** Leaves out points that are within `slack` of the line without them, on a sheet of 360 by 540. */
function thin(points: Point[], slack: number): Point[] {
  if (points.length < 3) return points;
  const keep = new Set([0, points.length - 1]);
  const parts: Array<[number, number]> = [[0, points.length - 1]];
  while (parts.length) {
    const [from, to] = parts.pop()!;
    const a = points[from]!;
    const dx = (points[to]!.x - a.x) * 360;
    const dy = (points[to]!.y - a.y) * 540;
    const long = dx * dx + dy * dy;
    let worst = slack * slack;
    let at = 0;
    for (let i = from + 1; i < to; i++) {
      const x = (points[i]!.x - a.x) * 360;
      const y = (points[i]!.y - a.y) * 540;
      const t = long ? Math.max(0, Math.min(1, (x * dx + y * dy) / long)) : 0;
      const off = (x - t * dx) ** 2 + (y - t * dy) ** 2;
      if (off > worst) {
        worst = off;
        at = i;
      }
    }
    if (at) {
      keep.add(at);
      parts.push([from, at], [at, to]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

// RGB, brush width, big-endian point count, then interleaved 8-bit x/y coordinates.
// 2160 raw bytes leave room for the title and routing fields in one FCM data message.
// Emoji travel beside the ink, as "<line number><emoji>,…": an app from before them reads the ink alone
// and paints a dot there. 800 bytes of them still fit into the message.
export function encodeWallpaperInk(strokes: Array<Record<string, unknown>>): {
  ink: string;
  stamps?: string;
} {
  const stamps: string[] = [];
  let stampBytes = 0;
  let line = 0;
  const ink = strokes.flatMap((stroke) => {
    const points = Array.isArray(stroke.points) ? stroke.points.filter(
      (p): p is { x: number; y: number } => p && Number.isFinite(p.x) && Number.isFinite(p.y),
    ) : [];
    if (!points.length) return [];
    if (typeof stroke.emoji === 'string') {
      const stamp = `${line}${stroke.emoji}`;
      stampBytes += Buffer.byteLength(stamp) + 1;
      if (stampBytes > 800) return [];
      stamps.push(stamp);
      points.length = 1;
    }
    line++;
    const hex = String(stroke.color).replace(/^#/, '');
    const rgb = hex.length === 3 ? [...hex].map((s) => s + s).join('') : hex.slice(0, 6);
    const color = stroke.eraser === true ? 0xffffff : /^[0-9a-f]{6}$/i.test(rgb) ? parseInt(rgb, 16) : 0xb94f73;
    return [{ color, width: Math.max(1, Math.min(32, Math.round(Number(stroke.width) || 3))), points }];
  });
  // Every line and both of its ends stay. Points that say the least go first: the turns of a letter or
  // of a filled shape are what makes it readable.
  const room = Math.floor((MAX_INK_BYTES - ink.length * 6) / 2);
  const size = () => ink.reduce((n, { points }) => n + points.length, 0);
  for (const slack of [0.4, 0.8, 1.3, 2, 3, 5, 8]) {
    if (size() <= room) break;
    for (const line of ink) line.points = thin(line.points, slack);
  }
  const bookends = ink.reduce((n, s) => n + Math.min(s.points.length, 2), 0);
  const interior = size() - bookends;
  const ratio = interior ? Math.max(0, Math.min(1, (room - bookends) / interior)) : 0;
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
  return {
    ink: Buffer.from(bytes).toString('base64'),
    ...(stamps.length ? { stamps: stamps.join(',') } : {}),
  };
}
