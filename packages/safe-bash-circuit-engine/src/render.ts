import { batteryVoltage } from "./battery.js";
import { circuitLimits, type Circuit, type CircuitElement, type CircuitLimits, type CircuitState, type Point } from "./types.js";
import { instructionText } from "./instruction-display.js";
import { elementPins } from "./geometry.js";
import { scopeSpectrum } from "./scope-spectrum.js";
import { scopeMeasurement } from "./scope-measurement.js";
import { scopeStatistics } from "./scope-statistics.js";
import { scopeFrequency } from "./scope-frequency.js";

const identityDrawingStyle = Object.freeze({ styleSvg: (svg: string) => svg });

export interface CircuitRenderOptions {
  readonly theme?: "light" | "dark";
  readonly drawingStyle?: { readonly styleSvg: (svg: string) => string };
  readonly limits?: Partial<CircuitLimits>;
}

export function formatQuantity(value: number, unit: string): string {
  if (value === 0) return `0 ${unit}`;
  for (const [factor, prefix] of [[1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"]] as const) {
    if (Math.abs(value) >= factor) return `${Number((value / factor).toPrecision(3))} ${prefix}${unit}`;
  }
  return `${value.toExponential(2)} ${unit}`;
}

function escape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function groundPoints(element: CircuitElement): Point[] {
  const angle = Math.atan2(element.end[1] - element.start[1], element.end[0] - element.start[0]);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return [element.start, ...([[0, -10], [0, 10], [5, -6], [5, 6], [10, -2], [10, 2]] as const)
    .map(([x, y]) => [element.end[0] + x * cos - y * sin, element.end[1] + x * sin + y * cos] as const)];
}

export function renderCircuit(circuit: Circuit, state: CircuitState, options: CircuitRenderOptions = {}): string {
  const limits = circuitLimits(options.limits);
  const dark = options.theme === "dark";
  const palette = dark
    ? { canvas: "#0b1120", surface: "#1e293b", text: "#f8fafc", muted: "#94a3b8", border: "#334155", accent: "#60a5fa", accentSurface: "#172554" }
    : { canvas: "#f8fafc", surface: "#ffffff", text: "#0f172a", muted: "#475569", border: "#cbd5e1", accent: "#2563eb", accentSurface: "#eff6ff" };
  if (state.elements.length !== circuit.elements.length) throw new Error("circuit state does not match element count");
  // Fixed source annotations reserve their space before automatic values are placed.
  const labelBoxes: { left: number; top: number; right: number; bottom: number }[] = [];
  const points = circuit.elements.flatMap((e, index) => {
    if (e.type === "IGBT" && e.kind === "subcircuit") {
      const pins = elementPins(e, circuit.flags), dx = e.end[0] - e.start[0], dy = e.end[1] - e.start[1], length = Math.hypot(dx, dy) || 1;
      return [...pins, ...pins.slice(1).map(([x, y]): Point => [x + dx / length * (e.flags & 2 ? 24 : 0), y + dy / length * (e.flags & 2 ? 24 : 0)])];
    }
    if (e.type === "402" && e.kind === "subcircuit") {
      const [x, y] = e.start, dx = e.end[0] - x, dy = e.end[1] - y, length = Math.hypot(dx, dy);
      const outline: Point[] = [[x + dx * (length - 32) / length, y + dy * (length - 32) / length],
        ...[-48, 48].map(offset => [x + (16 * dx - offset * dy) / length, y + (16 * dy + offset * dx) / length] as Point)];
      labelBoxes.push({ left: Math.min(...outline.map(p => p[0])), right: Math.max(...outline.map(p => p[0])),
        top: Math.min(...outline.map(p => p[1])), bottom: Math.max(...outline.map(p => p[1])) });
      return [...elementPins(e, circuit.flags), ...outline];
    }
    if ((e.type === "dar" || e.type === "Unijunction") && e.kind === "subcircuit") return elementPins(e, circuit.flags);
    if (e.kind === "subcircuit") {
      const spacing = e.type !== "Optocoupler" && e.flags & 2 ? 16 : 32, rotated = e.type !== "Optocoupler" && Boolean(e.flags & 4096), model = e.subcircuit!;
      const left = e.start[0] + spacing / 2, top = e.start[1] - spacing / 2;
      const right = left + spacing * (rotated ? model.height : model.width), bottom = top + spacing * (rotated ? model.width : model.height);
      labelBoxes.push({ left, top, right, bottom });
      return [...elementPins(e, circuit.flags), [left, top] as const, [right, bottom] as const];
    }
    if (e.kind === "gyrator") return elementPins(e, circuit.flags);
    if (e.kind === "ground") return groundPoints(e);
    if (e.type === "rw") {
      let left = e.start[0], right = left, top = e.start[1], bottom = top;
      for (let i = 0; i < e.params.length; i += 2) {
        left = Math.min(left, e.params[i]!); right = Math.max(right, e.params[i]!);
        top = Math.min(top, e.params[i + 1]!); bottom = Math.max(bottom, e.params[i + 1]!);
      }
      return [[left, top] as const, [right, bottom] as const];
    }
    if (e.kind === "segment-display") {
      const spacing = e.flags & 1 ? 16 : 32, diode = e.params[2] === 1, rotated = Boolean(e.flags & 4096);
      const columns = e.params[1] || diode ? 5 : 4, rows = e.params[1] && diode ? 5 : 4;
      return [e.start, e.end, ...elementPins(e, circuit.flags),
        [e.start[0] + (.5 + (rotated ? rows : columns)) * spacing, e.start[1] - spacing / 2] as const,
        [e.start[0] + (.5 + (rotated ? rows : columns)) * spacing, e.start[1] + ((rotated ? columns : rows) - .5) * spacing] as const];
    }
    if (e.kind === "decimal-display") {
      const spacing = e.flags & 1 ? 16 : 32, rotated = Boolean(e.flags & 4096);
      const rows = e.params[2] === 2 ? 2 : e.params[0]!;
      const width = (rotated ? rows : 3) * spacing, height = (rotated ? 3 : rows) * spacing;
      return [e.start, e.end, ...elementPins(e, circuit.flags),
        [e.start[0] + spacing / 2 + width, e.start[1] - spacing / 2] as const,
        [e.start[0] + spacing / 2 + width, e.start[1] - spacing / 2 + height] as const];
    }
    if (e.kind === "instruction-display") {
      const value = state.elements[index]!.voltages.reduce((word, v, bit) => word | (v > 2.5 ? 1 << bit : 0), 0);
      const label = instructionText(e.label, value), size = e.params[1]!, width = Array.from(label).length * size * .65;
      const dx = e.end[0] - e.start[0], dy = e.end[1] - e.start[1];
      const x = e.end[0] + Math.sign(dx) * 8, y = e.end[1] + (dx ? size / 3 : dy > 0 ? size + 4 : -8);
      labelBoxes.push({ left: x - (dx < 0 ? width : dx ? 0 : width / 2), right: x + (dx > 0 ? width : dx ? 0 : width / 2), top: y - size, bottom: y + size * .3 });
    }
    if (e.kind === "label" || e.kind === "audio-output" || e.kind === "bus-input") {
      const bus = e.kind === "bus-input", named = e.kind === "label";
      const label = bus ? String(e.params[1]) : e.kind === "label" ? e.label : e.params[2] === 1 ? "Audio Out" : `Audio ${e.params[2]}`;
      const dx = e.end[0] - e.start[0], dy = e.end[1] - e.start[1], width = Array.from(label.startsWith("/") ? label.slice(1) : label).length * 7.8;
      const x = e.end[0] + (named ? 0 : Math.sign(dx) * (bus ? 10 : 8));
      const y = e.end[1] + (named ? 4 - (dx ? 0 : Math.sign(dy) * 5) : dx ? 4 : dy > 0 ? 18 : -8);
      labelBoxes.push({ left: x - (named ? width / 2 : dx < 0 ? width : dx ? 0 : width / 2),
        right: x + (named ? width / 2 : dx > 0 ? width : dx ? 0 : width / 2), top: y - 12, bottom: y + 3 });
    }
    if (e.kind !== "text") return [e.start, e.end, ...elementPins(e, circuit.flags)];
    const lines = e.label.split("\n"), font = Math.min(24, Math.max(10, e.params[0]!));
    const width = Math.max(...lines.map(line => Array.from(line).length)) * font * 0.65;
    labelBoxes.push({ left: e.start[0], top: e.start[1] - font, right: e.start[0] + width,
      bottom: e.start[1] + (lines.length - 1) * font * 1.4 + font * .3 });
    return [e.start, e.end, [e.start[0], e.start[1] - font] as const,
      [e.start[0] + width, e.start[1] + lines.length * font * 1.4] as const];
  });
  if (!points.length) points.push([0, 0], [240, 80]);
  let bytes = 0;
  const parts: string[] = [];
  const emit = (value: string): void => {
    bytes += new TextEncoder().encode(value).length;
    if (bytes > limits.maxOutputBytes) throw new Error("circuit output byte limit exceeded");
    parts.push(value);
  };
  const f = (value: number): string => {
    if (!Number.isFinite(value)) throw new Error("non-finite circuit render geometry");
    return String(Math.round(value * 1000) / 1000);
  };
  const text = (x: number, y: number, value: string, color = palette.muted, size = 12, anchor = "middle", overline = false): string =>
    `<text x="${f(x)}" y="${f(y)}" fill="${color}" stroke="none" font-size="${size}" text-anchor="${anchor}"${overline ? ' text-decoration="overline"' : ""}>${escape(value)}</text>`;
  const connections = new Map<string, { x: number; y: number; count: number }>();
  for (const [index, element] of circuit.elements.entries()) {
    const [x, y] = element.start, [ex, ey] = ["potentiometer", "scr", "triac"].includes(element.kind) ? elementPins(element, circuit.flags)[1]! : element.end;
    const dx = ex - x, dy = ey - y;
    const length = Math.hypot(dx, dy), center = length / 2;
    const angle = Math.atan2(dy, dx) * 180 / Math.PI;
    const measurement = state.elements[index]!;
    if (![measurement.voltage, measurement.current, ...measurement.voltages].every(Number.isFinite)) throw new Error("non-finite circuit measurement");
    const voltageColor = (voltage: number): string => Math.abs(voltage) < 0.01 ? palette.muted : voltage >= 0 ? palette.accent : "#d97706";
    const busWidth = element.kind === "bus-input" || element.kind === "instruction-display" || element.kind === "bus-splitter" ? element.params[0]! * (element.kind === "bus-splitter" ? element.params[1]! : 1)
      : element.kind === "wire" ? measurement.voltages.length / 2 : element.kind === "label" ? measurement.voltages.length : 1;
    const color = busWidth > 1 ? palette.muted : voltageColor(measurement.voltages[0] ?? 0);
    if (element.kind === "scope") continue;
    if (element.kind === "text") {
      const font = Math.min(24, Math.max(10, element.params[0]!));
      element.label.split("\n").forEach((line, i) => emit(text(x, y + i * font * 1.4, line, palette.text, font, "start", !!(element.flags & 2))));
      continue;
    }
    if (element.kind === "box" || element.kind === "line") {
      emit(`<g data-element="${index}" data-kind="${element.kind}" stroke="${palette.muted}" fill="none" stroke-width="1">`);
      if (element.kind === "box") emit(`<rect x="${f(Math.min(x, ex))}" y="${f(Math.min(y, ey))}" width="${f(Math.abs(dx))}" height="${f(Math.abs(dy))}" stroke-dasharray="16 6"/>`);
      else emit(`<path d="M${f(x)} ${f(y)}L${f(ex)} ${f(ey)}"/>`);
      emit("</g>");
      continue;
    }
    for (const point of new Map(elementPins(element, circuit.flags).map(point => [point.join(","), point])).values()) {
      const key = point.join(","), previous = connections.get(key);
      connections.set(key, { x: point[0], y: point[1], count: (previous?.count ?? 0) + 1 });
    }
    const name = element.type === "Unijunction" ? "Unijunction" : element.type === "402" ? "OTA" : element.type === "dar" ? `${element.params[0] === 1 ? "NPN" : "PNP"} Darlington` : element.type === "IGBT" ? "IGBT" : element.type === "Optocoupler" ? "optocoupler" : element.kind === "transistor" ? element.params[0] === 1 ? "NPN" : "PNP"
      : element.kind === "mosfet" ? element.flags & 1 ? "P-MOSFET" : "N-MOSFET"
        : element.kind === "jfet" ? element.flags & 1 ? "P-JFET" : "N-JFET" : element.kind === "norton" ? "Norton" : element.kind;
    emit(`<g data-element="${index}" data-kind="${element.kind}" stroke="${color}"><title>${escape(`${name}: ${formatQuantity(measurement.voltage, "V")}, ${formatQuantity(measurement.current, "A")}`)}</title>`);
    if (element.type === "Unijunction") {
      const pins = elementPins(element, circuit.flags), side = Math.sign(dy || dx) * (element.flags & 2 ? -1 : 1);
      const point = (along: number, across: number): Point => [x + (dx * along - dy * across * side) / length, y + (dy * along + dx * across * side) / length];
      const p = (along: number, across: number): string => point(along, across).map(f).join(" ");
      const channel = Math.max(0, length - 12), elbow = Math.max(0, length - 28);
      emit(`<path d="M${f(x)} ${f(y)}L${p(elbow, 0)}L${p(channel, 16)}"/>`);
      emit(`<polygon points="${p(channel, 16)} ${p(channel - 8, 12)} ${p(channel - 4, 8)}" fill="${color}" stroke="none"/>`);
      emit(`<path d="M${p(channel, 0)}L${p(channel, 32)}" stroke="${palette.muted}" stroke-width="3"/>`);
      for (const [pin, offset] of [[1, 24], [2, 8]] as const) {
        const [px, py] = pins[pin]!;
        emit(`<path d="M${f(px)} ${f(py)}L${p(length, offset)}L${p(channel, offset)}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
      }
      for (const pin of [0, 1, 2]) {
        if (Math.abs(measurement.currents[pin]!) <= 1e-10) continue;
        const charge = pin === 0 ? measurement.charge : pin === 2 ? measurement.secondaryCharge ?? 0 : -measurement.charge - (measurement.secondaryCharge ?? 0);
        const phase = ((charge * 50_000) % 1 + 1) % 1;
        const start = pins[pin]!, corner = point(length, pin === 1 ? 24 : 8);
        const dot = pin === 0 ? point(phase * elbow, 0) : phase < .4
          ? [start[0] + (corner[0] - start[0]) * phase / .4, start[1] + (corner[1] - start[1]) * phase / .4]
          : point(length + (channel - length) * (phase - .4) / .6, pin === 1 ? 24 : 8);
        emit(`<circle cx="${f(dot[0]!)}" cy="${f(dot[1]!)}" r="2" fill="${palette.accent}" stroke="none"/>`);
      }
      pins.forEach(([px, py], pin) => emit(`<circle cx="${f(px)}" cy="${f(py)}" r="2.5" fill="${voltageColor(measurement.voltages[pin]!)}" stroke="none"/>`));
      emit("</g>"); continue;
    }
    if (element.type === "402") {
      const side = Math.sign(dy || dx);
      emit(`<g transform="translate(${f(x)} ${f(y)}) rotate(${f(angle)})">`);
      emit(`<polygon points="16,-48 ${f(length - 32)},0 16,48" fill="${palette.surface}" stroke="${palette.muted}"/>`);
      for (const [pin, offset] of [[0, -32 * side], [1, 32 * side], [2, 0]] as const)
        emit(`<path d="M0 ${offset}H16" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
      emit(text(24, -32 * side + 4, "+", palette.muted, 11));
      emit(text(24, 32 * side + 4, "−", palette.muted, 11));
      emit(`<path d="M10 -24H22M10 24H22" stroke="${palette.muted}"/>`);
      emit(`<polygon points="10,-16 22,-16 16,-24" fill="${palette.muted}" stroke="none"/>`);
      emit(`<polygon points="10,16 22,16 16,24" fill="${palette.muted}" stroke="none"/>`);
      emit(`<path d="M${f(length - 16)} -32V-10" stroke="${voltageColor(measurement.voltages[3]!)}"/>`);
      for (const offset of [24, 8]) emit(`<circle cx="${f(length - offset)}" cy="0" r="9" stroke="${voltageColor(measurement.voltages[4]!)}"/>`);
      if (Math.abs(measurement.currents[4]!) > 1e-10) {
        const phase = ((-measurement.charge * 50_000) % 1 + 1) % 1;
        emit(`<circle cx="${f(length - 32 + phase * 32)}" cy="0" r="2" fill="${palette.accent}" stroke="none"/>`);
      }
      emit("</g>");
      elementPins(element, circuit.flags).forEach(([px, py], pin) => emit(`<circle cx="${f(px)}" cy="${f(py)}" r="2.5" fill="${voltageColor(measurement.voltages[pin]!)}" stroke="none"/>`));
      emit("</g>"); continue;
    }
    if (element.type === "dar") {
      const base = Math.max(0, length - 14), polarity = element.params[0]!, side = polarity * Math.sign(dy || dx);
      const collectorColor = voltageColor(measurement.voltages[1]!), emitterColor = voltageColor(measurement.voltages[2]!);
      emit(`<g transform="translate(${f(x)} ${f(y)}) rotate(${f(angle)})">`);
      emit(`<path d="M0 0H${f(base)}M${f(base)} -16V16" stroke="${voltageColor(measurement.voltages[0]!)}"/>`);
      emit(`<path d="M${f(base)} 0L${f(length)} ${-12 * side}V${-16 * side}L${f(base)} ${-4 * side}" stroke="${collectorColor}"/>`);
      emit(`<path d="M${f(base)} ${8 * side}L${f(length)} ${16 * side}" stroke="${emitterColor}"/>`);
      const ux = 14 / Math.hypot(14, 8), uy = 8 * side / Math.hypot(14, 8);
      const ax = base + (polarity === 1 ? 10 : 4), ay = (8 + (ax - base) * 8 / 14) * side, bx = ax - polarity * ux * 8, by = ay - polarity * uy * 8;
      emit(`<path d="M${f(ax)} ${f(ay)}L${f(bx - uy * 3)} ${f(by + ux * 3)}L${f(bx + uy * 3)} ${f(by - ux * 3)}Z" fill="${emitterColor}" stroke="${emitterColor}"/>`);
      if (Math.abs(measurement.currents[1]!) > 1e-10) {
        const phase = ((measurement.charge * 50_000) % 1 + 1) % 1;
        emit(`<circle cx="${f(length - 14 * phase)}" cy="${f((-16 + 12 * phase) * side)}" r="2" fill="${palette.accent}" stroke="none"/>`);
      }
      emit("</g>");
      elementPins(element, circuit.flags).forEach(([px, py], pin) => emit(`<circle cx="${f(px)}" cy="${f(py)}" r="2.5" fill="${voltageColor(measurement.voltages[pin]!)}" stroke="none"/>`));
      emit("</g>"); continue;
    }
    if (element.type === "IGBT") {
      const gate = Math.max(0, length - 22), channel = Math.max(0, length - 14), side = (element.flags & 4 ? -1 : 1) * Math.sign(dy || dx);
      emit(`<g transform="translate(${f(x)} ${f(y)}) rotate(${f(angle)})">`);
      emit(`<path d="M0 0H${f(gate)}M${f(gate)} -12V12" stroke="${voltageColor(measurement.voltages[0]!)}"/>`);
      emit(`<path d="M${f(channel)} -16V16" stroke="${palette.muted}"/>`);
      for (const [pin, sign] of [[1, -side], [2, side]] as const)
        emit(`<path d="M${f(channel)} ${8 * sign}L${f(length)} ${16 * sign}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
      emit(`<polygon points="${f(length - 2)},${15 * side} ${f(length - 9)},${14 * side} ${f(length - 5)},${8 * side}" fill="${voltageColor(measurement.voltages[2]!)}" stroke="none"/>`);
      if (element.flags & 2) {
        const diode = length + 16;
        emit(`<path d="M${f(length)} -16H${f(diode)}V-4M${f(diode)} 4V16H${f(length)}" stroke="${palette.muted}"/>`);
        emit(`<path d="M${f(diode - 6)} ${-4 * side}H${f(diode + 6)}" stroke="${palette.muted}"/>`);
        emit(`<polygon points="${f(diode - 6)},${4 * side} ${f(diode + 6)},${4 * side} ${f(diode)},${-4 * side}" fill="${palette.surface}" stroke="${palette.muted}"/>`);
      }
      if (Math.abs(measurement.current) > 1e-10) {
        const phase = ((measurement.charge * 50_000) % 1 + 1) % 1;
        emit(`<circle cx="${f(channel)}" cy="${f((phase * 2 - 1) * 12 * side)}" r="2" fill="${palette.accent}" stroke="none"/>`);
      }
      emit("</g>");
      elementPins(element, circuit.flags).forEach(([px, py], pin) => emit(`<circle cx="${f(px)}" cy="${f(py)}" r="2.5" fill="${voltageColor(measurement.voltages[pin]!)}" stroke="none"/>`));
      emit("</g>"); continue;
    }
    if (element.type === "Optocoupler") {
      const point = (px: number, py: number): string => `${f(x + (element.flags & 1024 ? 96 - px : px))} ${f(y + (element.flags & 2048 ? 32 - py : py))}`;
      emit(`<rect x="${f(x + 16)}" y="${f(y - 16)}" width="64" height="64" rx="6" fill="${palette.surface}" stroke="${palette.border}"/>`);
      emit(`<path d="M${point(0, 0)}L${point(28, 0)}L${point(28, 9)}"/>`);
      emit(`<path d="M${point(0, 32)}L${point(28, 32)}L${point(28, 23)}M${point(20, 23)}L${point(36, 23)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<polygon points="${point(20, 9)} ${point(36, 9)} ${point(28, 23)}" fill="${color}"/>`);
      emit(`<path d="M${point(58, 6)}L${point(58, 26)}M${point(58, 12)}L${point(72, 0)}L${point(96, 0)}" stroke="${voltageColor(measurement.voltages[2]!)}"/>`);
      emit(`<path d="M${point(58, 20)}L${point(72, 32)}L${point(96, 32)}" stroke="${voltageColor(measurement.voltages[3]!)}"/>`);
      emit(`<polygon points="${point(72, 32)} ${point(64, 29)} ${point(69, 24)}" fill="${voltageColor(measurement.voltages[3]!)}" stroke="${voltageColor(measurement.voltages[3]!)}"/>`);
      for (const offset of [0, 12]) {
        emit(`<path d="M${point(39, 15 + offset)}L${point(51, 7 + offset)}" stroke="${palette.accent}"/>`);
        emit(`<polygon points="${point(51, 7 + offset)} ${point(45, 8 + offset)} ${point(48, 13 + offset)}" fill="${palette.accent}" stroke="none"/>`);
      }
      elementPins(element, circuit.flags).forEach(([px, py], pin) => emit(`<circle cx="${f(px)}" cy="${f(py)}" r="2.5" fill="${voltageColor(measurement.voltages[pin]!)}" stroke="none"/>`));
      emit("</g>"); continue;
    }
    if (element.kind === "subcircuit") {
      const model = element.subcircuit!, spacing = element.flags & 2 ? 16 : 32, rotated = Boolean(element.flags & 4096);
      const left = x + spacing / 2, top = y - spacing / 2;
      const width = spacing * (rotated ? model.height : model.width), height = spacing * (rotated ? model.width : model.height);
      emit(`<rect x="${f(left)}" y="${f(top)}" width="${f(width)}" height="${f(height)}" rx="6" fill="${palette.surface}" stroke="${palette.border}"/>`);
      elementPins(element, circuit.flags).forEach(([px, py], pin) => {
        const bx = Math.max(left, Math.min(left + width, px)), by = Math.max(top, Math.min(top + height, py));
        const vertical = py < top || py > top + height, overline = model.ports[pin]!.label.startsWith("/");
        const name = overline ? model.ports[pin]!.label.slice(1) : model.ports[pin]!.label;
        const size = Math.min(spacing === 16 ? 7 : 9, (vertical ? spacing - 2 : width / 2 - 8) / Math.max(1, name.length * .65));
        emit(`<path d="M${f(px)} ${f(py)}L${f(bx)} ${f(by)}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
        emit(text(vertical ? px : bx + (px < left ? 5 : -5), vertical ? by + (py < top ? size + 3 : spacing === 16 ? -size - 8 : -4) : by + size / 3,
          name, palette.muted, size, vertical ? "middle" : px < left ? "start" : "end", overline));
        emit(`<circle cx="${f(px)}" cy="${f(py)}" r="2.5" fill="${voltageColor(measurement.voltages[pin]!)}" stroke="none"/>`);
      });
      emit("</g>"); continue;
    }
    if (element.kind === "bus-splitter") {
      const spacing = element.flags & 1 ? 16 : 32, rotated = Boolean(element.flags & 4096);
      const bodyX = x + spacing / 2, bodyY = y - spacing / 2;
      const count = element.params[0]!, perOutput = element.params[1]!;
      if (element.flags & 2) {
        const pins = elementPins(element, circuit.flags), input = pins[0]!, near = pins.at(-1)!, far = pins[busWidth]!;
        const cx = (input[0] + near[0]) / 2, cy = (input[1] + near[1]) / 2;
        const direction = element.flags & (rotated ? 1024 : 2048) ? -1 : 1;
        const padding = direction * spacing / 4;
        emit(`<path d="M${rotated ? cx - padding : cx} ${rotated ? cy : cy - padding}L${rotated ? far[0] + padding : cx} ${rotated ? cy : far[1] + padding}" stroke="${palette.muted}" stroke-width="4" data-bus-width="${busWidth}"/>`);
        for (const pin of [0, ...Array.from({ length: count }, (_, bit) => busWidth + bit * perOutput)]) {
          const [px, py] = pins[pin]!;
          emit(`<path d="M${px} ${py}L${rotated ? px : cx} ${rotated ? cy : py}" stroke="${pin === 0 || perOutput > 1 ? palette.muted : voltageColor(measurement.voltages[pin]!)}"${pin === 0 || perOutput > 1 ? ` stroke-width="4" data-bus-width="${pin === 0 ? busWidth : perOutput}"` : ""}/>`);
          if (pin !== 0) {
            const side = Math.sign(rotated ? py - cy : px - cx), size = spacing === 16 ? 6 : 8;
            emit(text(rotated ? px + 4 : cx + side * 4, rotated ? cy + (side > 0 ? size + 2 : -4) : py - 5,
              perOutput > 1 ? `${pin - busWidth}–${pin - busWidth + perOutput - 1}` : String(pin - busWidth),
              palette.muted, size, rotated || side > 0 ? "start" : "end"));
          }
        }
        emit("</g>"); continue;
      }
      const bodyWidth = (rotated ? count : 2) * spacing, bodyHeight = (rotated ? 2 : count) * spacing;
      emit(`<rect x="${bodyX}" y="${bodyY}" width="${bodyWidth}" height="${bodyHeight}" rx="6" fill="${palette.surface}" stroke="${palette.border}"/>`);
      const pins = elementPins(element, circuit.flags);
      for (const pin of [0, ...Array.from({ length: count }, (_, bit) => busWidth + bit * perOutput)]) {
        const [px, py] = pins[pin]!, top = py < bodyY, bottom = py > bodyY + bodyHeight;
        const bx = top || bottom ? px : px < bodyX ? bodyX : bodyX + bodyWidth;
        const by = top ? bodyY : bottom ? bodyY + bodyHeight : py;
        emit(`<path d="M${px} ${py}L${bx} ${by}" stroke="${pin === 0 || perOutput > 1 ? palette.muted : voltageColor(measurement.voltages[pin]!)}"${pin === 0 || perOutput > 1 ? ` stroke-width="4" data-bus-width="${pin === 0 ? busWidth : perOutput}"` : ""}/>`);
        const outside = pin === 0 && spacing === 16;
        emit(text(outside ? top || bottom ? px : px + (px < bodyX ? -6 : 6) : top || bottom ? px : bx + (px < bodyX ? 1 : -1) * spacing / 2,
          outside ? top ? py - 8 : bottom ? py + 18 : py - 8 : top ? by + 12 : bottom ? by - 5 : by + 4,
          pin === 0 ? `Bus/${busWidth}` : perOutput > 1 ? `${pin - busWidth}–${pin - busWidth + perOutput - 1}` : String(pin - busWidth),
          palette.muted, pin === 0 ? 8 : 10, outside && !top && !bottom ? px < bodyX ? "end" : "start" : "middle"));
      }
      emit("</g>"); continue;
    }
    if (element.type === "rw") {
      const route = element.params, lengths: number[] = [];
      let path = `M${route[0]} ${route[1]}`, total = 0;
      for (let i = 2; i < route.length; i += 2) {
        path += `L${route[i]} ${route[i + 1]}`;
        const segment = Math.hypot(route[i]! - route[i - 2]!, route[i + 1]! - route[i - 1]!);
        lengths.push(segment); total += segment;
      }
      emit(`<path d="${path}"${busWidth > 1 ? ` stroke-width="4" data-bus-width="${busWidth}"` : ""}/>`);
      if (busWidth === 1 && Math.abs(measurement.current) > 1e-10 && total > 40) {
        let distance = ((measurement.charge * 50_000 % 1 + 1) % 1) * total;
        for (const [segment, span] of lengths.entries()) {
          if (span > 0 && distance <= span) {
            const i = 2 * segment, fraction = distance / span;
            emit(`<circle cx="${f(route[i]! + fraction * (route[i + 2]! - route[i]!))}" cy="${f(route[i + 1]! + fraction * (route[i + 3]! - route[i + 1]!))}" r="2.5" fill="${palette.accent}" stroke="none"/>`);
            break;
          }
          distance -= span;
        }
      }
      let label = "";
      if (busWidth > 1) {
        const value = measurement.voltages.slice(0, busWidth).reduce((word, v, bit) => word | (v > 2.5 ? 1 << bit : 0), 0);
        if (element.flags & 4) label = String(value);
        if (element.flags & 8) label += `${label ? " " : ""}0x${value.toString(16).toUpperCase()}`;
      } else {
        if (element.flags & 1) label = formatQuantity(Math.abs(measurement.current), "A");
        if (element.flags & 2) label += `${label ? " " : ""}${formatQuantity(measurement.voltages[0]!, "V")}`;
      }
      if (label) {
        const vertical = route[0] === route[2];
        const px = (route[0]! + route[2]!) / 2 + (vertical ? 8 : 0), py = (route[1]! + route[3]!) / 2 + (vertical ? 4 : -12);
        emit(text(px, py, label, palette.muted, 12, vertical ? "start" : "middle"));
        labelBoxes.push({ left: px - (vertical ? 0 : label.length * 4), right: px + label.length * (vertical ? 8 : 4), top: py - 12, bottom: py + 3 });
      }
      emit("</g>"); continue;
    }
    if (element.kind === "transmission-line") {
      const pins = elementPins(element, circuit.flags), width = element.params[2]!;
      const offset = dx ? width * Math.sign(dx) : -width * Math.sign(dy);
      emit(`<g transform="translate(${f(x)} ${f(y)}) rotate(${f(angle)})">`);
      emit(`<rect x="8" y="${f(Math.min(0, offset))}" width="${f(Math.max(0, length - 16))}" height="${f(Math.abs(offset))}" rx="4" fill="${palette.surface}" stroke="${palette.border}"/>`);
      const profile = measurement.voltageProfile ?? [measurement.voltages[2]!, measurement.voltages[3]!];
      for (let segment = 0; segment < profile.length - 1; segment++) {
        const left = length * segment / (profile.length - 1), right = length * (segment + 1) / (profile.length - 1);
        const voltage = profile[segment]!, stroke = voltageColor(voltage);
        emit(`<path d="M${f(left)} 0H${f(right)}" stroke="${stroke}" stroke-width="3"/>`);
        if (Math.abs(offset) > 8) emit(`<path d="M${f(left)} ${f(offset / 2)}H${f(right)}" stroke="${stroke}" stroke-width="${f(Math.abs(offset) - 8)}" stroke-linecap="butt" opacity="${f(Math.min(.45, Math.abs(voltage) / 12))}"/>`);
      }
      emit(`<path d="M0 ${f(offset)}H${f(length)}" stroke="${palette.muted}"/></g>`);
      const impedance = formatQuantity(element.params[1]!, "Ω");
      const details = `${impedance} · ${formatQuantity(element.params[0]!, "s")}`;
      const space = dx ? length - 16 : Math.abs(width) - 8;
      const label = details.length * 6 < space ? details : impedance.length * 6 < space ? impedance : "";
      if (label && !((circuit.flags ?? 1) & 16)) emit(text((x + ex + pins[0]![0] + pins[1]![0]) / 4,
        (y + ey + pins[0]![1] + pins[1]![1]) / 4 + 4, label, palette.text, 11));
      emit("</g>"); continue;
    }
    if (element.kind === "relay") {
      const count = element.params[0]!, sign = Math.sign(dy || dx), left = center - 16, right = center + 16;
      const position = measurement.relayPosition ?? (element.params[9] === 2 ? .5 : element.params[9]!);
      emit(`<g transform="translate(${f(x)} ${f(y)}) rotate(${f(angle)}) scale(1 ${sign})">`);
      if (element.flags & 2) emit(`<rect x="${f(left - 10)}" y="${-48 * (count - 1) - 24}" width="52" height="${48 * (count - 1) + (element.flags & 4 ? 64 : 80)}" rx="5" fill="${palette.surface}" stroke="${palette.border}"/>`);
      emit(`<path d="M${f(center)} ${-48 * (count - 1)}V26" stroke="${palette.muted}" stroke-width="1" stroke-dasharray="4 4"/>`);
      for (let pole = 0; pole < count; pole++) {
        const offset = -48 * pole;
        emit(`<path d="M0 ${offset}H${f(left)}L${f(right)} ${f(offset - 16 + 32 * position)}" stroke="${voltageColor(measurement.voltages[pole * 3]!)}"/>`);
        for (let contact = 0; contact < 2; contact++) {
          const y = offset - 16 + 32 * contact;
          emit(`<path d="M${f(right)} ${y}H${f(length)}" stroke="${voltageColor(measurement.voltages[pole * 3 + 1 + contact]!)}"/>`);
          emit(`<circle cx="${f(right)}" cy="${y}" r="2" fill="${palette.surface}" stroke="${palette.muted}"/>`);
        }
      }
      const across = Boolean(element.flags & 4), coilColor = voltageColor(measurement.voltages.at(-2)!);
      let coil = across ? `M0 32H${f(left)}` : `M0 32H${f(center)}`;
      for (let turn = 0; turn < 4; turn++) {
        if (across) coil += `a4 5 0 0 1 8 0`;
        else coil += `a5 2 0 0 1 0 4`;
      }
      emit(`<path d="${coil}" stroke="${coilColor}"/>`);
      emit(`<path d="${across ? `M${f(right)} 32H${f(length)}` : `M${f(center)} 48H0`}" stroke="${voltageColor(measurement.voltages.at(-1)!)}"/>`);
      if (across && Math.abs(measurement.current) > 1e-8) {
        const phase = ((measurement.charge * 50_000) % 1 + 1) % 1;
        for (let dot = 0; dot < 3; dot++) emit(`<circle cx="${f((dot + phase) / 3 * length)}" cy="32" r="2" fill="${palette.accent}" stroke="none"/>`);
      }
      emit("</g></g>"); continue;
    }
    if (element.kind === "three-phase-motor") {
      const radius = Math.min(36, length / 3), cx = (x + ex) / 2, cy = (y + ey) / 2;
      const point = (along: number, across: number): Point => [x + (dx * along - dy * across) / length, y + (dy * along + dx * across) / length];
      elementPins(element, circuit.flags).forEach(([px, py], pin) => {
        const end = pin % 2 === 1, across = ((py - y) * dx - (px - x) * dy) / length;
        const [tx, ty] = point(center, across);
        emit(`<path d="M${f(px)} ${f(py)}L${f(tx)} ${f(ty)}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
        const winding = Math.floor(pin / 2), current = measurement.currents[pin]!;
        const lead = Math.max(0, center - radius - 8);
        if (Math.abs(current) > 1e-10 && lead > 8) {
          const charge = (measurement.windingCharges?.[winding] ?? 0) * (end ? -1 : 1);
          const phase = ((charge * 50_000) % 1 + 1) % 1, distance = 4 + phase * (lead - 4);
          const [dotX, dotY] = point(end ? length - distance : distance, across);
          emit(`<circle data-winding-current="${winding}" cx="${f(dotX)}" cy="${f(dotY)}" r="2.5" fill="${palette.accent}" stroke="none"/>`);
        }
        const [lx, ly] = point(center + (end ? 1 : -1) * (radius + 16), across - 12 * (Math.sign(dx) || -Math.sign(dy)));
        emit(text(lx, ly + 3, `${["U", "V", "W"][winding]}${end ? 2 : 1}`, palette.muted, 10));
      });
      emit(`<circle data-motor-body="true" cx="${f(cx)}" cy="${f(cy)}" r="${f(radius)}" fill="${palette.surface}" stroke="${palette.muted}"/>`);
      emit(`<g data-motor-rotor="true" transform="rotate(${f((measurement.rotorAngle ?? 0) * 180 / Math.PI)} ${f(cx)} ${f(cy)})" stroke="${palette.text}" stroke-width="4">`);
      for (let spoke = 0; spoke < 6; spoke++) {
        const angle = spoke * Math.PI / 3;
        emit(`<path d="M${f(cx + radius * .3 * Math.cos(angle))} ${f(cy + radius * .3 * Math.sin(angle))}L${f(cx + radius * .6 * Math.cos(angle))} ${f(cy + radius * .6 * Math.sin(angle))}"/>`);
      }
      emit(`<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(radius * .3)}" fill="${palette.text}"/></g></g>`);
      continue;
    }
    if (element.kind === "wattmeter") {
      const offset = element.params[0]! * (dy ? -Math.sign(dy) : Math.sign(dx));
      const half = Math.min(40, length / 2), left = center - half, right = center + half;
      const point = (a: number, b: number): Point => [x + (dx * a - dy * b) / length, y + (dy * a + dx * b) / length];
      emit(`<g transform="translate(${x} ${y}) rotate(${angle})">`);
      const pins = elementPins(element, circuit.flags);
      pins.forEach(([px, py], pin) => {
        const start = pin === 1 || pin === 2;
        // Use the rounded terminal coordinates shared with the solver.
        const localX = ((px - x) * dx + (py - y) * dy) / length;
        const localY = ((py - y) * dx - (px - x) * dy) / length;
        emit(`<path d="M${f(localX)} ${f(localY)}L${f(start ? left : right)} ${f(pin < 2 ? offset : 0)}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
      });
      if (Math.abs(measurement.current) > 1e-10) {
        const phase = ((measurement.charge * 50_000) % 1 + 1) % 1;
        for (const start of [0, right]) emit(`<circle cx="${f(start + phase * left)}" cy="0" r="2" fill="${palette.accent}" stroke="none"/>`);
      }
      emit(`<rect x="${f(left)}" y="${f(Math.min(0, offset) - 16)}" width="${f(2 * half)}" height="${f(Math.abs(offset) + 32)}" rx="4" fill="${palette.surface}" stroke="${palette.border}"/>`);
      emit("</g>");
      for (const [a, b, label] of [[left + 8, 0, "M"], [right - 8, 0, "L"], [left + 8, offset, "C"], [right - 8, offset, "V"]] as const) {
        const [px, py] = point(a, b); emit(text(px, py + 4, label, palette.muted, 10));
      }
      const [px, py] = point(center, offset / 2);
      emit(text(px, py + 4, formatQuantity(element.params[1] ? measurement.averagePower ?? 0 : measurement.voltage * measurement.current, "W"), palette.text));
      emit("</g>"); continue;
    }
    if (element.expression !== undefined && element.params[0]) {
      const count = element.params[0], spacing = element.flags & 1 ? 16 : 32;
      const left = x + spacing / 2, right = x + 2.5 * spacing;
      emit(`<rect x="${left}" y="${y - spacing / 2}" width="${2 * spacing}" height="${Math.max(2, count) * spacing}" rx="8" fill="${palette.surface}" stroke="${palette.border}"/>`);
      elementPins(element, circuit.flags).forEach(([px, py], pin) => {
        const input = pin < count, edge = input ? left : right;
        emit(`<path data-controlled-pin="${pin}" d="M${px} ${py}H${edge}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
        emit(text(edge + (input ? 1 : -1) * spacing / 2, py + 3,
          input ? String.fromCharCode(65 + pin) : `${element.kind === "controlled-voltage" ? "V" : "I"}${pin === count ? "+" : "−"}`, palette.muted, spacing === 16 ? 8 : 10));
        if (!input && Math.abs(measurement.currents[pin]!) > 1e-10) {
          const phase = (((measurement.secondaryCharge ?? 0) * (pin === count ? 50_000 : -50_000)) % 1 + 1) % 1;
          emit(`<circle cx="${f(px + (edge - px) * phase)}" cy="${py}" r="2" fill="${palette.accent}" stroke="none"/>`);
        }
      });
      emit("</g>"); continue;
    }
    if (element.kind === "gyrator") {
      const pins = elementPins(element, circuit.flags), middle = (x + ex) / 2;
      const half = Math.min(12, Math.abs(ex - x) / 4), top = Math.min(y, y + element.params[1]!), height = Math.abs(element.params[1]!);
      pins.forEach(([px, py], pin) => {
        const edge = middle + Math.sign(px - middle) * half;
        emit(`<path d="M${px} ${py}H${f(edge)}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
        if (Math.abs(measurement.currents[pin]!) > 1e-8) {
          const charge = (pin % 2 ? measurement.secondaryCharge ?? 0 : measurement.charge) * (pin < 2 ? 1 : -1);
          const phase = ((charge * 50_000) % 1 + 1) % 1;
          for (let dot = 0; dot < 2; dot++) emit(`<circle cx="${f(px + (edge - px) * (dot + phase) / 2)}" cy="${py}" r="2" fill="${palette.accent}" stroke="none"/>`);
        }
      });
      emit(`<rect x="${f(middle - half)}" y="${f(top)}" width="${f(2 * half)}" height="${f(height)}" rx="4" fill="${palette.surface}" stroke="${palette.border}"/>`);
      if (height >= 20) {
        emit(text(middle, top + height / 2, "π", palette.text, 12));
        const arrowY = top + height * .75, tip = middle + half * .6, tail = middle - half * .6;
        emit(`<path d="M${f(tail)} ${f(arrowY)}H${f(tip)}m-3 -3l3 3l-3 3" stroke="${palette.muted}"/>`);
      }
      emit("</g>"); continue;
    }
    if (element.kind === "tapped-transformer") {
      const direction = element.flags & 1 ? -1 : 1, pins = elementPins(element, circuit.flags);
      const point = (a: number, b: number): Point => [x + (dx * a - dy * b) / length, y + (dy * a + dx * b) / length];
      for (const [pin, offset] of [[0, 0], [1, 64], [2, 0], [3, 32], [4, 64]]) {
        const [px, py] = pins[pin!]!, [cx, cy] = point(center + (pin! < 2 ? -10 : 10), offset! * direction);
        emit(`<path d="M${px} ${py}L${f(cx)} ${f(cy)}" stroke="${voltageColor(measurement.voltages[pin!]!)}"/>`);
      }
      emit(`<g transform="translate(${x} ${y}) rotate(${angle}) scale(1 ${direction})">`);
      for (const winding of [0, 1]) {
        const coil = center + (winding ? 10 : -10), bulge = winding ? -8 : 8;
        let path = `M${f(coil)} 0`;
        for (let turn = 0; turn < 6; turn++) {
          const y1 = turn * 64 / 6, y2 = (turn + 1) * 64 / 6;
          path += `C${f(coil + bulge)} ${f(y1)} ${f(coil + bulge)} ${f(y2)} ${f(coil)} ${f(y2)}`;
        }
        emit(`<path d="${path}" stroke="${voltageColor(measurement.voltages[winding ? 2 : 0]!)}"/>`);
      }
      emit(`<path d="M${f(center - 2)} 0v64M${f(center + 2)} 0v64" stroke="${palette.muted}"/>`);
      emit("</g></g>"); continue;
    }
    if (element.kind === "transformer") {
      const pins = elementPins(element, circuit.flags), span = element.params[5]!, width = ex - x;
      const middle = (x + ex) / 2;
      for (let winding = 0; winding < 2; winding++) {
        const [px, py] = pins[winding]!, [qx, qy] = pins[winding + 2]!;
        const coilX = middle + (winding ? 10 : -10) * Math.sign(width || 1);
        const segment = (qy - py) / 4, bulge = (winding ? -8 : 8) * Math.sign(width || 1);
        let path = `M${f(px)} ${f(py)}H${f(coilX)}`;
        for (let turn = 0; turn < 4; turn++) {
          const startY = py + segment * turn;
          path += `C${f(coilX + bulge)} ${f(startY)} ${f(coilX + bulge)} ${f(startY + segment)} ${f(coilX)} ${f(startY + segment)}`;
        }
        emit(`<path d="${path}" stroke="${voltageColor(measurement.voltages[winding]!)}"/>`);
        emit(`<path d="M${f(coilX)} ${f(qy)}H${f(qx)}" stroke="${voltageColor(measurement.voltages[winding + 2]!)}"/>`);
        emit(`<circle cx="${f(coilX + (winding ? 7 : -7))}" cy="${f(py + Math.sign(qy - py) * 5)}" r="2" fill="${palette.muted}" stroke="none"/>`);
      }
      emit(`<path d="M${f(middle - 2)} ${f(y)}v${f(span)}M${f(middle + 2)} ${f(y)}v${f(span)}" stroke="${palette.muted}"/>`);
      emit("</g>"); continue;
    }
    if (element.kind === "led-matrix") {
      const [columns, rows] = element.params as readonly [number, number], spacing = element.flags & 1 ? 16 : 32;
      const rotated = Boolean(element.flags & 4096), width = (rotated ? rows : columns) * spacing, height = (rotated ? columns : rows) * spacing;
      const bx = x + spacing / 2, by = y - spacing / 2;
      emit(`<rect x="${bx}" y="${by}" width="${width}" height="${height}" rx="8" fill="${palette.surface}" stroke="${palette.border}"/>`);
      for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
        let a = rotated ? row + 1 : column + 1, b = rotated ? column : row;
        if (element.flags & 1024) a = (rotated ? rows + 1 : columns + 1) - a;
        if (element.flags & 2048) b = (rotated ? columns - 1 : rows - 1) - b;
        const brightness = measurement.ledBrightness?.[row * columns + column] ?? 0;
        // Fade toward the unlit pixel, so a previously lit LED never disappears.
        const color = [1, 3, 5].map(offset => {
          const off = parseInt(palette.border.slice(offset, offset + 2), 16);
          const on = parseInt(palette.accent.slice(offset, offset + 2), 16);
          return Math.round(off + brightness * (on - off));
        });
        emit(`<circle data-led-pixel="${row * columns + column}" cx="${x + a * spacing}" cy="${y + b * spacing}" r="${spacing / 4}" fill="rgb(${color.join(",")})" stroke="none"/>`);
      }
      elementPins(element, circuit.flags).forEach(([px, py], pin) => {
        const top = py < by, bottom = py > by + height, edgeX = top || bottom ? px : px < bx ? bx : bx + width;
        const edgeY = top ? by : bottom ? by + height : py;
        emit(`<path d="M${px} ${py}L${edgeX} ${edgeY}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
        emit(`<circle cx="${px}" cy="${py}" r="2.5" fill="${palette.surface}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
      });
      emit("</g>"); continue;
    }
    if (element.kind === "segment-display") {
      const spacing = element.flags & 1 ? 16 : 32, extra = element.params[1] === 1, diode = element.params[2] === 1;
      const rotated = Boolean(element.flags & 4096), columns = extra || diode ? 5 : 4, rows = extra && diode ? 5 : 4;
      const bx = x + spacing / 2, by = y - spacing / 2, width = (rotated ? rows : columns) * spacing, height = (rotated ? columns : rows) * spacing;
      emit(`<rect x="${bx}" y="${by}" width="${width}" height="${height}" rx="8" fill="${palette.surface}" stroke="${palette.border}"/>`);
      const names = "abcdefg", value = measurement.displayValue ?? 0;
      const brightness = Array.from({ length: extra ? 8 : 7 }, (_, pin) => diode
        ? Math.max(0, Math.min(1, 1 + .2 * Math.log(Math.max(0, measurement.currents[pin]!) / .01))) : value & (1 << pin) ? 1 : 0);
      const cx = bx + width / 2, cy = by + height / 2;
      const segments = [[-.55, -1, .55, -1], [.65, -.9, .65, -.1], [.65, .1, .65, .9], [-.55, 1, .55, 1], [-.65, .1, -.65, .9], [-.65, -.9, -.65, -.1], [-.55, 0, .55, 0]];
      segments.forEach(([ax, ay, ex, ey], pin) => {
        const x1 = cx + ax! * spacing, y1 = cy + ay! * spacing, x2 = cx + ex! * spacing, y2 = cy + ey! * spacing;
        const length = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / length, uy = (y2 - y1) / length, t = spacing * .12;
        const vertices = [[x1, y1], [x1 + (ux - uy) * t, y1 + (uy + ux) * t], [x2 - (ux + uy) * t, y2 - (uy - ux) * t],
          [x2, y2], [x2 - (ux - uy) * t, y2 - (uy + ux) * t], [x1 + (ux + uy) * t, y1 + (uy - ux) * t]];
        emit(`<polygon data-segment="${names[pin]}" points="${vertices.map(([px, py]) => `${f(px!)},${f(py!)}`).join(" ")}" fill="${brightness[pin]! > 0 ? palette.accent : palette.border}" fill-opacity="${f(brightness[pin]! > 0 ? brightness[pin]! : 1)}" stroke="none"/>`);
      });
      if (extra) emit(`<circle data-segment="dp" cx="${f(cx + spacing)}" cy="${f(cy + spacing)}" r="${f(spacing * .12)}" fill="${brightness[7]! > 0 ? palette.accent : palette.border}" fill-opacity="${f(brightness[7]! > 0 ? brightness[7]! : 1)}" stroke="none"/>`);
      elementPins(element, circuit.flags).forEach(([px, py], pin) => {
        const top = py < by, bottom = py > by + height, edgeX = top || bottom ? px : px < bx ? bx : bx + width;
        const edgeY = top ? by : bottom ? by + height : py;
        emit(`<path d="M${px} ${py}L${edgeX} ${edgeY}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
        emit(text(top || bottom ? px : edgeX + (px < bx ? 1 : -1) * spacing / 2, top ? edgeY + 12 : bottom ? edgeY - 6 : py + 3, diode && pin === brightness.length ? "GND" : names[pin] ?? "dp", palette.muted, spacing === 16 ? 7 : 9));
        emit(`<circle cx="${px}" cy="${py}" r="2.5" fill="${measurement.voltages[pin]! > 2.5 ? palette.accent : palette.surface}" stroke="${voltageColor(measurement.voltages[pin]!)}"/>`);
      });
      emit("</g>"); continue;
    }
    if (element.kind === "decimal-display") {
      const spacing = element.flags & 1 ? 16 : 32, mirrored = Boolean(element.flags & 1024), rotated = Boolean(element.flags & 4096);
      const bodyX = x + spacing / 2, bodyY = y - spacing / 2;
      const bus = element.params[2] === 2, rows = bus ? 2 : element.params[0]!;
      const width = (rotated ? rows : 3) * spacing, height = (rotated ? 3 : rows) * spacing;
      emit(`<rect x="${bodyX}" y="${bodyY}" width="${width}" height="${height}" rx="8" fill="${palette.surface}" stroke="${palette.border}"/>`);
      const value = (measurement.displayValue ?? 0).toString(element.params[1] === 1 ? 16 : element.params[1] === 2 ? 8 : 10).toUpperCase();
      const size = Math.min(24, (rotated ? width - spacing / 2 : spacing * 1.6) / (value.length * .65));
      emit(text(bodyX + (rotated ? width / 2 : (mirrored ? 1 : 2) * spacing),
        bodyY + (rotated ? (element.flags & 2048 ? 1 : 2) * spacing : height / 2) + size / 3, value, palette.text, size));
      elementPins(element, circuit.flags).forEach(([px, py], bit) => {
        if (bus && bit > 0) return;
        const bx = rotated ? px : mirrored ? bodyX + width : bodyX;
        const by = rotated ? element.flags & 2048 ? bodyY + height : bodyY : py;
        emit(`<path d="M${px} ${py}L${bx} ${by}" stroke="${bus ? palette.muted : voltageColor(measurement.voltages[bit]!)}"${bus ? ` stroke-width="4" data-bus-width="${element.params[0]}"` : ""}/>`);
        emit(text(rotated ? px : bx + (mirrored ? -1 : 1) * spacing / 2,
          rotated ? by + (element.flags & 2048 ? -6 : 12) : py + 3, bus ? `I/${element.params[0]}` : `I${bit}`, palette.muted, 9));
        emit(`<circle cx="${px}" cy="${py}" r="2.5" fill="${measurement.voltages[bit]! > 2.5 ? palette.accent : palette.surface}" stroke="${bus ? palette.muted : voltageColor(measurement.voltages[bit]!)}"/>`);
      });
      emit("</g>"); continue;
    }
    if (element.kind === "custom-logic" || element.kind === "sequence-generator" || element.kind === "adder" || element.kind === "digital-comparator" || element.kind === "timer" || element.kind === "decade" || element.kind === "current-conveyor" || element.kind === "flip-flop" || element.kind === "loadable-counter" || element.kind === "binary-counter" || element.kind === "latch" || element.kind === "shift-register" || element.kind === "vco" || element.kind === "phase-comparator" || element.kind === "segment-decoder" || element.kind === "multiplexer" || element.kind === "demultiplexer" || element.kind === "adc" || element.kind === "dac" || element.kind === "rom" || element.kind === "sram") {
      const spacing = element.flags & 1 ? 16 : 32, timer = element.kind === "timer", conveyor = element.kind === "current-conveyor";
      const busRom = element.kind === "rom" && element.params[2] === 2;
      const sram = element.kind === "sram", busSram = sram && element.params[2] === 2;
      const sramRows = 1 + (busSram ? element.flags & 8 ? 2 : 1 : element.flags & 8 ? element.params[0]! + element.params[1]! : Math.max(element.params[0]!, element.params[1]!));
      const busLatch = element.kind === "latch" && element.params[element.params[0]! + 1] === 2, latchRows = 2 + (element.flags & 8 ? 1 : 0);
      const loadable = element.kind === "loadable-counter", busLoadable = loadable && element.params[2] === 2, loadableRows = busLoadable ? 4 : element.params[0]! + 3;
      const busCounter = element.kind === "binary-counter" && element.params[element.params[0]! + 3] === 2;
      const busMux = element.kind === "multiplexer" && element.params[1] === 2, muxLanes = busMux ? element.params[2]! : 1;
      const muxInputs = (2 ** element.params[0]!) * muxLanes;
      const adder = element.kind === "adder", halfAdder = element.type === "HalfAdder", busAdder = adder && element.params[1] === 2, adderRows = halfAdder ? 2 : busAdder ? 3 : 2 * element.params[0]! + 1;
      const comparison = element.kind === "digital-comparator", busComparison = comparison && element.params[1] === 2;
      const comparisonRows = busComparison ? 3 : Math.max(3, 2 * element.params[0]!);
      const custom = element.customLogic, customRows = custom ? Math.max(custom.inputs.length, custom.outputs.length) : 0;
      const sequence = element.kind === "sequence-generator";
      const shift = element.kind === "shift-register", parallel = element.type === "PisoShift", rotated = (custom || sequence || shift || comparison || adder || busCounter || busLatch || busMux || sram || busRom || loadable) && Boolean(element.flags & 4096);
      const converter = element.kind === "adc" || element.kind === "dac", rom = element.kind === "rom";
      const mux = element.kind === "multiplexer", multiplexer = mux || element.kind === "demultiplexer";
      const decoder = element.kind === "segment-decoder", phase = element.kind === "phase-comparator", vco = element.kind === "vco", counter = element.kind === "binary-counter", latch = element.kind === "latch", flip = element.kind === "flip-flop", d = element.type !== "156";
      const bodyX = x + spacing / 2, bodyY = y - spacing / 2;
      const bodyWidth = custom ? spacing * (rotated ? customRows : 2) : sequence ? spacing * 2 : loadable ? spacing * (rotated ? loadableRows : 2) : sram ? spacing * (rotated ? sramRows : 2) : busLatch ? spacing * (rotated ? latchRows : 2) : busCounter ? spacing * (rotated ? 3 : 2) : adder ? spacing * (rotated ? adderRows : 2) : comparison ? spacing * (rotated ? comparisonRows : 2) : shift ? spacing * (rotated ? 3 : element.params[0]! + (parallel ? 2 : 1)) : converter || rom ? spacing * 2 : multiplexer ? spacing * (rotated ? 2 ** element.params[0]! + 1 : element.params[0]! + 1) : decoder ? spacing * 3 : phase || vco || conveyor || flip || counter || latch ? spacing * 2 : timer ? spacing * 3 : spacing * element.params[0]!;
      const bodyHeight = custom ? spacing * (rotated ? 2 : customRows) : sequence ? spacing * 2 : loadable ? spacing * (rotated ? 2 : loadableRows) : sram ? spacing * (rotated ? 2 : sramRows) : busLatch ? spacing * (rotated ? 2 : latchRows) : busCounter ? spacing * (rotated ? 2 : 3) : adder ? spacing * (rotated ? 2 : adderRows) : comparison ? spacing * (rotated ? 2 : comparisonRows) : shift ? spacing * (rotated ? element.params[0]! + (parallel ? 2 : 1) : 3) : latch ? spacing * (element.params[0]! + 1 + (element.flags & 8 ? 1 : 0)) : rom ? spacing * (busRom ? 2 : Math.max(element.params[0]!, element.params[1]!) + 1) : converter ? spacing * Math.max(2, element.params[0]!) : multiplexer ? spacing * (rotated ? element.params[0]! + 1 : 2 ** element.params[0]! + 1) : decoder ? spacing * 7 : phase ? spacing * 2 : vco ? spacing * 4 : counter ? spacing * element.params[0]! : conveyor || flip ? spacing * 3 : timer ? spacing * 5 : spacing * 2;
      emit(`<rect x="${bodyX}" y="${bodyY}" width="${bodyWidth}" height="${bodyHeight}" rx="8" fill="${palette.surface}" stroke="${palette.border}"/>`);
      if (timer) emit(text(bodyX + bodyWidth * (spacing === 16 ? 2 / 3 : 1 / 2), bodyY + (spacing === 16 ? bodyHeight * .75 : bodyHeight / 2 + 4), "555", palette.text, spacing === 16 ? 10 : 16));
      const pins = elementPins(element, circuit.flags), names = custom ? [...custom.inputs, ...custom.outputs] : sequence ? ["", "Q"] : loadable ? [...Array.from({ length: 2 * element.params[0]! }, (_, pin) => `${pin < element.params[0]! ? "Q" : "I"}${busLoadable ? `/${element.params[0]}` : element.params[0]! - 1 - pin % element.params[0]!}`), "", "CLR", "EnP", "RCO", "LOAD", "EnT"] : adder ? halfAdder ? ["S", "C", "A", "B"] : [...Array.from({ length: 2 * element.params[0]! }, (_, pin) => `${pin < element.params[0]! ? "A" : "B"}${busAdder ? `/${element.params[0]}` : element.params[0] === 1 ? "" : pin % element.params[0]!}`), ...Array.from({ length: element.params[0]! }, (_, bit) => busAdder ? `S/${element.params[0]}` : element.params[0] === 1 ? "S" : `S${bit}`), "Cin", "C"] : comparison
        ? [...Array.from({ length: 2 * element.params[0]! }, (_, pin) => `${pin < element.params[0]! ? "A" : "B"}${busComparison ? `/${element.params[0]}` : pin % element.params[0]!}`), "A<B", "A=B", "A>B"] : shift ? parallel ? ["LD", "", `Q${element.params[0]! - (element.flags & 2 ? 1 : 0)}`, ...(element.flags & 2 ? ["SER"] : []), ...Array.from({ length: element.params[0]! }, (_, bit) => `D${element.params[0]! - 1 - bit}`)] : ["D", "", ...Array.from({ length: element.params[0]! }, (_, bit) => `Q${bit}`)] : latch ? [...Array.from({ length: element.params[0]! }, (_, bit) => busLatch ? `I/${element.params[0]}` : `I${bit}`), ...Array.from({ length: element.params[0]! }, (_, bit) => busLatch ? `O/${element.params[0]}` : `O${bit}`), element.flags & 4 ? "Ld" : "", ...(element.flags & 8 ? ["R"] : [])] : sram ? ["WE", "OE", ...Array.from({ length: element.params[0]! }, (_, pin) => busSram ? `A/${element.params[0]}` : `A${element.params[0]! - 1 - pin}`), ...Array.from({ length: element.params[1]! }, (_, pin) => busSram ? `D/${element.params[1]}` : `D${element.params[1]! - 1 - pin}`), ...(element.flags & 8 ? Array.from({ length: element.params[1]! }, (_, pin) => busSram ? `DI/${element.params[1]}` : `DI${element.params[1]! - 1 - pin}`) : [])] : rom ? ["OE", ...Array.from({ length: element.params[0]! }, (_, pin) => busRom ? `A/${element.params[0]}` : `A${element.params[0]! - 1 - pin}`), ...Array.from({ length: element.params[1]! }, (_, pin) => busRom ? `D/${element.params[1]}` : `D${element.params[1]! - 1 - pin}`)] : converter ? [...Array.from({ length: element.params[0]! }, (_, pin) => `D${pin}`), element.kind === "adc" ? "In" : "O", "V+"] : multiplexer ? [...Array.from({ length: muxInputs }, (_, pin) => `${mux ? "I" : "Q"}${Math.floor(pin / muxLanes)}${busMux ? `/${muxLanes}` : ""}`), ...Array.from({ length: element.params[0]! }, (_, pin) => `S${pin}`), ...Array.from({ length: muxLanes }, () => busMux ? `Q/${muxLanes}` : "Q")] : decoder ? ["a", "b", "c", "d", "e", "f", "g", "I3", "I2", "I1", "I0"] : phase ? ["I1", "I2", "O"] : vco ? ["Vi", "Vo", "C", "C", "R1", "R2"] : counter ? ["", "R", ...Array.from({ length: element.params[0]! }, (_, bit) => busCounter ? `Q/${element.params[0]}` : `Q${element.params[0]! - 1 - bit}`), ...(element.flags & 4 ? ["U/D"] : [])] : flip ? d ? [element.type === "193" ? "T" : "D", "Q", "Q", "", "R", "S"] : ["J", "", "K", "Q", "Q", "R"] : conveyor ? ["X", "Y", "Z"] : timer ? ["DIS", "TRIG", "THR", "VCC", "CTL", "OUT", "RST", "GND"] : ["CLK", "RST", ...Array.from({ length: element.params[0]! }, (_, i) => `Q${i}`), ...(element.flags & 2 ? ["CE"] : [])];
      pins.forEach(([px, py], pin) => {
        const busPin = busRom && pin >= 1 || busAdder && pin < 3 * element.params[0]! || busSram && pin >= 2 || (busComparison || busLatch || busLoadable) && pin < 2 * element.params[0]! || busCounter && pin >= 2 && pin < element.params[0]! + 2
          || busMux && (pin < muxInputs || pin >= pins.length - muxLanes);
        const lanes = (busRom && pin >= 1 + element.params[0]! || busSram && pin >= 2 + element.params[0]!) ? element.params[1]! : busMux ? muxLanes : element.params[0]!;
        if (busPin && (busRom ? ![1, 1 + element.params[0]!].includes(pin) : busSram ? ![2, 2 + element.params[0]!, 2 + element.params[0]! + element.params[1]!].includes(pin) : busMux ? pin < muxInputs ? pin % lanes !== 0 : pin !== pins.length - lanes : busCounter ? pin !== 2 : pin % lanes !== 0)) return;
        const top = py < bodyY, bottom = py > bodyY + bodyHeight;
        const bx = top || bottom ? px : px < bodyX ? bodyX : bodyX + bodyWidth;
        const by = top ? bodyY : bottom ? bodyY + bodyHeight : py;
        const active = !busPin && measurement.voltages[pin]! > 2.5;
        const pinColor = conveyor || vco ? voltageColor(measurement.voltages[pin]!) : active ? palette.accent : palette.muted;
        emit(`<path d="M${px} ${py}L${bx} ${by}" stroke="${pinColor}"${busPin && lanes > 1 ? ` stroke-width="4" data-bus-width="${lanes}"` : ""}/>`);
        if (sequence ? pin === 0 : loadable ? pin === 2 * element.params[0]! : shift ? pin === 1 : latch ? pin === 2 * element.params[0]! && !(element.flags & 4) : counter || element.kind === "decade" ? pin === 0 : flip && pin === (d ? 3 : 1)) {
          const direction = px < bodyX ? 1 : -1;
          if ((sequence || loadable || shift || busCounter || busLatch) && (top || bottom)) emit(`<path d="M${bx - 5} ${by}l5 ${top ? 7 : -7}l5 ${top ? -7 : 7}" stroke="${palette.muted}"/>`);
          else emit(`<path d="M${bx} ${by - 5}l${direction * 7} 5l${-direction * 7} 5" stroke="${palette.muted}"/>`);
          if (counter ? Boolean(element.flags & 8) : flip && !d && !(element.flags & 4)) emit(`<circle cx="${top || bottom ? bx : bx - direction * 3}" cy="${top ? by - 3 : bottom ? by + 3 : by}" r="3" fill="${palette.surface}" stroke="${palette.muted}"/>`);
        } else {
          const overline = custom ? names[pin]!.startsWith("/") : loadable ? pin === 2 * element.params[0]! + 1 || pin === 2 * element.params[0]! + 4 : sram ? pin < 2 : rom ? pin === 0 : counter ? pin === 1 && Boolean(element.params[1]) : flip ? pin === (d ? 2 : 4) || element.type !== "193" && Boolean(element.flags & 8) && pin >= (d ? 4 : 5)
            : !sequence && !adder && !comparison && !shift && !latch && !converter && !multiplexer && !decoder && !phase && !vco && !timer && !conveyor && (pin === 1 || pin === element.params[0]! + 2);
          if (timer && spacing === 16)
            emit(text(top || bottom ? px : bx + (px < bodyX ? 3 : -3), top ? by + 14 : bottom ? by - 6 : by + 4, names[pin]!, palette.muted, 6, top || bottom ? "middle" : px < bodyX ? "start" : "end"));
          else emit(text(top || bottom ? px : bx + (px < bodyX ? 1 : -1) * (custom || sequence || loadable || adder || comparison || shift || rom || sram || converter || multiplexer || decoder || phase || vco || flip || counter || latch ? Math.min(16, spacing / 2) : 16), top ? by + 14 : bottom ? by - 6 : by + 4, (custom && overline ? names[pin]!.slice(1) : names[pin]!), palette.muted, custom || busRom || busAdder || loadable || sram ? Math.min(spacing === 16 ? 7 : 9, (spacing - 2) / (names[pin]!.length * .65)) : busMux && busPin ? Math.min(9, (spacing - 2) / (names[pin]!.length * .65)) : busLatch && busPin && spacing === 16 ? Math.min(7, 14 / (names[pin]!.length * .65)) : comparison && spacing === 16 ? 7 : 9, "middle", overline));
        }
        emit(`<circle cx="${px}" cy="${py}" r="2.5" fill="${active ? palette.accent : palette.surface}" stroke="${pinColor}"/>`);
      });
      emit("</g>"); continue;
    }
    emit(`<g transform="translate(${x} ${y}) rotate(${f(angle)})">`);
    const uprightText = (px: number, py: number, value: string, size = 12): string =>
      `<g transform="rotate(${f(-angle)} ${f(px)} ${f(py)})">${text(px, py + size / 3, value, palette.text, size)}</g>`;
    const left = Math.max(0, center - 18), right = Math.min(length, center + 18);
    let currentLead = left;
    const lead = (): void => emit(`<path d="M0 0H${f(left)}"/><path d="M${f(right)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
    if (element.kind === "wire" || element.kind === "label" || element.kind === "bus-input" || element.kind === "instruction-display") {
      if (element.kind === "label") {
        const label = element.label.startsWith("/") ? element.label.slice(1) : element.label;
        currentLead = Math.max(0, length - (Math.abs(dx) * (Array.from(label).length * 3.9 + 4) + Math.abs(dy) * 17) / (length || 1));
      }
      emit(`<path d="M0 0H${f(element.kind === "label" ? currentLead : length)}"${busWidth > 1 ? ` stroke-width="4" data-bus-width="${busWidth}"` : ""}/>`);
    }
    else if (element.expression !== undefined) {
      emit(`<path d="M0 0H${f(left)}"/><path d="M${f(right)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<path data-controlled-symbol="${element.kind}" d="M${f(left)} 0L${f(center)} -18L${f(right)} 0L${f(center)} 18Z" fill="${palette.surface}"/>`);
      if (element.kind === "controlled-current") emit(`<path d="M${f(center - 9)} 0H${f(center + 9)}m-5 -4l5 4l-5 4"/>`);
      else { emit(uprightText(center - 9, 0, "−", 10)); emit(uprightText(center + 9, 0, "+", 10)); }
    }
    else if (element.kind === "resistor" || element.kind === "potentiometer") {
      lead();
      emit(`<rect x="${f(left)}" y="-6" width="${f(right - left)}" height="12" rx="2" fill="${palette.surface}"/>`);
      if (element.kind === "potentiometer") {
        const wiper = elementPins(element, circuit.flags)[2]!;
        const cx = ((wiper[0] - x) * dx + (wiper[1] - y) * dy) / length;
        const cy = (-(wiper[0] - x) * dy + (wiper[1] - y) * dx) / length;
        const tip = left + (right - left) * element.params[1]!, side = Math.sign(cy);
        emit(`<path d="M${f(right)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
        emit(`<path d="M${f(cx)} ${f(cy)}V${f(cy / 2)}H${f(tip)}V${6 * side}m-4 ${6 * side}l4 ${-6 * side}l4 ${6 * side}" stroke="${voltageColor(measurement.voltages[2]!)}"/>`);
      }
    } else if (element.kind === "dc-motor") {
      currentLead = Math.max(0, center - 16);
      emit(`<path d="M0 0H${f(center - 16)}"/><path d="M${f(center + 16)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<circle data-motor-body="true" cx="${f(center)}" cy="0" r="16" fill="${palette.surface}" stroke="${palette.muted}"/>`);
      emit(`<g data-motor-rotor="true" transform="rotate(${f((measurement.rotorAngle ?? element.params[7]!) * 180 / Math.PI)} ${f(center)} 0)" stroke="${palette.text}" stroke-width="4">`);
      for (let spoke = 0; spoke < 6; spoke++) {
        const angle = spoke * Math.PI / 3;
        emit(`<path d="M${f(center + 4 * Math.cos(angle))} ${f(4 * Math.sin(angle))}L${f(center + 10 * Math.cos(angle))} ${f(10 * Math.sin(angle))}"/>`);
      }
      emit(`<circle cx="${f(center)}" cy="0" r="4" fill="${palette.text}"/></g>`);
    } else if (element.kind === "relay-coil") {
      currentLead = Math.max(0, center - 12);
      emit(`<path d="M0 0H${f(center - 12)}"/><path d="M${f(center + 12)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<g data-relay-type="${element.params[6]}" stroke="${palette.muted}"><rect data-relay-coil="true" x="${f(center - 12)}" y="-32" width="24" height="64" fill="${palette.surface}"/>`);
      if (element.params[6] === 1) emit(`<path d="M${f(center - 12)} 20H${f(center + 12)}L${f(center - 12)} 32M${f(center - 12)} 20L${f(center + 12)} 32"/>`);
      if (element.params[6] === 2) emit(`<rect x="${f(center - 12)}" y="20" width="24" height="12" fill="${palette.muted}"/>`);
      if (element.params[6] === 3) emit(`<path d="M${f(center - 5)} -8V0H${f(center + 5)}V8"/>`);
      emit("</g>");
    } else if (element.kind === "relay-contact") {
      const coilIndex = circuit.elements.findIndex(e => e.kind === "relay-coil" && e.label === element.label);
      const closed = measurement.relayPosition === undefined
        ? coilIndex < 0 ? element.params[2] === 0 : Boolean(state.elements[coilIndex]!.relayPosition) !== Boolean(element.flags & 2)
        : Boolean(measurement.relayPosition);
      currentLead = Math.max(0, center - 16);
      emit(`<path d="M0 0H${f(center - 16)}"/><path d="M${f(center + 16)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<path data-relay-closed="${closed}" d="M${f(center - 16)} 0L${f(center + 16)} ${closed ? 0 : -16}" stroke="${palette.muted}"/>`);
      const type = circuit.elements[coilIndex]?.params[6];
      if (element.flags & 4 && (type === 1 || type === 2)) {
        emit(`<path d="M${f(center - 2)} 0V-24M${f(center + 2)} 0V-24M${f(center - 6)} -24Q${f(center)} ${type === 1 ? -32 : -16} ${f(center + 6)} -24" stroke="${palette.muted}"/>`);
      }
    } else if (element.kind === "battery") {
      currentLead = Math.max(0, center - 4);
      emit(`<path d="M0 0H${f(center - 4)}M${f(center - 4)} -10V10"/>`);
      emit(`<path d="M${f(center + 4)} -16V16M${f(center + 4)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
    } else if (element.kind === "fuse") {
      emit(`<path d="M0 0H${f(center - 8)}"/><path d="M${f(center + 8)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      if (!measurement.fuseBlown) {
        const heat = element.params[1] ? Math.min(3, 3 * (measurement.fuseHeat ?? 0) / element.params[1]!) : (measurement.fuseHeat ?? 0) > 0 ? 3 : 0;
        const stroke = heat >= 1 ? `rgb(255,${Math.floor(Math.min(1, heat - 1) * 255)},${Math.floor(Math.max(0, heat - 2) * 255)})` : color;
        const path = `M${f(center - 8)} 0Q${f(center - 4)} 12 ${f(center)} 0T${f(center + 8)} 0`;
        if (!dark && heat >= 1) emit(`<path data-fuse-contrast="true" d="${path}" stroke="${palette.muted}" stroke-width="3.5"/>`);
        emit(`<path data-fuse-link="true" d="${path}" stroke="${stroke}"/>`);
      }
    } else if (element.kind === "scr") {
      const gate = elementPins(element, circuit.flags)[2]!;
      const gx = length ? ((gate[0] - x) * dx + (gate[1] - y) * dy) / length : 0;
      const gy = length ? (-(gate[0] - x) * dy + (gate[1] - y) * dx) / length : 0;
      emit(`<path d="M0 0H${f(center - 8)}"/><path d="M${f(center + 8)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<path d="M${f(center - 8)} -9L${f(center + 8)} 0L${f(center - 8)} 9Z" fill="${color}"/>`);
      emit(`<path d="M${f(center + 8)} -9V9" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<path data-scr-gate="true" d="M${f(gx)} ${f(gy)}L${f(center + 8)} 0" stroke="${voltageColor(measurement.voltages[2]!)}"/>`);
      const gateCharge = measurement.secondaryCharge ?? 0;
      for (const [name, x1, y1, x2, y2, current, charge] of [
        ["anode", 0, 0, center + 8, 0, measurement.current, measurement.charge],
        ["cathode", center + 8, 0, length, 0, -measurement.currents[1]!, measurement.charge + gateCharge],
        ["gate", gx, gy, center + 8, 0, measurement.currents[2]!, gateCharge]
      ] as const) if (Math.abs(current) > 1e-10) {
        const phase = ((charge * 50_000 % 1 + 1) % 1);
        emit(`<circle data-scr-current="${name}" cx="${f(x1 + (x2 - x1) * phase)}" cy="${f(y1 + (y2 - y1) * phase)}" r="2.5" fill="${palette.accent}" stroke="none"/>`);
      }
    } else if (element.kind === "diac" || element.kind === "triac") {
      const other = voltageColor(measurement.voltages[1]!);
      emit(`<path d="M0 0H${f(center - 8)}M${f(center - 8)} -16V16"/>`);
      emit(`<path d="M${f(center + 8)} 0H${f(length)}M${f(center + 8)} -16V16" stroke="${other}"/>`);
      emit(`<path d="M${f(center - 8)} -16L${f(center + 8)} -8L${f(center - 8)} 0Z" fill="${color}"/>`);
      emit(`<path d="M${f(center + 8)} 0L${f(center - 8)} 8L${f(center + 8)} 16Z" fill="${other}" stroke="${other}"/>`);
      if (element.kind === "triac") {
        const gate = elementPins(element, circuit.flags)[2]!;
        const gx = length ? ((gate[0] - x) * dx + (gate[1] - y) * dy) / length : 0;
        const gy = length ? (-(gate[0] - x) * dy + (gate[1] - y) * dx) / length : 0;
        emit(`<path data-triac-gate="true" d="M${f(gx)} ${f(gy)}V${f(gy / 2)}L${f(center + 8)} 0" stroke="${voltageColor(measurement.voltages[2]!)}"/>`);
        const gateCharge = measurement.secondaryCharge ?? 0;
        for (const [name, x1, y1, x2, y2, current, charge] of [
          ["mt2", 0, 0, center + 8, 0, measurement.current, measurement.charge],
          ["mt1", center + 8, 0, length, 0, -measurement.currents[1]!, measurement.charge + gateCharge]
        ] as const) if (Math.abs(current) > 1e-10) {
          const phase = ((charge * 50_000 % 1 + 1) % 1);
          emit(`<circle data-triac-current="${name}" cx="${f(x1 + (x2 - x1) * phase)}" cy="${f(y1 + (y2 - y1) * phase)}" r="2.5" fill="${palette.accent}" stroke="none"/>`);
        }
        if (Math.abs(measurement.currents[2]!) > 1e-10) {
          const stub = Math.abs(gy / 2), diagonal = Math.hypot(center + 8 - gx, gy / 2);
          const distance = ((gateCharge * 50_000 % 1 + 1) % 1) * (stub + diagonal);
          const phase = diagonal ? Math.max(0, distance - stub) / diagonal : 0;
          const dotX = gx + (center + 8 - gx) * phase;
          const dotY = distance < stub ? gy - Math.sign(gy) * distance : gy / 2 * (1 - phase);
          emit(`<circle data-triac-current="gate" cx="${f(dotX)}" cy="${f(dotY)}" r="2.5" fill="${palette.accent}" stroke="none"/>`);
        }
      }
    } else if (element.kind === "spark-gap") {
      emit(`<path d="M0 0H${f(center - 10)}"/>`);
      emit(`<path d="M${f(center + 10)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<path d="M${f(center - 10)} -6L${f(center - 4)} 0L${f(center - 10)} 6Z" fill="${voltageColor(measurement.voltages[0]!)}"/>`);
      emit(`<path d="M${f(center + 10)} -6L${f(center + 4)} 0L${f(center + 10)} 6Z" fill="${voltageColor(measurement.voltages[1]!)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
    } else if (element.kind === "memristor") {
      lead();
      emit(`<rect x="${f(left)}" y="-10" width="${f(right - left)}" height="20" rx="2" fill="${palette.surface}"/>`);
      emit(`<rect x="${f(left)}" y="-10" width="${f((right - left) * (measurement.dopedWidth ?? element.params[2]!) / element.params[3]!)}" height="20" fill="${palette.accent}" opacity=".25" stroke="none"/>`);
      emit(`<path d="M${f(left + 4)} 0v-5h${f((right - left - 8) / 3)}v10h${f((right - left - 8) / 3)}v-10h${f((right - left - 8) / 3)}v5"/>`);
    } else if (element.kind === "lamp") {
      const temperature = measurement.temperature ?? element.params[0]!;
      const lit = temperature > 800;
      const bulb = lit ? `rgb(${[[800, 400], [1200, 500], [1700, 700]]
        .map(([start, span]) => Math.floor(Math.max(0, Math.min(255, (temperature - start!) * 255 / span!)))).join(",")})` : palette.surface;
      if (lit) emit(`<circle cx="${f(center)}" cy="-24" r="26" fill="${bulb}" opacity="0.15" stroke="none"/>`);
      emit(`<circle data-lamp-bulb="true" cx="${f(center)}" cy="-24" r="20" fill="${bulb}" stroke="${palette.muted}"/>`);
      emit(`<path d="M0 0H${f(center - 8)}V-24H${f(center + 8)}"/>`);
      emit(`<path d="M${f(center + 8)} -24V0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
    } else if (element.kind === "capacitor") {
      emit(`<path d="M0 0H${f(center - 4)}M${f(center - 4)} -13V13"/>`);
      emit(`<path d="M${f(center + 4)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      if (element.type === "pc") {
        emit(`<path d="M${f(center + 8)} -13Q${f(center)} 0 ${f(center + 8)} 13" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
        emit(uprightText(center - 14, -10, "+"));
      } else emit(`<path d="M${f(center + 4)} -13V13" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
    } else if (element.kind === "crystal") {
      emit(`<path d="M0 0H${f(center - 12)}M${f(center - 12)} -14V14"/>`);
      emit(`<path d="M${f(center + 12)} -14V14M${f(center + 12)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<rect x="${f(center - 7)}" y="-16" width="14" height="32" rx="1" fill="${palette.surface}"/>`);
    } else if (element.kind === "inductor") {
      lead();
      let path = `M${f(left)} 0`;
      for (let k = 0; k < 4; k++) path += `a${f((right - left) / 8)} 8 0 0 1 ${f((right - left) / 4)} 0`;
      emit(`<path d="${path}"/>`);
    } else if (element.kind === "diode" || element.kind === "led") {
      lead();
      const cathodeColor = voltageColor(measurement.voltages[1]!);
      const brightness = element.kind === "led" && measurement.current > 0 && (element.maxBrightnessCurrent ?? .01) >= 0
        ? Math.max(0, Math.min(1, 1 + .2 * Math.log(measurement.current / (element.maxBrightnessCurrent ?? .01)))) : 0;
      const glow = brightness > 0;
      const ledColor = `rgb(${element.params.slice(1, 4).map(c => Math.floor(c * brightness * 255)).join(",")})`;
      if (glow) emit(`<circle cx="${f(center)}" cy="0" r="21" fill="${ledColor}" opacity="0.15" stroke="none"/>`);
      if (element.type === "176") {
        emit(`<path d="M${f(left)} 0H${f(center - 14)}M${f(center - 14)} -11L${f(center + 2)} 0L${f(center - 14)} 11Z" fill="${palette.surface}"/>`);
        emit(`<path data-varactor-plates="true" d="M${f(center + 2)} -12V12"/>`);
        emit(`<path d="M${f(center + 10)} -12V12M${f(center + 10)} 0H${f(right)}" stroke="${cathodeColor}"/>`);
      } else if (element.type === "175") {
        emit(`<path d="M${f(left)} 0H${f(center - 10)}M${f(center - 10)} -11L${f(center + 10)} 0L${f(center - 10)} 11Z" fill="${palette.surface}"/>`);
        emit(`<path data-tunnel-cathode="true" d="M${f(center + 5)} -12H${f(center + 10)}V12H${f(center + 5)}M${f(center + 10)} 0H${f(right)}" stroke="${cathodeColor}"/>`);
      } else {
        emit(`<path d="M${f(left)} 0H${f(center - 10)}M${f(center - 10)} -11L${f(center + 10)} 0L${f(center - 10)} 11Z" fill="${glow ? ledColor : palette.surface}"/>`);
        emit(`<path d="M${f(center + 10)} -12V12${element.type === "z" ? `h-5m5 -24h5` : ""}M${f(center + 10)} 0H${f(right)}" stroke="${cathodeColor}"/>`);
      }
      if (element.kind === "led") emit(`<path d="M${f(center + 2)} -14l8 -8m-5 0h5v5M${f(center + 12)} -14l8 -8m-5 0h5v5"/>`);
    } else if (element.kind === "triode") {
      const orientation = (element.flags & 1 ? -1 : 1) * (element.flags & 2 ? Math.sign(dy || dx) : 1);
      emit(`<circle cx="${f(length)}" cy="0" r="24" fill="${palette.surface}" stroke="${palette.muted}"/>`);
      emit(`<path d="M0 0H${f(length - 24)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<path data-triode-grid="true" d="M${f(length - 20)} 0H${f(length + 20)}" stroke-dasharray="5 5" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      emit(`<path d="M${f(length)} ${-32 * orientation}V${-8 * orientation}M${f(length - 18)} ${-8 * orientation}H${f(length + 18)}" stroke="${voltageColor(measurement.voltages[0]!)}"/>`);
      emit(`<path d="M${f(length - 16)} ${32 * orientation}V${8 * orientation}H${f(length + 16)}V${12 * orientation}" stroke="${voltageColor(measurement.voltages[2]!)}"/>`);
    } else if (element.kind === "transistor") {
      const polarity = element.params[0]!, orientation = polarity * (element.flags & 1 ? -1 : 1) * Math.sign(dy || dx);
      emit(`<path d="M0 0H${f(center - 10)}M${f(center - 10)} -12V12"/>`);
      emit(`<path d="M${f(center - 10)} ${-8 * orientation}L${f(center + 12)} ${-16 * orientation}H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
      const emitterColor = voltageColor(measurement.voltages[2]!);
      emit(`<path d="M${f(center - 10)} ${8 * orientation}L${f(center + 12)} ${16 * orientation}H${f(length)}" stroke="${emitterColor}"/>`);
      const ux = 22 / Math.hypot(22, 8), uy = 8 * orientation / Math.hypot(22, 8);
      const ax = center + 3, ay = (8 + 13 * 8 / 22) * orientation;
      const bx = ax - polarity * ux * 8, by = ay - polarity * uy * 8;
      emit(`<path d="M${f(ax)} ${f(ay)}L${f(bx - uy * 3)} ${f(by + ux * 3)}L${f(bx + uy * 3)} ${f(by - ux * 3)}Z" fill="${emitterColor}" stroke="${emitterColor}"/>`);
    } else if (element.kind === "jfet") {
      const sourceY = 16 * (element.flags & 8 ? -1 : 1) * Math.sign(dy || dx);
      emit(`<path d="M0 0H${f(center)}M${f(center)} -16V16"/>`);
      for (const [pin, offset] of [[1, sourceY], [2, -sourceY]])
        emit(`<path d="M${f(center)} ${offset}H${f(length)}" stroke="${voltageColor(measurement.voltages[pin!]!)}"/>`);
      const tip = center - (element.flags & 1 ? 12 : 2), back = center - (element.flags & 1 ? 2 : 12);
      emit(`<path d="M${f(tip)} 0L${f(back)} -4V4Z" fill="${color}"/>`);
    } else if (element.kind === "mosfet") {
      const orientation = (element.flags & 8 ? -1 : 1) * Math.sign(dy || dx), sourceY = 16 * orientation;
      const gate = center - 8, channel = center, pChannel = !!(element.flags & 1), digital = !!(element.flags & 4);
      emit(`<path d="M0 0H${f(gate - (digital && pChannel ? 6 : 0))}M${f(gate)} -18V18"/>`);
      if (digital && pChannel) emit(`<circle cx="${f(gate - 3)}" cy="0" r="3" fill="${palette.surface}"/>`);
      emit(`<path d="M${f(length)} ${sourceY}H${f(channel)}V${sourceY / 2}M${f(channel)} ${-sourceY / 2}V${-sourceY}H${f(length)}" stroke="${palette.muted}"/>`);
      const bulk = element.params[2] !== 0;
      emit(`<path d="M${f(channel)} ${digital || !bulk ? -18 : -6}V${digital || !bulk ? 18 : 6}" stroke="${palette.muted}"/>`);
      for (const [pin, offset] of [[1, sourceY], [2, -sourceY]])
        emit(`<path d="M${f(channel)} ${offset}H${f(length)}" stroke="${voltageColor(measurement.voltages[pin!]!)}"/>`);
      if (!digital && bulk) {
        const tip = channel + (pChannel ? 9 : 2), back = channel + (pChannel ? 2 : 9);
        const separateBody = (element.flags & 96) === 96;
        if (separateBody) emit(`<path d="M${f(channel)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[3]!)}"/>`);
        else emit(`<path d="M${f(channel)} 0H${f(channel + 13)}V${element.flags & 32 && pChannel ? -sourceY : sourceY}" stroke="${palette.muted}"/>`);
        emit(`<path d="M${f(tip)} 0L${f(back)} -3V3Z" stroke="${palette.muted}"/>`);
      } else if (!digital) {
        const tip = channel + (pChannel ? 2 : 10), back = channel + (pChannel ? 10 : 2);
        emit(`<path d="M${f(tip)} ${sourceY}L${f(back)} ${sourceY - 3}V${sourceY + 3}Z" stroke="${palette.muted}"/>`);
      }
      if (element.params[3] === 1) {
        const diodeX = channel + 22;
        emit(`<path data-body-diode="true" d="M${f(channel + 13)} ${sourceY}H${f(diodeX)}V${-sourceY}H${f(channel + 13)}M${f(diodeX - 5)} ${5 * orientation}L${f(diodeX)} ${-5 * orientation}L${f(diodeX + 5)} ${5 * orientation}ZM${f(diodeX - 6)} ${-5 * orientation}H${f(diodeX + 6)}" stroke="${palette.muted}"/>`);
      }
    } else if (["and", "nand", "or", "nor", "xor", "xnor", "inverter", "schmitt"].includes(element.kind)) {
      const count = element.kind === "inverter" || element.kind === "schmitt" ? 1 : element.params[0]!, spacing = element.flags & 1 ? 8 : 16;
      const inverted = ["nand", "nor", "xnor", "inverter"].includes(element.kind) || element.type === "183", halfHeight = Math.max(10, (Math.floor(count / 2) + 0.5) * spacing);
      for (let input = 0; input < count; input++) {
        const pin = elementPins(element, circuit.flags)[input]!;
        const offset = length ? ((pin[1] - y) * dx - (pin[0] - x) * dy) / length : 0;
        emit(`<path d="M0 ${offset}H${f(left)}" stroke="${voltageColor(measurement.voltages[input]!)}"/>`);
      }
      emit(`<rect x="${f(left)}" y="${-halfHeight}" width="${f(right - left)}" height="${halfHeight * 2}" rx="6" fill="${palette.surface}"/>`);
      if (element.kind === "schmitt") emit(`<path d="M${f(center - 8)} 6h5v-12h11M${f(center - 8)} -6h11v12h5" stroke="${palette.text}" stroke-width="1.5"/>`);
      else emit(uprightText(center, 0, element.kind === "and" || element.kind === "nand" ? "&" : element.kind === "xor" || element.kind === "xnor" ? "=1" : element.kind === "inverter" ? "1" : "≥1", 14));
      emit(`<path d="M${f(right + (inverted ? 7 : 0))} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[count]!)}"/>`);
      if (inverted) emit(`<circle cx="${f(right + 3.5)}" cy="0" r="3.5" fill="${palette.surface}" stroke="${voltageColor(measurement.voltages[count]!)}"/>`);
    } else if (element.kind === "opamp" || element.kind === "comparator" || element.kind === "norton") {
      const offset = element.kind !== "comparator" && element.flags & 2 ? 8 : 16;
      const reversed = (!!(element.flags & (element.kind === "comparator" ? 4 : 1)) !== (Math.sign(dy || dx) < 0)) !== (element.kind === "norton");
      for (let input = 0; input < 2; input++) {
        const pin = elementPins(element, circuit.flags)[input]!;
        const pinOffset = ((pin[1] - y) * dx - (pin[0] - x) * dy) / length;
        emit(`<path d="M0 ${f(pinOffset)}H${f(left)}" stroke="${voltageColor(measurement.voltages[input]!)}"/>`);
      }
      emit(`<path d="M${f(left)} -${offset * 2}L${f(right)} 0L${f(left)} ${offset * 2}Z" fill="${palette.surface}"/>`);
      emit(`<path d="M${f(right)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[2]!)}"/>`);
      emit(uprightText(left + 7, -offset, reversed ? "+" : "−"));
      emit(uprightText(left + 7, offset, reversed ? "−" : "+"));
      if (element.kind === "comparator") emit(uprightText(center + 3, 0, "≥", 12));
      if (element.kind === "norton") {
        const radius = offset * .4, direction = reversed ? -1 : 1;
        emit(`<circle cx="${f(left)}" cy="0" r="${f(radius)}" fill="${palette.surface}"/>`);
        emit(`<path d="M${f(left)} ${f(-radius * .65 * direction)}v${f(radius * 1.3 * direction)}m-2 ${f(-2 * direction)}l2 ${f(2 * direction)}l2 ${f(-2 * direction)}"/>`);
      }
    } else if (element.type === "A") {
      emit(`<path d="M0 0H${f(length)}"/>`);
    } else if (element.kind === "voltage" || element.kind === "current" || (element.kind === "rail" && element.params[0]! > 0)) {
      const sourceCenter = element.kind === "rail" ? length : center;
      if (element.kind === "rail") emit(`<path d="M0 0H${f(Math.max(0, length - 18))}"/>`);
      else lead();
      emit(`<circle cx="${f(sourceCenter)}" cy="0" r="18" fill="${palette.surface}"/>`);
      if (element.kind === "current") emit(`<path d="M${f(center - 9)} 0H${f(center + 9)}l-5 -4m5 4l-5 4"/>`);
      else if (element.params[0]! > 0) {
        const paths = ["", "M-12 0Q-6 -14 0 0T12 0", "M-12 7V-7H0V7H12V-7",
          "M-12 0L-6 -7L6 7L12 0", "M-12 7L0 -7V7L12 -7", "M-12 7H-4V-7H4V7H12", "M-12 0l3 -5l3 12l3 -16l3 11l3 -6l3 4"];
        emit(`<path d="${paths[element.params[0]!]!}" transform="translate(${f(sourceCenter)} 0) rotate(${f(-angle)})"/>`);
      }
      else emit(`<path d="M${f(center - 10)} -4V4M${f(center + 10)} -4V4M${f(center + 6)} 0h8"/>`);
    } else if (element.kind === "ground") {
      emit(`<path d="M0 0H${f(length)}M${f(length)} -10V10M${f(length + 5)} -6V6M${f(length + 10)} -2V2"/>`);
    } else if (element.kind === "am-source" || element.kind === "fm-source") {
      emit(`<path d="M0 0H${f(Math.max(0, length - 18))}"/><circle cx="${f(length)}" cy="0" r="18" fill="${palette.surface}"/>`);
      emit(uprightText(length, 0, element.kind === "am-source" ? "AM" : "FM", 12));
    } else if (element.kind === "sweep") {
      emit(`<path d="M0 0H${f(Math.max(0, length - 18))}"/><circle cx="${f(length)}" cy="0" r="18" fill="${palette.surface}"/>`);
      emit(`<path d="M${f(length - 12)} 0q6 -14 12 0t12 0M${f(length - 10)} 12l20 -24m-6 1l6 -1l1 6"/>`);
    } else if (element.kind === "rail" || element.kind === "logic-input" || element.kind === "logic-output") {
      emit(`<path d="M0 0H${f(length)}"/><circle cx="${f(length)}" cy="0" r="4" fill="${palette.accentSurface}"/>`);
    } else if (element.kind === "analog-switch") {
      // Imported switches show the first contact until their initial solve.
      const closed = state.time === 0 || (measurement.voltages.at(-1)! >= element.params[2]!) !== !!(element.flags & 1);
      const pins = elementPins(element, circuit.flags), side = element.flags & 4 ? -1 : 1;
      const control = pins.at(-1)!, cx = ((control[0] - x) * dx + (control[1] - y) * dy) / length;
      const cy = (-(control[0] - x) * dy + (control[1] - y) * dx) / length;
      emit(`<path d="M0 0H${f(left)}"/><circle cx="${f(left)}" cy="0" r="2.5"/>`);
      const count = element.type === "160" ? 2 : 1;
      for (let pin = 0; pin < count; pin++) {
        const offset = count === 1 ? 0 : (2 * pin - 1) * 16 * side;
        const terminalColor = voltageColor(measurement.voltages[pin + 1]!);
        emit(`<path d="M${f(right)} ${offset}H${f(length)}" stroke="${terminalColor}"/><circle cx="${f(right)}" cy="${offset}" r="2.5" stroke="${terminalColor}"/>`);
      }
      const contact = count === 2 ? (closed ? -16 : 16) * side : closed ? 0 : -12 * side;
      emit(`<path d="M${f(left)} 0L${f(right)} ${contact}"/>`);
      emit(`<path d="M${f(cx)} ${f(cy)}L${f(cx)} ${f(cy / 2)}" stroke="${voltageColor(measurement.voltages.at(-1)!)}"/>`);
      emit(`<path d="M${f(cx)} ${f(cy / 2)}L${f(center)} ${f(contact / 2)}" stroke="${palette.muted}" stroke-dasharray="2 3"/>`);
    } else if (element.kind === "switch") {
      if (element.type === "S") {
        const count = element.params[1]!, position = element.params[0]!;
        emit(`<path d="M0 0H${f(left)}"/><circle cx="${f(left)}" cy="0" r="2.5"/>`);
        for (let pin = 0; pin < count; pin++) {
          const offset = count === 2 ? (2 * pin - 1) * 16 : (pin - Math.floor((count - 1) / 2)) * 16, terminalColor = voltageColor(measurement.voltages[pin + 1]!);
          emit(`<path d="M${f(right)} ${offset}H${f(length)}" stroke="${terminalColor}"/><circle cx="${f(right)}" cy="${offset}" r="2.5" stroke="${terminalColor}"/>`);
        }
        emit(`<path d="M${f(left)} 0L${f(position < count ? right : center)} ${position < count ? (count === 2 ? (2 * position - 1) * 16 : (position - Math.floor((count - 1) / 2)) * 16) : -14}"/>`);
      } else {
        lead(); emit(`<circle cx="${f(left)}" cy="0" r="2.5"/><circle cx="${f(right)}" cy="0" r="2.5" stroke="${voltageColor(measurement.voltages[1]!)}"/><path d="M${f(left)} 0L${f(right)} ${element.params[0] ? -14 : 0}"/>`);
      }
    } else if (element.kind === "audio-output") emit(`<path d="M0 0H${f(length)}"/>`);
    else if (element.kind === "ammeter") {
      if (element.flags & 2) {
        emit(`<path d="M0 0H${f(Math.max(0, center - 14))}M${f(Math.min(length, center + 14))} 0H${f(length)}"/>`);
        emit(`<circle cx="${f(center)}" cy="0" r="14" fill="${palette.surface}" stroke="${palette.muted}"/>`);
        emit(uprightText(center, 0, "A"));
        emit(uprightText(center - 20, 12, "+", 10));
      } else {
        emit(`<path d="M0 0H${f(length)}M${f(center - 7)} -6L${f(center + 7)} 0L${f(center - 7)} 6Z" fill="${palette.muted}"/>`);
      }
    }
    else if (element.kind === "probe") {
      if (element.type === "p") {
        const meter = !!(element.flags & 2);
        const leadLength = element.flags & 3 ? Math.max(0, center - (meter ? 14 : 8)) : Math.min(16, length / 4);
        currentLead = leadLength;
        emit(`<path d="M0 0H${f(leadLength)}"/><path d="M${f(length - leadLength)} 0H${f(length)}" stroke="${voltageColor(measurement.voltages[1]!)}"/>`);
        if (meter) {
          emit(`<circle cx="${f(center)}" cy="0" r="14" fill="${palette.surface}" stroke="${palette.muted}"/>`);
          emit(uprightText(center, 0, "V"));
        }
        emit(uprightText(leadLength - 4, -12, "+"));
      } else emit(`<path d="M0 0H${f(length)}"/><circle cx="${f(length)}" cy="0" r="3" fill="${palette.surface}"/>`);
    }
    if (busWidth === 1 && element.kind !== "bus-input" && (element.kind !== "label" || currentLead > 8) && Math.abs(measurement.current) > 1e-10 && !measurement.fuseBlown && length > 40 && !["transistor", "mosfet", "jfet", "triode", "scr", "triac", "opamp", "comparator", "norton", "inverter", "schmitt", "and", "nand", "or", "nor", "xor", "xnor"].includes(element.kind)) {
      const phase = ((measurement.charge * (["am-source", "fm-source"].includes(element.kind) ? -50_000 : 50_000)) % 1 + 1) % 1;
      emit(`<circle cx="${f(4 + phase * Math.max(4, currentLead - 8))}" cy="0" r="2.5" fill="${palette.accent}" stroke="none"/>`);
    }
    emit("</g>");
    if (element.kind === "label") emit(text(ex, ey + 4 - (dx ? 0 : Math.sign(dy) * 5), element.label.startsWith("/") ? element.label.slice(1) : element.label, palette.text, 12, "middle", element.label.startsWith("/")));
    if (element.kind === "bus-input") emit(text(ex + Math.sign(dx) * 10, ey + (dx ? 4 : dy > 0 ? 18 : -8), String(element.params[1]), palette.text, 12, dx > 0 ? "start" : dx < 0 ? "end" : "middle"));
    if (element.kind === "instruction-display") {
      const value = measurement.voltages.reduce((word, v, bit) => word | (v > 2.5 ? 1 << bit : 0), 0), size = element.params[1]!;
      emit(text(ex + Math.sign(dx) * 8, ey + (dx ? size / 3 : dy > 0 ? size + 4 : -8), instructionText(element.label, value), palette.text, size, dx > 0 ? "start" : dx < 0 ? "end" : "middle"));
    }
    if (element.kind === "audio-output") emit(text(ex + Math.sign(dx) * 8, ey + (dx ? 4 : dy > 0 ? 18 : -8), element.params[2] === 1 ? "Audio Out" : `Audio ${element.params[2]}`, palette.text, 12, dx > 0 ? "start" : dx < 0 ? "end" : "middle"));
    let label = "";
    if (element.kind === "wire") {
      if (element.flags & 1) label = formatQuantity(Math.abs(measurement.current), "A");
      if (element.flags & 2) label += `${label ? " " : ""}${formatQuantity(measurement.voltages[0]!, "V")}`;
    }
    if (element.kind === "resistor") label = formatQuantity(element.params[0]!, "Ω");
    if (element.type === "ThermistorNTC") label = `${element.params[1]} °C = ${label}`;
    if (element.kind === "potentiometer" && element.flags & 1)
      label = `${formatQuantity(element.params[0]! * element.params[1]!, "Ω")} / ${formatQuantity(element.params[0]! * (1 - element.params[1]!), "Ω")}`;
    if (element.kind === "relay-coil" || element.kind === "relay-contact") label = element.label;
    if (element.kind === "capacitor") label = formatQuantity(element.params[0]!, "F");
    if (element.kind === "battery") {
      if (element.flags & 1) label = formatQuantity(batteryVoltage(measurement.stateOfCharge!, element.params), "V");
      if (element.flags & 2) label += `${label ? " " : ""}${Math.round(100 * measurement.stateOfCharge!)}%`;
    }
    if (element.kind === "crystal" && element.flags & 2) label = formatQuantity(1 / (2 * Math.PI * Math.sqrt(element.params[1]! * element.params[2]!)), "Hz");
    if (element.kind === "inductor") label = formatQuantity(element.params[0]!, "H");
    if (element.kind === "memristor") label = formatQuantity(measurement.resistance
      ?? element.params[0]! * (element.params[2]! / element.params[3]!) + element.params[1]! * (1 - element.params[2]! / element.params[3]!), "Ω");
    if (element.kind === "voltage" || element.kind === "rail") label = formatQuantity(element.params[2]! + element.params[3]!, "V");
    if (element.kind === "probe") label = [element.label, element.flags & 1 ? formatQuantity(Math.abs(measurement.voltage) < 1e-14 ? 0 : measurement.voltage, "V") : element.type === "O" ? "out" : ""].filter(Boolean).join(" ");
    if ((element.kind === "voltage" || element.kind === "rail") && element.params[0]! > 0) label = element.params[0] === 6 ? "Noise" : formatQuantity(element.params[1]!, "Hz");
    if (element.type === "A") label = "Ant";
    if (element.kind === "am-source" || element.kind === "fm-source") label = formatQuantity(element.params[0]!, "Hz");
    if (element.kind === "sweep") label = `${formatQuantity(element.params[0]!, "Hz")}–${formatQuantity(element.params[1]!, "Hz")}`;
    if (element.kind === "ammeter") label = `${element.label ? `${element.label} ` : ""}${formatQuantity(measurement.current, "A")}`;
    if (element.kind === "current" && measurement.current !== 0) label = formatQuantity(Math.abs(measurement.current) < 1e-14 ? 0 : measurement.current, "A");
    if (element.kind === "diode") label = element.type === "175" ? "Tunnel diode" : element.type === "176" ? `${formatQuantity(element.params[2]!, "F")} Varactor` : element.type === "z" ? `${formatQuantity(element.params[1]!, "V")} Zener` : "Diode";
    if (element.kind === "led") label = "LED";
    if ((element.kind === "mosfet" || element.kind === "jfet") && element.flags & 2) label = formatQuantity(element.params[0]! * (element.flags & 1 ? -1 : 1), "V");
    if (element.kind === "logic-input") label = element.flags & 3 ? String(element.params[0]) : element.params[0] ? "H" : "L";
    if (element.kind === "logic-output") {
      const threshold = element.params[0]!;
      if (element.flags & 1) label = measurement.voltage > threshold * 1.5 ? "2" : measurement.voltage > threshold * 0.5 ? "1" : "0";
      else label = measurement.voltage >= threshold ? (element.flags & 2 ? "1" : "H") : (element.flags & 2 ? "0" : "L");
    }
    if ((circuit.flags ?? 1) & 16 && element.type !== "A" && !["logic-input", "logic-output", "probe", "ammeter", "wire", "potentiometer", "relay-coil", "relay-contact"].includes(element.kind)
      && !(element.kind === "rail" && element.params[0] === 0)) label = "";
    if (label) {
      const vertical = Math.abs(dy) > Math.abs(dx);
      // A one-terminal probe names its open endpoint. Centering its caption
      // on a long lead can make it appear to label a neighboring device.
      const pointProbe = element.kind === "probe" && element.type !== "p";
      const mx = pointProbe ? ex : (x + ex) / 2, my = pointProbe ? ey : (y + ey) / 2;
      const relayTimer = element.kind === "relay-contact" && Boolean(element.flags & 4)
        && circuit.elements.some(e => e.kind === "relay-coil" && e.label === element.label && (e.params[6] === 1 || e.params[6] === 2));
      let position = [mx, my - 24], best = Infinity, size = 12, width = 0;
      // Dense passive networks need compact captions when the normal size cannot
      // clear adjacent plates and leads. Prefer readable, nearby placements.
      for (const fontSize of element.kind === "capacitor" || element.kind === "resistor" ? [12, 10, 9, 8] : [12]) {
        const halfWidth = Array.from(label).length * fontSize * 7 / 24 + (fontSize < 12 ? 1 : 3);
        const clearance = element.kind === "relay-coil" || relayTimer ? 40 : element.kind === "led" || element.kind === "am-source" || element.kind === "fm-source" || ((element.kind === "voltage" || element.kind === "rail") && element.params[0]! > 0) ? 32 : 18;
        const candidates = element.type === "A" ? [[ex, ey - 10], [ex, ey + 20]] : element.kind === "mosfet" || element.kind === "jfet"
          ? [[ex + halfWidth + (vertical ? 24 : 12), ey + 4], [ex - halfWidth - (vertical ? 24 : 12), ey + 4]]
          : vertical
          ? [[mx + halfWidth + clearance, my + 4], [mx - halfWidth - clearance, my + 4]]
          : [[mx, my - (element.kind === "relay-coil" || relayTimer ? 42 : element.kind === "led" ? 38 : 24)], [mx, my + 30]];
        if (!vertical && (element.kind === "ammeter" || element.kind === "probe" && element.flags & 2))
          candidates.push([mx + halfWidth + 24, my + 4], [mx - halfWidth - 24, my + 4]);
        if (pointProbe) candidates.push([ex, ey - 12], [ex, ey + 30], [ex + halfWidth + 24, ey + 4], [ex - halfWidth - 24, ey + 4]);
        else candidates.push([mx, Math.min(y, ey) - 12], [mx, Math.max(y, ey) + 30], [Math.min(x, ex) - halfWidth - 24, my + 4], [Math.max(x, ex) + halfWidth + 24, my + 4]);
        if (element.kind === "rail" && element.params[0] === 0)
          candidates.push([ex, ey - 12], [ex, ey + 20], [ex + halfWidth + 12, ey + 4], [ex - halfWidth - 12, ey + 4]);
        if (element.kind === "capacitor" || element.kind === "resistor")
          for (const side of [-1, 1]) for (const rise of [element.kind === "capacitor" ? -8 : -12, 6, 16]) candidates.push([mx + side * (halfWidth + 16), my + rise]);
        if (element.kind === "capacitor") {
          const halfHeight = (4 * Math.abs(dy) + 13 * Math.abs(dx)) / (length || 1);
          candidates.push([mx, my - halfHeight - 1 - fontSize / 4], [mx, my + halfHeight + 1 + fontSize * .8]);
        }
        if (element.kind === "resistor") {
          const halfHeight = (Math.min(18, length / 2) * Math.abs(dy) + 6 * Math.abs(dx)) / (length || 1);
          for (const side of [-1, 0, 1]) {
            const px = mx + side * (halfWidth + 12);
            candidates.push([px, my - halfHeight - 5], [px, my + halfHeight + 2 + fontSize]);
          }
          for (const side of [-1, 1]) {
            const px = mx + side * (halfWidth + 20);
            candidates.push([px, my - 6], [px, my + 3 + fontSize]);
          }
        }
        const sides = [...candidates];
        for (const shift of [-20, 20, -40, 40]) for (const side of sides) {
          candidates.push([side[0]!, side[1]! + shift]);
          if (element.kind === "mosfet" || element.kind === "jfet" || element.kind === "potentiometer" || element.kind === "resistor" || element.kind === "capacitor" || element.kind === "crystal" || element.kind === "memristor" || element.kind === "diode" || element.kind === "led" || element.kind === "rail" && element.params[0] === 0) candidates.push([side[0]! + shift, side[1]!]);
        }
        for (const candidate of candidates) {
          const box = { left: candidate[0]! - halfWidth, right: candidate[0]! + halfWidth, top: candidate[1]! - (element.kind === "capacitor" && fontSize < 12 ? fontSize * .8 : fontSize), bottom: candidate[1]! + (element.kind === "capacitor" ? fontSize / 4 : 3) };
          const intersects = (left: number, top: number, right: number, bottom: number): boolean => box.left < right && box.right > left && box.top < bottom && box.bottom > top;
          const hitsSegment = (start: Point, end: Point, clearance = fontSize < 12 ? 1 : 3): boolean => {
            let low = 0, high = 1;
            for (const [axis, min, max] of [[0, box.left - clearance, box.right + clearance], [1, box.top - clearance, box.bottom + clearance]] as const) {
              const delta = end[axis] - start[axis];
              if (delta === 0) { if (start[axis] < min || start[axis] > max) return false; }
              else {
                const a = (min - start[axis]) / delta, b = (max - start[axis]) / delta;
                low = Math.max(low, Math.min(a, b)); high = Math.min(high, Math.max(a, b));
                if (low > high) return false;
              }
            }
            return true;
          };
          let penalty = (12 - fontSize) / 2 + labelBoxes.filter(b => intersects(b.left, b.top, b.right, b.bottom)).length * 10000;
          if (element.kind === "rail" && element.params[0] === 0 && hitsSegment(element.start, element.end)) penalty += 100;
          if (element.kind === "capacitor" || element.kind === "resistor" || element.kind === "memristor") penalty += Math.hypot(candidate[0]! - mx, candidate[1]! - my) / 10;
          if (element.kind === "crystal") penalty += Math.hypot(Math.max(box.left - mx, mx - box.right, 0), Math.max(box.top - my, my - box.bottom, 0)) / 10;
          if (penalty >= best) continue;
          for (const other of circuit.elements) {
            // Remaining collision costs are nonnegative; this candidate cannot recover.
            if (penalty >= best) break;
            // A resistance beside another device can be mistaken for its value.
            if (other !== element && (element.kind === "resistor" && other.kind === "resistor"
              || element.kind === "memristor" && (other.kind === "resistor" || other.kind === "memristor"))
              && Math.hypot(candidate[0]! - (other.start[0] + other.end[0]) / 2, candidate[1]! - (other.start[1] + other.end[1]) / 2)
                < Math.hypot(candidate[0]! - mx, candidate[1]! - my)) penalty += 100;
            if (other.kind === "box") {
              // An annotation encloses usable space; reserve only its outline.
              const corners: Point[] = [other.start, [other.end[0], other.start[1]], other.end, [other.start[0], other.end[1]]];
              if (corners.some((point, i) => hitsSegment(point, corners[(i + 1) % 4]!))) penalty += 100;
            }
            if (other.kind === "triode") {
              const nearestX = Math.max(box.left, Math.min(other.end[0], box.right));
              const nearestY = Math.max(candidate[1]! - fontSize, Math.min(other.end[1], box.bottom));
              // The tube envelope extends beyond its pins. Leave room for its stroke.
              if (Math.hypot(nearestX - other.end[0], nearestY - other.end[1]) < 27) penalty += 100;
            }
            if (other.kind === "opamp" || other.kind === "comparator" || other.kind === "norton") {
              const dx = other.end[0] - other.start[0], dy = other.end[1] - other.start[1], length = Math.hypot(dx, dy) || 1;
              const left = Math.max(0, length / 2 - 18), right = Math.min(length, length / 2 + 18);
              const height = other.kind !== "comparator" && other.flags & 2 ? 16 : 32;
              // The triangle extends beyond the input pins' bounding box.
              const corners = [[left, -height], [right, 0], [left, height]].map(([along, across]): Point =>
                [other.start[0] + (along! * dx - across! * dy) / length, other.start[1] + (along! * dy + across! * dx) / length]);
              if (corners.some((point, i) => hitsSegment(point, corners[(i + 1) % 3]!))) penalty += 100;
            }
            if (other.kind === "analog-switch" && other.type !== "160") {
              const dx = other.end[0] - other.start[0], dy = other.end[1] - other.start[1], length = Math.hypot(dx, dy) || 1;
              const left = Math.max(0, length / 2 - 18), right = Math.min(length, length / 2 + 18), height = other.flags & 4 ? 12 : -12;
              // Reserve the open arm even when closed so captions stay put while switching.
              const start: Point = [other.start[0] + left * dx / length, other.start[1] + left * dy / length];
              const end: Point = [other.start[0] + (right * dx - height * dy) / length, other.start[1] + (right * dy + height * dx) / length];
              if (hitsSegment(start, end)) penalty += 100;
            }
            if (other.kind === "capacitor") {
              const dx = other.end[0] - other.start[0], dy = other.end[1] - other.start[1], length = Math.hypot(dx, dy) || 1;
              const cx = (other.start[0] + other.end[0]) / 2, cy = (other.start[1] + other.end[1]) / 2;
              const platePoint = (along: number, across: number): Point => [cx + (along * dx - across * dy) / length, cy + (along * dy + across * dx) / length];
              if (hitsSegment(platePoint(-4, -13), platePoint(-4, 13), 1)) penalty += 1000;
              if (other.type === "pc") {
                for (let height = -13; height < 13; height++)
                  if (hitsSegment(platePoint(4 + 4 * (height / 13) ** 2, height), platePoint(4 + 4 * ((height + 1) / 13) ** 2, height + 1), 1)) penalty += 1000;
              } else if (hitsSegment(platePoint(4, -13), platePoint(4, 13), 1)) penalty += 1000;
            }
            if (other.kind === "diode" || other.kind === "led" || other.kind === "resistor" || other.kind === "crystal" || other.kind === "memristor" || other.kind === "inductor") {
              const dx = other.end[0] - other.start[0], dy = other.end[1] - other.start[1], length = Math.hypot(dx, dy) || 1;
              const cx = (other.start[0] + other.end[0]) / 2, cy = (other.start[1] + other.end[1]) / 2;
              const half = Math.min(18, length / 2);
              const corners = other.kind === "resistor" || other.kind === "memristor" ? [[-half, other.kind === "memristor" ? -10 : -6], [half, other.kind === "memristor" ? 10 : 6]]
                : other.kind === "inductor" ? [[-half, -8], [half, 0]]
                : other.kind === "crystal" ? [[-12, -16], [12, 16]]
                : [[-10, other.kind === "led" ? -25 : -12], [other.kind === "led" ? 20 : 10, 12]];
              const points = corners.flatMap(([x]) => corners.map(([, y]) => [cx + x! * dx / length - y! * dy / length, cy + x! * dy / length + y! * dx / length]));
              if (intersects(Math.min(...points.map(p => p[0]!)) - 2, Math.min(...points.map(p => p[1]!)) - 2,
                Math.max(...points.map(p => p[0]!)) + 2, Math.max(...points.map(p => p[1]!)) + 2)) penalty += 100;
            }
            if ((other.kind === "ammeter" || other.kind === "probe") && other.flags & 2) {
              const cx = (other.start[0] + other.end[0]) / 2, cy = (other.start[1] + other.end[1]) / 2;
              if (intersects(cx - 16, cy - 16, cx + 16, cy + 16)) penalty += 4;
            }
            if (["voltage", "current", "sweep", "am-source", "fm-source"].includes(other.kind) || (other.kind === "rail" && other.type !== "A" && other.params[0]! > 0)) {
              const terminal = other.kind === "rail" || other.kind === "sweep" || other.kind === "am-source" || other.kind === "fm-source";
              const cx = terminal ? other.end[0] : (other.start[0] + other.end[0]) / 2;
              const cy = terminal ? other.end[1] : (other.start[1] + other.end[1]) / 2;
              if (intersects(cx - 20, cy - 20, cx + 20, cy + 20)) penalty += 4;
            }
            if ((other === element && !["mosfet", "jfet", "potentiometer", "resistor", "capacitor", "crystal", "memristor", "diode", "led"].includes(element.kind)) || ["text", "box", "line"].includes(other.kind)) continue;
            if (other.kind === "capacitor" || other.kind === "crystal" || other.kind === "memristor" || other.kind === "ground" || other.kind === "wire" || other.kind === "rail" && other.params[0] === 0) {
              const segments: [Point, Point][] = [[other.start, other.end]];
              if (other.type === "rw") {
                // Routed wires reserve their actual segments, not the empty rectangle
                // between endpoints, which can displace nearby component captions.
                segments.length = 0;
                for (let i = 2; i < other.params.length; i += 2)
                  segments.push([[other.params[i - 2]!, other.params[i - 1]!], [other.params[i]!, other.params[i + 1]!]]);
              }
              if (other.kind === "ground") {
                const points = groundPoints(other);
                for (let i = 1; i < points.length; i += 2) segments.push([points[i]!, points[i + 1]!]);
              }
              const hit = segments.some(([start, end]) => hitsSegment(start, end));
              if (hit) penalty += other.kind === "capacitor" ? 1000 : 100;
              continue;
            }
            const pins = [other.start, other.end, ...elementPins(other, circuit.flags)];
            const xs = pins.map(p => p[0]), ys = pins.map(p => p[1]);
            if (intersects(Math.min(...xs) - 3, Math.min(...ys) - 3, Math.max(...xs) + 3, Math.max(...ys) + 3)) penalty += 100;
          }
          if (penalty < best) { best = penalty; position = candidate; size = fontSize; width = halfWidth; }
        }
      }
      labelBoxes.push({ left: position[0]! - width, right: position[0]! + width, top: position[1]! - (element.kind === "capacitor" && size < 12 ? size * .8 : size), bottom: position[1]! + (element.kind === "capacitor" ? size / 4 : 3) });
      emit(text(position[0]!, position[1]!, label, palette.muted, size));
    }
    emit("</g>");
  }
  for (const point of connections.values()) if (point.count > 2)
    emit(`<circle cx="${point.x}" cy="${point.y}" r="3" fill="${palette.accent}" stroke="${palette.canvas}" stroke-width="1"/>`);
  const body = parts.join("");
  parts.length = 0;
  let minX = Math.min(...points.map(p => p[0])) - 64, minY = Math.min(...points.map(p => p[1])) - 64;
  let maxX = Math.max(...points.map(p => p[0])) + 96, maxY = Math.max(...points.map(p => p[1])) + 96;
  for (const box of labelBoxes) {
    minX = Math.min(minX, box.left - 16); minY = Math.min(minY, box.top - 16);
    maxX = Math.max(maxX, box.right + 16); maxY = Math.max(maxY, box.bottom + 16);
  }
  const scopes = (circuit.scopes ?? []).map((scope, index) => ({ scope, index }));
  const positions = [...new Set(scopes.filter(({ scope }) => scope.embeddedElement === undefined).map(({ scope }) => scope.position))].sort((a, b) => a - b);
  const scopeColumns = Math.min(3, positions.length);
  const width = Math.max(400, maxX - minX, scopeColumns * 296 + 16), height = Math.max(240, maxY - minY);
  const columns = Math.max(1, Math.min(positions.length, Math.floor((width - 32) / 280)));
  const panelWidth = (width - 32 - (columns - 1) * 16) / columns;
  const legendColumns = Math.max(1, Math.floor((panelWidth - 32) / 150));
  let scopeBottom = height + 52, rowTop = scopeBottom;
  const panels = scopes.map(({ scope, index }) => {
    const plots = scope.plots.map((plot, plotIndex) => ({ plot, plotIndex,
      unit: scopeMeasurement(circuit.elements[plot.element]!, state.elements[plot.element]!, plot.value).unit }))
      .filter(({ unit }) => scope.flags & 64 || (unit === "A" ? scope.flags & 1 : unit === "V" ? scope.flags & 2 : true));
    return { scope, index, plots, height: scope.flags & 64 ? 252 : 202 + Math.ceil(plots.length / legendColumns) * 16 + (scope.flags & 1024 ? 20 : 0) + (scope.flags & 0xc000 ? 16 : 0) + (scope.flags & 8 ? 16 : 0) };
  });
  const laidOut = [];
  for (let group = 0; group < positions.length; group++) {
    if (group % columns === 0) rowTop = scopeBottom;
    let top = rowTop;
    for (const panel of panels.filter(panel => panel.scope.embeddedElement === undefined && panel.scope.position === positions[group])) {
      laidOut.push({ ...panel, x: 16 + (panelWidth + 16) * (group % columns), y: top, width: panelWidth, embedded: false });
      top += panel.height + 16;
    }
    scopeBottom = Math.max(scopeBottom, top);
  }
  for (const panel of panels) if (panel.scope.embeddedElement !== undefined) {
    const element = circuit.elements[panel.scope.embeddedElement]!;
    const plotWidth = Math.abs(element.end[0] - element.start[0]), plotHeight = Math.abs(element.end[1] - element.start[1]);
    if (plotWidth && plotHeight) laidOut.push({ ...panel,
      x: Math.min(element.start[0], element.end[0]) - minX + (positions.length ? (width - (maxX - minX)) / 2 : 0),
      y: Math.min(element.start[1], element.end[1]) + 52 - minY,
      width: plotWidth, height: plotHeight, embedded: true });
  }
  emit(`<svg xmlns="http://www.w3.org/2000/svg" width="${f(width)}" height="${f(scopeBottom)}" viewBox="0 0 ${f(width)} ${f(scopeBottom)}" role="img" aria-label="Circuit simulation" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif">`);
  emit(`<rect width="100%" height="100%" rx="12" fill="${palette.canvas}"/><path d="M0 52H${f(width)}" stroke="${palette.border}"/>`);
  emit(`<text x="24" y="32" fill="${palette.text}" font-size="14" font-weight="600">Circuit</text><text x="${f(width - 24)}" y="32" fill="${palette.muted}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="12" text-anchor="end">${escape(formatQuantity(state.time, "s"))}</text>`);
  if (!circuit.elements.length) emit(text(width / 2, 52 + height / 2, "Empty circuit", palette.muted, 14));
  emit(`<g transform="translate(${f(-minX + (positions.length ? (width - (maxX - minX)) / 2 : 0))} ${f(52 - minY)})" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none">`);
  parts.push(body);
  emit("</g>");
  for (const { scope, index, plots, x, y, height: panelHeight, width: panelWidth, embedded } of laidOut) {
    if (scope.flags & 64) {
      const plotWidth = embedded ? panelWidth : panelWidth - 32, plotHeight = embedded ? panelHeight : 160;
      const samples = state.scopes?.[index]?.samples ?? [];
      const modulated = scope.xy?.slice(2).some(channel => channel >= 0) ?? false;
      const rgb = scope.xy?.slice(3).some(channel => channel >= 0) ?? false;
      const channels = [scope.xy?.[0] ?? 0, scope.xy?.[1] ?? 1];
      const axes = channels.map((channel, axis) => {
        const plot = scope.plots[channel];
        if (!plot) return undefined;
        const values = samples.map(sample => sample.coupled?.[1024]?.values[channel] ?? sample.values[channel]!);
        const low = Math.min(0, ...values), high = Math.max(0, ...values);
        const manual = Boolean(scope.flags & 0x200000 && plot.manualScale !== undefined);
        const span = high - low || plot.scale * 2;
        const size = axis ? plotHeight : plotWidth;
        const coordinate = (value: number): number => manual
          ? size / 2 + (axis ? -1 : 1) * (value / (plot.manualScale! * 4) + (plot.position ?? 0) / 100) * plotHeight / 2
          : high === low ? size / 2 : size * (axis ? .9 - .8 * (value - low) / span : .1 + .8 * (value - low) / span);
        const unit = scopeMeasurement(circuit.elements[plot.element]!, state.elements[plot.element]!, plot.value).unit;
        return { plot, values, coordinate, unit, manual, division: manual ? plot.manualScale! : span / .8 / size * plotHeight / 8 };
      });
      emit(`<g data-scope="${index}">`);
      if (!embedded) emit(`<rect x="${f(x)}" y="${f(y)}" width="${f(panelWidth)}" height="${panelHeight}" rx="8" fill="${palette.surface}" stroke="${palette.border}"/>`);
      if (!embedded) emit(text(x + 16, y + 22, scope.label || (rgb ? "RGB XY plot" : modulated ? "XY intensity plot" : "XY plot"), palette.text, 12, "start"));
      emit(`<svg x="${f(x + (embedded ? 0 : 16))}" y="${f(y + (embedded ? 0 : 40))}" width="${f(plotWidth)}" height="${plotHeight}" viewBox="0 0 ${f(plotWidth)} ${plotHeight}" overflow="hidden">`);
      if (modulated) emit(`<rect width="${f(plotWidth)}" height="${plotHeight}" fill="#0b1120"/>`);
      const grid = modulated ? "#334155" : palette.border;
      for (let tick = 0; tick <= 8; tick++) emit(`<path d="M0 ${f(tick * plotHeight / 8)}H${f(plotWidth)}" stroke="${grid}" stroke-width=".5"/>`);
      for (let tick = plotWidth / 2 % (plotHeight / 8); tick < plotWidth; tick += plotHeight / 8) emit(`<path d="M${f(tick)} 0V${plotHeight}" stroke="${grid}" stroke-width=".5"/>`);
      for (const [axis, values] of axes.entries()) if (values) {
        const zero = values.manual ? (axis ? plotHeight : plotWidth) / 2 : values.coordinate(0);
        emit(`<path d="${axis ? `M0 ${f(zero)}H${f(plotWidth)}` : `M${f(zero)} 0V${plotHeight}`}" stroke="${palette.muted}" stroke-width=".75"/>`);
      }
      const [horizontal, vertical] = axes;
      if (horizontal && vertical && samples.length) {
        const points = samples.map((_, i) => `${f(horizontal.coordinate(horizontal.values[i]!))} ${f(vertical.coordinate(vertical.values[i]!))}`);
        if (modulated) {
          let path = "", color = "", opacity = 0;
          for (let i = 1; i <= samples.length; i++) {
            const sample = samples[i], values = sample?.coupled?.[1024]?.values ?? sample?.values;
            const nextColor = values ? `rgb(${[3, 4, 5].map(component => rgb ? Math.floor(255 * Math.max(0, Math.min(1, (values[scope.xy![component]!] ?? 0) / 5))) : 255).join(",")})` : "";
            const nextOpacity = values ? scope.xy![2]! < 0 ? 1 : Math.min(1, Math.abs(values[scope.xy![2]!] ?? 0) / 5) : 0;
            if (nextColor !== color || nextOpacity !== opacity || !values) {
              if (path && opacity) emit(`<path data-scope-color="${index}" d="${path}" fill="none" stroke="${color}" stroke-opacity="${opacity}" stroke-width="1.25"/>`);
              path = ""; color = nextColor; opacity = nextOpacity;
            }
            if (values && opacity) path += `${path ? "" : `M${points[i - 1]}`}L${points[i]}`;
          }
        } else emit(`<path data-scope-xy="${index}" d="M${points.join("L")}" fill="none" stroke="${palette.accent}" stroke-width="1.25"/>`);
        emit(`<circle data-scope-xy-point="${index}" cx="${f(horizontal.coordinate(horizontal.values.at(-1)!))}" cy="${f(vertical.coordinate(vertical.values.at(-1)!))}" r="2.5" fill="${modulated ? "#f8fafc" : palette.text}"/>`);
      }
      emit("</svg>");
      if (embedded) { emit("</g>"); continue; }
      for (const [axis, values] of axes.entries()) if (values) {
        const { plot, unit, division } = values;
        emit(text(x + 16, y + 220 + axis * 16, `${axis ? "Y" : "X"} · ${unit === "A" ? "I" : unit === "V" ? "V" : unit === "W" ? "P" : "R"}${plot.element + 1} · ${formatQuantity(division, `${unit}/div`)}`, palette.muted, 10, "start"));
      }
      emit("</g>");
      continue;
    }
    const plotWidth = embedded ? panelWidth : panelWidth - 32, plotHeight = embedded ? panelHeight : 110, slots = Math.min(1024, Math.max(2, Math.floor(plotWidth)));
    const bufferSize = Math.max(256, 2 ** Math.ceil(Math.log2(slots)));
    const history = state.scopes?.[index];
    const samples = (history?.samples ?? []).slice(-slots - (history?.pending ? 1 : 0), history?.pending ? -1 : undefined).map(sample => {
      const values = sample.coupled?.[bufferSize] ?? sample;
      // The displayed first bucket spans the initial zero and its measurements.
      // Keep this display baseline out of the recorded electrical samples.
      return { ...sample, ...values,
        minimum: sample.start === 0 ? values.minimum.map(value => Math.min(0, value)) : values.minimum,
        maximum: sample.start === 0 ? values.maximum.map(value => Math.max(0, value)) : values.maximum };
    });
    const end = samples.at(-1)?.time ?? state.time, duration = slots * scope.speed * circuit.timeStep;
    emit(`<g data-scope="${index}">`);
    if (!embedded) emit(`<rect x="${f(x)}" y="${f(y)}" width="${f(panelWidth)}" height="${f(panelHeight)}" rx="8" fill="${palette.surface}" stroke="${palette.border}"/>`);
    const element = circuit.elements[scope.element]!;
    if (!embedded) emit(text(x + 16, y + 22, scope.label || (element.kind === "label" ? element.label : "") || `${element.kind} · ${scope.element + 1}`, palette.text, 12, "start"));
    const primary = plots[0];
    const statistics = primary && history && scope.flags & 0xc000 ? scopeStatistics(history, primary.plotIndex, slots) : undefined;
    const frequency = primary && history && scope.flags & 8 ? scopeFrequency(history, primary.plotIndex, slots, scope.speed * circuit.timeStep) : undefined;
    const frequencyReading = frequency === undefined ? "" : `Frequency ${formatQuantity(frequency, "Hz")}`;
    const reading = statistics && primary ? primary.unit === "W" ? `Mean ${formatQuantity(statistics.average, "W")}` : `RMS ${formatQuantity(statistics.rms, primary.unit)}` : "";
    const max = primary ? Math.max(samples.length < slots ? 0 : -Infinity, ...samples.map(sample => sample.maximum[primary.plotIndex]!)) : 0;
    const min = primary ? Math.min(samples.length < slots ? 0 : Infinity, ...samples.map(sample => sample.minimum[primary.plotIndex]!)) : 0;
    if (!embedded && primary) {
      if (!(scope.flags & 4)) emit(text(x + 16, y + 40, `max ${formatQuantity(max, primary.unit)}`, palette.muted, 10, "start"));
      if (scope.flags & 256) emit(text(x + panelWidth - 16, y + 40, `min ${formatQuantity(min, primary.unit)}`, palette.muted, 10, "end"));
    }
    emit(`<svg x="${f(x + (embedded ? 0 : 16))}" y="${f(y + (embedded ? 0 : 50))}" width="${f(plotWidth)}" height="${plotHeight}" viewBox="0 0 ${f(plotWidth)} ${plotHeight}" overflow="hidden">`);
    for (let tick = 0; tick <= 8; tick++) {
      emit(`<path d="M0 ${f(tick * plotHeight / 8)}H${f(plotWidth)}M${f(tick * plotWidth / 8)} 0V${plotHeight}" stroke="${palette.border}" stroke-width=".5"/>`);
    }
    const ranges = plots.map(({ plot, plotIndex }) => {
      const maximum = Math.max(0, ...samples.map(sample => Math.max(Math.abs(sample.minimum[plotIndex]!), Math.abs(sample.maximum[plotIndex]!))));
      if (scope.flags & 0x200000 && plot.manualScale !== undefined) return plot.manualScale * 4;
      let range = plot.scale;
      while (range < maximum && Number.isFinite(range * 2)) range *= 2;
      // Stop automatic magnification of negligible signals; retain explicitly
      // saved smaller scales and the final halving that crosses this threshold.
      while (maximum > 0 && range > 1e-4 && range / 2 >= maximum) range /= 2;
      return range;
    });
    for (let trace = 0; trace < plots.length; trace++) {
      if (scope.flags & 0x200000) continue;
      ranges[trace] = Math.max(...ranges.filter((_, index) => plots[index]!.plot.value === plots[trace]!.plot.value));
    }
    const colors = [palette.accent, dark ? "#fbbf24" : "#b45309", dark ? "#c084fc" : "#9333ea", dark ? "#34d399" : "#047857", "#f472b6", "#22d3ee"];
    for (const [trace, { plot, plotIndex, unit }] of plots.entries()) {
      const range = ranges[trace]!, offset = scope.flags & 0x200000 ? plot.position ?? 0 : 0;
      const py = (value: number): number => plotHeight / 2 - value / range * plotHeight / 2 - offset / 200 * plotHeight;
      const color = plots.length === 1 && unit === "A" ? colors[1]! : colors[trace % colors.length]!;
      if (samples.length) {
        let path = "", envelope = "";
        if (samples.length < slots) path = `M0 ${f(py(0))}H${f(plotWidth * (1 - (end - samples[0]!.time) / duration))}`;
        for (const [i, sample] of samples.entries()) {
          const px = plotWidth * (1 - (end - sample.time) / duration);
          path += `${i ? "L" : "M"}${f(px)} ${f(py(sample.values[plotIndex]!))}`;
          envelope += `M${f(px)} ${f(py(sample.minimum[plotIndex]!))}V${f(py(sample.maximum[plotIndex]!))}`;
        }
        emit(`<path data-scope-trace="${plotIndex}" d="${path}${envelope}" fill="none" stroke="${color}" stroke-width="1.25"/>`);
      } else emit(`<path data-scope-trace="${plotIndex}" d="M0 ${f(py(0))}H${f(plotWidth)}" fill="none" stroke="${color}" stroke-width="1.25"/>`);
    }
    if (scope.flags & 1024 && scope.plots.length) {
      const completed = (history?.samples ?? []).slice(-bufferSize - (history?.pending ? 1 : 0), history?.pending ? -1 : undefined);
      if (completed.length) {
        const values = Array<number>(bufferSize - completed.length).fill(0);
        for (const sample of completed) {
          const channels = sample.coupled?.[bufferSize] ?? sample;
          values.push(channels.average?.[0] ?? channels.values[0]!);
        }
        const magnitudes = scopeSpectrum(values), maximum = Math.max(...magnitudes);
        const logarithmic = Boolean(scope.flags & 65536);
        const spectrumPath = Array.from(magnitudes, (magnitude, bin) => {
          const relative = maximum > 0 ? magnitude / maximum : 0;
          const level = logarithmic ? Math.max(0, 1 + Math.log10(Math.max(1e-4, relative)) / 4) : relative;
          return `${bin ? "L" : "M"}${f(bin * plotWidth / magnitudes.length)} ${f(plotHeight * (1 - level))}`;
        }).join("");
        emit(`<path data-scope-spectrum="0" d="${spectrumPath}" fill="none" stroke="${dark ? "#fb923c" : "#c2410c"}" stroke-width="1.25"/>`);
      }
    }
    if (embedded && plotWidth >= 80 && plotHeight >= 16 && primary && !(scope.flags & 4))
      emit(text(1, 8, `max ${formatQuantity(max, primary.unit)}`, palette.muted, 8, "start"));
    if (embedded && plotWidth >= 80 && plotHeight >= 16 && primary && scope.flags & 256)
      emit(text(1, plotHeight - 2, `min ${formatQuantity(min, primary.unit)}`, palette.muted, 8, "start"));
    if (embedded && plotWidth >= 160 && plotHeight >= 48 && statistics) {
      if (scope.flags & 0x4000) emit(text(1, 20, reading, palette.muted, 8, "start"));
      if (scope.flags & 0x8000) emit(text(1, 32, `Duty cycle ${statistics.duty}%`, palette.muted, 8, "start"));
    }
    const frequencyTop = scope.flags & 0xc000 ? 44 : 20;
    if (embedded && plotWidth >= 160 && plotHeight >= frequencyTop + 16 && frequencyReading)
      emit(text(1, frequencyTop, frequencyReading, palette.muted, 8, "start"));
    emit("</svg>");
    if (embedded) { emit("</g>"); continue; }
    if (scope.flags & 1024) {
      const nyquist = 1 / (2 * circuit.timeStep * scope.speed);
      emit(text(x + 16, y + 174, "0 Hz", palette.muted, 10, "start"));
      emit(text(x + panelWidth - 16, y + 174, formatQuantity(nyquist, "Hz"), palette.muted, 10, "end"));
      emit(text(x + panelWidth / 2, y + 174, scope.flags & 65536 ? "Spectrum · −80 dB to 0 dB" : "Spectrum · normalized", dark ? "#fb923c" : "#c2410c", 10));
    }
    if (statistics) {
      const top = y + 178 + (scope.flags & 1024 ? 20 : 0);
      if (scope.flags & 0x4000) emit(text(x + 16, top, reading, palette.muted, 10, "start"));
      if (scope.flags & 0x8000) emit(text(x + panelWidth - 16, top, `Duty cycle ${statistics.duty}%`, palette.muted, 10, "end"));
    }
    if (frequencyReading) emit(text(x + 16, y + 178 + (scope.flags & 1024 ? 20 : 0) + (scope.flags & 0xc000 ? 16 : 0), frequencyReading, palette.muted, 10, "start"));
    for (const [trace, { plot, unit }] of plots.entries()) {
      const color = plots.length === 1 && unit === "A" ? colors[1]! : colors[trace % colors.length]!;
      emit(text(x + 16 + trace % legendColumns * (panelWidth - 32) / legendColumns,
        y + 178 + (scope.flags & 1024 ? 20 : 0) + (scope.flags & 0xc000 ? 16 : 0) + (scope.flags & 8 ? 16 : 0) + Math.floor(trace / legendColumns) * 16,
        `${unit === "A" ? "I" : unit === "V" ? "V" : unit === "W" ? "P" : "R"}${plot.element + 1}${plot.flags & 1 ? " AC" : ""} · ${formatQuantity(ranges[trace]! / 4, `${unit}/div`)}`, color, 10, "start"));
    }
    if (plots.length) {
      emit(text(x + 16, y + panelHeight - 12, formatQuantity(end - duration, "s"), palette.muted, 10, "start"));
      emit(text(x + panelWidth - 16, y + panelHeight - 12, formatQuantity(end, "s"), palette.muted, 10, "end"));
    }
    emit("</g>");
  }
  emit("</svg>");
  const svg = parts.join("");
  const drawingStyle = options.drawingStyle ?? identityDrawingStyle;
  const styled = drawingStyle.styleSvg(svg);
  if (styled !== svg && new TextEncoder().encode(styled).length > limits.maxOutputBytes) throw new Error("circuit output byte limit exceeded");
  return styled;
}
