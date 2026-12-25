export const signalNumbers = { HUP: 1, INT: 2, QUIT: 3, KILL: 9, USR1: 10, USR2: 12, PIPE: 13, ALRM: 14, TERM: 15, CONT: 18, STOP: 19, TSTP: 20, TTIN: 21, TTOU: 22 } as const;
export type Signal = keyof typeof signalNumbers;
export type StopSignal = 'STOP' | 'TSTP' | 'TTIN' | 'TTOU';

export function isStopSignal(value: unknown): value is StopSignal {
  return value === 'STOP' || value === 'TSTP' || value === 'TTIN' || value === 'TTOU';
}

export function stopDescription(signal: StopSignal): string {
  return signal === 'STOP' ? 'Stopped (signal)' : signal === 'TTIN' ? 'Stopped (tty input)' : signal === 'TTOU' ? 'Stopped (tty output)' : 'Stopped';
}

export function signalName(value: string): Signal | "EXIT" {
  let upper = '';
  for (const character of value) upper += character >= 'a' && character <= 'z'
    ? String.fromCharCode(character.charCodeAt(0) - 32) : character;
  if (upper === 'EXIT') return 'EXIT';
  const name = upper.startsWith('SIG') ? upper.slice(3) : upper;
  if (Object.hasOwn(signalNumbers, name)) return name as Signal;
  const numeric = value.length > 0 && [...value].every(character => character >= '0' && character <= '9');
  if (numeric && Number(value) === 0) return 'EXIT';
  for (const signal of Object.keys(signalNumbers) as Signal[]) if (numeric && signalNumbers[signal] === Number(value)) return signal;
  throw new SyntaxError(`Unsupported signal: ${value}`);
}

import { indexValue, joinValues, sliceValue, type Value } from './value.js';


export function trapOptions(args: Value[]): { action: Value | null; start: number } | { error: Value } {
  let start = 1, print = false;
  for (; start < args.length; start++) {
    const argument = args[start]!;
    if (argument === '--') { start++; break; }
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    for (const option of sliceValue(argument, 1)) {
      if (option === 'l') throw new SyntaxError('Unsupported trap signal listing');
      if (option !== 'p') return { error: joinValues(['trap: ', argument, ': invalid option\n']) };
      print = true;
    }
  }
  if (print || start === args.length) return { action: null, start };
  const first = args[start]!;
  if (typeof first === 'string') {
    try {
      signalName(first);
      if (args.length - start === 1 || [...first].every(character => character >= '0' && character <= '9')) return { action: '-', start };
    } catch (reason) { if (!(reason instanceof SyntaxError)) throw reason; }
  }
  if (args.length - start === 1) return { error: 'trap: expected an action and signal operands\n' };
  return { action: first, start: start + 1 };
}
