import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  shellValueByteLength,
  isFsError,
  pathOf,
  writeBytes,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface GetconfLimits {
  readonly maxArgumentBytes: number;
}

export interface GetconfCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly processors?: number | undefined;
  readonly variables?: Readonly<Record<string, string | number>> | undefined;
  readonly limits?: Partial<GetconfLimits> | undefined;
}

export type GetconfOptions = GetconfCommandsOptions;

export function settings(options: GetconfCommandsOptions = {}): GetconfLimits {
  const limits: GetconfLimits = {
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const HELP_TEXT = `Usage: getconf [-v specification] variable_name [pathname]
       getconf -a [pathname]

Query system configuration variables in the Sandbox VFS-ish/GNU environment.
`;

const VERSION_TEXT = `getconf (Sandbox VFS-ish/GNU libc) 2.39
`;

const PATH_VARIABLES = new Set([
  "FILESIZEBITS",
  "LINK_MAX",
  "MAX_CANON",
  "MAX_INPUT",
  "NAME_MAX",
  "PATH_MAX",
  "PIPE_BUF",
  "POSIX_ALLOC_SIZE_MIN",
  "POSIX_REC_INCR_XFER_SIZE",
  "POSIX_REC_MAX_XFER_SIZE",
  "POSIX_REC_MIN_XFER_SIZE",
  "POSIX_REC_XFER_ALIGN",
  "SYMLINK_MAX",
  "_POSIX_CHOWN_RESTRICTED",
  "_POSIX_NO_TRUNC",
  "_POSIX_VDISABLE",
]);

const CONFIG: Readonly<Record<string, string | number>> = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  CS_PATH: "/usr/local/bin:/usr/bin:/bin",
  ARG_MAX: "2097152",
  _POSIX_ARG_MAX: "4096",
  NAME_MAX: "255",
  _POSIX_NAME_MAX: "14",
  PATH_MAX: "4096",
  _POSIX_PATH_MAX: "256",
  PAGE_SIZE: "4096",
  PAGESIZE: "4096",
  NPROCESSORS_ONLN: "4",
  _NPROCESSORS_ONLN: "4",
  NPROCESSORS_CONF: "4",
  _NPROCESSORS_CONF: "4",
  CLK_TCK: "100",
  OPEN_MAX: "1024",
  _POSIX_OPEN_MAX: "20",
  CHILD_MAX: "256",
  _POSIX_CHILD_MAX: "25",
  LINE_MAX: "2048",
  _POSIX2_LINE_MAX: "2048",
  PIPE_BUF: "4096",
  _POSIX_PIPE_BUF: "512",
  LINK_MAX: "65000",
  _POSIX_LINK_MAX: "8",
  MAX_CANON: "255",
  _POSIX_MAX_CANON: "255",
  MAX_INPUT: "255",
  _POSIX_MAX_INPUT: "255",
  FILESIZEBITS: "64",
  SYMLINK_MAX: "4095",
  SYMLOOP_MAX: "40",
  _POSIX_SYMLOOP_MAX: "8",
  HOST_NAME_MAX: "64",
  _POSIX_HOST_NAME_MAX: "255",
  LOGIN_NAME_MAX: "256",
  _POSIX_LOGIN_NAME_MAX: "9",
  NGROUPS_MAX: "65536",
  _POSIX_NGROUPS_MAX: "8",
  TZNAME_MAX: "6",
  _POSIX_TZNAME_MAX: "6",
  CHAR_BIT: "8",
  SCHAR_MAX: "127",
  SCHAR_MIN: "-128",
  UCHAR_MAX: "255",
  WORD_BIT: "32",
  LONG_BIT: "64",
  INT_MAX: "2147483647",
  INT_MIN: "-2147483648",
  UINT_MAX: "4294967295",
  LONG_MAX: "9223372036854775807",
  ULONG_MAX: "18446744073709551615",
  LLONG_MAX: "9223372036854775807",
  ULLONG_MAX: "18446744073709551615",
  SSIZE_MAX: "9223372036854775807",
  POSIX_VERSION: "200809",
  _POSIX_VERSION: "200809",
  POSIX2_VERSION: "200809",
  _POSIX2_VERSION: "200809",
  XOPEN_VERSION: "700",
  _XOPEN_VERSION: "700",
  POSIX_V7_LP64_OFF64: "1",
  POSIX_V6_LP64_OFF64: "1",
  XBS5_LP64_OFF64: "1",
  _POSIX_CHOWN_RESTRICTED: "1",
  _POSIX_NO_TRUNC: "1",
  _POSIX_VDISABLE: "0",
  BC_BASE_MAX: "99",
  BC_DIM_MAX: "2048",
  BC_SCALE_MAX: "99",
  BC_STRING_MAX: "1000",
  COLL_WEIGHTS_MAX: "255",
  EXPR_NEST_MAX: "32",
  RE_DUP_MAX: "32767",
  _POSIX_CLOCKRES_MIN: "20000000",
  _POSIX_AIO_LISTIO_MAX: "2",
  _POSIX_AIO_MAX: "1",
  _POSIX_DELAYTIMER_MAX: "32",
  _POSIX_RE_DUP_MAX: "255",
  _POSIX_RTSIG_MAX: "8",
  _POSIX_SEM_NSEMS_MAX: "256",
  _POSIX_SEM_VALUE_MAX: "32767",
  _POSIX_SIGQUEUE_MAX: "32",
  _POSIX_SSIZE_MAX: "32767",
  _POSIX_STREAM_MAX: "8",
  _POSIX_SYMLINK_MAX: "255",
  _POSIX_THREAD_DESTRUCTOR_ITERATIONS: "4",
  _POSIX_THREAD_KEYS_MAX: "128",
  _POSIX_THREAD_THREADS_MAX: "64",
  _POSIX_TIMER_MAX: "32",
  _POSIX_TTY_NAME_MAX: "9",
  _POSIX2_BC_BASE_MAX: "99",
  _POSIX2_BC_DIM_MAX: "2048",
  _POSIX2_BC_SCALE_MAX: "99",
  _POSIX2_BC_STRING_MAX: "1000",
  _POSIX2_CHARCLASS_NAME_MAX: "14",
  _POSIX2_COLL_WEIGHTS_MAX: "2",
  _POSIX2_EXPR_NEST_MAX: "32",
  _POSIX2_RE_DUP_MAX: "255",
  GNU_LIBC_VERSION: "glibc 2.39",
  GNU_LIBPTHREAD_VERSION: "NPTL 2.39",
  LFS_CFLAGS: "-D_LARGEFILE_SOURCE -D_FILE_OFFSET_BITS=64",
  LFS_LDFLAGS: "",
  LFS_LIBS: "",
};

// Object header and key/value reference slots; configured strings remain borrowed.
const CONFIG_BYTES = 64 + Object.keys(CONFIG).length * 16;

function checkBudget(context: CommandContext): void {
  context.signal.throwIfAborted();
  context.checkBudget?.();
}

function utf8Length(value: string, context: CommandContext): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    checkBudget(context);
    const code = value.codePointAt(i)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (code >= 0x10000) i++;
  }
  return bytes;
}

