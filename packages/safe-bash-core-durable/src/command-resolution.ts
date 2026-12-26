import { indexValue, joinValues, type Value } from './value.js';

// These implementations are borrowed from the host's command registry.
export const hostedBuiltinNames = new Set(['[', 'echo', 'false', 'printf', 'pwd', 'test', 'true']);
export const builtinNames = new Set([':', '.', 'caller', 'bg', 'fg', 'jobs', 'wait', 'kill', 'trap', 'eval', 'source', 'let', 'umask',
  'alias', 'unalias', 'enable', 'getopts', 'mapfile', 'readarray', 'read', 'declare', 'typeset', 'local', 'readonly', 'export', 'unset', 'cd', 'pushd', 'popd', 'dirs',
  'shopt', 'set', 'break', 'continue', 'exit', 'return', 'shift', 'exec', 'command', 'builtin', 'type']);
export const keywordNames = new Set(['if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done',
  'case', 'esac', 'in', 'select', 'time', 'function', 'coproc', '[[', ']]', '{', '}', '!']);

export interface LookupOptions {
  index: number;
  mode: 'verbose' | 'name' | 'kind' | 'path';
  all: boolean;
  functions: boolean;
  external: boolean;
}

export function parseResolution(args: readonly Value[], work: (amount: number) => void):
  { index: number } | LookupOptions | { error: Value; help?: true } {
  const name = args[0];
  let index = 1, mode: LookupOptions['mode'] | null = name === 'type' ? 'verbose' : null;
  let all = false, functions = true, external = false;
  for (; index < args.length; index++) {
    const argument = args[index]!; work(argument.length + 1);
    if (argument === '--') { index++; break; }
    if (argument === '--help') return { help: true, error: name === 'type'
      ? 'type: type [-afptP] name [name ...]\nDescribe commands available to this shell.\n'
      : name === 'command' ? 'command: command [-pVv] command [arg ...]\nExecute a command without shell function lookup, or describe available commands.\n'
      : 'builtin: builtin [shell-builtin [arg ...]]\nExecute a shell builtin without shell function lookup.\n' };
    if (indexValue(argument, '-') !== 0 || argument === '-') break;
    for (const option of argument.slice(1)) {
      if (name === 'command' && option === 'p') continue;
      if (name === 'command' && (option === 'v' || option === 'V')) mode = option === 'v' ? 'name' : 'verbose';
      else if (name === 'type' && option === 'a') all = true;
      else if (name === 'type' && option === 'f') functions = false;
      else if (name === 'type' && (option === 'p' || option === 'P' || option === 't')) {
        mode = option === 't' ? 'kind' : 'path';
        if (option === 'P') external = true;
      } else return { error: joinValues([name!, ': ', argument, ': invalid option\n']) };
    }
  }
  return mode === null ? { index } : { index, mode, all, functions, external };
}
