import { readFuseFileStream } from "safe-bash-contracts/filesystem";
import { commandRuntimeIdentity, getCommandArguments, type CommandContext, type CommandDefinition } from 'safe-bash-contracts/command';
import { shellValueByteLength } from 'safe-bash-contracts/value';
import { FsError } from 'safe-bash-contracts/errors';
import { readBytes, writeBytes, type ByteSource } from 'safe-bash-contracts/io';
import { createOutputOperation, type OutputOperation } from 'safe-bash-contracts/output';
import { inheritYieldCheckpoint } from 'safe-bash-contracts/yield';
import type { VirtualShellPlugin } from 'safe-bash-contracts/plugin';
import { CsvBudget, CsvError, quoteCsvDiagnostic, type CsvDialect, type CsvLimits } from 'safe-bash-csv-engine';
import { cutCsv, type CsvcutOptions } from './behavior.js';
import { openCsvInput } from './compressed-input.js';
import { help, usage } from './help.js';

export interface CsvcutInvocation extends CsvcutOptions { readonly filePath?: string; readonly encoding?: string; readonly help?: boolean; readonly version?: boolean; readonly verbose?: boolean; }
export interface CsvcutCommandOptions { readonly limits?: Partial<CsvLimits>; readonly replace?: boolean; }
export interface CsvcutResult { readonly exitCode: number; }
// csvkit action order also determines ambiguous-option diagnostics.
const aliases: Record<string, string> = {
  '-h': '--help', '-d': '--delimiter', '-t': '--tabs', '-q': '--quotechar',
  '-u': '--quoting', '-b': '--no-doublequote', '-p': '--escapechar',
  '-z': '--maxfieldsize', '-e': '--encoding', '-S': '--skipinitialspace',
  '-H': '--no-header-row', '-K': '--skip-lines', '-v': '--verbose',
  '-l': '--linenumbers', '--add-bom': '--add-bom', '--zero': '--zero',
  '-V': '--version', '-n': '--names', '-c': '--columns', '-C': '--not-columns',
  '-x': '--delete-empty-rows'
};
const booleanOptions: Record<string, keyof CsvcutInvocation> = {
  '-x': 'deleteEmptyRows', '-H': 'headerless', '-n': 'names', '--zero': 'zero',
  '-l': 'lineNumbers', '--add-bom': 'addBom', '-v': 'verbose', '-h': 'help', '-V': 'version'
};
const valueOptions = new Set(['-c', '-C', '-d', '-q', '-p', '-e', '-K', '-u', '-z']);
const dialectFlags: Record<string, keyof CsvDialect> = { '-t': 'tabs', '-b': 'doubleQuote', '-S': 'skipInitialSpace' };
const longOptions = Object.values(aliases);
class CsvcutArgumentError extends CsvError {
  constructor(message: string) { super('ARGUMENT', message); }
}
function optionLabel(flag: string): string {
  return flag === aliases[flag] ? flag : `${flag}/${aliases[flag]}`;
}
// Unicode 16.0 Nd block starts, matching Python 3.14; each block contains ten digits.
const decimalZeroes = [
  48, 1632, 1776, 1984, 2406, 2534, 2662, 2790, 2918, 3046, 3174, 3302, 3430, 3558,
  3664, 3792, 3872, 4160, 4240, 6112, 6160, 6470, 6608, 6784, 6800, 6992, 7088, 7232,
  7248, 42528, 43216, 43264, 43472, 43504, 43600, 44016, 65296, 66720, 68912, 68928,
  69734, 69872, 69942, 70096, 70384, 70736, 70864, 71248, 71360, 71376, 71386, 71472,
  71904, 72016, 72688, 72784, 73040, 73120, 73552, 90416, 92768, 92864, 93008, 93552,
  118000, 120782, 120792, 120802, 120812, 120822, 123200, 123632, 124144, 124401, 125264, 130032
];
function decimalDigit(code: number, budget: CsvBudget): number {
  if (code >= 48 && code <= 57) return code - 48;
  let low = 0, high = decimalZeroes.length;
  while (low < high) {
    budget.charge('work', 1);
    const middle = (low + high) >>> 1, zero = decimalZeroes[middle]!;
    if (code < zero) high = middle;
    else if (code >= zero + 10) low = middle + 1;
    else return code - zero;
  }
  return -1;
}
function integer(value: string, budget: CsvBudget): number {
  budget.charge('work', value.length);
  // Convert decimal scalars directly; never normalize nondecimal numerals.
  let at = 0, end = value.length;
  // Python int accepts Unicode White_Space, excluding the BOM accepted by JS trim.
  const whitespace = (c: string): boolean => /\p{White_Space}/u.test(c);
  while (at < end && whitespace(value[at]!)) at++;
  while (end > at && whitespace(value[end - 1]!)) end--;
  let sign = 1;
  if (value[at] === '-' || value[at] === '+') { if (value[at] === '-') sign = -1; at++; }
  let result = 0, digit = false;
  for (; at < end; at++) {
    const code = value.codePointAt(at)!;
    if (code === 95 && digit && at + 1 < end) { digit = false; continue; }
    const number = decimalDigit(code, budget);
    if (number < 0) throw new CsvError('ARGUMENT', 'Expected a decimal integer');
    if (code > 0xffff) at++;
    result = result * 10 + number;
    if (!Number.isSafeInteger(result)) throw new CsvError('ARGUMENT', 'Integer exceeds supported range');
    digit = true;
  }
  if (!digit) throw new CsvError('ARGUMENT', 'Expected a decimal integer');
  return sign * result;
}
export function parseCsvcutArguments(args: readonly string[], budget: CsvBudget): CsvcutInvocation {
  budget.charge("retainedBytes", 256 + args.length * 64);
  const options: { -readonly [K in keyof CsvcutInvocation]: CsvcutInvocation[K] } = {}, dialect: CsvDialect = {};
  let ended = false, operand = false;
  const extras: string[] = [];
  let quoting: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const raw = args[i]!;
    budget.charge('work', raw.length + 1);
    budget.charge('retainedBytes', raw.length * 8);
    if (!ended && raw === '--') { ended = true; continue; }
    if (ended || !raw.startsWith('-') || raw === '-') {
      if (operand) { extras.push(raw); continue; }
      options.filePath = raw; operand = true; continue;
    }
    const long = raw.startsWith('--'), equals = long ? raw.indexOf('=') : -1;
    let offset = 1;
    do {
      let flag = long ? (equals < 0 ? raw : raw.slice(0, equals)) : `-${raw[offset]}`;
      if (long && !longOptions.includes(flag)) {
        budget.charge('work', longOptions.length * (flag.length + 1));
        const matches = longOptions.filter(candidate => candidate.startsWith(flag));
        if (matches.length > 1) throw new CsvcutArgumentError(`ambiguous option: ${raw} could match ${matches.join(', ')}`);
        if (matches.length === 1) flag = matches[0]!;
      }
      if (long) flag = Object.keys(aliases).find(short => aliases[short] === flag) ?? flag;
      budget.charge('work', 1);
      const boolean = Object.hasOwn(booleanOptions, flag), dialectFlag = Object.hasOwn(dialectFlags, flag);
      if (boolean || dialectFlag) {
        if (equals >= 0 || !long && raw[offset + 1] === '=') {
          const value = raw.slice(long ? equals + 1 : offset + 2);
          throw new CsvcutArgumentError(`argument ${optionLabel(flag)}: ignored explicit argument ${quoteCsvDiagnostic(value, budget)}`);
        }
        if (boolean) Object.assign(options, { [booleanOptions[flag]!]: true });
        else Object.assign(dialect, { [dialectFlags[flag]!]: dialectFlags[flag] !== 'doubleQuote' });
        if (options.help || options.version) return options;
        offset++; continue;
      }
      if (!valueOptions.has(flag)) { extras.push(long ? raw : '-' + raw.slice(offset)); break; }
      const inline = long ? (equals < 0 ? undefined : raw.slice(equals + 1)) : (offset + 1 < raw.length ? raw.slice(offset + (raw[offset + 1] === '=' ? 2 : 1)) : undefined);
      const value = inline ?? args[++i];
      if (inline === undefined && value !== undefined) {
        budget.charge('work', value.length + 1);
        budget.charge('retainedBytes', value.length * 8);
      }
      const negativeInteger = value !== undefined && value.length > 1 && value[0] === '-' && decimalDigit(value.codePointAt(1)!, budget) >= 0;
      if (value === undefined || (inline === undefined && value.startsWith('-') && value !== '-' && !negativeInteger))
        throw new CsvcutArgumentError(`argument ${optionLabel(flag)}: expected one argument`);
      if (flag === '-c') options.include = value;
      else if (flag === '-C') options.exclude = value;
      else if (flag === '-d') dialect.delimiter = value;
      else if (flag === '-q') dialect.quote = value;
      else if (flag === '-p') dialect.escape = value;
      else if (flag === '-e') {
        options.encoding = value;
      } else {
        let number: number;
        try { number = integer(value, budget); }
        catch (error) {
          if (!(error instanceof CsvError) || error.message !== 'Expected a decimal integer') throw error;
          throw new CsvcutArgumentError(`argument ${optionLabel(flag)}: invalid int value: ${quoteCsvDiagnostic(value, budget)}`);
        }
        if (flag === '-K') dialect.skipLines = number;
        else if (flag === '-u') {
          if (number < 0 || number > 5) throw new CsvcutArgumentError(`argument ${optionLabel(flag)}: invalid choice: ${number} (choose from 0, 1, 2, 3, 4, 5)`);
          quoting = number;
        } else dialect.fieldCharacters = number;
      }
      break;
    } while (!long && offset < raw.length);
  }
  if (extras.length) throw new CsvcutArgumentError(`unrecognized arguments: ${extras.join(' ')}`);
  if (quoting !== undefined) {
    dialect.quoting = quoting as NonNullable<CsvDialect["quoting"]>;
  }
  options.dialect = dialect;
  return options;
}
const extent = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')!.get!;

