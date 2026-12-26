import { indexValue, joinValues, valueBytes, valueFromBytes, type Value } from './value.js';

export interface Alias { name: Value; value: Value }
export interface AliasOptions { index: number; print: boolean; all: boolean }

export function aliasName(name: Value): boolean {
  return name.length > 0 && !valueBytes(name).some(byte => " /$`=;|&()<>'\"\\\t\n".includes(String.fromCharCode(byte)) || byte === 0);
}

export function parseAlias(args: readonly Value[], work: (amount: number) => void): AliasOptions | { error: Value; help?: true } {
  const removing = args[0] === 'unalias';
  const usage = removing ? 'unalias [-a] name [name ...]' : 'alias [-p] [name[=value] ... ]';
  let index = 1, print = false, all = false;
  for (; index < args.length; index++) {
    const argument = args[index]!; work(argument.length + 1);
    if (argument === '--') { index++; break; }
    if (argument === '--help') return { help: true, error: args[0] + ': ' + usage + '\n' + (removing
      ? 'Remove aliases. -a removes all definitions.\n'
      : 'Define or display aliases. -p lists all definitions. A trailing space or tab enables alias expansion for the next word.\n') };
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    const bytes = valueBytes(argument);
    for (let offset = 1; offset < bytes.length; offset++) {
      const option = valueFromBytes(bytes.subarray(offset, offset + 1));
      if (option === 'p' && !removing) print = true;
      else if (option === 'a' && removing) all = true;
      else return { error: joinValues([args[0]!, ': -', option, ': invalid option\n', args[0]!, ': usage: ', usage, '\n']) };
    }
  }
  if (removing && !all && index === args.length) return { error: 'unalias: usage: ' + usage + '\n' };
  return { index, print, all };
}
