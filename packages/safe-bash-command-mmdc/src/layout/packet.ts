import { admitMermaidLimits, MermaidBudget, type MermaidDocument, type MermaidLayoutOptions, type MermaidScene, type SceneNode, type SceneTextLine } from '../contracts.js';
import { resolveMermaidTheme, uiFont } from '../theme.js';
import { measureLineWidth } from '../text.js';

export function* layoutPacket(document: MermaidDocument, options?: MermaidLayoutOptions): Generator<void, MermaidScene, void> {
  const budget = options?.budget ?? new MermaidBudget(admitMermaidLimits(options?.limits), options?.signal);
  const { tokens: theme, backgroundColor } = resolveMermaidTheme(options);
  const padding = options?.padding ?? theme.padding;
  const nodes: SceneNode[] = [];
  let rows = 1;
  for (const [i, field] of document.packet!.entries()) {
    const label = document.nodes[i]!.label;
    for (let start = field.start; start <= field.end;) {
      yield;
      budget.chargeWork(label.length + 1);
      budget.chargeMemoryBytes(1024 + label.length * 2);
      const row = Math.floor(start / 32), end = Math.min(field.end, row * 32 + 31);
      const x = padding + start % 32 * 32, y = padding + 20 + row * 72;
      const width = (end - start + 1) * 32;
      const lines: SceneTextLine[] = [];
      const line = (text: string, x: number, y: number, size: number, align: SceneTextLine['align']): void => {
        lines.push({ text, x, y, width: measureLineWidth(text, size, uiFont(theme), 400), fontSize: size, fontWeight: 400, fontFamily: uiFont(theme), color: theme.text, align });
      };
      // Keep the complete label inside its field, including narrow single-bit fields.
      const labelWidth = measureLineWidth(label, 14, uiFont(theme), 400);
      const size = Math.min(14, 14 * (width - 8) / Math.max(1, labelWidth));
      line(label, x + width / 2, y + 24 + size * 0.35, size, 'center');
      line(String(start), x + (start === end ? width / 2 : 4), y - 5, 10, start === end ? 'center' : 'left');
      if (end !== start) line(String(end), x + width - 4, y - 5, 10, 'right');
      nodes.push({ id: `${document.nodes[i]!.id}_${row}`, shape: 'rect', x, y, width, height: 48, rx: 0,
        fill: theme.surface, stroke: theme.border, strokeWidth: 1, shadow: false, lines, dividers: [], badges: [] });
      rows = row + 1;
      start = end + 1;
    }
  }
  const width = padding * 2 + 1024, height = padding * 2 + rows * 72;
  return { family: 'packet', direction: 'LR', width, height, viewBox: { x: 0, y: 0, width, height }, naturalBounds: { width, height }, padding, theme, backgroundColor, title: document.title, description: document.description, nodes, edges: [], groups: [], notes: [], lifelines: [], activations: [] };
}
