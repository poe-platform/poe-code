import { indexValue, joinValues, valueBytes, valueFromBytes, type Value } from './value.js';
import { signalNumbers } from './signals.js';
import type { Snapshot } from './machine.js';

export function stoppedWaitResult(job: Snapshot['jobs'][number], operand: Value): { status: number; publish: boolean } {
  const first = job.processes?.[0];
  const status = 128 + (first?.signal ? 0 : first?.status ?? signalNumbers[first?.stopped ?? job.stopped!.signal]);
  if (status > 256 && waitPid(operand, false) !== null) return { status: 127, publish: false };
  return { status: status <= 256 ? status : status <= 258 ? 2 : 1, publish: true };
}

export function parseWait(args: readonly Value[], work: (amount: number) => void): { next: boolean; force: boolean; variable: Value | null; operands: Value[] } | { error: Value; status: number } {
  let next = false, force = false, variable: Value | null = null, index = 0;
  for (; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === '--') { index++; break; }
    work(argument.length + 1);
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    const bytes = valueBytes(argument);
    for (let offset = 1; offset < bytes.length; offset++) {
      const flag = valueFromBytes(bytes.subarray(offset, offset + 1));
      if (flag === 'n') next = true;
      else if (flag === 'f') force = true;
      else if (flag === 'p') {
        variable = offset + 1 < bytes.length ? valueFromBytes(bytes.subarray(offset + 1)) : args[++index] ?? null;
        if (variable === null) return { error: 'wait: -p: option requires an argument\nusage: wait [-fn] [-p var] [id ...]\n', status: 2 };
        break;
      } else return { error: joinValues(['wait: -', flag, ': invalid option\nusage: wait [-fn] [-p var] [id ...]\n']), status: 2 };
    }
  }
  return { next, force, variable, operands: args.slice(index) };
}

/** Ordinary waits require a leading digit; next waits accept signed, padded IDs. */
export function waitPid(value: Value, next: boolean): number | null {
  if (typeof value !== 'string' || !value.length) return null;
  let start = 0, end = value.length;
  while (end > 0 && ' \t\n\r\v\f'.includes(value[end - 1]!)) end--;
  if (next) while (start < end && ' \t\n\r\v\f'.includes(value[start]!)) start++;
  let sign = 1;
  if (next && (value[start] === '+' || value[start] === '-')) { if (value[start] === '-') sign = -1; start++; }
  if (start === end) return null;
  let pid = 0;
  for (; start < end; start++) {
    const unit = value.charCodeAt(start) - 48;
    if (unit < 0 || unit > 9) return null;
    pid = pid * 10 + unit;
    if (pid > (sign === 1 ? 2147483647 : 2147483648)) return null;
  }
  return sign * pid;
}
