import { admitMermaidLimits, MermaidBudget, MermaidError, type MermaidDocument, type MermaidLayoutOptions, type MermaidScene, type SceneNode, type SceneGroup } from '../contracts.js';
import { layoutGraphDocumentSteps } from './graph.js';
import { routeGraphEdgesSteps } from './routing.js';

export function* layoutBlock(document: MermaidDocument, options?: MermaidLayoutOptions): Generator<void, MermaidScene, void> {
  const budget = options?.budget ?? new MermaidBudget(admitMermaidLimits(options?.limits), options?.signal);
  // Existing graph sizing retains labels, shapes, and styles; grid placement
  // replaces ranks and routes edges against the resulting rectangles.
  const scene = yield* layoutGraphDocumentSteps({ ...document, edges: [] }, options);
  const block = document.block!;
  const nodeById = new Map(scene.nodes.map(node => [node.id, node]));
  const groupById = new Map(scene.groups.map(group => [group.id, group]));
  const children = new Map<string, typeof block.cells[number][]>();
  for (const cell of block.cells) {
    yield; budget.chargeWork();
    const key = cell.groupId ?? '';
    const list = children.get(key) ?? [];
    list.push(cell); children.set(key, list);
  }
  const boxes = new Map<string, { width: number; height: number }>();
  const positions = new Map<typeof block.cells[number], { x: number; y: number; width: number; height: number }>();
  const gap = 32, inset = 24;
  function* size(id: string, depth: number): Generator<void, { width: number; height: number }, void> {
    budget.enterDepth(depth);
    const cells = children.get(id) ?? [];
    let autoColumns = 0, cellWidth = 120, cellHeight = 64;
    for (const cell of cells) {
      yield; budget.chargeWork();
      const box = groupById.has(cell.id) ? yield* size(cell.id, depth + 1) : nodeById.get(cell.id);
      if (box) { cellWidth = Math.max(cellWidth, (box.width - gap * (cell.span - 1)) / cell.span); cellHeight = Math.max(cellHeight, box.height); }
      autoColumns += cell.span;
    }
    const columns = block.columns[id] || Math.max(1, autoColumns);
    let column = 0, row = 0;
    for (const cell of cells) {
      yield; budget.chargeWork();
      if (cell.span > columns) throw new MermaidError('E_SYNTAX', 'Block span exceeds column count');
      if (column + cell.span > columns) { column = 0; row++; }
      positions.set(cell, { x: inset + column * (cellWidth + gap), y: inset + row * (cellHeight + gap), width: cellWidth * cell.span + gap * (cell.span - 1), height: cellHeight });
      column += cell.span;
    }
    const box = { width: inset * 2 + columns * cellWidth + (columns - 1) * gap, height: inset * 2 + (row + 1) * cellHeight + row * gap };
    if (!Number.isFinite(box.width) || !Number.isFinite(box.height)) throw new MermaidError('E_LIMIT', 'Block dimensions exceed numeric range');
    boxes.set(id, box); return box;
  }
  const root = yield* size('', 0);
  const nodes: SceneNode[] = [], groups: SceneGroup[] = [];
  function* place(id: string, x: number, y: number): Generator<void, void, void> {
    for (const cell of children.get(id) ?? []) {
      yield; budget.chargeWork();
      if (!cell.id) continue;
      const box = positions.get(cell)!;
      const group = groupById.get(cell.id);
      if (group) {
        const dimensions = boxes.get(cell.id)!;
        groups.push({ ...group, x: x + box.x, y: y + box.y, width: box.width, height: box.height, headerHeight: 0, label: { ...group.label, text: '', x: x + box.x, y: y + box.y } });
        yield* place(cell.id, x + box.x + (box.width - dimensions.width) / 2, y + box.y + (box.height - dimensions.height) / 2);
        continue;
      }
      const node = nodeById.get(cell.id);
      if (!node) continue;
      const nx = x + box.x, ny = y + box.y + (box.height - node.height) / 2;
      const dx = nx - node.x + (box.width - node.width) / 2, dy = ny - node.y;
      nodes.push({ ...node, x: nx, y: ny, width: box.width,
        lines: node.lines.map(line => ({ ...line, x: line.x + dx, y: line.y + dy })),
        dividers: node.dividers.map(line => ({ ...line, x1: line.x1 + dx, x2: line.x2 + dx, y1: line.y1 + dy, y2: line.y2 + dy })),
        badges: node.badges.map(badge => ({ ...badge, x: badge.x + dx, y: badge.y + dy, text: { ...badge.text, x: badge.text.x + dx, y: badge.text.y + dy } })) });
    }
  }
  yield* place('', scene.padding, scene.padding);
  const edges = yield* routeGraphEdgesSteps(document.edges, nodes, groups, 'LR', scene.theme, new Map());
  const width = root.width + scene.padding * 2, height = root.height + scene.padding * 2;
  return { ...scene, nodes, groups, edges, width, height, viewBox: { x: 0, y: 0, width, height }, naturalBounds: { width, height } };
}
