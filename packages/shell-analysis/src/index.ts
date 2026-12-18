import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Language, Parser, type Node } from 'web-tree-sitter';

export interface Location {
  file: string;
  line: number;
  column: number;
  /** Zero-based UTF-16 offset in file. Lines and columns are one-based. */
  offset: number;
}

export interface CommandCall {
  name: string | null;
  kind: 'tool' | 'builtin' | 'keyword' | 'function' | 'probe' | 'unresolved';
  text: string;
  args: (string | null)[];
  location: Location;
  /** Syntactic conditions and enclosing functions; not a reachability proof. */
  context: string[];
  /** Location of the shell string or source invocation that introduced this file. */
  via?: Location;
}

export interface AnalysisIssue {
  code: 'parse-error' | 'dynamic-command' | 'dynamic-code' | 'external-script'
    | 'shell-state' | 'opaque-execution' | 'analysis-limit';
  message: string;
  location: Location;
}

export interface AnalysisOptions {
  filename?: string;
  /** Working directory used to resolve explicit relative script paths. Defaults to '.'. */
  cwd?: string;
  /** Exact executable names or paths. Bash builtins are reported separately. */
  availableCommands?: Iterable<string>;
  /** Shell sources keyed by POSIX path. No filesystem reads are performed. */
  files?: Readonly<Record<string, string>>;
}

export interface ShellAnalysis {
  calls: CommandCall[];
  tools: string[];
  builtins: string[];
  /** Omitted when no environment inventory was supplied. Conditional calls count. */
  missing?: string[];
  issues: AnalysisIssue[];
  /** All modeled shell calls resolved; does not establish runtime compatibility. */
  complete: boolean;
}

const builtins = new Set((' . : [ alias bg bind break builtin caller cd command compgen complete compopt continue declare dirs disown echo enable eval exec exit export false fc fg getopts hash help history jobs kill let local logout mapfile popd printf pushd pwd read readarray readonly return set shift shopt source suspend test times trap true type typeset ulimit umask unalias unset wait').split(' ').filter(Boolean));
const shells = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh']);
const opaque = new Set(['python', 'python2', 'python3', 'node', 'nodejs', 'ruby', 'perl', 'awk', 'gawk', 'mawk', 'sed', 'make', 'gmake', 'npm', 'npx', 'yarn', 'pnpm', 'bun', 'ssh', 'parallel']);
const branching = new Set(['if_statement', 'elif_clause', 'else_clause', 'while_statement', 'for_statement', 'c_style_for_statement', 'case_statement', 'case_item', 'list', 'pipeline']);

const language = Parser.init().then(() => Language.load(fileURLToPath(import.meta.resolve('tree-sitter-bash/tree-sitter-bash.wasm'))));

interface State {
  values: Map<string, string>;
  functions: Set<string>;
  context: string[];
  cwd: string | null;
  reliableValues: boolean;
}

function copy(state: State): State {
  return { ...state, values: new Map(state.values), functions: new Set(state.functions), context: [...state.context] };
}

function unescape(text: string, quoted: boolean): string {
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const next = text[i + 1];
    if (text[i] === '\\' && next !== undefined && (!quoted || '$`"\\\n'.includes(next))) {
      if (next !== '\n') result += next;
      i++;
    } else result += text[i];
  }
  return result;
}

function literal(node: Node, state: State, quoted = false): string | null {
  switch (node.type) {
    case 'command_name': return node.firstNamedChild ? literal(node.firstNamedChild, state, quoted) : null;
    case 'raw_string': return node.text.slice(1, -1);
    case 'word': case 'number': case 'string_content': {
      if (node.type === 'word' && !quoted) {
        for (let i = 0; i < node.text.length; i++) {
          if (node.text[i] === '\\') { i++; continue; }
          if ('*?[]~'.includes(node.text[i])) return null;
          if (node.text[i] === '{' && (node.text.includes(',') || node.text.includes('..'))) return null;
        }
      }
      return unescape(node.text, quoted);
    }
    case 'string': case 'concatenation': {
      let result = '';
      for (const child of node.namedChildren) {
        const value = literal(child, state, quoted || node.type === 'string');
        if (value === null) return null;
        result += value;
      }
      return result;
    }
    case 'simple_expansion': case 'expansion': {
      const name = node.firstNamedChild;
      if (!name || name.type !== 'variable_name' || (node.text !== '$' + name.text && node.text !== '${' + name.text + '}')) return null;
      const value = state.values.get(name.text);
      if (value === undefined) return null;
      if (!quoted && (!value || [...value].some(c => ' \t\n*?['.includes(c)))) return null;
      return value;
    }
    default: return null;
  }
}

