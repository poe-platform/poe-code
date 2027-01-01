import { admitMermaidLimits, MermaidBudget, MermaidError, type MermaidDocument, type MermaidLayoutOptions, type MermaidScene, type SceneNode, type SceneEdge, type Point } from '../contracts.js';
import { resolveMermaidTheme, uiFont } from '../theme.js';
import { measureLineWidth } from '../text.js';

export function* layoutRadar(document: MermaidDocument, options?: MermaidLayoutOptions): Generator<void, MermaidScene, void> {
  const budget = options?.budget ?? new MermaidBudget(admitMermaidLimits(options?.limits), options?.signal);
  const { tokens: theme, backgroundColor } = resolveMermaidTheme(options);
  const padding = options?.padding ?? theme.padding, radar = document.radar!;
  const radius = 200, rings = Math.ceil(radar.ticks);
  const extent = rings ? radius * rings / radar.ticks : radius;
  if (!Number.isFinite(extent) || extent > 1e6) throw new MermaidError('E_LIMIT', 'Radar grid exceeds layout bounds');
  let widest = 0, legendWidth = 0, maximum = 0;
  for (const axis of radar.axes) { yield; budget.chargeWork(axis.label.length); widest = Math.max(widest, measureLineWidth(axis.label, 13, uiFont(theme), 400)); }
  for (const curve of radar.curves) {
    yield; budget.chargeWork(curve.label.length);
    legendWidth = Math.max(legendWidth, measureLineWidth(curve.label, 13, uiFont(theme), 400));
    for (const value of curve.values) { yield; budget.chargeWork(); maximum = Math.max(maximum, value); }
  }
  const max = radar.max ?? maximum;
  const center = { x: padding + widest + extent + 24, y: padding + extent + 32 };
  const plotWidth = 2 * center.x;
  const width = plotWidth + (radar.showLegend ? legendWidth + 56 + padding : 0);
  const scale = radar.min !== 0 && max > radar.min && radar.curves.length > 0;
  const height = Math.max(2 * center.y + (scale ? 28 : 0), radar.showLegend ? 2 * padding + radar.curves.length * 26 + 8 : 0);
  const nodes: SceneNode[] = [], edges: SceneEdge[] = [];
  const position = (i: number, length: number, count = radar.axes.length): Point => {
    const angle = 2 * Math.PI * i / count - Math.PI / 2;
    return { x: center.x + length * Math.cos(angle), y: center.y + length * Math.sin(angle) };
  };
  const path = (id: string, points: Point[], color: string, series?: number): void => {
    budget.chargeMemoryBytes(points.length * 192); budget.chargeWork(points.length);
    edges.push({ id, from: '', to: '', points, segments: points.map((p, i) => ({ kind: i ? 'L' : 'M', ...p })), d: points.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`).join(' '), stroke: color, strokeWidth: series === undefined ? 1 : 3, lineStyle: series !== undefined && series % 2 ? 'dotted' : 'solid', startMarker: undefined, endMarker: undefined, sourcePort: points[0]!, targetPort: points.at(-1)!, sourceNormal: { x: 0, y: 0 }, targetNormal: { x: 0, y: 0 } });
  };
  const text = (id: string, value: string, x: number, y: number, color = theme.text): void => {
    budget.chargeMemoryBytes(1024); budget.chargeWork(value.length);
    const textWidth = measureLineWidth(value, 13, uiFont(theme), 400);
    nodes.push({ id, shape: 'rect', x: x - textWidth / 2, y: y - 16, width: textWidth, height: 24, rx: 0, fill: 'transparent', stroke: 'transparent', strokeWidth: 0, shadow: false, lines: [{ text: value, width: textWidth, x, y, fontSize: 13, fontWeight: 400, fontFamily: uiFont(theme), color, align: 'center' }], badges: [], dividers: [] });
  };
  for (let ring = 1; ring <= rings; ring++) {
    const count = radar.graticule === 'circle' ? 64 : radar.axes.length;
    if (!count) continue;
    const points: Point[] = [];
    for (let i = 0; i < count; i++) { yield; budget.chargeWork(); points.push(position(i, radius * ring / radar.ticks, count)); }
    points.push(points[0]!); path(`radar_grid_${ring}`, points, theme.border);
  }
  for (const [i, axis] of radar.axes.entries()) {
    yield; budget.chargeWork();
    path(`radar_axis_${i}`, [center, position(i, radius)], theme.borderStrong);
    const p = position(i, radius + 18);
    const dx = p.x - center.x;
    text(`radar_label_${i}`, axis.label, p.x + (Math.abs(dx) < 1 ? 0 : Math.sign(dx) * measureLineWidth(axis.label, 13, uiFont(theme), 400) / 2), p.y + 4);
  }
  for (const [i, curve] of radar.curves.entries()) {
    yield; budget.chargeWork();
    const color = [theme.accent, theme.edge, theme.accentText][i % 3]!;
    if (radar.axes.length && curve.values.length === radar.axes.length) {
      const points: Point[] = [];
      for (const [j, value] of curve.values.entries()) {
        yield; budget.chargeWork();
        const fraction = max === radar.min ? 0 : Math.max(0, Math.min(1, (value - radar.min) / (max - radar.min)));
        points.push(position(j, radius * fraction));
      }
      points.push(points[0]!); path(`radar_curve_${i}`, points, color, i);
    }
    if (radar.showLegend) {
      const y = padding + 20 + i * 26;
      path(`radar_swatch_${i}`, [{ x: plotWidth, y: y - 4 }, { x: plotWidth + 24, y: y - 4 }], color, i);
      text(`radar_legend_${i}`, curve.label, plotWidth + 40 + legendWidth / 2, y);
    }
  }
  if (scale) text('radar_scale', `Scale ${radar.min}–${max}`, center.x, 2 * center.y - padding + 18);
  return { family: 'radar', direction: 'LR', width, height, viewBox: { x: 0, y: 0, width, height }, naturalBounds: { width, height }, padding, theme, backgroundColor, title: document.title, nodes, edges, groups: [], notes: [], lifelines: [], activations: [] };
}
