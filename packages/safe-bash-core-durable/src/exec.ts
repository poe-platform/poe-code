import { indexValue, joinValues, sliceValue, type Value } from './value.js';

export interface ExecOptions { index: number; argv0: Value | null; clear: boolean }

export function parseExec(args: readonly Value[], work: (amount: number) => void): ExecOptions | { error: Value; help?: true } {
  let index = 1, argv0: Value | null = null, clear = false, login = false;
  for (; index < args.length; index++) {
    const argument = args[index]!;
    work(argument.length + 1);
    if (argument === '--') { index++; break; }
    if (argument === '--help') return { error: 'exec [-cl] [-a name] [command [argument ...]] [redirection ...]\nReplace this shell with a registered command, or retain redirections when no command is given.\n', help: true };
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    for (let offset = 1; offset < argument.length; offset++) {
      const letter = argument[offset];
      if (letter === 'c') clear = true;
      else if (letter === 'l') login = true;
      else if (letter === 'a') {
        if (offset + 1 < argument.length) argv0 = sliceValue(argument, offset + 1);
        else if (++index < args.length) argv0 = args[index]!;
        else return { error: 'exec: -a: option requires an argument\n' };
        break;
      } else return { error: joinValues(['exec: ', argument, ': invalid option\n']) };
    }
  }
  if (index < args.length) argv0 = login ? joinValues(['-', argv0 ?? args[index]!]) : argv0 ?? args[index]!;
  return { index, argv0, clear };
}
