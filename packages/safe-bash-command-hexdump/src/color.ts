import { LITTLE_ENDIAN } from "./format.js";
import { Budget, HexdumpError } from "./internal.js";

export interface ColorUnit {
  sequence: string;
  invert: boolean;
  value?: bigint | string;
  start?: number;
  end?: number;
}

const colors: Readonly<Record<string, string>> = {
  black: "\x1b[30m", red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m",
  blue: "\x1b[34m", magenta: "\x1b[35m", cyan: "\x1b[36m", white: "\x1b[37m",
};

export function parseColors(text: string, bytes: number, budget: Budget): ColorUnit[] {
  budget.charge(text.length);
  const fail = (): never => { throw new HexdumpError(`bad color unit: ${text}`); };
  const integer = (value: string, base: number): bigint => {
    if (!value) fail();
    let result = 0n;
    for (const character of value.toLowerCase()) {
      const digit = "0123456789abcdef".indexOf(character);
      if (digit < 0 || digit >= base) fail();
      result = result * BigInt(base) + BigInt(digit);
      if (result > 0xffffffffffffffffn) fail();
    }
    return result;
  };
  const offset = (value: string): number => {
    const result = Number(integer(value, 10));
    if (!Number.isSafeInteger(result)) fail();
    return result;
  };
  const units: ColorUnit[] = [];
  for (let unit of text.split(",")) {
    const invert = unit.startsWith("!");
    if (invert) unit = unit.slice(1);
    const colon = unit.indexOf(":"), at = unit.lastIndexOf("@");
    const nameEnd = colon >= 0 ? colon : at >= 0 ? at : unit.length;
    const name = unit.slice(0, nameEnd);
    // util-linux ignores the color list when it contains an unknown name.
    if (!Object.hasOwn(colors, name)) return [];
    const rule: ColorUnit = { sequence: colors[name]!, invert };
    if (colon >= 0) {
      const value = unit.slice(colon + 1, at > colon ? at : unit.length);
      rule.value = value.startsWith("0x") || value.startsWith("0X") ? integer(value.slice(2), 16)
        : value.startsWith("0") ? integer(value, 8) : value;
    }
    if (at >= 0) {
      const range = unit.slice(at + 1), dash = range.indexOf("-");
      rule.start = offset(dash < 0 ? range : range.slice(0, dash));
      if (dash >= 0) {
        rule.end = offset(range.slice(dash + 1));
        if (rule.end < rule.start || bytes === 0) fail();
      }
    }
    const range = rule.end === undefined ? bytes : (rule.end - rule.start!) % bytes + 1;
    if (typeof rule.value === "string" && rule.value.length !== range) fail();
    budget.retain(72);
    units.push(rule);
  }
  return units;
}

export function colorSequence(units: readonly ColorUnit[], block: Uint8Array, position: number, used: number, address: number, bytes: number, budget: Budget): string {
  const current = address + position;
  for (const unit of units) {
    budget.charge();
    let start = unit.start ?? current, count = bytes;
    if (unit.end !== undefined) {
      // Represent ranges arithmetically; a huge offset range must not allocate
      // or iterate once per input byte before any data is read.
      if (start < current) start += Math.ceil((current - start) / bytes) * bytes;
      if (start > unit.end) continue;
      count = Math.min(bytes, unit.end - start + 1);
    }
    if (start < current || start + count > current + bytes) continue;
    if (unit.value === undefined) return unit.sequence;
    let match: boolean;
    if (bytes === 0) match = typeof unit.value === "bigint" && unit.value === BigInt(current);
    else {
      budget.charge(count);
      const offset = position + start - current;
      if (typeof unit.value === "string") {
        match = true;
        for (let index = 0; index < count; index++) {
          const byte = offset + index < used ? block[offset + index]! : 0;
          if (byte !== unit.value.charCodeAt(index)) { match = false; break; }
        }
      } else {
        // Numeric color values follow the same native byte order as the dump.
        let value = 0n;
        if (count > 8) { match = false; }
        else {
          for (let remaining = count; remaining > 0; remaining--) {
            const index = LITTLE_ENDIAN ? remaining - 1 : count - remaining;
            value = value * 256n + BigInt(offset + index < used ? block[offset + index]! : 0);
          }
          match = value === unit.value;
        }
      }
    }
    if (match !== unit.invert) return unit.sequence;
  }
  return "";
}
