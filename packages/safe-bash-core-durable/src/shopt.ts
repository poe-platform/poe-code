import { indexValue, joinValues, valueBytes, valueFromBytes, type Value } from './value.js';

export const setOptionNames = ['allexport', 'braceexpand', 'errexit', 'errtrace', 'functrace', 'monitor', 'noclobber', 'noglob', 'notify', 'nounset', 'physical', 'pipefail'] as const;
export const shoptNames = ['assoc_expand_once', 'dotglob', 'execfail', 'expand_aliases', 'extdebug', 'extglob', 'failglob', 'globskipdots', 'globstar', 'inherit_errexit', 'lastpipe', 'localvar_inherit', 'localvar_unset', 'nocaseglob', 'nocasematch', 'noexpand_translation', 'nullglob', 'patsub_replacement', 'promptvars', 'varredir_close'] as const;
// Bash includes this shopt setting in the save made by local -.
export const localOptionNames = [...setOptionNames, 'inherit_errexit'] as const;
export type ShellOption = typeof setOptionNames[number] | typeof shoptNames[number];
export interface ShoptOptions {
  names: Value[];
  named: boolean;
  change: boolean | null;
  quiet: boolean;
  reusable: boolean;
  setOptions: boolean;
}

export function parseShopt(args: readonly Value[], work: (amount: number) => void): ShoptOptions | { error: Value; status: number } {
  let set = false, unset = false, quiet = false, reusable = false, setOptions = false, index = 1;
  for (; index < args.length; index++) {
    const argument = args[index]!;
    work(argument.length + 1);
    if (argument === '--') { index++; break; }
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    const bytes = valueBytes(argument);
    for (let offset = 1; offset < bytes.length; offset++) {
      const letter = valueFromBytes(bytes.subarray(offset, offset + 1));
      if (letter === 's') set = true;
      else if (letter === 'u') unset = true;
      else if (letter === 'q') quiet = true;
      else if (letter === 'p') reusable = true;
      else if (letter === 'o') setOptions = true;
      else return { error: joinValues(['shopt: -', letter, ': invalid option\nusage: shopt [-pqsu] [-o] [optname ...]\n']), status: 2 };
    }
  }
  if (set && unset) return { error: 'shopt: cannot set and unset shell options simultaneously\n', status: 1 };
  const named = index < args.length;
  const names = named ? args.slice(index) : quiet ? [] : [...(setOptions ? setOptionNames : shoptNames)];
  work(names.reduce((size, name) => size + name.length + 1, 0));
  return { names, named, change: set ? true : unset ? false : null, quiet, reusable, setOptions };
}