/** Inspect shell syntax only. Never evaluates a command, substitution, or script. */
export async function analyzeShell(source: string, options: AnalysisOptions = {}): Promise<ShellAnalysis> {
  const grammar = await language;
  const parser = new Parser();
  parser.setLanguage(grammar);
  const calls: CommandCall[] = [];
  const issues: AnalysisIssue[] = [];
  const files = new Map(Object.entries(options.files ?? {}).map(([name, body]) => [posix.normalize(name), body]));
  const activeFiles = new Set<string>();

  function analyze(body: string, filename: string, state: State, depth: number, via?: Location): void {
    const tree = parser.parse(body);
    if (!tree) throw new Error('Bash parser returned no syntax tree');
    const location = (node: Node): Location => ({ file: filename, line: node.startPosition.row + 1, column: node.startPosition.column + 1, offset: node.startIndex });
    const issue = (node: Node, code: AnalysisIssue['code'], message: string): void => { issues.push({ code, message, location: location(node) }); };

    function nested(text: string | null, node: Node, local: State, label: string): void {
      if (text === null) { issue(node, 'dynamic-code', `Cannot determine ${label} shell code.`); return; }
      if (depth >= 32) { issue(node, 'analysis-limit', 'Nested script analysis exceeds 32 levels.'); return; }
      analyze(text, `${filename}:${node.startPosition.row + 1}:${node.startPosition.column + 1}:${label}`, local, depth + 1, location(node));
    }

    function add(name: string | null, args: (string | null)[], node: Node, local: State, forced?: CommandCall['kind']): CommandCall {
      const kind = name === null ? 'unresolved' : forced ?? (local.functions.has(name) ? 'function' : builtins.has(name) ? 'builtin' : 'tool');
      const call: CommandCall = { name, args, kind, text: node.text, location: location(node), context: [...local.context], ...(via ? { via } : {}) };
      calls.push(call);
      if (name === null) issue(node, 'dynamic-command', 'Command name depends on an unresolved expansion.');
      return call;
    }

    function invoke(name: string | null, args: (string | null)[], node: Node, local: State, forced?: CommandCall['kind'], hops = 0): void {
      if (hops > 32) { issue(node, 'analysis-limit', 'Command launcher nesting exceeds 32 levels.'); return; }
      const call = add(name, args, node, local, forced);
      if (call.kind === 'function') { local.values.clear(); return; }
      if (name === null) { local.values.clear(); return; }
      const base = posix.basename(name);
      const builtin = call.kind === 'builtin';
      if (builtin && !builtins.has(name)) issue(node, 'shell-state', `${name} is not a known Bash builtin.`);
      const child = (index: number, kind?: CommandCall['kind']): void => {
        if (index < args.length) invoke(args[index], args.slice(index + 1), node, local, kind, hops + 1);
      };

      if (builtin && (name === 'command' || name === 'builtin' || name === 'exec')) {
        let i = 0;
        let probe = false;
        for (; i < args.length; i++) {
          const arg = args[i];
          if (arg === null) { issue(node, 'dynamic-command', `Unresolved ${name} options or command.`); return; }
          if (arg === '--') { i++; break; }
          if (!arg.startsWith('-') || arg === '-') break;
          if (name === 'command' && (arg.includes('v') || arg.includes('V'))) probe = true;
          if (name === 'exec' && arg === '-a') i++;
          else if (![...arg.slice(1)].every(c => (name === 'command' ? 'pvV' : name === 'exec' ? 'cl' : '').includes(c))) {
            issue(node, 'dynamic-command', `Unmodeled ${name} option ${arg}.`); return;
          }
        }
        if (probe) for (; i < args.length; i++) add(args[i], [], node, local, 'probe');
        else if (i < args.length) child(i, name === 'builtin' ? 'builtin' : args[i] !== null && builtins.has(args[i]!) && name === 'command' ? 'builtin' : 'tool');
        return;
      }

      if (builtin && (name === 'type' || name === 'hash')) {
        for (const arg of args) if (arg !== null && !arg.startsWith('-')) add(arg, [], node, local, 'probe');
        return;
      }

      if (builtin && name === 'eval') {
        nested(args.includes(null) ? null : args.join(' '), node, local, 'eval');
        local.values.clear();
        return;
      }
      if (builtin && name === 'trap') {
        const code = args[0] === '--' ? args[1] : args[0];
        if (code !== undefined && code !== '-' && code !== '-p' && code !== '-l' && code !== '') {
          const deferred = copy(local); deferred.values.clear(); deferred.context.push('trap');
          nested(code, node, deferred, 'trap');
        }
        return;
      }
      if (builtin && (name === '.' || name === 'source')) {
        const path = args[0];
        const resolved = path == null ? null : posix.isAbsolute(path) ? posix.normalize(path) : local.cwd !== null && path.includes('/') ? posix.join(local.cwd, path) : null;
        const content = resolved === null ? undefined : files.get(resolved);
        if (resolved === null || content === undefined) issue(node, 'external-script', 'Sourced file is dynamic or absent from the supplied files.');
        else if (depth >= 32 || activeFiles.has(resolved)) issue(node, 'analysis-limit', `Recursive source or analysis depth limit: ${resolved}.`);
        else {
          activeFiles.add(resolved);
          analyze(content, resolved, local, depth + 1, location(node));
          activeFiles.delete(resolved);
          return;
        }
        local.values.clear();
        if (local.functions.size) issue(node, 'shell-state', 'An unavailable source may redefine or remove known functions.');
        local.functions.clear();
        local.cwd = null;
        return;
      }

      if (shells.has(base)) {
        if (base !== 'bash' && base !== 'sh') issue(node, 'opaque-execution', `${base} is analyzed using Bash grammar; dialect differences are not checked.`);
        let i = 0;
        for (; i < args.length; i++) {
          const arg = args[i];
          if (arg === null) { issue(node, 'dynamic-code', 'Unresolved shell options or program.'); return; }
          if (arg === '--') { i++; break; }
          if (!arg.startsWith('-') && !arg.startsWith('+')) break;
          if (arg === '--rcfile' || arg === '--init-file') { issue(node, 'external-script', 'Shell initialization file is not analyzed.'); i++; continue; }
          if (arg === '-o' || arg === '-O' || arg === '+o' || arg === '+O') { i++; continue; }
          if (!arg.startsWith('--') && arg.startsWith('-') && arg.includes('c')) {
            const isolated = copy(local); isolated.values.clear(); isolated.functions.clear();
            nested(args[i + 1] ?? null, node, isolated, base);
            return;
          }
        }
        const path = args[i];
        const resolved = path == null ? null : posix.isAbsolute(path) ? posix.normalize(path) : local.cwd !== null && path.includes('/') ? posix.join(local.cwd, path) : null;
        const content = resolved === null ? undefined : files.get(resolved);
        if (content === undefined || resolved === null) issue(node, 'external-script', 'Shell script or stdin program is not available in supplied files.');
        else if (depth >= 32 || activeFiles.has(resolved)) issue(node, 'analysis-limit', 'Recursive shell script or analysis depth limit.');
        else {
          const isolated = copy(local); isolated.values.clear(); isolated.functions.clear();
          activeFiles.add(resolved); analyze(content, resolved, isolated, depth + 1, location(node)); activeFiles.delete(resolved);
        }
        return;
      }

      if (base === 'env' || base === 'sudo' || base === 'timeout' || base === 'nice' || base === 'nohup' || base === 'stdbuf' || base === 'time' || base === 'xargs') {
        let i = 0;
        let replacement: string | null = null;
        let unknownCwd = false;
        const takesValue: Record<string, Set<string>> = {
          env: new Set(['-u', '--unset', '-C', '--chdir']), sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-T', '-R', '-D', '--user', '--group', '--host', '--prompt', '--chdir', '--chroot']),
          timeout: new Set(['-s', '--signal', '-k', '--kill-after']), nice: new Set(['-n', '--adjustment']),
          nohup: new Set(), stdbuf: new Set(['-i', '-o', '-e', '--input', '--output', '--error']), time: new Set(['-f', '-o', '--format', '--output']),
          xargs: new Set(['-a', '-d', '-E', '-I', '-L', '-n', '-P', '-s', '--arg-file', '--delimiter', '--eof', '--replace', '--max-lines', '--max-args', '--max-procs', '--max-chars']),
        };
        for (; i < args.length; i++) {
          const arg = args[i];
          if (arg === null) { issue(node, 'dynamic-command', `Unresolved ${base} option or command.`); return; }
          if (arg === '--') { i++; break; }
          if ((base === 'env' || base === 'sudo') && arg.includes('=') && !arg.startsWith('-')) continue;
          if (!arg.startsWith('-') || arg === '-') break;
          if (base === 'env' && (arg === '-S' || arg === '--split-string' || arg.startsWith('--split-string=') || arg.startsWith('-S'))) {
            issue(node, 'dynamic-code', 'env split-string parsing is not modeled.'); return;
          }
          if (base === 'sudo' && (arg === '-s' || arg === '-i' || arg === '--shell' || arg === '--login')) {
            issue(node, 'dynamic-code', 'sudo shell mode depends on shell startup and quoting.'); return;
          }
          if (base === 'xargs') {
            if (arg === '-I' || arg === '--replace') replacement = args[i + 1] ?? null;
            else if (arg.startsWith('-I')) replacement = arg.slice(2);
            else if (arg.startsWith('--replace=')) replacement = arg.slice('--replace='.length);
          }
          if (['-C', '--chdir', '-D', '-R', '--chroot'].includes(arg) || arg.startsWith('--chdir=') || arg.startsWith('--chroot=')) unknownCwd = true;
          if (takesValue[base].has(arg)) { i++; continue; }
          const flag = arg.split('=')[0];
          if (takesValue[base].has(flag) && arg.includes('=')) continue;
          if ([...takesValue[base]].some(option => option.length === 2 && arg.startsWith(option) && arg.length > 2)) continue;
          const flags: Record<string, string[]> = {
            env: ['-i', '--ignore-environment', '-0', '--null'], sudo: ['-n', '-E', '-H', '-k', '-S', '--non-interactive', '--preserve-env', '--set-home'],
            timeout: ['--preserve-status', '--foreground', '-v', '--verbose'], nice: [], nohup: [], stdbuf: [], time: ['-p', '-v', '-a', '--portability', '--verbose', '--append'],
            xargs: ['-0', '--null', '-r', '--no-run-if-empty', '-t', '--verbose', '-p', '--interactive', '-x', '--exit'],
          };
          if (arg === '--help' || arg === '--version') return;
          if (!flags[base].includes(arg)) { issue(node, 'dynamic-command', `Unmodeled ${base} option ${arg}.`); return; }
        }
        if (base === 'timeout') {
          if (args[i] === null) { issue(node, 'dynamic-command', 'Unresolved timeout duration can change argument positions.'); return; }
          i++;
        }
        if (i < args.length) {
          const external = copy(local); external.values.clear(); external.functions.clear();
          if (unknownCwd) external.cwd = null;
          const expanded = args.slice(i).map(arg => replacement && arg?.includes(replacement) ? null : arg);
          invoke(expanded[0], expanded.slice(1), node, external, 'tool', hops + 1);
        } else if (base === 'xargs') add('echo', [], node, local, 'tool');
        return;
      }

      if (base === 'find') {
        for (let i = 0; i < args.length; i++) {
          if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[i] ?? '')) continue;
          const start = ++i;
          while (i < args.length && args[i] !== ';' && args[i] !== '+') i++;
          const command = args[start];
          const external = copy(local); external.functions.clear(); external.values.clear();
          if (args[start - 1]?.endsWith('dir')) external.cwd = null;
          invoke(command?.includes('{}') ? null : command ?? null, args.slice(start + 1, i).map(arg => arg?.includes('{}') ? null : arg), node, external, 'tool', hops + 1);
        }
      }
      if (opaque.has(base)) issue(node, 'opaque-execution', `${base} may execute commands from another language, configuration, or environment; those are not analyzed.`);
      if (builtin && ['mapfile', 'readarray', 'compgen', 'complete'].includes(name) && args.some(arg => arg === null || arg.startsWith('-C'))) {
        issue(node, 'dynamic-code', `${name} shell callbacks are not analyzed.`);
      }
      if (builtin && ['alias', 'unalias', 'enable', 'shopt', 'set', 'bind'].includes(name)) issue(node, 'shell-state', `${name} can change shell parsing or command resolution; this effect is not modeled.`);
      if (builtin && (['read', 'readarray', 'mapfile', 'getopts', 'unset', 'let', 'alias', 'unalias', 'enable', 'shopt', 'set'].includes(name) || (name === 'printf' && args[0] === '-v'))) local.values.clear();
      if (builtin && ['cd', 'pushd', 'popd'].includes(name)) {
        local.cwd = null;
        issue(node, 'shell-state', `${name} changes the working directory; subsequent relative script paths cannot be resolved.`);
      }
      if (base === 'coproc') issue(node, 'parse-error', 'The selected grammar does not reliably represent coproc commands.');
      if (name.includes('/') && !shells.has(base)) issue(node, 'external-script', 'Direct executable paths are retained exactly; executable contents and shebangs are not inspected.');
    }

    function walk(node: Node, local: State): void {
      if (node.isError || node.isMissing) issue(node, 'parse-error', node.isMissing ? `Missing ${node.type}.` : `Unrecognized shell syntax: ${node.text.slice(0, 80)}`);
      if (node.type === 'function_definition') {
        const name = node.childForFieldName('name')?.text;
        const body = node.childForFieldName('body');
        if (name) local.functions.add(name);
        if (body) { const inner = copy(local); inner.values.clear(); inner.context.push(`function ${name}`); walk(body, inner); }
        return;
      }
      if (node.type === 'variable_assignment') {
        for (const child of node.namedChildren) walk(child, local);
        const name = node.childForFieldName('name')?.text;
        const value = node.childForFieldName('value');
        if (name) {
          const known = value ? literal(value, local, true) : '';
          if (!local.reliableValues || known === null || node.text.includes('+=')) local.values.delete(name);
          else local.values.set(name, known);
          if (['PATH', 'IFS', 'BASH_ENV', 'ENV'].includes(name)) issue(node, 'shell-state', `${name} changes command lookup, expansion, or shell startup.`);
        }
        return;
      }
      if (node.type === 'command') {
        const name = node.childForFieldName('name');
        // Prefix assignments do not change expansion of the invocation's own words.
        for (const child of node.namedChildren) {
          if (child.type === 'variable_assignment') walk(child, copy(local));
          else walk(child, local);
        }
        if (name) {
          const args = node.childrenForFieldName('argument');
          const joinedWord = args[0] && body.slice(name.endIndex, args[0].startIndex) === '\\\n';
          if (joinedWord) issue(node, 'parse-error', 'The grammar splits a command name joined by backslash-newline.');
          invoke(joinedWord ? null : literal(name, local), args.map(arg => literal(arg, local)), node, local, name.text === 'time' ? 'keyword' : undefined);
        }
        return;
      }
      if (node.type === 'declaration_command' || node.type === 'unset_command') {
        const name = node.firstChild?.text ?? 'declare';
        add(name, node.namedChildren.map(arg => literal(arg, local)), node, local);
        if (name === 'unset' && !node.namedChildren.some(child => child.type === 'word' && child.text.startsWith('-') && child.text.includes('v'))) {
          for (const child of node.namedChildren) local.functions.delete(child.text);
        } else if (node.namedChildren.some(child => child.type === 'word' && child.text.startsWith('-') && [...child.text].some(c => 'nailuA'.includes(c)))) {
          local.reliableValues = false;
          issue(node, 'shell-state', 'Declaration attributes can change future assignment and expansion behavior.');
        }
        local.values.clear();
        for (const child of node.namedChildren) walk(child, local);
        // Declaration flags can introduce namerefs, integer conversion, arrays, etc.
        local.values.clear();
        return;
      }
      if (branching.has(node.type)) {
        local.values.clear();
        for (const child of node.namedChildren) {
          const inner = copy(local); inner.context.push(node.type);
          walk(child, inner);
          if (inner.cwd !== local.cwd) local.cwd = null;
        }
        local.values.clear();
        return;
      }
      if (['subshell', 'command_substitution', 'process_substitution'].includes(node.type)) {
        const inner = copy(local); inner.context.push(node.type);
        for (const child of node.namedChildren) walk(child, inner);
        return;
      }
      if (node.type === 'arithmetic_expansion' || node.type === 'expansion' && node.text.includes('=')) local.values.clear();
      if (node.type === 'expansion' || node.type === 'test_command') {
        if (node.type === 'test_command') add(node.firstChild?.text === '[' ? '[' : '[[', [], node, local, node.firstChild?.text === '[' ? 'builtin' : 'keyword');
        const inner = copy(local); inner.context.push(node.type);
        for (const child of node.namedChildren) walk(child, inner);
        return;
      }
      if (node.type === 'compound_statement' && node.text.startsWith('((')) local.values.clear();
      for (const child of node.namedChildren) {
        // A background command cannot establish values in the parent shell.
        if (child.nextSibling?.type === '&') { const inner = copy(local); inner.context.push('background'); walk(child, inner); }
        else walk(child, local);
      }
    }

    try { walk(tree.rootNode, state); } finally { tree.delete(); }
  }

  const filename = posix.normalize(options.filename ?? '<script>');
  activeFiles.add(filename);
  try { analyze(source, filename, { values: new Map(), functions: new Set(), context: [], cwd: posix.normalize(options.cwd ?? '.'), reliableValues: true }, 0); }
  finally { parser.delete(); }
  const tools = [...new Set(calls.filter(call => call.kind === 'tool' && call.name !== null).map(call => call.name!))].sort();
  const builtinNames = [...new Set(calls.filter(call => call.kind === 'builtin' && call.name !== null).map(call => call.name!))].sort();
  const available = options.availableCommands === undefined ? undefined : new Set(options.availableCommands);
  return { calls, tools, builtins: builtinNames, ...(available ? { missing: tools.filter(name => !available.has(name)) } : {}), issues, complete: issues.length === 0 };
}
