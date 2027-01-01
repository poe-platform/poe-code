import { admitMermaidLimits, MermaidBudget, MermaidError, type MermaidDocument, type MermaidLayoutOptions, type MermaidScene, type Rect, type SceneNode } from '../contracts.js';
import { resolveMermaidTheme, uiFont } from '../theme.js';
import { measureLineWidth } from '../text.js';

/** Iterative slice-and-dice layout: each sibling receives its fraction of the parent area. */
export function* layoutTreemap(document: MermaidDocument, options?: MermaidLayoutOptions): Generator<void, MermaidScene, void> {
  const budget = options?.budget ?? new MermaidBudget(admitMermaidLimits(options?.limits), options?.signal);
  const { tokens: theme, backgroundColor } = resolveMermaidTheme(options);
  const data = document.treemap!;
  budget.chargeMemoryBytes(data.length * 256);
  const children: number[][] = Array.from({ length: data.length + 1 }, () => []);
  const totals = data.map(item => item.value);
  totals.push(0);
  for (let i = data.length - 1; i >= 0; i--) {
    yield;
    budget.chargeWork();
    const parent = data[i]!.parent < 0 ? data.length : data[i]!.parent;
    children[parent]!.push(i);
    totals[parent]! += totals[i]!;
    if (!Number.isFinite(totals[parent])) throw new MermaidError('E_SYNTAX', 'Treemap total exceeds numeric range');
  }
  const padding = options?.padding ?? theme.padding;
  const width = 640 + 2 * padding, height = 400 + 2 * padding;
  const bounds: Rect[] = new Array(data.length);
  const nodes: SceneNode[] = [];
  const description = document.description ? [document.description] : [];
  const pending = [{ index: data.length, box: { x: padding, y: padding, width: 640, height: 400 } }];
  while (pending.length) {
    yield;
    budget.chargeWork();
    const { index, box } = pending.pop()!;
    const horizontal = box.width >= box.height;
    let offset = 0;
    for (const child of children[index]!.reverse()) {
      yield;
      budget.chargeWork();
      if (totals[child] === 0 || totals[index] === 0) continue;
      const fraction = totals[child]! / totals[index]!;
      const size = (horizontal ? box.width : box.height) * fraction;
      const rect = { x: box.x + (horizontal ? offset : 0), y: box.y + (horizontal ? 0 : offset), width: horizontal ? size : box.width, height: horizontal ? box.height : size };
      bounds[child] = rect;
      offset += size;
      if (children[child]!.length) {
        const inset = Math.min(4, rect.width / 4, rect.height / 4);
        const header = Math.min(28, rect.height / 3);
        pending.push({ index: child, box: { x: rect.x + inset, y: rect.y + header, width: rect.width - 2 * inset, height: rect.height - header - inset } });
      }
    }
  }
  for (let i = 0; i < data.length; i++) {
    yield;
    budget.chargeWork();
    const rect = bounds[i];
    if (!rect) continue;
    const branch = children[i]!.length > 0;
    const label = document.nodes[i]!.label;
    const value = String(totals[i]);
    budget.chargeWork(label.length + value.length);
    const room = Math.max(0, rect.width - 8);
    const textWidth = branch ? measureLineWidth(label, 1, uiFont(theme), 400) + measureLineWidth(value, 1, uiFont(theme), 400) + 1 : Math.max(measureLineWidth(label, 1, uiFont(theme), 400), measureLineWidth(value, 1, uiFont(theme), 400));
    const fontSize = Math.min(14, Math.max(0, rect.height - 12) / (branch ? 3 : 4), room / Math.max(1, textWidth));
    if (fontSize < 8) description.push(`${label}: ${value}`);
    nodes.push({ id: document.nodes[i]!.id, ...rect, shape: 'rect', rx: 0, fill: branch ? theme.groupSurface : theme.accentSurface,
      stroke: theme.borderStrong, strokeWidth: 1, shadow: false, dividers: [], badges: [], lines: fontSize < 8 ? [] : [
        { text: label, width: measureLineWidth(label, fontSize, uiFont(theme), 400), x: rect.x + 4, y: rect.y + fontSize + 2, color: theme.text, fontSize, fontWeight: 400, fontFamily: uiFont(theme), align: 'left' },
        { text: value, width: measureLineWidth(value, fontSize, uiFont(theme), 400), x: branch ? rect.x + rect.width - 4 : rect.x + 4, y: rect.y + (branch ? fontSize : fontSize * 2) + 2, color: theme.text, fontSize, fontWeight: 400, fontFamily: uiFont(theme), align: branch ? 'right' : 'left' }
      ] });
  }
  return { family: 'treemap', direction: 'TD', width, height, viewBox: { x: 0, y: 0, width, height }, naturalBounds: { width, height }, padding, theme, backgroundColor, title: document.title, description: description.length ? description.join('\n') : undefined, nodes, groups: [], edges: [], notes: [], lifelines: [], activations: [] };
}
