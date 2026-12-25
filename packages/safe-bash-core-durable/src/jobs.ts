import { indexValue, joinValues, valueBytes, valueFromBytes, type Value } from './value.js';

export interface JobsOptions {
  index: number;
  format: 'short' | 'long' | 'pid' | 'changed';
  state: 'running' | 'stopped' | null;
  execute: boolean;
}

export function parseJobs(args: readonly Value[], work: (amount: number) => void): JobsOptions | { error: Value; status: number } {
  let index = 1, format: JobsOptions['format'] = 'short', state: JobsOptions['state'] = null, execute = false;
  for (; index < args.length; index++) {
    const argument = args[index]!;
    work(argument.length + 1);
    if (argument === '--') { index++; break; }
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    const bytes = valueBytes(argument);
    for (let offset = 1; offset < bytes.length; offset++) {
      const flag = valueFromBytes(bytes.subarray(offset, offset + 1));
      if (flag === 'l') format = 'long';
      else if (flag === 'p') format = 'pid';
      else if (flag === 'n') format = 'changed';
      else if (flag === 'r') state = 'running';
      else if (flag === 's') state = 'stopped';
      else if (flag === 'x') {
        if (format !== 'short') return { error: "jobs: no other options allowed with `-x'\n", status: 1 };
        execute = true;
      } else return { error: joinValues(['jobs: -', flag, ': invalid option\nusage: jobs [-lnprs] [jobspec ...] or jobs -x command [args]\n']), status: 2 };
    }
  }
  return { index, format, state, execute };
}
