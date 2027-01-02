import type { Diagnostic } from "./ast.js";
import type { GeometryBudget } from "./geometry-budget.js";
import { meshBounds, type Mesh, type Vec3 } from "./mesh.js";
import { previewKind } from "./preview.js";
import type { SceneNode } from "./scene.js";

interface Operand { mesh: Mesh; dimension: 2 | 3; highlight?: boolean }
type Bounds = ReturnType<typeof meshBounds>;
type Term = { highlight: boolean; bounds: Bounds; operand: Operand } | { highlight: boolean; bounds: Bounds; operation: "union" | "intersection" | "difference"; left: Term; right: Term };
interface Product { positive: Operand[]; negative: Operand[]; bounds?: Bounds }

function overlap(a: Bounds, b: Bounds): Bounds | undefined {
  const min = a.min.map((value, axis) => Math.max(value, b.min[axis]!)) as Vec3;
  const max = a.max.map((value, axis) => Math.min(value, b.max[axis]!)) as Vec3;
  return min.some((value, axis) => value > max[axis]!) ? undefined : { min, max };
}

/** Normalize Boolean expressions to a union of intersections, retaining whole
 * operands for the debugging renderer. Bounding boxes prune absent products;
 * no surface Boolean is needed outside geometry-producing nodes like render(). */
export function* previewProducts(scene: readonly SceneNode[], budget: GeometryBudget,
  build: (node: SceneNode, source: SceneNode) => Generator<void, Operand | undefined>,
  onDiagnostic?: (diagnostic: Diagnostic) => void, csgLimit?: number, onLimit = onDiagnostic): Generator<void, { dimension: 2 | 3 | undefined; products: Product[]; limited: boolean }> {
  let dimension: 2 | 3 | undefined;
  const detached: Term[] = [];
  const maxElements = csgLimit === undefined ? Infinity : csgLimit + 1;
  const boundsByOperand = new WeakMap<Operand, Bounds>();
  function combine(operation: "union" | "intersection" | "difference", left: Term | undefined, right: Term | undefined): Term | undefined {
    if (!left) return operation === "union" ? right : undefined;
    if (!right) return operation === "intersection" ? undefined : left;
    if (operation === "union" && left.highlight !== right.highlight) {
      detached.push(left.highlight ? left : right);
      return left.highlight ? right : left;
    }
    const intersection = overlap(left.bounds, right.bounds);
    if (!intersection && operation !== "union") return operation === "difference" ? left : undefined;
    const bounds = operation === "union" ? {
      min: left.bounds.min.map((value, axis) => Math.min(value, right.bounds.min[axis]!)) as Vec3,
      max: left.bounds.max.map((value, axis) => Math.max(value, right.bounds.max[axis]!)) as Vec3,
    } : operation === "intersection" ? intersection! : left.bounds;
    budget.allocate(1, 0);
    return { operation, left, right, bounds, highlight: operation === "difference" ? left.highlight : left.highlight && right.highlight };
  }
  function* join(terms: (Term | undefined)[], operation: "union" | "intersection"): Generator<void, Term | undefined> {
    let result = terms[0];
    for (let i = 1; i < terms.length; i++) {
      if (budget.step()) yield;
      result = combine(operation, result, terms[i]);
    }
    return result;
  }
  function* visit(node: SceneNode, wrappers: SceneNode[], depth: number): Generator<void, Term | undefined> {
    if (budget.step()) yield;
    if (depth > 512) throw new RangeError("geometry depth limit exceeded");
    if (node.modifiers.includes("*") || node.modifiers.includes("%")) return undefined;
    const kind = previewKind(node.operation);
    if (kind === "geometry") {
      let wrapped = node;
      for (let i = wrappers.length - 1; i >= 0; i--) {
        if (budget.step()) yield;
        wrapped = { ...wrappers[i]!, modifiers: [], children: [wrapped] };
      }
      const operand = yield* build(wrapped, node);
      if (!operand) return undefined;
      dimension ??= operand.dimension;
      if (operand.dimension !== dimension) {
        onDiagnostic?.({ severity: "warning", message: "Mixing 2D and 3D objects is not supported", location: node.location });
        onDiagnostic?.({ severity: "warning", message: `Ignoring ${operand.dimension}D child object for ${dimension}D operation`, location: node.location });
        return undefined;
      }
      if (!operand.mesh.faces.length) return undefined;
      if (budget.step(operand.mesh.vertices.length)) yield;
      const bounds = meshBounds(operand.mesh);
      boundsByOperand.set(operand, bounds);
      return { operand, bounds, highlight: node.modifiers.includes("#") };
    }
    if (kind === "wrapper") wrappers = [...wrappers, node];
    const operation = node.operation === "difference" || node.operation === "intersection" ? node.operation : "union";
    const children: (Term | undefined)[] = [];
    for (const child of node.children) {
      if (child.modifiers.includes("*") || child.modifiers.includes("%")) continue;
      children.push(yield* visit(child, wrappers, depth + 1));
    }
    const result = operation === "difference" ? combine("difference", children[0], yield* join(children.slice(1), "union"))
      : yield* join(children, operation);
    return result && node.modifiers.includes("#") ? { ...result, highlight: true } : result;
  }
  function* intersect(left: Product[], right: Product[]): Generator<void, { products: Product[]; elements: number } | undefined> {
    const result: Product[] = [];
    let elements = 0;
    for (const a of left) for (const b of right) {
      if (budget.step()) yield;
      const bounds = a.bounds && b.bounds ? overlap(a.bounds, b.bounds) : a.bounds ?? b.bounds;
      if (a.bounds && b.bounds && !bounds) continue;
      const positive: Operand[] = [], negative: Operand[] = [];
      const included = new Set<Operand>();
      for (const operand of [...a.positive, ...b.positive]) {
        if (budget.step()) yield;
        if (!included.has(operand)) { budget.allocate(1, 0); positive.push(operand); included.add(operand); }
      }
      included.clear();
      for (const operand of [...a.negative, ...b.negative]) {
        if (budget.step()) yield;
        if (!included.has(operand) && (!bounds || overlap(bounds, boundsByOperand.get(operand)!))) {
          budget.allocate(1, 0); negative.push(operand); included.add(operand);
        }
      }
      elements += positive.length + negative.length;
      if (elements > maxElements) return undefined;
      budget.allocate(1, 0); result.push({ positive, negative, ...(bounds ? { bounds } : {}) });
    }
    return { products: result, elements };
  }
  function* products(root: Term): Generator<void, Product[] | undefined> {
    const pending: { term: Term; negative: boolean; expanded: boolean; highlight: boolean }[] = [{ term: root, negative: false, expanded: false, highlight: false }];
    const highlighted = new WeakMap<Operand, Operand>();
    const results: { products: Product[]; elements: number }[] = [];
    while (pending.length) {
      if (budget.step()) yield;
      const entry = pending.pop()!, { term, negative, expanded } = entry;
      const highlight = entry.highlight || term.highlight;
      if ("operand" in term) {
        budget.allocate(2, 0);
        let operand = term.operand;
        if (highlight) {
          const previous = highlighted.get(operand);
          if (previous) operand = previous;
          else {
            const selected = { ...operand, highlight: true };
            highlighted.set(operand, selected); boundsByOperand.set(selected, term.bounds); operand = selected;
          }
        }
        results.push({ products: [{ positive: negative ? [] : [operand], negative: negative ? [operand] : [], ...(negative ? {} : { bounds: term.bounds }) }], elements: 1 });
      } else if (!expanded) {
        budget.allocate(3, 0);
        pending.push({ term, negative, expanded: true, highlight },
          { term: term.right, negative: term.operation === "difference" ? !negative : negative, expanded: false, highlight },
          { term: term.left, negative, expanded: false, highlight });
      } else {
        const right = results.pop()!, left = results.pop()!;
        const union = (term.operation === "union") !== negative;
        if (union) {
          const elements = left.elements + right.elements;
          if (elements > maxElements) return undefined;
          budget.allocate(right.products.length, 0);
          for (const product of right.products) {
            if (budget.step()) yield;
            left.products.push(product);
          }
          results.push({ products: left.products, elements });
        } else {
          const result = yield* intersect(left.products, right.products);
          if (!result) return undefined;
          results.push(result);
        }
      }
    }
    return results[0]!.products;
  }
  const roots: (Term | undefined)[] = [];
  for (const node of scene) roots.push(yield* visit(node, [], 0));
  const root = yield* join(roots, "union");
  let limited = false;
  const normalized: Product[] = [];
  for (const [index, tree] of [root, ...detached].entries()) {
    if (!tree) continue;
    const result = yield* products(tree);
    if (result) {
      if (budget.step(result.length)) yield;
      budget.allocate(result.length, 0);
      for (const product of result) normalized.push(product);
    } else {
      limited ||= index === 0;
      onLimit?.({ severity: "warning", message: `Normalized tree is growing past ${csgLimit} elements. Aborting normalization.`, location: scene[0]!.location });
      if (index === 0) onLimit?.({ severity: "warning", message: "CSG normalization resulted in an empty tree", location: scene[0]!.location });
    }
  }
  return { dimension, products: normalized, limited };
}

