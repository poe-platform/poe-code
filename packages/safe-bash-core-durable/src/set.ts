import { setOptionNames } from './shopt.js';
import { indexValue, joinValues, sliceValue, type Value } from './value.js';

export type SetAction = { kind: 'option'; name: Value; enabled: boolean } | { kind: 'positional'; values: Value[] } | { kind: 'status' } | { kind: 'listing'; name: typeof setOptionNames[number]; reusable: boolean };

export function parseSet(args: readonly Value[], work: (amount: number) => void): SetAction[] | { error: Value } {
  const actions: SetAction[] = [];
  for (let index = 1; index < args.length; index++) {
    const argument = args[index]!;
    work(argument.length + 1);
    if (argument === '--' || argument === '-') {
      if (argument === '--' || index + 1 < args.length) actions.push({ kind: 'positional', values: args.slice(index + 1) });
      else actions.push({ kind: 'status' });
      break;
    }
    if (argument === '+') { actions.push({ kind: 'status' }); continue; }
    const prefix = sliceValue(argument, 0, 1);
    if (prefix !== '-' && prefix !== '+') { actions.push({ kind: 'positional', values: args.slice(index) }); break; }
    for (let offset = 1; offset < argument.length; offset++) {
      const letter = sliceValue(argument, offset, offset + 1);
      if (typeof letter !== 'string' || !'abefhkmnptuvxBCEHPTo'.includes(letter)) return { error: joinValues(['set: ', prefix, letter, ': invalid option\n']) };
      if (letter === 'o') {
        const name = args[index + 1];
        if (name === undefined || !name.length || indexValue(name, '-') === 0 || indexValue(name, '+') === 0) {
          actions.push(...setOptionNames.map(name => ({ kind: 'listing' as const, name, reusable: prefix === '+' })));
        } else {
          if (['emacs', 'hashall', 'histexpand', 'history', 'ignoreeof', 'interactive-comments', 'keyword', 'noexec', 'nolog', 'onecmd', 'posix', 'privileged', 'verbose', 'vi', 'xtrace'].some(option => option === name)) throw new SyntaxError('Unsupported set option');
          index++; actions.push({ kind: 'option', name, enabled: prefix === '-' });
        }
      } else {
        const name = letter === 'b' ? 'notify' : letter === 'm' ? 'monitor' : letter === 'a' ? 'allexport' : letter === 'T' ? 'functrace' : letter === 'E' ? 'errtrace' : letter === 'e' ? 'errexit' : letter === 'u' ? 'nounset' : letter === 'f' ? 'noglob' : letter === 'C' ? 'noclobber' : letter === 'B' ? 'braceexpand' : letter === 'P' ? 'physical' : null;
        if (name === null) throw new SyntaxError(`Unsupported set option: ${prefix}${letter}`);
        actions.push({ kind: 'option', name, enabled: prefix === '-' });
      }
    }
  }
  work(actions.reduce((size, action) => size + (action.kind === 'status' ? 1 : action.kind !== 'positional' ? action.name.length + 1 : action.values.reduce((size, value) => size + value.length + 1, 0)), 0));
  return actions;
}

export function optionFlags(options: Record<typeof setOptionNames[number], boolean>): string {
  return (options.allexport ? 'a' : '') + (options.notify ? 'b' : '') + (options.errexit ? 'e' : '') +
    (options.noglob ? 'f' : '') + (options.monitor ? 'm' : '') + (options.nounset ? 'u' : '') +
    (options.braceexpand ? 'B' : '') + (options.noclobber ? 'C' : '') + (options.errtrace ? 'E' : '') + (options.physical ? 'P' : '') + (options.functrace ? 'T' : '');
}
