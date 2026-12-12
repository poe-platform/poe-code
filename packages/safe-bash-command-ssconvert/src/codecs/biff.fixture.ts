import type { CapabilityContext } from "../contracts.js";

export const biffContext: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 8, operations: 1000 } };
export function record(opcode: number, bytes: readonly number[] | Uint8Array = []): Uint8Array {
  const result = new Uint8Array(4 + bytes.length), view = new DataView(result.buffer);
  view.setUint16(0, opcode, true); view.setUint16(2, bytes.length, true); result.set(bytes, 4); return result;
}
export function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0; for (const part of parts) { result.set(part, offset); offset += part.length; } return result;
}
export function numberCell(opcode = 0x203, value = 42): Uint8Array {
  const bytes = new Uint8Array(opcode === 3 ? 15 : 14), view = new DataView(bytes.buffer);
  view.setUint16(0, 1, true); view.setUint16(2, 2, true); view.setFloat64(opcode === 3 ? 7 : 6, value, true);
  return record(opcode, bytes);
}
