import type { GeometryBudget } from "./geometry-budget.js";
import type { SceneNode } from "./scene.js";

export interface PreviewScene { node: SceneNode; background: boolean; highlight: boolean }

export function previewKind(operation: string): "wrapper" | "boolean" | "geometry" {
  switch (operation) {
    case "translate": case "rotate": case "scale": case "mirror": case "multmatrix": case "color": return "wrapper";
    case "union": case "difference": case "intersection": case "group": return "boolean";
    default: return "geometry";
  }
}

/** Geometry-producing operations evaluate their children before preview modifiers apply. */
export function* previewScenes(scene: readonly SceneNode[], budget: GeometryBudget): Generator<void | PreviewScene> {
  function* visit(node: SceneNode, transforms: SceneNode[], highlighted: boolean, covered: boolean, depth: number): Generator<void | PreviewScene> {
    if (budget.step()) yield;
    if (depth > 512) throw new RangeError("geometry depth limit exceeded");
    if (node.modifiers.includes("*")) return;
    highlighted ||= node.modifiers.includes("#");
    const background = node.modifiers.includes("%");
    if (background || highlighted && !covered) {
      let selected = background ? { ...node, modifiers: node.modifiers.filter(modifier => modifier !== "%") } : node;
      for (let index = transforms.length - 1; index >= 0; index--) {
        if (budget.step()) yield;
        selected = { ...transforms[index]!, modifiers: [], children: [selected] };
      }
      yield { node: selected, background, highlight: highlighted };
      covered = highlighted;
    }
    const kind = previewKind(node.operation);
    if (kind === "geometry") return;
    if (kind === "wrapper") transforms = [...transforms, node];
    for (const child of node.children) yield* visit(child, transforms, highlighted, covered, depth + 1);
  }
  for (const node of scene) yield* visit(node, [], false, false, 0);
}
