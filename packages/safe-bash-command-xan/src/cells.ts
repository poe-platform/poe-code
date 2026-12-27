import type { ByteSource } from 'safe-bash-contracts/io';
import { Budget, XanError } from './budget.js';
import type { Writer } from './writer.js';

export async function* emitted(bytes: Uint8Array, budget: Budget): ByteSource {
  try { yield bytes; } finally { budget.release(bytes.length); }
}
export async function* textRow(values: readonly (string | Uint8Array)[], writer: Writer, budget: Budget): ByteSource {
  const owned: Uint8Array[] = [];
  budget.hold(values.length * 32);
  try {
    const cells: Uint8Array[] = [];
    for (const value of values) {
      if (typeof value === 'string') { const bytes = await budget.encode(value); owned.push(bytes); cells.push(bytes); }
      else cells.push(value);
    }
    yield* emitted(await writer.values(cells), budget);
  } finally { for (const bytes of owned) budget.release(bytes.length); budget.release(values.length * 32); }
}
export async function compareBytes(left: Uint8Array, right: Uint8Array, budget: Budget): Promise<number> {
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    budget.work();
    if (left[i] !== right[i]) return left[i]! < right[i]! ? -1 : 1;
    if ((i & 1023) === 0) { const c = budget.checkpoint(); if (c) await c; }
  }
  return Math.sign(left.length - right.length);
}
export function cellText(bytes: Uint8Array, budget: Budget): string {
  budget.work(bytes.length);
  // The scanner handles the file BOM; a cell's leading U+FEFF is data.
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new XanError('cell is not valid UTF-8'); }
}

/** Decimal CSV numbers, without JavaScript's radix prefixes or whitespace coercion. */
export function decimalNumber(text: string, budget: Budget): number | undefined {
  const value = decimalValue(text, budget);
  return value === undefined ? undefined : Number(value);
}

export function decimalValue(text: string, budget: Budget): number | bigint | undefined {
  let offset = text[0] === '+' || text[0] === '-' ? 1 : 0;
  let significant = offset;
  let digits = 0;
  while (offset < text.length && text[offset]! >= '0' && text[offset]! <= '9') {
    if (offset === significant && text[offset] === '0') significant++;
    offset++; digits++; budget.work();
  }
  // Only construct a bounded integer, even for cells containing many leading zeros.
  if (digits && offset === text.length && offset - significant <= 19) {
    const integer = BigInt(text.slice(significant) || '0') * (text[0] === '-' ? -1n : 1n);
    if (integer >= -9223372036854775808n && integer <= 9223372036854775807n) return integer;
  }
  if (text[offset] === '.') {
    offset++;
    while (offset < text.length && text[offset]! >= '0' && text[offset]! <= '9') { offset++; digits++; budget.work(); }
  }
  if (!digits) return undefined;
  if (text[offset] === 'e' || text[offset] === 'E') {
    offset++;
    if (text[offset] === '+' || text[offset] === '-') offset++;
    const start = offset;
    while (offset < text.length && text[offset]! >= '0' && text[offset]! <= '9') { offset++; budget.work(); }
    if (offset === start) return undefined;
  }
  if (offset !== text.length) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

export function numericResult(value: number | bigint): number | bigint {
  if (typeof value === 'bigint') {
    if (value < -9223372036854775808n || value > 9223372036854775807n) throw new XanError('integer arithmetic overflow');
  } else if (!Number.isFinite(value)) throw new XanError('non-finite arithmetic result');
  return value;
}

export function arithmetic(left: number | bigint, right: number | bigint, operator: string): number | bigint {
  if (typeof left === 'bigint' && typeof right === 'bigint' && operator !== '/') {
    if (operator === '%' && right === 0n) throw new XanError('non-finite arithmetic result');
    return numericResult(operator === '+' ? left + right : operator === '-' ? left - right : operator === '*' ? left * right : left % right);
  }
  const a = Number(left), b = Number(right);
  return numericResult(operator === '+' ? a + b : operator === '-' ? a - b : operator === '*' ? a * b : operator === '/' ? a / b : a % b);
}