async function writeValue(context: CommandContext, value: string | number, name?: string): Promise<void> {
  checkBudget(context);
  // Number#toString uses at most 25 UTF-16 code units, including sign/exponent.
  const releaseNumber = typeof value === "number" ? context.memoryBudget?.reserve(25 * 2) : undefined;
  try {
    const text = typeof value === "string" ? value : String(value);
    const nameBytes = name === undefined ? 0 : utf8Length(name, context);
    const padding = name === undefined ? 0 : Math.max(0, 35 - name.length);
    const length = nameBytes + padding + utf8Length(text, context) + 1;
    const release = context.memoryBudget?.reserve(length);
    try {
      checkBudget(context);
      const bytes = new Uint8Array(length);
      const encoder = new TextEncoder();
      if (name !== undefined) encoder.encodeInto(name, bytes);
      bytes.fill(32, nameBytes, nameBytes + padding);
      encoder.encodeInto(text, bytes.subarray(nameBytes + padding));
      bytes[length - 1] = 10;
      checkBudget(context);
      await writeBytes(context.stdout, bytes, context.signal);
      checkBudget(context);
    } finally { release?.(); }
  } finally { releaseNumber?.(); }
}

export function createGetconfCommand(options: GetconfCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "getconf",
    description: "Query POSIX and GNU system configuration variables",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      checkBudget(context);
      const argumentValues = context.argumentValues === undefined ? undefined : getCommandArguments(context);
      if (limits.maxArgumentBytes !== Infinity) {
        let argBytes = 0;
        for (let index = 0; index < context.args.length; index++) {
          checkBudget(context);
          const value = argumentValues?.values[index];
          if (value !== undefined && typeof value !== "string") {
            argBytes += shellValueByteLength(value);
            if (argBytes > limits.maxArgumentBytes) {
              await writeBytes(context.stderr, new TextEncoder().encode("getconf: argument budget exceeded\n"), context.signal);
              return { exitCode: 1 };
            }
            continue;
          }
          const arg = context.args[index]!;
          for (let i = 0; i < arg.length; i++) {
            checkBudget(context);
            const code = arg.codePointAt(i)!;
            argBytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
            if (argBytes > limits.maxArgumentBytes) {
              await writeBytes(context.stderr, new TextEncoder().encode("getconf: argument budget exceeded\n"), context.signal);
              return { exitCode: 1 };
            }
            if (code >= 0x10000) i++;
          }
        }
      }

      let allMode = false;
      const operands: string[] = [];
      let variableIndex = -1;
      let endOfOptions = false;

      for (let i = 0; i < context.args.length; i++) {
        checkBudget(context);
        const arg = context.args[i]!;
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
          continue;
        }
        if (!endOfOptions && arg === "--help") {
          await writeBytes(context.stdout, new TextEncoder().encode(HELP_TEXT), context.signal);
          return { exitCode: 0 };
        }
        if (!endOfOptions && arg === "--version") {
          await writeBytes(context.stdout, new TextEncoder().encode(VERSION_TEXT), context.signal);
          return { exitCode: 0 };
        }
        if (!endOfOptions && arg === "-a") {
          allMode = true;
          continue;
        }
        if (!endOfOptions && arg.startsWith("-v")) {
          const spec = arg.length > 2 ? arg.slice(2) : context.args[++i];
          if (spec === undefined) {
            await writeBytes(context.stderr, new TextEncoder().encode("getconf: option requires an argument -- 'v'\n"), context.signal);
            return { exitCode: 1 };
          }
          const prefix = ["POSIX_V7_", "POSIX_V6_", "XBS5_"].find(value => spec.startsWith(value));
          const model = prefix === undefined ? "" : spec.slice(prefix.length);
          if (!["LP64_OFF64", "ILP32_OFF32", "ILP32_OFFBIG", "LPBIG_OFFBIG"].includes(model)) {
            await writeBytes(context.stderr, new TextEncoder().encode(`getconf: unknown specification "${spec}"\n`), context.signal);
            return { exitCode: 2 };
          }
          if (model !== "LP64_OFF64") {
            await writeBytes(context.stderr, new TextEncoder().encode(`getconf: unsupported specification "${spec}"\n`), context.signal);
            return { exitCode: 2 };
          }
          continue;
        }
        if (!endOfOptions && arg.startsWith("-")) {
          await writeBytes(context.stderr, new TextEncoder().encode(`getconf: invalid option -- '${arg[1] ?? ""}'\n`), context.signal);
          return { exitCode: 1 };
        }
        if (operands.length === 0) variableIndex = i;
        operands.push(arg);
      }

      checkBudget(context);
      let tableBytes = CONFIG_BYTES;
      for (const name in options.variables) {
        checkBudget(context);
        if (Object.hasOwn(options.variables, name) && !Object.hasOwn(CONFIG, name)) tableBytes += 16;
      }
      checkBudget(context);
      const releaseTable = context.memoryBudget?.reserve(tableBytes);
      try {
        checkBudget(context);
        const table = { ...CONFIG };
        for (const name in options.variables) {
          checkBudget(context);
          if (!Object.hasOwn(options.variables, name)) continue;
          Object.defineProperty(table, name, {
            value: options.variables[name], enumerable: true, configurable: true, writable: true,
          });
        }
        checkBudget(context);
        if (options.processors !== undefined) {
          for (const name of ["NPROCESSORS_ONLN", "_NPROCESSORS_ONLN", "NPROCESSORS_CONF", "_NPROCESSORS_CONF"]) {
            if (!options.variables || !Object.hasOwn(options.variables, name)) table[name] = options.processors;
          }
        }

        if (allMode && operands.length > 1) {
          await writeBytes(context.stderr, new TextEncoder().encode("getconf: too many arguments\n"), context.signal);
          return { exitCode: 1 };
        }
        if (!allMode && (operands.length === 0 || operands.length > 2)) {
          await writeBytes(context.stderr, new TextEncoder().encode(HELP_TEXT), context.signal);
          return { exitCode: 1 };
        }

        const varName = operands[0] ?? "";
        let normalized = ["_CS_", "_PC_", "_SC_"].some(prefix => varName.startsWith(prefix))
          ? varName.slice(4)
          : varName;
        if (PATH_VARIABLES.has(`_POSIX_${normalized}`)) normalized = `_POSIX_${normalized}`;
        if (["_POSIX_V7_LP64_OFF64", "_POSIX_V6_LP64_OFF64", "_XBS5_LP64_OFF64"].includes(normalized)) {
          normalized = normalized.slice(1);
        }
        if (["POSIX2_BC_BASE_MAX", "POSIX2_BC_DIM_MAX", "POSIX2_BC_SCALE_MAX",
          "POSIX2_BC_STRING_MAX", "POSIX2_EXPR_NEST_MAX", "POSIX2_LINE_MAX"].includes(normalized)) {
          normalized = `_${normalized}`;
        }
        if (normalized === "LOGNAME_MAX") normalized = "LOGIN_NAME_MAX";
        if (normalized === "VERSION") normalized = "_POSIX_VERSION";
        if (normalized === "V6_LP64_OFF64" || normalized === "V7_LP64_OFF64") normalized = `POSIX_${normalized}`;
        const isPathVariable = PATH_VARIABLES.has(normalized);
        const pathArg = operands[allMode ? 0 : 1];

        let value = Object.hasOwn(table, varName) ? table[varName]
          : Object.hasOwn(table, normalized) ? table[normalized] : undefined;
        // Only replacement-containing byte names can have a lossy text projection.
        if (!allMode && value !== undefined && argumentValues !== undefined
          && typeof argumentValues.values[variableIndex] !== "string" && varName.includes("\ufffd")) {
          const bytes = argumentValues.bytes(variableIndex)!;
          try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
          catch { value = undefined; }
        }
        if (!allMode && value === undefined) {
          await writeBytes(context.stderr, new TextEncoder().encode(`getconf: Unrecognized variable \`${varName}'\n`), context.signal);
          return { exitCode: 2 };
        }

        if (!allMode) {
          if (pathArg !== undefined && !isPathVariable) {
            await writeBytes(context.stderr, new TextEncoder().encode(`getconf: ${varName} does not accept a pathname\n`), context.signal);
            return { exitCode: 1 };
          }
          if (pathArg === undefined && isPathVariable && normalized !== "NAME_MAX" && normalized !== "PATH_MAX" && normalized !== "PIPE_BUF") {
            // NAME_MAX, PATH_MAX, and PIPE_BUF retain optional pathnames for convenience.
            await writeBytes(context.stderr, new TextEncoder().encode(`getconf: ${varName} requires a pathname\n`), context.signal);
            return { exitCode: 1 };
          }
        }

        if (pathArg !== undefined) {
          try {
            await statFusePath(context.fs, pathOf(context, pathArg), { signal: context.signal });
            context.signal.throwIfAborted();
          } catch (error) {
            context.signal.throwIfAborted();
            if (!isFsError(error)) throw error;
            const descriptions: Partial<Record<typeof error.code, string>> = {
              ENOENT: "No such file or directory", ENOTDIR: "Not a directory",
              EACCES: "Permission denied", EPERM: "Operation not permitted", EIO: "Input/output error",
              ELOOP: "Too many levels of symbolic links", ENAMETOOLONG: "File name too long",
            };
            await writeBytes(context.stderr, new TextEncoder().encode(`getconf: pathconf: ${pathArg}: ${descriptions[error.code] ?? error.message}\n`), context.signal);
            return { exitCode: 3 };
          }
        }

        if (allMode) {
          for (const name in table) {
            checkBudget(context);
            if (Object.hasOwn(table, name)) await writeValue(context, table[name]!, name);
          }
          return { exitCode: 0 };
        }

        await writeValue(context, value!);
        return { exitCode: 0 };
      } finally { releaseTable?.(); }
    },
  };
}

export function createGetconfCommands(options: GetconfCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createGetconfCommand(options)]);
}

export function getconfCommands(options: GetconfCommandsOptions = {}): VirtualShellPlugin {
  const commands = createGetconfCommands(options);
  return {
    name: "getconf-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) {
            throw new Error(`Command already registered: ${command.name}`);
          }
        }
      }
      for (const command of commands) {
        host.commands.register(command, { replace: options.replace ?? false });
      }
    },
  };
}
