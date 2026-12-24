import {PandocError} from "./errors.js";
import type {LuaInteger,StoredLuaValue} from "./lua-storage.js";

export type LuaNumber=number | LuaInteger;
export const binaryOpcodes: Readonly<Record<string,number>>={"+":13,"-":14,"*":15,"%":16,"^":17,"/":18,"//":19,"&":20,"|":21,"~":22,"<<":23,">>":24};

export const integer = (value: number | bigint): LuaInteger => ({kind: "integer", value: BigInt.asIntN(64, BigInt(value))});
export const isInteger = (value: StoredLuaValue): value is LuaInteger => typeof value === "object" && value.kind === "integer";
function fail(message: string): never {throw new PandocError("E_AST", "convert", message);}
export function numeric(value: StoredLuaValue): number {
  if (typeof value === "number") return value;
  if (isInteger(value)) return Number(value.value);
  return fail("Expected Lua number");
}
export function integral(value: StoredLuaValue): bigint {
  if (isInteger(value)) return value.value;
  const number = numeric(value);
  if (!Number.isInteger(number) || number < -(2 ** 63) || number >= 2 ** 63) fail("Number has no integer representation");
  return BigInt(number);
}
function shift(value: bigint, amount: bigint): bigint {
  if (amount >= 64n || amount <= -64n) return 0n;
  return amount < 0n ? BigInt.asUintN(64, value) >> -amount : value << amount;
}
export function arithmetic(op: number, left: StoredLuaValue, right: StoredLuaValue): LuaNumber {
  switch (op) {
    case 25: return isInteger(left) ? integer(-left.value) : -numeric(left);
    case 26: return integer(~integral(left));
    case 20: return integer(integral(left) & integral(right));
    case 21: return integer(integral(left) | integral(right));
    case 22: return integer(integral(left) ^ integral(right));
    case 23: return integer(shift(integral(left), integral(right)));
    case 24: return integer(shift(integral(left), -integral(right)));
  }
  if (isInteger(left) && isInteger(right)) {
    const a = left.value, b = right.value;
    switch (op) {
      case 13: return integer(a + b);
      case 14: return integer(a - b);
      case 15: return integer(a * b);
      case 16: case 19: {
        if (b === 0n) fail(op === 16 ? "Attempt to perform n%0" : "Attempt to divide by zero");
        let remainder = a % b;
        if (remainder !== 0n && (remainder < 0n) !== (b < 0n)) remainder += b;
        return integer(op === 16 ? remainder : (a - remainder) / b);
      }
    }
  }
  const a = numeric(left), b = numeric(right);
  switch (op) {
    case 13: return a + b;
    case 14: return a - b;
    case 15: return a * b;
    case 16: {const r = a % b; return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;}
    case 17: return a ** b;
    case 18: return a / b;
    case 19: return Math.floor(a / b);
    default: return fail("Invalid arithmetic instruction");
  }
}
