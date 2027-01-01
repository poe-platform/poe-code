import { admitMermaidLimits, MermaidBudget, type MermaidDocument, type MermaidLayoutOptions, type MermaidScene } from '../contracts.js';
import { resolveMermaidTheme, uiFont } from '../theme.js';
import { measureLineWidth } from '../text.js';

export function layoutInfo(document: MermaidDocument, options?: MermaidLayoutOptions): MermaidScene {
  const budget = options?.budget ?? new MermaidBudget(admitMermaidLimits(options?.limits), options?.signal);
  budget.chargeWork();
  budget.chargeMemoryBytes(1024);
  const { tokens: theme, backgroundColor } = resolveMermaidTheme(options);
  const text = document.nodes[0]!.label;
  const textWidth = measureLineWidth(text, 32, uiFont(theme), 400);
  return { family: 'info', direction: 'LR', width: 400, height: 100,
    viewBox: { x: 0, y: 0, width: 400, height: 100 }, naturalBounds: { width: 400, height: 100 },
    padding: 0, theme, backgroundColor, title: document.title, description: document.description,
    nodes: [{ id: 'info', shape: 'rect', x: 100 - textWidth / 2, y: 8, width: textWidth, height: 40,
      rx: 0, fill: 'transparent', stroke: 'transparent', strokeWidth: 0, shadow: false, dividers: [], badges: [],
      lines: [{ text, x: 100, y: 40, width: textWidth, fontSize: 32, fontWeight: 400, fontFamily: uiFont(theme), color: theme.text, align: 'center' }] }],
    edges: [], groups: [], notes: [], lifelines: [], activations: [] };
}
