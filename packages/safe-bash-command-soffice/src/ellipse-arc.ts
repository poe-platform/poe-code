/** ODF arcs run from the end angle clockwise to the start angle in page coordinates. */
export function ellipseArc(cx: number, cy: number, rx: number, ry: number, start: number, end: number): {x: number; y: number}[] {
  // ODF import retains hundredths of a degree. Normalize before subdividing so
  // even multi-turn authored angles produce at most twelve cubic segments.
  start = Math.trunc(start * 100);
  end = Math.trunc(end * 100);
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error("Invalid ODP ellipse angles");
  start = (start % 36000 + 36000) % 36000 / 100;
  end = (end % 36000 + 36000) % 36000 / 100;
  const sweep = (end - start + 360) % 360;
  const angle = end * Math.PI / 180;
  const points = [{x: cx + rx * Math.cos(angle), y: cy - ry * Math.sin(angle)}];
  // Equal angles retain the endpoint so a sector can close through its center.
  if (!sweep) return points;
  const count = Math.ceil(sweep / 30), step = -sweep * Math.PI / 180 / count;
  const k = 4 / 3 * Math.tan(step / 4);
  for (let index = 0; index < count; index++) {
    const from = angle + index * step, to = angle + (index + 1) * step;
    points.push(
      {x: cx + rx * (Math.cos(from) - k * Math.sin(from)), y: cy - ry * (Math.sin(from) + k * Math.cos(from))},
      {x: cx + rx * (Math.cos(to) + k * Math.sin(to)), y: cy - ry * (Math.sin(to) - k * Math.cos(to))},
      {x: cx + rx * Math.cos(to), y: cy - ry * Math.sin(to)}
    );
  }
  return points;
}