/** Assemble whole operands only for the debugging renderer. Normal previews
 * use the same product normalization to check limits, then evaluate the solid. */
export function* thrownTogether(products: readonly Product[], budget: GeometryBudget): Generator<void, { mesh: Mesh; highlights: Mesh }> {
  const positive = new Set<Operand>(), negative = new Set<Operand>();
  for (const product of products) {
    for (const operand of product.positive) { if (budget.step()) yield; positive.add(operand); }
    for (const operand of product.negative) { if (budget.step()) yield; negative.add(operand); }
  }
  const mesh: Mesh = { dimension: 3, vertices: [], faces: [] }, highlights: Mesh = { dimension: 3, vertices: [], faces: [] };
  for (const [operands, cut] of [[positive, false], [negative, true]] as const) for (const operand of operands) {
    const target = operand.highlight ? highlights : mesh, offset = target.vertices.length;
    budget.allocate(operand.mesh.vertices.length, operand.mesh.faces.length);
    for (const point of operand.mesh.vertices) { if (budget.step()) yield; target.vertices.push(point); }
    for (const face of operand.mesh.faces) {
      if (budget.step(face.vertices.length)) yield;
      target.faces.push({ ...face, vertices: face.vertices.map(index => index + offset), ...(cut ? { cut: true } : {}) });
    }
  }
  return { mesh, highlights };
}
