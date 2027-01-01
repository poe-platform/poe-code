import { admitMermaidLimits, MermaidBudget, type MermaidDocument, type MermaidLayoutOptions, type MermaidScene, type SceneNode, type SceneGroup } from '../contracts.js';
import { resolveMermaidTheme, uiFont } from '../theme.js';
import { measureTextBlock } from '../text.js';

export function* layoutKanban(document: MermaidDocument, options?: MermaidLayoutOptions): Generator<void, MermaidScene, void> {
  const budget = options?.budget ?? new MermaidBudget(admitMermaidLimits(options?.limits), options?.signal);
  const { tokens: theme, backgroundColor } = resolveMermaidTheme(options);
  const padding = options?.padding ?? theme.padding;
  const nodes: SceneNode[] = [], groups: SceneGroup[] = [];
  let x = padding, height = padding * 2;
  let column: SceneGroup | undefined, y = padding + 16;
  for (const node of document.nodes) {
    yield; budget.chargeWork(node.label.length + 1); budget.chargeMemoryBytes(1024);
    const heading = !node.groupId;
    const measured = measureTextBlock(node.label, { fontFamily: uiFont(theme), fontSize: 14, lineHeight: 20, fontWeight: heading ? 700 : 400, maxWidth: 200 });
    const h = measured.height + 24;
    if (heading) {
      if (column) x += column.width + 24;
      y = padding + 16;
      column = { id: node.id, kind: 'subgraph', x, y: padding, width: 256, height: h + 24, rx: 8, fill: theme.groupSurface,
        headerFill: theme.groupHeaderSurface, headerHeight: 0, stroke: theme.groupBorder, strokeWidth: 1,
        label: { text: '', width: 0, x, y, fontSize: 14, fontWeight: 700, fontFamily: uiFont(theme), color: theme.text, align: 'left' } };
      groups.push(column);
    }
    const nx = x + 16;
    nodes.push({ id: node.id, groupId: node.groupId, shape: 'rounded', x: nx, y, width: 224, height: h, rx: 6,
      fill: heading ? 'transparent' : theme.surface, stroke: heading ? 'transparent' : node.style?.stroke ?? theme.border,
      strokeWidth: node.style?.strokeWidth ?? 1, shadow: false, dividers: [], badges: [],
      lines: measured.lines.map((line, i) => ({ ...line, x: nx + 12, y: y + 26 + i * 20, fontSize: 14,
        fontWeight: heading ? 700 : 400, fontFamily: uiFont(theme), color: theme.text, align: 'left' })) });
    y += h + 24;
    if (column) { column = { ...column, height: y - padding + 12 }; groups[groups.length - 1] = column; }
    height = Math.max(height, y + padding + 12);
  }
  const width = x + 256 + padding;
  return { family: 'kanban', direction: 'LR', width, height, viewBox: { x: 0, y: 0, width, height }, naturalBounds: { width, height },
    padding, theme, backgroundColor, groups, nodes, edges: [], notes: [], lifelines: [], activations: [] };
}
