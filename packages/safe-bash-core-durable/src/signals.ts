export const signalNumbers = {
  "32": 32, "33": 33,
  "HUP": 1, "INT": 2, "QUIT": 3, "ILL": 4, "TRAP": 5,
  "ABRT": 6, "BUS": 7, "FPE": 8, "KILL": 9, "USR1": 10,
  "SEGV": 11, "USR2": 12, "PIPE": 13, "ALRM": 14, "TERM": 15,
  "STKFLT": 16, "CHLD": 17, "CONT": 18, "STOP": 19, "TSTP": 20,
  "TTIN": 21, "TTOU": 22, "URG": 23, "XCPU": 24, "XFSZ": 25,
  "VTALRM": 26, "PROF": 27, "WINCH": 28, "IO": 29, "PWR": 30,
  "SYS": 31, "RTMIN": 34, "RTMIN+1": 35, "RTMIN+2": 36, "RTMIN+3": 37,
  "RTMIN+4": 38, "RTMIN+5": 39, "RTMIN+6": 40, "RTMIN+7": 41, "RTMIN+8": 42,
  "RTMIN+9": 43, "RTMIN+10": 44, "RTMIN+11": 45, "RTMIN+12": 46, "RTMIN+13": 47,
  "RTMIN+14": 48, "RTMIN+15": 49, "RTMAX-14": 50, "RTMAX-13": 51, "RTMAX-12": 52,
  "RTMAX-11": 53, "RTMAX-10": 54, "RTMAX-9": 55, "RTMAX-8": 56, "RTMAX-7": 57,
  "RTMAX-6": 58, "RTMAX-5": 59, "RTMAX-4": 60, "RTMAX-3": 61, "RTMAX-2": 62,
  "RTMAX-1": 63, "RTMAX": 64,
} as const;
export type Signal = keyof typeof signalNumbers;
export const signalNames = Object.keys(signalNumbers).filter(name => name !== '32' && name !== '33') as Signal[];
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
  if (Object.hasOwn(signalNumbers, name) && name !== '32' && name !== '33') return name as Signal;
  const numeric = value.length > 0 && [...value].every(character => character >= '0' && character <= '9');
  let number = numeric ? Number(value) : null;
  if (number === 0) return 'EXIT';
  if (number === 32 || number === 33) return String(number) as '32' | '33';
  if (name.startsWith('RTMIN+')) {
    const offset = name.slice(6);
    if (offset.length && [...offset].every(character => character >= '0' && character <= '9') && Number(offset) <= signalNumbers.RTMAX - signalNumbers.RTMIN)
      number = signalNumbers.RTMIN + Number(offset);
  }
  for (const signal of signalNames) if (signalNumbers[signal] === number) return signal;
  throw new SyntaxError(`Unsupported signal: ${value}`);
}

import { indexValue, joinValues, sliceValue, type Value } from './value.js';


export function trapOptions(args: Value[]): { action: Value | null; start: number } | { list: true } | { error: Value } {
  let start = 1, print = false, list = false;
  for (; start < args.length; start++) {
    const argument = args[start]!;
    if (argument === '--') { start++; break; }
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    for (const option of sliceValue(argument, 1)) {
      if (option === 'l') list = true;
      else if (option === 'p') print = true;
      else return { error: joinValues(['trap: ', argument, ': invalid option\n']) };
    }
  }
  if (list) return { list: true };
  if (print || start === args.length) return { action: null, start };
  const first = args[start]!;
  if (typeof first === 'string') {
    try {
      if (first.toUpperCase() !== 'DEBUG' && first.toUpperCase() !== 'ERR' && first.toUpperCase() !== 'RETURN') signalName(first);
      if (args.length - start === 1 || [...first].every(character => character >= '0' && character <= '9')) return { action: '-', start };
    } catch (reason) { if (!(reason instanceof SyntaxError)) throw reason; }
  }
  if (args.length - start === 1) return { error: 'trap: expected an action and signal operands\n' };
  return { action: first, start: start + 1 };
}
