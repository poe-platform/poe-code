import type { CircuitElement, Point } from "./types.js";

/** Terminal locations in the source coordinate system, shared by solver and drawing. */
export function elementPins(element: CircuitElement, circuitFlags = 0): readonly Point[] {
  if (["text", "box", "line", "scope"].includes(element.kind)) return [];
  if (element.type === "Unijunction" && element.kind === "subcircuit") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: unijunction requires a direction`);
    const offset = 32 * Math.sign(dy || dx) * (element.flags & 2 ? -1 : 1);
    return [element.start, [element.end[0] + Math.trunc(-dy / length * offset),
      element.end[1] + Math.trunc(dx / length * offset)], element.end];
  }
  if (element.type === "402" && element.kind === "subcircuit") {
    const [x, y] = element.start, dx = element.end[0] - x, dy = element.end[1] - y, length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: OTA requires a direction`);
    const side = Math.sign(dy || dx), point = (along: number, across: number): Point =>
      [Math.round(x + (dx * along - dy * across) / length), Math.round(y + (dy * along + dx * across) / length)];
    return [point(0, -32 * side), point(0, 32 * side), element.start, point(length - 16, -32), element.end];
  }
  if (element.type === "dar" && element.kind === "subcircuit") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: Darlington requires a direction`);
    const offset = 16 * element.params[0]! * Math.sign(dy || dx);
    return [element.start, [Math.round(element.end[0] + dy / length * offset), Math.round(element.end[1] - dx / length * offset)],
      [Math.round(element.end[0] - dy / length * offset), Math.round(element.end[1] + dx / length * offset)]];
  }
  if (element.type === "IGBT" && element.kind === "subcircuit") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: IGBT requires a direction`);
    const offset = (element.flags & 4 ? -16 : 16) * Math.sign(dy || dx), x = -dy / length * offset, y = dx / length * offset;
    return [element.start, [Math.round(element.end[0] - x), Math.round(element.end[1] - y)],
      [Math.round(element.end[0] + x), Math.round(element.end[1] + y)]];
  }
  if (element.kind === "subcircuit") {
    const { width, height, ports } = element.subcircuit!;
    const [x, y] = element.start, spacing = element.type !== "Optocoupler" && element.flags & 2 ? 16 : 32, rotated = element.type !== "Optocoupler" && Boolean(element.flags & 4096);
    return ports.map(({ side, position }): Point => {
      const column = side < 2 ? position + 1 : side === 2 ? 0 : width + 1;
      const row = side < 2 ? side === 0 ? -1 : height : position;
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? height + 1 : width + 1) - a;
      if (element.flags & 2048) b = (rotated ? width - 1 : height - 1) - b;
      return [x + spacing * a, y + spacing * b];
    });
  }
  if (element.kind === "adder") {
    const [x, y] = element.start, bits = element.params[0]!, half = element.type === "HalfAdder";
    const spacing = element.flags & 1 ? 16 : 32, bus = element.params[1] === 2, height = half ? 2 : bus ? 3 : 2 * bits + 1, rotated = Boolean(element.flags & 4096);
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? height + 1 : 3) - a;
      if (element.flags & 2048) b = (rotated ? 1 : height - 1) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return half ? [point(3, 0), point(3, 1), point(0, 0), point(0, 1)]
      : [...Array.from({ length: 2 * bits }, (_, pin) => point(0, bus ? Math.floor(pin / bits) : Math.floor(pin / bits) * bits + bits - 1 - pin % bits)),
        ...Array.from({ length: bits }, (_, pin) => point(3, bus ? 2 : bits + 1 - pin)), point(0, bus ? 2 : 2 * bits), point(3, 0)];
  }
  if (element.kind === "digital-comparator") {
    const [x, y] = element.start, bits = element.params[0]!, bus = element.params[1] === 2;
    const spacing = element.flags & 1 ? 16 : 32, height = bus ? 3 : Math.max(3, 2 * bits), rotated = Boolean(element.flags & 4096);
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? height + 1 : 3) - a;
      if (element.flags & 2048) b = (rotated ? 1 : height - 1) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return [...Array.from({ length: 2 * bits }, (_, pin) => point(0, bus ? Math.floor(pin / bits) : Math.floor(pin / bits) * bits + bits - 1 - pin % bits)),
      ...Array.from({ length: 3 }, (_, pin) => point(3, Math.floor((height - 3) / 2) + pin))];
  }
  if (element.kind === "bus-input" || element.kind === "instruction-display") return Array.from({ length: element.params[0]! }, () => element.start);
  if (element.kind === "bus-splitter") {
    const [x, y] = element.start, count = element.params[0]!, spacing = element.flags & 1 ? 16 : 32, rotated = Boolean(element.flags & 4096), columns = element.flags & 2 ? 1 : 3;
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? count + 1 : columns) - a;
      if (element.flags & 2048) b = (rotated ? columns - 2 : count - 1) - b;
      return [x + a * spacing, y + b * spacing];
    };
    const perOutput = element.params[1]!, width = count * perOutput;
    return [...Array.from({ length: width }, () => point(0, 0)), ...Array.from({ length: width }, (_, bit) => point(columns, count - 1 - Math.floor(bit / perOutput)))];
  }
  if (element.kind === "wattmeter") {
    const [x, y] = element.start, [ex, ey] = element.end, dx = ex - x, dy = ey - y, length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: wattmeter requires a direction`);
    const offset = element.params[0]! * (dy ? -Math.sign(dy) : Math.sign(dx));
    const ox = Math.round(-dy / length * offset), oy = Math.round(dx / length * offset);
    return [[ex + ox, ey + oy], [x + ox, y + oy], element.start, element.end];
  }
  if (element.kind === "scr" || element.kind === "triac") {
    const [x, y] = element.start, [ex, ey] = element.end, dx = ex - x, dy = ey - y;
    const horizontal = Math.abs(dx) > Math.abs(dy), distance = horizontal ? dx : dy, length = Math.abs(distance);
    const cathode: Point = horizontal ? [ex, y] : [x, ey], grid = circuitFlags & 2 ? 8 : 16;
    if (length / 2 < 8 + grid) return [element.start, cathode, cathode];
    const offset = Math.floor((length / 2 + 8 + grid * 1.5) / grid) * grid * Math.sign(distance);
    const side = Math.sign(horizontal ? dy || -dx : dx || dy) * 2 * grid;
    return [element.start, cathode, horizontal ? [x + offset, y + side] : [x + side, y + offset]];
  }
  if (element.kind === "triode") {
    const [x, y] = element.start, [ex, ey] = element.end, dx = ex - x, dy = ey - y, length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: triode requires a direction`);
    const orientation = (element.flags & 1 ? -1 : 1) * (element.flags & 2 ? Math.sign(dy || dx) : 1);
    return [[ex + 32 * dy / length * orientation, ey - 32 * dx / length * orientation], element.start,
      [ex - (16 * dx + 32 * dy * orientation) / length, ey + (32 * dx * orientation - 16 * dy) / length]];
  }
  if (element.kind === "phase-comparator") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    const point = (column: number, row: number): Point => [x + (element.flags & 1024 ? 3 - column : column) * spacing,
      y + (element.flags & 2048 ? 1 - row : row) * spacing];
    return [point(0, 0), point(0, 1), point(3, 0)];
  }
  if (element.kind === "vco") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    const point = (column: number, row: number): Point => [x + (element.flags & 1024 ? 3 - column : column) * spacing,
      y + (element.flags & 2048 ? 3 - row : row) * spacing];
    return [point(0, 0), point(0, 3), point(3, 0), point(3, 1), point(3, 2), point(3, 3)];
  }
  if (element.kind === "sram") {
    const [address = 4, data = 4, bus = 0] = element.params, separate = Boolean(element.flags & 8);
    const height = bus ? separate ? 2 : 1 : separate ? address + data : Math.max(address, data);
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32, rotated = Boolean(element.flags & 4096);
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? height + 2 : 3) - a;
      if (element.flags & 2048) b = (rotated ? 1 : height) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return [point(0, 0), point(3, 0), ...Array.from({ length: address }, (_, pin) => point(0, bus ? height : height - address + pin + 1)),
      ...Array.from({ length: data }, (_, pin) => point(3, bus ? height : height - data + pin + 1)),
      ...(separate ? Array.from({ length: data }, (_, pin) => point(0, bus ? 1 : pin + 1)) : [])];
  }
  if (element.kind === "rom") {
    const [address = 4, data = 4, bus = 0] = element.params, height = bus ? 1 : Math.max(address, data);
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32, rotated = Boolean(element.flags & 4096);
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? height + 2 : 3) - a;
      if (element.flags & 2048) b = (rotated ? 1 : height) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return [point(0, 0), ...Array.from({ length: address }, (_, pin) => point(0, bus ? 1 : height - address + pin + 1)),
      ...Array.from({ length: data }, (_, pin) => point(3, bus ? 1 : height - data + pin + 1))];
  }
  if (element.kind === "adc" || element.kind === "dac") {
    const bits = element.params[0]!, height = Math.max(2, bits) - 1, dac = element.kind === "dac";
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    const point = (column: number, row: number): Point => [x + (element.flags & 1024 ? 3 - column : column) * spacing,
      y + (element.flags & 2048 ? height - row : row) * spacing];
    return [...Array.from({ length: bits }, (_, pin) => point(dac ? 0 : 3, bits - 1 - pin)), point(dac ? 3 : 0, 0), point(dac ? 3 : 0, height)];
  }
  if (element.kind === "multiplexer" || element.kind === "demultiplexer") {
    const bits = element.params[0]!, count = 2 ** bits, width = bits + 2, mux = element.kind === "multiplexer";
    const lanes = mux && element.params[1] === 2 ? element.params[2]! : 1, rotated = Boolean(element.flags & 4096);
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? count + 2 : width) - a;
      if (element.flags & 2048) b = (rotated ? bits : count) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return [...Array.from({ length: count * lanes }, (_, pin) => point(mux ? 0 : width, Math.floor(pin / lanes))),
      ...Array.from({ length: bits }, (_, pin) => point(pin + (mux ? 2 : 1), count + 1)),
      ...Array.from({ length: lanes }, () => point(mux ? width : 0, 0))];
  }
  if (element.kind === "led-matrix") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32, [columns, rows] = element.params as readonly [number, number];
    const rotated = Boolean(element.flags & 4096);
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? rows + 1 : columns + 1) - a;
      if (element.flags & 2048) b = (rotated ? columns - 1 : rows - 1) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return [...Array.from({ length: columns }, (_, column) => point(column + 1, rows)),
      ...Array.from({ length: rows }, (_, row) => point(0, row))];
  }
  if (element.kind === "segment-display" || element.kind === "segment-decoder") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    const decoder = element.kind === "segment-decoder", extra = !decoder && element.params[1] === 1;
    const diode = !decoder && element.params[2] === 1, rotated = !decoder && Boolean(element.flags & 4096);
    const width = decoder ? 4 : extra || diode ? 6 : 5, height = decoder ? 6 : extra && diode ? 4 : 3;
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? height + 2 : width) - a;
      if (element.flags & 2048) b = (rotated ? width - 2 : height) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return decoder ? [...Array.from({ length: 7 }, (_, i) => point(4, i)), ...Array.from({ length: 4 }, (_, i) => point(0, i))]
      : [...Array.from({ length: 4 }, (_, i) => point(0, i)), ...(extra || diode
        ? Array.from({ length: extra ? 4 : 3 }, (_, i) => point(6, i)) : [point(2, 4), point(3, 4), point(4, 4)]),
        ...(diode ? [extra ? point(0, 4) : point(6, 3)] : [])];
  }
  if (element.kind === "decimal-display") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32, count = element.params[0]!;
    if (element.params[2] === 2) return Array.from({ length: count }, (): Point => element.flags & 4096
      ? [x + (element.flags & 1024 ? 2 : 1) * spacing, y + (element.flags & 2048 ? 3 : -1) * spacing]
      : [x + (element.flags & 1024 ? 4 : 0) * spacing, y + (element.flags & 2048 ? 1 : 0) * spacing]);
    if (element.flags & 4096) return Array.from({ length: count }, (_, bit): Point =>
      [x + (element.flags & 1024 ? bit + 1 : count - bit) * spacing, y + (element.flags & 2048 ? 3 : -1) * spacing]);
    return Array.from({ length: count }, (_, bit): Point => [x + (element.flags & 1024 ? 4 * spacing : 0),
      y + (element.flags & 2048 ? bit : count - 1 - bit) * spacing]);
  }
  if (element.kind === "shift-register") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32, count = element.params[0]!, parallel = element.type === "PisoShift";
    const span = count + (parallel ? 3 : 2), rotated = Boolean(element.flags & 4096);
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? 4 : span) - a;
      if (element.flags & 2048) b = (rotated ? span - 2 : 2) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return parallel ? [point(0, 1), point(0, 2), point(span, 1), ...(element.flags & 2 ? [point(0, 0)] : []),
      ...Array.from({ length: count }, (_, bit) => point(count + 1 - bit, -1))]
      : [point(0, 1), point(0, 2), ...Array.from({ length: count }, (_, bit) => point(bit + 2, -1))];
  }
  if (element.kind === "latch") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32, count = element.params[0]!;
    const bus = element.params[count + 1] === 2, rows = (bus ? 2 : count + 1) + (element.flags & 8 ? 1 : 0);
    const rotated = bus && Boolean(element.flags & 4096);
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? rows + 1 : 3) - a;
      if (element.flags & 2048) b = (rotated ? 1 : rows - 1) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return [...Array.from({ length: count }, (_, bit) => point(0, bus ? 0 : count - 1 - bit)),
      ...Array.from({ length: count }, (_, bit) => point(3, bus ? 0 : count - 1 - bit)), point(0, bus ? 1 : count),
      ...(element.flags & 8 ? [point(0, bus ? 2 : count + 1)] : [])];
  }
  if (element.kind === "custom-logic") {
    const model = element.customLogic!, [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    const rows = Math.max(model.inputs.length, model.outputs.length), rotated = Boolean(element.flags & 4096);
    return [...model.inputs.map((_, row) => [0, row]), ...model.outputs.map((_, row) => [3, row])].map(([column, row]): Point => {
      let a = rotated ? row! + 1 : column!, b = rotated ? column! - 1 : row!;
      if (element.flags & 1024) a = (rotated ? rows + 1 : 3) - a;
      if (element.flags & 2048) b = (rotated ? 1 : rows - 1) - b;
      return [x + a * spacing, y + b * spacing];
    });
  }
  if (element.kind === "sequence-generator") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    return [[0, 0], [3, 1]].map(([column, row]): Point => {
      let a = element.flags & 4096 ? row! + 1 : column!, b = element.flags & 4096 ? column! - 1 : row!;
      if (element.flags & 1024) a = 3 - a;
      if (element.flags & 2048) b = 1 - b;
      return [x + a * spacing, y + b * spacing];
    });
  }
  if (element.kind === "loadable-counter") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32, count = element.params[0]!;
    const bus = element.params[2] === 2, height = bus ? 3 : count + 2, rotated = Boolean(element.flags & 4096);
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? height + 2 : 3) - a;
      if (element.flags & 2048) b = (rotated ? 1 : height) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return [...Array.from({ length: count }, (_, bit) => point(3, bus ? 1 : bit + 1)),
      ...Array.from({ length: count }, (_, bit) => point(0, bus ? 1 : bit + 1)),
      point(0, 0), point(0, height - 1), point(0, height), point(3, 0), point(3, height - 1), point(3, height)];
  }
  if (element.kind === "binary-counter") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32, count = element.params[0]!;
    const bus = element.params[count + 3] === 2, height = bus ? 3 : count, rotated = Boolean(element.flags & 4096);
    const point = (column: number, row: number): Point => {
      let a = rotated ? row + 1 : column, b = rotated ? column - 1 : row;
      if (element.flags & 1024) a = (rotated ? height + 1 : 3) - a;
      if (element.flags & 2048) b = (rotated ? 1 : height - 1) - b;
      return [x + a * spacing, y + b * spacing];
    };
    return [point(0, 0), point(0, height - 1), ...Array.from({ length: count }, (_, bit) => point(3, bus ? 0 : bit)),
      ...(element.flags & 4 ? [point(0, height - 2)] : [])];
  }
  if (element.kind === "flip-flop") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    const point = (a: number, b: number): Point => [x + (element.flags & 1024 ? 3 - a : a) * spacing,
      y + (element.flags & 2048 ? 2 - b : b) * spacing];
    return element.type !== "156"
      ? [point(0, 0), point(3, 0), point(3, element.flags & 4 ? 1 : 2), point(0, 1),
        ...(element.flags & 6 ? [point(element.flags & 4 ? 3 : 0, 2)] : []), ...(element.flags & 4 ? [point(0, 2)] : [])]
      : [point(0, 0), point(0, 1), point(0, 2), point(3, 0), point(3, 2), ...(element.flags & 2 ? [point(3, 1)] : [])];
  }
  if (element.kind === "relay") {
    const [x, y] = element.start, dx = element.end[0] - x, dy = element.end[1] - y, length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: relay requires a direction`);
    const sign = Math.sign(dy || dx);
    const point = (end: boolean, offset: number): Point => [Math.round((end ? element.end[0] : x) - dy / length * sign * offset),
      Math.round((end ? element.end[1] : y) + dx / length * sign * offset)];
    return [...Array.from({ length: element.params[0]! }, (_, pole) =>
      [point(false, -48 * pole), point(true, -48 * pole - 16), point(true, -48 * pole + 16)]).flat(),
      point(false, 32), element.flags & 4 ? point(true, 32) : point(false, 48)];
  }
  if (element.kind === "transmission-line") {
    const [x, y] = element.start, [ex, ey] = element.end, width = element.params[2]!;
    return x === ex ? [[x + width, y], [ex + width, ey], element.start, element.end]
      : [[x, y + width], [ex, ey + width], element.start, element.end];
  }
  if (element.kind === "three-phase-motor") {
    const [x, y] = element.start, dx = element.end[0] - x, dy = element.end[1] - y, length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: three-phase motor requires a direction`);
    const side = Math.abs(dy) > Math.abs(dx) ? 1 : -1;
    const point = (end: boolean, offset: number): Point => [Math.round((end ? element.end[0] : x) - dy / length * offset),
      Math.round((end ? element.end[1] : y) + dx / length * offset)];
    return [point(false, side * 32), point(true, -side * 32), element.start, element.end,
      point(false, -side * 32), point(true, side * 32)];
  }
  if (element.kind === "tapped-transformer") {
    const [x, y] = element.start, dx = element.end[0] - x, dy = element.end[1] - y, length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: tapped transformer requires a direction`);
    const direction = element.flags & 1 ? -1 : 1;
    const post = (point: Point, offset: number): Point => [point[0] + Math.round(-dy / length * offset * direction),
      point[1] + Math.round(dx / length * offset * direction)];
    return [element.start, post(element.start, 64), element.end, post(element.end, 32), post(element.end, 64)];
  }
  if (element.kind === "transformer") {
    const [x, y] = element.start, right = element.end[0], bottom = y + element.params[5]!;
    return [[x, y], [right, element.flags & 4 ? bottom : y], [x, bottom], [right, element.flags & 4 ? y : bottom]];
  }
  if ((element.kind === "controlled-voltage" || element.kind === "controlled-current" || element.kind === "photocurrent") && element.params[0]) {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    return [...Array.from({ length: element.params[0] }, (_, pin) => [x, y + pin * spacing] as Point),
      [x + 3 * spacing, y], [x + 3 * spacing, y + spacing]];
  }
  if (element.kind === "gyrator") {
    const [x, y] = element.start, right = element.end[0], bottom = y + element.params[1]!;
    return [[x, y], [right, y], [x, bottom], [right, bottom]];
  }
  if (element.kind === "current-conveyor") {
    const [x, y] = element.start, spacing = element.flags & 1 ? 16 : 32;
    const inputX = element.flags & 1024 ? x + 3 * spacing : x;
    return [[inputX, element.flags & 2048 ? y + 2 * spacing : y],
      [inputX, element.flags & 2048 ? y : y + 2 * spacing],
      [element.flags & 1024 ? x : x + 3 * spacing, y + spacing]];
  }
  if (element.kind === "potentiometer") {
    const [x, y] = element.start, dx = element.end[0] - x, dy = element.end[1] - y;
    const horizontal = Math.abs(dx) > Math.abs(dy), grid = circuitFlags & 2 ? 8 : 16;
    const direction = horizontal ? dx : dy;
    if (!direction) throw new Error(`line ${element.line}: potentiometer requires a direction`);
    const length = Math.max(1, Math.ceil(Math.abs(direction) / (2 * grid))) * 2 * grid * Math.sign(direction);
    return horizontal ? [element.start, [x + length, y], [x + length / 2, y + (dy || -Math.sign(dx) * grid)]]
      : [element.start, [x, y + length], [x + (dx || Math.sign(dy) * grid), y + length / 2]];
  }
  if (element.kind === "analog-switch") {
    const [x, y] = element.start, dx = element.end[0] - x, dy = element.end[1] - y, length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: analog switch requires a direction`);
    const side = element.flags & 4 ? -1 : 1, changeover = element.type === "160";
    const offset = 16 * side * (changeover ? -1 : 1);
    let cx = x + dx / 2 - dy / length * offset, cy = y + dy / 2 + dx / length * offset;
    // Axial control posts snap to the saved 8- or 16-unit grid. Half-grid ties go down,
    // except the x coordinate when the symbol is flipped. Diagonals retain
    // their rounded interpolated coordinates, as measured on live imports.
    if (!dx || !dy) {
      const grid = circuitFlags & 2 ? 8 : 16;
      cx = grid * (element.flags & 4 ? Math.floor(cx / grid + .5) : Math.ceil(cx / grid - .5));
      cy = grid * Math.ceil(cy / grid - .5);
    }
    const control: Point = [Math.round(cx), Math.round(cy)];
    return changeover ? [element.start,
      [Math.round(element.end[0] + dy / length * 16 * side), Math.round(element.end[1] - dx / length * 16 * side)],
      [Math.round(element.end[0] - dy / length * 16 * side), Math.round(element.end[1] + dx / length * 16 * side)], control]
      : [element.start, element.end, control];
  }
  if (element.type === "S") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: switch requires a direction`);
    const count = element.params[1]!;
    return [element.start, ...Array.from({ length: count }, (_, i): Point => {
      const offset = count === 2 ? (2 * i - 1) * 16 : (i - Math.floor((count - 1) / 2)) * 16;
      return [element.end[0] - dy / length * offset, element.end[1] + dx / length * offset];
    })];
  }
  if (element.type === "O" || ["rail", "sweep", "am-source", "fm-source", "ground", "label", "audio-output", "logic-input", "logic-output"].includes(element.kind)) return [element.start];
  if (element.kind === "mosfet" || element.kind === "jfet") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: FET requires a direction`);
    const offset = 16 * (element.flags & 8 ? -1 : 1) * Math.sign(dy || dx);
    return [element.start, [element.end[0] - dy / length * offset, element.end[1] + dx / length * offset],
      [element.end[0] + dy / length * offset, element.end[1] - dx / length * offset],
      ...(element.kind === "mosfet" && (element.flags & 96) === 96 ? [element.end] : [])];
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
      ...(count > 2 && element.flags & 2 ? [point(2, 2)] : [])];
  }
  if (["and", "nand", "or", "nor", "xor", "xnor"].includes(element.kind)) {
    const count = element.params[0]!, spacing = element.flags & 1 ? 8 : 16;
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: logic gate requires a direction`);
    return [...Array.from({ length: count }, (_, i): Point => {
      const offset = (Math.floor(count / 2) - i - (count % 2 === 0 && i >= count / 2 ? 1 : 0)) * spacing;
      return [element.start[0] - dy / length * offset, element.start[1] + dx / length * offset];
    }), element.end];
  }
  if (element.kind === "opamp" || element.kind === "comparator" || element.kind === "norton") {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
    if (!length) throw new Error(`line ${element.line}: op-amp requires a direction`);
    const offset = (element.flags & (element.kind === "comparator" ? 4 : 1) ? -1 : 1)
      * (element.kind !== "comparator" && element.flags & 2 ? 8 : 16) * Math.sign(dy || dx);
    const point = (side: number): Point => [element.start[0] - dy / length * offset * side, element.start[1] + dx / length * offset * side];
    return [point(-1), point(1), element.end];
  }
  return [element.start, element.end];
}
