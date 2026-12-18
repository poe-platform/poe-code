import { quoteBytes } from 'safe-bash-byte-codec-engine/quote';
import type { CommandContext } from 'safe-bash-contracts/command';
import { FoldError, defaultFoldLimits, validateLimits, type FoldLimits, type FoldOptions, type FoldMode } from './contracts.js';
export function parseFoldArguments(args: readonly string[], configuration: Partial<FoldLimits> = {}, posixlyCorrect = false, env: CommandContext['env'] = {}): FoldOptions & { readonly information?: string } {
  const parser = parseFoldArgumentSteps(args, configuration, posixlyCorrect, env);
  let work = 0;
  for (let next = parser.next();; next = parser.next()) {
    if (next.done) return next.value;
    work += next.value;
    if (work > (configuration.work ?? Infinity)) throw new FoldError('LIMIT', 'Argument work limit exceeded');
  }
}

// Yield before scanning so synchronous and session callers admit the same work.
export function* parseFoldArgumentSteps(args: readonly string[], configuration: Partial<FoldLimits> = {}, posixlyCorrect = false, env: CommandContext['env'] = {}): Generator<number, FoldOptions & { readonly information?: string }> {
  const limits = { ...defaultFoldLimits, ...configuration };
  validateLimits(limits);
  let size = 0;
  // Admission precedes encoder allocation, including astral and lone-surrogate strings.
  for (const arg of args) {
    yield 1;
    // UTF-16 length is a lower bound; reject before retaining parser structures.
    if (arg.length + 1 > limits.argumentBytes - size) throw new FoldError('LIMIT', 'Argument byte limit exceeded');
    size++;
    for (let i = 0; i < arg.length;) {
      yield 1;
      const cp = arg.codePointAt(i)!;
      i += cp > 65535 ? 2 : 1;
      size += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
      if (size > limits.argumentBytes || size > limits.work) throw new FoldError('LIMIT', 'Argument byte/work limit exceeded');
    }
    if (size > limits.argumentBytes || size > limits.work) throw new FoldError('LIMIT', 'Argument byte limit exceeded');
  }
  let width = 80, mode: FoldMode = 'columns', spaces = false, ended = false;
  const files: string[] = [];
  function optionError(message: string): never {
    throw new FoldError('OPTION', `${message}\nTry 'fold --help' for more information.`);
  }
  function* setWidth(value: string): Generator<number, void> {
    let i = 0;
    while (i < value.length) {
      yield 1;
      if (!' \t\r\n\v\f'.includes(value[i]!)) break;
      i++;
    }
    if (value[i] === '+') i++;
    const start = i;
    let number = 0n;
    for (; i < value.length; i++) {
      yield 1;
      const digit = value.charCodeAt(i) - 48;
      if (digit < 0 || digit > 9) break;
      // Saturate after the GNU maximum, but still inspect the suffix: malformed
      // numbers do not receive the range-error suffix even after overflow.
      if (number <= 18446744073709551606n) number = number * 10n + BigInt(digit);
    }
    const valid = i > start && i === value.length;
    if (!valid || number === 0n || number > 18446744073709551606n) {
      const locale = (env.LC_ALL || env.LC_CTYPE || env.LANG || 'C.UTF-8').toUpperCase().split('@')[0]!;
      const encoding = locale.slice(locale.lastIndexOf('.') + 1);
      const quoted = new TextDecoder().decode(quoteBytes(new TextEncoder().encode(value), false, encoding === 'UTF-8' || encoding === 'UTF8'));
      throw new FoldError('WIDTH', `invalid number of columns: ${quoted}${valid ? ': Numerical result out of range' : ''}`);
    }
    // Columns cannot exceed checked safe-integer arithmetic. Larger CLI widths
    // are equivalent within that domain; keep the engine and SDK numeric.
    width = number > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(number);
  }
  for (let i = 0; i < args.length; i++) {
    yield 1;
    const arg = args[i]!;
    if (ended || arg === '-' || !arg.startsWith('-')) { files.push(arg); ended ||= posixlyCorrect; continue; }
    if (arg === '--') { ended = true; continue; }
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=');
      const name = arg.slice(2, equal < 0 ? undefined : equal);
      const matches = ['bytes', 'characters', 'spaces', 'width', 'help', 'version'].filter(n => name.length > 0 && n.startsWith(name));
      if (matches.length !== 1) optionError(`unrecognized option '${arg}'`);
      const option = matches[0]!;
      if (option === 'width') {
        const value = equal < 0 ? args[++i] : arg.slice(equal + 1);
        if (value === undefined) optionError(`option '--${option}' requires an argument`);
        yield* setWidth(value);
      } else {
        if (equal >= 0) optionError(`option '--${option}' doesn't allow an argument`);
        if (option === 'help' || option === 'version') {
          const information = option === 'help'
            ? `Usage: fold [OPTION]... [FILE]...
Wrap input lines in each FILE, writing to standard output.

With no FILE, or when FILE is -, read standard input.

Mandatory arguments to long options are mandatory for short options too.
  -b, --bytes
         count bytes rather than columns
  -c, --characters
         count characters rather than columns
  -s, --spaces
         break after blanks, or in words greater than WIDTH
  -w, --width=WIDTH
         use WIDTH columns instead of 80
      --help
         display this help and exit
      --version
         output version information and exit
`
            : 'fold (safe-bash virtual implementation)\n';
          return Object.freeze({ width, mode, spaces, files: Object.freeze(files), information });
        }
        if (option === 'spaces') spaces = true; else mode = option === 'bytes' ? 'bytes' : 'characters';
      }
      continue;
    }
    for (let j = 1; j < arg.length; j++) {
      yield 1;
      const ch = arg[j]!;
      if (ch === 'b') mode = 'bytes';
      else if (ch === 'c') mode = 'characters';
      else if (ch === 's') spaces = true;
      else if (ch === 'w') {
        const value = j + 1 < arg.length ? arg.slice(j + 1) : args[++i];
        if (value === undefined) optionError("option requires an argument -- 'w'");
        yield* setWidth(value); break;
      } else if (ch >= '0' && ch <= '9') {
        yield* setWidth(arg.slice(j)); break;
      } else optionError(`invalid option -- '${ch}'`);
    }
  }
  return Object.freeze({ width, mode, spaces, files: Object.freeze(files) });
}