async function retireInput(retire: () => Promise<unknown>, failed: boolean): Promise<void> {
  try { await retire(); } catch (error) { if (!failed) throw error; }
}

/** CLI and typed SDK entry share bounded byte projection and invocation ownership. */
export async function csvcut(context: CommandContext, invocation?: CsvcutInvocation, configuration: CsvcutCommandOptions = {}): Promise<CsvcutResult> {
  const controller = new AbortController(), signal = controller.signal;
  inheritYieldCheckpoint(context.signal, signal);
  let accepting = true, closing: Promise<void> | undefined;
  let stdout: OutputOperation | undefined, stderr: OutputOperation | undefined;
  let stream: AsyncGenerator<Uint8Array> | undefined;
  const abort = (): void => controller.abort(context.signal.reason);
  const cleanup = (): Promise<void> => {
    if (closing) return closing;
    accepting = false; controller.abort(new CsvError('INPUT', 'csvcut invocation closed'));
    closing = Promise.resolve().then(async () => {
      if (task) await task.catch(() => {});
      const results = await Promise.allSettled([stream?.return(undefined), stdout?.close(), stderr?.close()]);
      {
        context.signal.removeEventListener('abort', abort);
        const failures = results.filter(r => r.status === 'rejected').map(r => r.reason);
        if (failures.length) throw new AggregateError(failures, 'csvcut output cleanup failed');
      }
    });
    return closing;
  };
  context.registerCleanup?.(cleanup);
  const supplied = invocation && Object.freeze({ ...invocation, dialect: Object.freeze({ ...invocation.dialect }) });
  const limits = Object.freeze({ ...configuration.limits });
  const task = Promise.resolve().then(async () => {
    context.signal.throwIfAborted();
    if (!accepting) throw new CsvError('INPUT', 'csvcut invocation closed');
    context.signal.addEventListener('abort', abort, { once: true });
    if (context.signal.aborted) abort();
    const budget = new CsvBudget(limits, signal);
    stdout = createOutputOperation({ signal }, context.stdout);
    stderr = createOutputOperation({ signal }, context.stderr);
    let verbose = false;
    try {
      const chargeText = (value: string): void => {
        budget.charge('argumentBytes', value.length * 3);
        budget.charge('work', value.length + 1); budget.text(value);
      };
      let options: CsvcutInvocation;
      if (supplied) {
        for (const value of [...Object.values(supplied), ...Object.values(supplied.dialect)]) if (typeof value === 'string') chargeText(value);
        options = supplied;
      } else {
        for (const arg of context.args) chargeText(arg);
        budget.charge('retainedBytes', context.args.length * 128);
        const carrier = getCommandArguments(context);
        for (let i = 0; i < carrier.values.length; i++) {
          const length = shellValueByteLength(carrier.values[i]!);
          budget.charge('retainedBytes', length * 3); budget.charge('work', length);
          budget.charge('argumentBytes', Math.max(0, length - context.args[i]!.length * 3));
          try { new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(carrier.bytes(i)!); }
          catch { throw new CsvError('ARGUMENT', 'Arguments must be valid UTF-8'); }
        }
        options = parseCsvcutArguments(context.args, budget);
      }
      verbose = options.verbose ?? false;
      let encoding = options.encoding ?? options.dialect?.encoding;
      if (encoding === undefined && context.env.PYTHONIOENCODING !== undefined) {
        encoding = context.env.PYTHONIOENCODING;
        chargeText(encoding);
      }
      const path = options.filePath || '-';
      options = { ...options, dialect: { ...options.dialect, ...(encoding === undefined ? {} : { encoding }), textFile: path !== '-' } };
      if (options.dialect?.delimiter === '') delete options.dialect.delimiter;
      if (options.help || options.version) {
        const text = options.help ? help : 'csvcut 2.2.0\n';
        budget.charge('work', text.length); budget.charge('retainedBytes', text.length * 3);
        const bytes = new TextEncoder().encode(text); budget.charge('outputBytes', bytes.length);
        await writeBytes(stdout.output, bytes, signal); return { exitCode: 0 };
      }
      stream = cutCsv((readSignal) => {
        readSignal.throwIfAborted();
        if (path.includes('\0')) throw new CsvError('ARGUMENT', 'NUL is unavailable in VFS paths');
        let input: ByteSource;
        if (path === '-') input = context.stdin;
        else {
          const resolved = path.startsWith('/') ? path : `${context.cwd}/${path}`;
          input = readFuseFileStream(context.fs, resolved, { signal: readSignal, chunkSize: Math.max(1, Math.min(65536, budget.limits.inputBytes - budget.accounting.inputBytes, budget.limits.retainedBytes - budget.accounting.retainedBytes)) });
        }
        return openCsvInput((async function* () {
          const producer = input[Symbol.asyncIterator]();
          const next = producer.next;
          let retirement: Promise<IteratorResult<Uint8Array>> | undefined;
          const retire = (): Promise<IteratorResult<Uint8Array>> => retirement ??= Promise.resolve().then(() =>
            producer.return ? producer.return() : { done: true, value: undefined });
          let received = 0, failed = false;
          try {
            const owned = { [Symbol.asyncIterator]: () => ({ next: () => next.call(producer), return: retire }) };
            for await (const bytes of readBytes(owned, readSignal)) {
              received += extent.call(bytes) as number; context.inputBudget?.check(received);
              yield bytes;
            }
          } catch (error) {
            failed = true;
            if (error instanceof FsError && error.code === 'ENOENT')
              throw new CsvError('INPUT', `FileNotFoundError: [Errno 2] No such file or directory: ${quoteCsvDiagnostic(path, budget)}`);
            throw error;
          } finally { await retireInput(retire, failed); }
        })(), path, budget, readSignal);
      }, options, { signal, budget });
      for await (const bytes of stream) { await writeBytes(stdout.output, bytes, signal); }
      return { exitCode: 0 };
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof CsvError) && !(error instanceof FsError)) throw error;
      const diagnostic = ['ColumnIdentifierError:', 'RequiredHeaderError:', 'StopIteration:', 'TypeError:', 'ValueError:', 'FieldSizeLimitError:', 'FileNotFoundError:'].some(prefix => error.message.startsWith(prefix));
      const text = error instanceof CsvcutArgumentError ? `${usage}csvcut: error: ${error.message}\n`
        : verbose ? `${error.stack ?? error.message}\n`
        : `${diagnostic ? '' : 'csvcut: '}${error.message}\n`;
      if (text.length * 3 <= budget.limits.retainedBytes - budget.accounting.retainedBytes && text.length <= budget.limits.work - budget.accounting.work) {
        budget.charge('retainedBytes', text.length * 3); budget.charge('work', text.length);
        const bytes = new TextEncoder().encode(text);
        if (bytes.length <= budget.limits.outputBytes - budget.accounting.outputBytes) {
          budget.charge('outputBytes', bytes.length); await writeBytes(stderr.output, bytes, signal);
        }
      }
      return { exitCode: error instanceof CsvError && error.code === 'ARGUMENT' ? 2 : 1 };
    } finally { budget.dispose(); }
  });
  try { return await task; }
  finally { try { await cleanup(); } finally { context.signal.throwIfAborted(); } }
}
export function createCsvcutCommand(options: CsvcutCommandOptions = {}): Omit<CommandDefinition, 'execute'> & { readonly execute: (context: CommandContext) => Promise<CsvcutResult> } {
  const configuration = Object.freeze({ ...options, limits: Object.freeze({ ...options.limits }) });
  return Object.freeze({ name: 'csvcut', runtimeIdentity: commandRuntimeIdentity, description: 'Project CSV columns from byte streams',
    execute(context: CommandContext) { return csvcut(context, undefined, configuration); } });
}
export const csvcutCommand = createCsvcutCommand();
export function csvcutCommands(options: CsvcutCommandsOptions = {}): VirtualShellPlugin {
  const commands = createCsvcutCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "csvcut",
    setup(host) {
      for (const command of commands) host.commands.register(command, { replace });
    }
  };
}

export type CsvcutCommandsOptions = CsvcutCommandOptions;

export function createCsvcutCommands(options: CsvcutCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createCsvcutCommand(options)]);
}
