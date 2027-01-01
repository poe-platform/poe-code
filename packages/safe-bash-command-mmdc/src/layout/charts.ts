import { admitMermaidLimits, MermaidBudget, type MermaidDocument, type MermaidLayoutOptions, type MermaidScene, type SceneNode, type SceneEdge } from '../contracts.js';
import { resolveMermaidTheme } from '../theme.js';
import { measureLineWidth } from '../text.js';

export function* layoutChart(document: MermaidDocument, options?: MermaidLayoutOptions): Generator<void, MermaidScene, void> {
  const budget = options?.budget ?? new MermaidBudget(admitMermaidLimits(options?.limits), options?.signal);
  const { tokens: theme, backgroundColor } = resolveMermaidTheme(options);
  const padding = options?.padding ?? theme.padding;
  const chart = document.chart!;
  let labelWidth = 0;
  for (const label of chart.xLabels) {
    yield; budget.chargeWork(label.length);
    labelWidth = Math.max(labelWidth, measureLineWidth(label, 13, 'ui', 400));
  }
  const left = padding + Math.max(80, chart.horizontal ? labelWidth + 12 : 0), top = padding + 40;
  const size = document.family === 'xy' && !chart.horizontal ? Math.max(480, chart.xLabels.length * (labelWidth + 12)) : 480;
  let width = left + size + padding + 80, height = top + size + padding + 80;
  const nodes: SceneNode[] = [], edges: SceneEdge[] = [];
  const rectangle = (id: string, x: number, y: number, w: number, h: number, fill: string): SceneNode => {
    const node: SceneNode = { id, shape: 'rect', x, y, width: w, height: h, rx: 0, fill, stroke: 'transparent', strokeWidth: 0, shadow: false, lines: [], badges: [], dividers: [] };
    nodes.push(node); return node;
  };
  const text = (id: string, value: string, x: number, y: number, align: 'left' | 'center' | 'right' = 'center'): void => {
    if (!value) return;
    budget.chargeWork(value.length);
    const textWidth = measureLineWidth(value, 13, 'ui', 400);
    const node = rectangle(id, x - (align === 'center' ? textWidth / 2 : align === 'right' ? textWidth : 0), y - 16, textWidth, 24, 'transparent');
    nodes[nodes.length - 1] = { ...node, lines: [{ text: value, width: textWidth, x, y, fontSize: 13, fontWeight: 400, fontFamily: 'ui', color: theme.text, align }] };
  };
  const line = (id: string, x1: number, y1: number, x2: number, y2: number, color = theme.border): void => {
    const points = [{ x: x1, y: y1 }, { x: x2, y: y2 }];
    edges.push({ id, from: '', to: '', points, segments: [{ kind: 'M', ...points[0]! }, { kind: 'L', ...points[1]! }], d: `M ${x1} ${y1} L ${x2} ${y2}`, stroke: color, strokeWidth: 2, lineStyle: 'solid', startMarker: undefined, endMarker: undefined, sourcePort: points[0]!, targetPort: points[1]!, sourceNormal: { x: 0, y: 0 }, targetNormal: { x: 0, y: 0 } });
  };
  if (document.family === 'quadrant') {
    for (let i = 0; i < 4; i++) {
      const x = left + (i === 0 || i === 3 ? size / 2 : 0), y = top + (i >= 2 ? size / 2 : 0);
      rectangle(`quadrant_${i}`, x, y, size / 2, size / 2, i % 2 ? theme.surface : theme.accentSurface);
      text(`heading_${i}`, chart.quadrants[i]!, x + size / 4, y + 24);
    }
    line('x_middle', left, top + size / 2, left + size, top + size / 2);
    line('y_middle', left + size / 2, top, left + size / 2, top + size);
    text('x_low', chart.xLabels[0] ?? '', left, top + size + 30, 'left');
    text('x_high', chart.xLabels[1] ?? '', left + size, top + size + 30, 'right');
    text('y_low', chart.yLabels?.[0] ?? '', left, top + size + 55, 'left');
    text('y_high', chart.yLabels?.[1] ?? '', left, top - 16, 'left');
    for (const [i, point] of chart.points.entries()) {
      yield; budget.chargeWork();
      const x = left + point.x * size, y = top + (1 - point.y) * size;
      const node = rectangle(`point_${i}`, x - 4, y - 4, 8, 8, theme.accent);
      nodes[nodes.length - 1] = { ...node, shape: 'circle' };
    }
    for (const [i, point] of chart.points.entries()) {
      yield; budget.chargeWork(point.label.length);
      const x = left + point.x * size, y = top + (1 - point.y) * size;
      const textWidth = measureLineWidth(point.label, 13, 'ui', 400);
      width = Math.max(width, textWidth + padding * 2);
      const labelX = Math.max(padding + textWidth / 2, Math.min(width - padding - textWidth / 2, x));
      let labelY = y - 10, placed = false;
      // Keep data coordinates fixed; search nearby rows for a clear label.
      for (let row = 0; row <= Math.ceil(size / 26); row++) {
        for (const candidate of [y - 10 - row * 26, y + 28 + row * 26]) {
          yield; budget.chargeWork();
          if (candidate - 16 < padding || candidate + 8 > height - padding) continue;
          let blocked = false;
          for (const node of nodes) {
            yield; budget.chargeWork();
            if (!node.lines.length && node.shape !== 'circle') continue;
            if (labelX - textWidth / 2 < node.x + node.width + 3 && labelX + textWidth / 2 > node.x - 3 && candidate - 16 < node.y + node.height + 3 && candidate + 8 > node.y - 3) { blocked = true; break; }
          }
          if (!blocked) { labelY = candidate; placed = true; break; }
        }
        if (placed) break;
      }
      if (!placed) { labelY = height - padding + 18; height += 26; }
      text(`point_label_${i}`, point.label, labelX, labelY);
      if (Math.abs(labelY - y) > 30 || labelX !== x) line(`point_leader_${i}`, x, y, labelX, labelY < y ? labelY + 4 : labelY - 16);
    }
  } else {
    const [min, max] = chart.yRange!;
    const count = chart.series[0]!.values.length;
    const slot = size / count;
    const coordinate = (value: number): number => Math.max(0, Math.min(1, (value - min) / (max - min))) * size;
    const position = (index: number, value: number): { x: number; y: number } => chart.horizontal
      ? { x: left + coordinate(value), y: top + (index + 0.5) * slot }
      : { x: left + (index + 0.5) * slot, y: top + size - coordinate(value) };
    for (let i = 0; i <= 5; i++) {
      yield; budget.chargeWork();
      const value = min + (max - min) * i / 5;
      if (chart.horizontal) {
        const x = left + size * i / 5;
        line(`grid_${i}`, x, top, x, top + size);
        text(`tick_${i}`, String(Number(value.toPrecision(6))), x, top + size + 24);
      } else {
        const y = top + size - size * i / 5;
        line(`grid_${i}`, left, y, left + size, y);
        text(`tick_${i}`, String(Number(value.toPrecision(6))), left - 12, y + 4, 'right');
      }
    }
    const bars = chart.series.filter(series => series.kind === 'bar').length;
    let barIndex = 0;
    for (const [seriesIndex, series] of chart.series.entries()) {
      yield;
      const color = [theme.accent, theme.edge, theme.borderStrong][seriesIndex % 3]!;
      for (const [i, value] of series.values.entries()) {
        yield; budget.chargeWork();
        const point = position(i, value);
        if (series.kind === 'bar') {
          const base = position(i, Math.max(min, Math.min(max, 0)));
          const thickness = slot * 0.7 / bars;
          const offset = -slot * 0.35 + barIndex * thickness;
          rectangle(`bar_${seriesIndex}_${i}`, chart.horizontal ? Math.min(point.x, base.x) : point.x + offset, chart.horizontal ? point.y + offset : Math.min(point.y, base.y), chart.horizontal ? Math.abs(point.x - base.x) : thickness, chart.horizontal ? thickness : Math.abs(point.y - base.y), color);
        } else if (i) {
          const previous = position(i - 1, series.values[i - 1]!);
          line(`line_${seriesIndex}_${i}`, previous.x, previous.y, point.x, point.y, color);
        }
      }
      if (series.kind === 'bar') barIndex++;
    }
    for (let i = 0; i < count; i++) {
      yield; budget.chargeWork();
      const value = chart.xLabels[i] ?? String(chart.xRange ? chart.xRange[0] + (chart.xRange[1] - chart.xRange[0]) * i / Math.max(1, count - 1) : i + 1);
      if (chart.horizontal) text(`category_${i}`, value, left - 12, top + (i + 0.5) * slot + 4, 'right');
      else text(`category_${i}`, value, left + (i + 0.5) * slot, top + size + 24);
    }
    text('y_label', chart.yLabel, left, top - 18, 'left');
    text('x_label', chart.xLabel, left + size / 2, top + size + 55);
  }
  // Grid/series paths are drawn before nodes by all renderers; keep quadrant
  // backgrounds behind their points without covering the center dividers.
  if (document.family === 'quadrant') {
    rectangle('x_divider', left, top + size / 2, size, 1, theme.border);
    rectangle('y_divider', left + size / 2, top, 1, size, theme.border);
  }
  return { family: document.family, direction: 'LR', width, height, viewBox: { x: 0, y: 0, width, height }, naturalBounds: { width, height }, padding, theme, backgroundColor, title: document.title, nodes, edges, groups: [], notes: [], lifelines: [], activations: [] };
}
