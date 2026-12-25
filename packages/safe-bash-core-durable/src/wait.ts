import { joinValues, type Value } from './value.js';

export function parseWait(args: readonly Value[]): { next: boolean; variable: Value | null; operands: Value[] } | { error: Value; status: number } {
  let next = false, variable: Value | null = null, index = 0;
  for (; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === '--') { index++; break; }
    if (typeof argument !== 'string' || !argument.startsWith('-') || argument === '-') break;
    for (let offset = 1; offset < argument.length; offset++) {
      const flag = argument[offset]!;
      if (flag === 'n') next = true;
      else if (flag === 'f') continue; // Cooperative jobs have no stopped state.
      else if (flag === 'p') {
        variable = offset + 1 < argument.length ? argument.slice(offset + 1) : args[++index] ?? null;
        if (variable === null) return { error: 'wait: -p: option requires an argument\nusage: wait [-fn] [-p var] [id ...]\n', status: 2 };
        break;
      } else return { error: joinValues(['wait: -', flag, ': invalid option\nusage: wait [-fn] [-p var] [id ...]\n']), status: 2 };
    }
  }
  return { next, variable, operands: args.slice(index) };
}
