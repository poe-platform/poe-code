import { indexValue, joinValues, valueBytes, valueFromBytes, type Value } from './value.js';

export const specialBuiltinNames = new Set(['.', ':', 'break', 'continue', 'eval', 'exec', 'exit', 'export',
  'readonly', 'return', 'set', 'shift', 'source', 'trap', 'unset']);

export interface EnableOptions {
  index: number;
  disable: boolean;
  all: boolean;
  print: boolean;
  special: boolean;
}

export function parseEnable(args: readonly Value[], work: (amount: number) => void): EnableOptions | { error: Value; help?: true } {
  let index = 1, disable = false, all = false, print = false, special = false;
  for (; index < args.length; index++) {
    const argument = args[index]!; work(argument.length + 1);
    if (argument === '--') { index++; break; }
    if (argument === '--help') return { help: true, error: 'enable: enable [-anps] [name ...]\nEnable or disable shell builtins. -a lists all, -n disables or lists disabled builtins, -p lists without changing state, and -s lists special builtins.\n' };
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    const bytes = valueBytes(argument);
    for (let offset = 1; offset < bytes.length; offset++) {
      const option = valueFromBytes(bytes.subarray(offset, offset + 1));
      if (option === 'n') disable = true;
      else if (option === 'a') all = true;
      else if (option === 'p') print = true;
      else if (option === 's') special = true;
      else return { error: joinValues(['enable: -', option, ': invalid option\nenable: usage: enable [-anps] [name ...]\n']) };
    }
  }
  return { index, disable, all, print, special };
}
