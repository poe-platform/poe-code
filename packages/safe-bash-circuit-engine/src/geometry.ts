import type { CircuitElement, Point } from "./types.js";

/** Terminal locations in the source coordinate system, shared by solver and drawing. */
export function elementPins(element: CircuitElement): readonly Point[] {
  if (element.kind === "text") return [];
  if (element.type === "S") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: switch requires a direction`);
    const count = element.params[1]!;
    return [element.start, ...Array.from({ length: count }, (_, i): Point => {
      const offset = (2 * i - count + 1) * 16;
      return [element.end[0] - dy / length * offset, element.end[1] + dx / length * offset];
    })];
  }
  if (element.type === "O" || ["rail", "sweep", "ground", "label", "logic-input", "logic-output"].includes(element.kind)) return [element.start];
  if (element.kind === "mosfet") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: MOSFET requires a direction`);
    const offset = 16 * (element.flags & 8 ? -1 : 1) * Math.sign(dy || dx);
    return [element.start, [element.end[0] - dy / length * offset, element.end[1] + dx / length * offset],
      [element.end[0] + dy / length * offset, element.end[1] - dx / length * offset],
      ...((element.flags & 96) === 96 ? [element.end] : [])];
  }
  if (element.kind === "transistor") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: transistor requires a direction`);
    const offset = 16 * element.params[0]! * (element.flags & 1 ? -1 : 1) * Math.sign(dy || dx);
    return [element.start, [element.end[0] + dy / length * offset, element.end[1] - dx / length * offset],
      [element.end[0] - dy / length * offset, element.end[1] + dx / length * offset]];
  }
  if (element.kind === "timer" || element.kind === "decade") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    const point = (a: number, b: number): Point => [x + a * spacing, y + b * spacing];
    if (element.kind === "timer") {
      const pins = [point(0, 1), point(0, 3), point(0, 4), point(2, -1), point(2, 5), point(4, 2)];
      if (element.flags & 6) pins.push(point(4, 1));
      if (element.flags & 4) pins.push(point(3, 5));
      return pins;
    }
    const count = element.params[0]!;
    return [point(0, 1), point(count, 2), ...Array.from({ length: count }, (_, i) => point(i + 1, -1)),
      ...(element.flags & 2 ? [point(2, 2)] : [])];
  }
  if (["and", "nand", "or", "nor", "xor"].includes(element.kind)) {
    const count = element.params[0]!, spacing = element.flags & 1 ? 8 : 16;
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: logic gate requires a direction`);
    return [...Array.from({ length: count }, (_, i): Point => {
      const offset = (Math.floor(count / 2) - i - (count % 2 === 0 && i >= count / 2 ? 1 : 0)) * spacing;
      return [element.start[0] - dy / length * offset, element.start[1] + dx / length * offset];
    }), element.end];
  }
  if (element.kind === "opamp") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: op-amp requires a direction`);
    const offset = (element.flags & 1 ? -1 : 1) * (element.flags & 2 ? 8 : 16) * Math.sign(dy || dx);
    const point = (side: number): Point => [element.start[0] - dy / length * offset * side, element.start[1] + dx / length * offset * side];
    return [point(-1), point(1), element.end];
  }
  return [element.start, element.end];
}
