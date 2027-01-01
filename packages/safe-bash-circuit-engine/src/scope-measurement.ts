import type { CircuitElement, ElementState } from "./types.js";

/** Saved scope quantities use Falstad's display polarity, not branch polarity. */
export function scopeMeasurement(element: CircuitElement, state: ElementState, code: number): { value: number; unit: string } {
  const v = state.voltages, i = state.currents;
  if (code === 7 && element.kind === "wattmeter") return { value: state.voltage * state.current, unit: "W" };
  if (code === 7) return { value: v.reduce((power, voltage, pin) => power + voltage * (i[pin] ?? 0), 0) * (element.kind === "logic-input" ? -1 : 1), unit: "W" };
  if (element.kind === "transistor") {
    if (code >= 1 && code <= 3) return { value: i[code - 1] ?? 0, unit: "A" };
    return { value: code === 4 ? v[0]! - v[2]! : code === 5 ? v[0]! - v[1]! : code === 6 ? v[1]! - v[2]! : 0, unit: "V" };
  }
  if (code === 3) return { value: state.current * (["rail", "sweep", "logic-input"].includes(element.kind) ? -1 : 1), unit: "A" };
  if (code === 2 && (element.kind === "memristor" || element.kind === "lamp")) return { value: state.resistance!, unit: "Ω" };
  let value = (v[0] ?? 0) - (v[1] ?? 0);
  if (element.kind === "wire") value = v[0] ?? 0;
  if (element.kind === "voltage" || element.kind === "battery" || element.kind === "wattmeter") value = -value;
  if (element.kind === "triode") value = v[0]! - v[2]!;
  if (element.kind === "subcircuit" && element.type === "IGBT") value = v[1]! - v[2]!;
  if (element.kind === "opamp" || element.kind === "comparator" || element.kind === "mosfet" || element.kind === "jfet") value = v[2]! - v[1]!;
  return { value, unit: "V" };
}
