import { signalName, signalNumbers, type Signal } from './signals.js';
import { indexValue, joinValues, sliceValue, type Value } from './value.js';

export function killOptions(args: Value[]): { start: number; list: boolean; signal: Signal | 'EXIT' } | { error: Value; status: number; help?: true } {
  const usage = 'kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]\n';
  let start = 1, list = false, selected = false, signal: Signal | 'EXIT' = 'TERM';
  for (; start < args.length; start++) {
    const argument = args[start]!;
    if (argument === '--') { start++; break; }
    if (argument === '--help') return { error: 'kill: ' + usage + 'Send signals to virtual jobs and tasks in this execution.\n', status: 2, help: true };
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    if (argument === '-l' || argument === '-L') { list = true; continue; }
    let operand: Value;
    if (indexValue(argument, '-s') === 0 || indexValue(argument, '-n') === 0) {
      operand = sliceValue(argument, 2);
      if (!operand.length) {
        if (++start === args.length) return { error: joinValues(['kill: ', argument, ': option requires an argument\n']), status: 1 };
        operand = args[start]!;
      }
    } else {
      if (selected || list) break;
      operand = sliceValue(argument, 1);
    }
    try {
      if (typeof operand !== 'string') throw new SyntaxError();
      const number = killNumber(operand);
      signal = signalName(number === null ? operand : String(number)); selected = true;
    } catch (reason) {
      if (!(reason instanceof SyntaxError)) throw reason;
      return { error: joinValues(['kill: ', operand, ': invalid signal specification\n']), status: 1 };
    }
  }
  return start === args.length && !list ? { error: 'kill: usage: ' + usage, status: 2 } : { start, list, signal };
}

export function killNumber(value: Value): number | null {
  if (typeof value !== 'string') return null;
  let index = 0;
  while (index < value.length && ' \t\n\r\v\f'.includes(value[index]!)) index++;
  const negative = value[index] === '-';
  if (negative || value[index] === '+') index++;
  const start = index;
  while (index < value.length && value[index]! >= '0' && value[index]! <= '9') index++;
  const end = index;
  while (index < value.length && ' \t\n\r\v\f'.includes(value[index]!)) index++;
  if (end === start || index !== value.length) return null;
  const number = Number(value.slice(start, end)) * (negative ? -1 : 1);
  return Number.isSafeInteger(number) ? number : null;
}

export function killListing(operand: Value): string | null {
  const number = killNumber(operand);
  try {
    if (number !== null) {
      const code = number > 128 ? number - 128 : number;
      if (code < 0 || code > 64) return null;
      if (code === 32 || code === 33) return '';
      return signalName(String(code)) + '\n';
    }
    if (typeof operand !== 'string') return null;
    const signal = signalName(operand);
    return String(signal === 'EXIT' ? 0 : signalNumbers[signal]) + '\n';
  } catch (reason) { if (!(reason instanceof SyntaxError)) throw reason; return null; }
}
