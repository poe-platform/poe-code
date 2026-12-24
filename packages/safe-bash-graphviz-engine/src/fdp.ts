import type { GraphLayout, Point } from "@poe-code/graphviz-ast";
import { UsageError } from "./index.js";

/** FDP's cooled attractive/repulsive forces operate in inches, independently of neato stress. */
export function fdpPositions(
  graph: GraphLayout,
  inputScale: number,
  checkBudget?: () => void
): Point[] {
  const { nodes, edges, attributes } = graph;
  const number = (value: string | undefined, fallback: number, name: string) => {
    const result = value === undefined ? fallback : Number(value);
    if (!Number.isFinite(result) || result < 0) throw new UsageError(`invalid fdp ${name}`);
    return result;
  };
  const k = number(attributes.K, 0.3, "K");
  const iterations = number(attributes.maxiter, 600, "maxiter");
  const temperature = attributes.T0 === undefined ? undefined : number(attributes.T0, 0, "T0");
  const start = attributes.start ?? "1";
  const seedText = start.startsWith("random") ? start.slice(6) || "1" : start;
  const seed = start === "regular" ? 1 : Number(seedText);
  if (!Number.isSafeInteger(seed) || !seedText.trim())
    throw new UsageError(`unsupported fdp start: ${start}`);
  if (inputScale < 0) inputScale = number(attributes.inputscale, 1, "inputscale") || 72;
  const pinned = nodes.map(
    (n) =>
      n.attributes.pos !== undefined &&
      (n.attributes.pos.endsWith("!") ||
        ["true", "yes", "1"].includes(n.attributes.pin?.toLowerCase() ?? ""))
  );
  const indices = new Map(nodes.map((node, i) => [node.id, i]));
  const neighbors = nodes.map(() => new Set<number>());
  const springs = edges.flatMap((edge) => {
    checkBudget?.();
    const a = indices.get(edge.tail.id)!,
      b = indices.get(edge.head.id)!;
    if (a === b) return [];
    neighbors[a]!.add(b);
    neighbors[b]!.add(a);
    return [
      {
        a,
        b,
        length: number(edge.attributes.len, k, "len"),
        weight: number(edge.attributes.weight, 1, "weight")
      }
    ];
  });
  const supplied = nodes.map((node) => {
    const value = node.attributes.pos;
    if (value === undefined) return undefined;
    const parts = (value.endsWith("!") ? value.slice(0, -1) : value).split(",");
    const x = Number(parts[0]) / inputScale,
      y = Number(parts[1]) / inputScale;
    if (
      parts.length !== 2 ||
      parts.some((p) => !p.trim()) ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    )
      throw new UsageError(`invalid fdp pos for ${node.id}`);
    return { x, y };
  });
  const components: number[][] = [];
  const seen = new Set<number>();
  for (let root = 0; root < nodes.length; root++) {
    if (seen.has(root)) continue;
    const component = [root];
    seen.add(root);
    for (let i = 0; i < component.length; i++)
      for (const neighbor of neighbors[component[i]!]!) {
        checkBudget?.();
        if (!seen.has(neighbor)) {
          seen.add(neighbor);
          component.push(neighbor);
        }
      }
    components.push(component.sort((a, b) => a - b));
  }
  const positions: Point[] = nodes.map(() => ({ x: 0, y: 0 }));
  for (const component of components) {
    // POSIX drand48 gives the same seeded starting rectangle as upstream FDP.
    let state = (BigInt(seed) << 16n) + 0x330en;
    const random = () => {
      state = (state * 0x5deece66dn + 0xbn) & 0xffffffffffffn;
      return Number(state) / 281474976710656;
    };
    const size = 0.6 * k * (Math.sqrt(component.length) + 1);
    const known = component.flatMap((i) => (supplied[i] ? [supplied[i]!] : []));
    const center = known.length
      ? {
          x: (Math.min(...known.map((p) => p.x)) + Math.max(...known.map((p) => p.x))) / 2,
          y: (Math.min(...known.map((p) => p.y)) + Math.max(...known.map((p) => p.y))) / 2
        }
      : { x: 0, y: 0 };
    for (const [ordinal, i] of component.entries()) {
      checkBudget?.();
      positions[i] =
        supplied[i] ??
        (start === "regular"
          ? {
              x: center.x + size * Math.cos((2 * Math.PI * ordinal) / component.length),
              y: center.y + size * Math.sin((2 * Math.PI * ordinal) / component.length)
            }
          : { x: center.x + size * (2 * random() - 1), y: center.y + size * (2 * random() - 1) });
    }
    const members = new Set(component);
    const links = springs.filter((edge) => members.has(edge.a));
    const displacement = nodes.map(() => ({ x: 0, y: 0 }));
    const t0 = temperature ?? (k * Math.sqrt(component.length)) / 5;
    const first = Math.floor(iterations / 2);
    const overlap = (a: number, b: number) =>
      Math.abs(positions[a]!.x - positions[b]!.x) <
        (nodes[a]!.width + nodes[b]!.width + 16) / 144 &&
      Math.abs(positions[a]!.y - positions[b]!.y) <
        (nodes[a]!.height + nodes[b]!.height + 16) / 144;
    const step = (temp: number, expansion: boolean, spring: number) => {
      let overlaps = 0;
      for (const i of component) {
        displacement[i]!.x = 0;
        displacement[i]!.y = 0;
      }
      for (let i = 0; i < component.length; i++)
        for (let j = 0; j < i; j++) {
          checkBudget?.();
          const a = component[i]!,
            b = component[j]!;
          let dx = positions[a]!.x - positions[b]!.x,
            dy = positions[a]!.y - positions[b]!.y;
          if (!dx && !dy) {
            dx = (random() - 0.5) * 0.01;
            dy = (random() - 0.5) * 0.01;
          }
          const d = Math.hypot(dx, dy),
            collides = overlap(a, b);
          if (collides) overlaps++;
          // Upstream visits both directions in each grid cell and its neighbors.
          const sameCell =
            k > 0 &&
            Math.floor(positions[a]!.x / (3 * k)) === Math.floor(positions[b]!.x / (3 * k)) &&
            Math.floor(positions[a]!.y / (3 * k)) === Math.floor(positions[b]!.y / (3 * k));
          const force = expansion
            ? ((1.5 * spring * spring) / (d * d)) *
              (collides ? 1 : (2 * links.length) / (component.length * (component.length - 1)))
            : sameCell || d < 3 * k
              ? (2 * k * k) / (d * d * d)
              : 0;
          displacement[a]!.x += dx * force;
          displacement[a]!.y += dy * force;
          displacement[b]!.x -= dx * force;
          displacement[b]!.y -= dy * force;
        }
      for (const { a, b, length, weight } of links) {
        checkBudget?.();
        const dx = positions[b]!.x - positions[a]!.x,
          dy = positions[b]!.y - positions[a]!.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (!d || (expansion && overlap(a, b))) continue;
        const radii =
          (Math.hypot(nodes[a]!.width + 8, nodes[a]!.height + 8) +
            Math.hypot(nodes[b]!.width + 8, nodes[b]!.height + 8)) /
          144;
        const force = expansion
          ? (d - radii) ** 2 / ((spring + radii) * d)
          : (weight * (d - length)) / d;
        displacement[a]!.x += dx * force;
        displacement[a]!.y += dy * force;
        displacement[b]!.x -= dx * force;
        displacement[b]!.y -= dy * force;
      }
      if (expansion && !overlaps) return 0;
      for (const i of component) {
        checkBudget?.();
        if (pinned[i]) continue;
        const delta = displacement[i]!,
          magnitude = Math.sqrt(delta.x * delta.x + delta.y * delta.y);
        if (!Number.isFinite(magnitude)) throw new UsageError("fdp geometry exceeds finite range");
        const scale = magnitude ? Math.min(1, temp / magnitude) : 0;
        positions[i]!.x += delta.x * scale;
        positions[i]!.y += delta.y * scale;
      }
      return overlaps;
    };
    for (let i = 0; i < first; i++) step((t0 * (iterations - i)) / iterations, false, k);
    const preserve = component.some((i) => pinned[i]) || !iterations;
    if (!preserve && !["true", "yes", "1"].includes(attributes.overlap?.toLowerCase() ?? "")) {
      for (let attempt = 1; attempt <= 9; attempt++) {
        if (!component.some((a, i) => component.slice(0, i).some((b) => overlap(a, b)))) break;
        for (let i = first; i < iterations; i++)
          if (!step((t0 * (iterations - i)) / iterations, true, k * attempt)) break;
      }
      // Bounded fallback when expansion cannot separate boxes. It preserves shape.
      let scale = 1;
      for (let i = 0; i < component.length; i++)
        for (let j = 0; j < i; j++) {
          checkBudget?.();
          const a = component[i]!,
            b = component[j]!;
          const dx = Math.abs(positions[a]!.x - positions[b]!.x),
            dy = Math.abs(positions[a]!.y - positions[b]!.y);
          scale = Math.max(
            scale,
            Math.min(
              dx ? (nodes[a]!.width + nodes[b]!.width + 16) / (144 * dx) : Infinity,
              dy ? (nodes[a]!.height + nodes[b]!.height + 16) / (144 * dy) : Infinity
            )
          );
        }
      if (Number.isFinite(scale))
        for (const i of component) {
          positions[i]!.x *= scale;
          positions[i]!.y *= scale;
        }
    }
  }
  // Pack independent components without applying forces between unrelated nodes.
  // Fixed input coordinates share one origin and must not be repacked.
  if (components.length > 1 && !pinned.some(Boolean) && iterations) {
    const boxes = components.map((component) => {
      const left = Math.min(...component.map((i) => positions[i]!.x - nodes[i]!.width / 144));
      const bottom = Math.min(...component.map((i) => positions[i]!.y - nodes[i]!.height / 144));
      return {
        component,
        left,
        bottom,
        width: Math.max(...component.map((i) => positions[i]!.x + nodes[i]!.width / 144)) - left,
        height: Math.max(...component.map((i) => positions[i]!.y + nodes[i]!.height / 144)) - bottom
      };
    });
    const gap = 8 / 72,
      rowWidth = Math.sqrt(boxes.reduce((sum, b) => sum + (b.width + gap) * (b.height + gap), 0));
    let x = 0,
      y = 0,
      height = 0;
    for (const box of boxes) {
      if (x && x + box.width > rowWidth) {
        x = 0;
        y += height + gap;
        height = 0;
      }
      for (const i of box.component) {
        checkBudget?.();
        positions[i]!.x += x - box.left;
        positions[i]!.y += y - box.bottom;
      }
      x += box.width + gap;
      height = Math.max(height, box.height);
    }
  }
  const left = Math.min(...positions.map((p, i) => p.x * 72 - nodes[i]!.width / 2));
  const top = Math.min(...positions.map((p, i) => -p.y * 72 - nodes[i]!.height / 2));
  return positions.map((p) => ({ x: p.x * 72 - left, y: -p.y * 72 - top }));
}
