import {scopeFuseFileSystem, readFuseFileStream, statFusePath, readFuseFile, writeFuseFile, removeFusePath} from "@poe-code/safe-fs/core";
import {isTemporaryWrite} from "./readonly.js";
import {readFsdir} from "./fsdir.js";
import {runCooperatively, runSynchronously} from "./execution.js";
import {schemaSelection, schemaLine, schemaIdentifier} from "./schema.js";
import {formatQueryParts, type QueryOutputOptions} from "./query-output.js";
import {encodeOutput, formatSqlQuote, parameterList, publishSqliteOutput, sqlQuoteParts} from "./stream-output.js";
import {decodeSqlText, encodeSqlText} from "./text-bytes.js";
import { CsvRows } from "./csv-rows.js";
import { retainInput } from "./retained-input.js";
import { stagedScriptLines } from "./script-lines.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import {
  commandRuntimeIdentity,
  writeText,
  writeBytes,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin
} from "safe-bash-contracts";
import {
  SqliteDatabase, SqliteConstraintError,
  matchLike,
  splitSqlStatements, isSqlComplete, tokenizeSql,
  type QueryResultSet,
  type SqlValue
} from "./engine.js";

const parameterUsage = ".parameter CMD ...       Manage SQL parameter bindings\n   clear                   Erase all bindings\n   init                    Initialize the TEMP table that holds bindings\n   list                    List the current parameter bindings\n   set PARAMETER VALUE     Given SQL parameter PARAMETER a value of VALUE\n                           PARAMETER should start with one of: $ : @ ?\n   unset PARAMETER         Remove PARAMETER from the binding table\n";

function formatCatalogNames(names: string[]): string {
  const filtered = names.sort();
  if (filtered.length === 0) return "";
  const maxLen = Math.max(...filtered.map(name => name.length));
  const nCol = Math.max(1, Math.floor(79 / (maxLen + 2)));
  const nRow = Math.ceil(filtered.length / nCol);
  const rows: string[] = [];
  for (let r = 0; r < nRow; r += 1) {
    const cells: string[] = [];
    for (let c = 0; c < nCol; c += 1) {
      const name = filtered[c * nRow + r];
      if (name !== undefined) cells.push(name.padEnd(maxLen, " "));
    }
    rows.push(cells.join("  "));
  }
  return `${rows.join("\n")}\n`;
}

// SQLite prepares VALUES(key, value), stopping at the first statement. Validate
// that tuple boundary before evaluating the value without modifying user tables.
function parameterExpression(value: string): string {
  const statement = splitSqlStatements(`(${value})`)[0] ?? "";
  const tokens = tokenizeSql(statement);
  let depth = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.raw === "(") depth += 1;
    else if (token.raw === ")") {
      depth -= 1;
      if (depth === 0 && index === tokens.length - 1) {
        const expression = tokens.slice(1, index);
        if (expression[0]?.type === "word" && ["SELECT", "WITH", "VALUES"].includes(expression[0].value.toUpperCase())) break;
        return `SELECT (${expression.map(token => token.raw).join(" ")})`;
      }
      if (depth <= 0) break;
    } else if (depth === 1 && token.raw === ",") break;
  }
  throw new Error("invalid parameter assignment expression");
}

function parseDumpOptions(parts: string[]) {
  const options = new Set<string>();
  const patterns: string[] = [];
  for (const part of parts.slice(1)) {
    if (part.startsWith("-")) {
      const option = part.startsWith("--") ? part.slice(2) : part.slice(1);
      if (!["data-only", "preserve-rowids", "nosys", "newlines"].includes(option)) {
        throw new Error(`unknown option: ${part}`);
      }
      options.add(option);
    } else patterns.push(part);
  }
  return {
    dataOnly: options.has("data-only"),
    preserveRowids: options.has("preserve-rowids"),
    noSys: options.has("nosys"),
    newlines: options.has("newlines"),
    all: patterns.length === 0,
    matches: (name: string) => !(options.has("nosys") && name.toLowerCase().startsWith("sqlite_")) &&
      (patterns.length === 0 || patterns.some(pattern => matchLike(name, pattern, true)))
  };
}

function dumpRowid(columns: string[], sql: string): string | undefined {
  const tokens = tokenizeSql(sql);
  if (tokens.some((token, index) => token.value.toUpperCase() === "WITHOUT" && tokens[index + 1]?.value.toUpperCase() === "ROWID")) return undefined;
  return ["rowid", "_rowid_", "oid"].find(alias => !columns.some(column => column.toLowerCase() === alias));
}

// Register virtual tables without invoking their module, which would create the
// shadow tables before the dump restores them.
function virtualTableDump(name: string, sql: string): string | undefined {
  const tokens = tokenizeSql(sql);
  if (tokens[0]?.value.toUpperCase() !== "CREATE" || tokens[1]?.value.toUpperCase() !== "VIRTUAL") return undefined;
  return "PRAGMA writable_schema=ON;\n" +
    `INSERT INTO sqlite_master(type,name,tbl_name,rootpage,sql) VALUES('table',${formatSqlQuote(name)},${formatSqlQuote(name)},0,${formatSqlQuote(sql)});\n` +
    "PRAGMA writable_schema=OFF;\n";
}

function importedVirtualTableDumps(db: SqliteEngineInstance): Map<string, string> {
  const dumps = new Map<string, string>();
  if (db instanceof SqliteDatabase) {
    for (const entry of db.loadedMaster ?? []) {
      if (entry.type !== "table" || !entry.sql || db.tables.get(entry.name)?.rtree) continue;
      const dump = virtualTableDump(entry.name, entry.sql);
      if (dump) dumps.set(entry.name, dump);
    }
  }
  return dumps;
}

export interface Sqlite3Limits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxRows: number;
}

export interface SqliteEngineInstance {
  executeStatementAsync?(sql: string, signal: AbortSignal, positionalParams?: SqlValue[]): Promise<QueryResultSet | null>;
  executeStatement?(sql: string, positionalParams?: SqlValue[]): Promise<QueryResultSet | null> | QueryResultSet | null;
  exec?(sql: string, positionalParams?: SqlValue[]): Promise<QueryResultSet[]> | QueryResultSet[];
  loadFromBytes?(bytes: Uint8Array): Promise<void> | void;
  serializeToBytes?(): Promise<Uint8Array> | Uint8Array;
  readonly tables?: Map<string, { name: string; sql: string; temporary?: boolean; columns: { name: string; generatedExpr?: string | undefined }[]; rows: { data: Record<string, SqlValue>; rowid?: number | bigint }[] }> | undefined;
  readonly indexes?: Map<string, { name: string; tableName: string; sql: string; temporary?: boolean }> | undefined;
  readonly views?: Map<string, { name: string; sql: string; temporary?: boolean }> | undefined;
  readonly triggers?: Map<string, { name: string; tableName: string; sql: string; temporary?: boolean }> | undefined;
  readonly parameters?: Map<string, SqlValue> | undefined;
  readonly inTransaction?: boolean | undefined;
  readonly lastChanges?: number | undefined;
  readonly totalChanges?: number | undefined;
  findTable?(name: string): { name: string; sql: string; temporary?: boolean; columns: { name: string; generatedExpr?: string | undefined }[]; rows: { data: Record<string, SqlValue>; rowid?: number | bigint }[] } | undefined;
}

export interface CloudflareSqlStorageCursor {
  readonly columnNames?: readonly string[] | undefined;
  raw?(): Iterable<readonly unknown[]>;
  toArray?(): readonly Record<string, unknown>[];
  [Symbol.iterator]?(): Iterator<Record<string, unknown>>;
}

export interface CloudflareSqlStorage {
  exec(query: string, ...bindings: unknown[]): CloudflareSqlStorageCursor | Promise<CloudflareSqlStorageCursor>;
}

export interface CloudflareD1PreparedStatement {
  bind?(...values: unknown[]): CloudflareD1PreparedStatement;
  raw?(options?: { columnNames?: boolean }): Promise<unknown[][]>;
  all?(): Promise<{ results?: Record<string, unknown>[] }>;
  run?(): Promise<unknown>;
}

export interface CloudflareD1Database {
  prepare(query: string): CloudflareD1PreparedStatement;
}

export type InjectableSqliteEngine =
  | SqliteEngineInstance
  | CloudflareSqlStorage
  | CloudflareD1Database;

export type SqliteEngineFactory = (options: {
  readonly dbPath: string;
  readonly readonly: boolean;
  readonly context: CommandContext;
}) => Promise<InjectableSqliteEngine> | InjectableSqliteEngine;

export interface Sqlite3CommandsOptions {
  readonly replace?: boolean | undefined;
  readonly limits?: Partial<Sqlite3Limits> | undefined;
  readonly engine?: SqliteEngineFactory | InjectableSqliteEngine | undefined;
}

export type Sqlite3Options = Sqlite3CommandsOptions;

type OutputMode = QueryOutputOptions["mode"];

interface CliSessionState extends QueryOutputOptions {
  headersExplicit: boolean;
  bail: boolean;
  echo: boolean;
  changes: boolean;
  readonly: boolean;
  outputFile: string | null;
  dbPath: string;
  dirty: boolean;
  exitRequested: boolean;
  exitCode: number;
}

function setOutputMode(state: CliSessionState, mode: string, argument?: string): void {
  if (!["list", "csv", "column", "line", "json", "tabs", "html", "markdown", "box", "table", "quote", "ascii", "insert", "tcl"].includes(mode)) {
    throw new Error("mode should be one of: ascii box column csv html insert json line list markdown quote table tabs tcl");
  }
  state.mode = mode as OutputMode;
  switch (mode) {
    case "list":
      state.colSeparator = "|";
      state.rowSeparator = "\n";
      break;
    case "tcl":
      state.colSeparator = " ";
      state.rowSeparator = "\n";
      break;
    case "csv":
      state.colSeparator = ",";
      state.rowSeparator = "\r\n";
      break;
    case "tabs":
      state.colSeparator = "\t";
      break;
    case "ascii":
      state.colSeparator = "\x1f";
      state.rowSeparator = "\x1e";
      break;
    case "quote":
      state.colSeparator = ",";
      state.rowSeparator = "\n";
      break;
    case "column":
      if (!state.headersExplicit) state.showHeaders = true;
      state.rowSeparator = "\n";
      break;
    case "line":
      state.rowSeparator = "\n";
      break;
    case "insert":
      if (argument) state.insertTable = argument;
      break;
  }
}

const textEncoder = new TextEncoder();

async function vfsExists(fs: CommandContext["fs"], path: string): Promise<boolean> {
  try {
    await statFusePath(fs, path);
    return true;
  } catch {
    return false;
  }
}

function resolveVfsPath(cwd: string, p: string): string {
  if (!p || p === ":memory:") {
    return ":memory:";
  }
  if (p.startsWith("/")) {
    return p;
  }
  return `${cwd === "/" ? "" : cwd}/${p}`;
}


function parseSqliteBoolean(argument: string): boolean | undefined {
  const word = argument.toLowerCase();
  if (word === "on" || word === "yes") return true;
  if (word === "off" || word === "no") return false;
  if (!argument) return undefined;
  const hexadecimal = argument.startsWith("0x");
  const radix = hexadecimal ? 16n : 10n;
  const maximum = hexadecimal ? 0xffffffffffffffffn : 0x7fffffffffffffffn;
  let value = 0n;
  let overflow = false;
  for (let offset = hexadecimal ? 2 : 0; offset < argument.length; offset++) {
    const digit = "0123456789abcdef".indexOf(argument[offset]!.toLowerCase());
    if (digit < 0 || digit >= Number(radix)) return undefined;
    if (!overflow) {
      value = value * radix + BigInt(digit);
      overflow = value > maximum;
    }
  }
  // SQLite clamps 64-bit overflow before converting the result to 32 bits.
  return overflow || BigInt.asUintN(32, value) !== 0n;
}

function parseSqliteExitCode(argument: string): number | undefined {
  const negative = argument.startsWith("-");
  let offset = negative || argument.startsWith("+") ? 1 : 0;
  const hexadecimal = argument.startsWith("0x", offset);
  if (hexadecimal) offset += 2;
  const radix = hexadecimal ? 16n : 10n;
  const maximum = hexadecimal ? 0xffffffffffffffffn : 0x7fffffffffffffffn;
  let value = 0n;
  for (; offset < argument.length; offset++) {
    const digit = "0123456789abcdef".indexOf(argument[offset]!.toLowerCase());
    if (digit < 0 || digit >= Number(radix)) break;
    value = value * radix + BigInt(digit);
    if (value > maximum) return negative ? undefined : 255;
  }
  const suffix = argument.slice(offset).toLowerCase();
  const multipliers: Record<string, bigint> = {k: 1000n, kb: 1000n, kib: 1024n, m: 1000000n, mb: 1000000n, mib: 1048576n, g: 1000000000n, gb: 1000000000n, gib: 1073741824n};
  const multiplier = Object.hasOwn(multipliers, suffix) ? multipliers[suffix] : undefined;
  if (multiplier !== undefined) {
    value *= multiplier;
    if (value > 0x7fffffffffffffffn) return negative ? undefined : 255;
  }
  if (negative) {
    if (value > 0x7fffffffffffffffn) return undefined;
    value = -value;
  }
  return BigInt.asIntN(32, value) === 0n ? undefined : Number(BigInt.asUintN(8, value));
}

function coerceInjectedSqlValue(v: unknown): SqlValue {
  if (v === null || v === undefined) {
    return null;
  }
  if (
    typeof v === "number" ||
    typeof v === "bigint" ||
    typeof v === "string" ||
    v instanceof Number ||
    v instanceof Uint8Array
  ) {
    return v;
  }
  if (typeof v === "boolean") {
    return v ? 1 : 0;
  }
  if (v instanceof ArrayBuffer) {
    return new Uint8Array(v);
  }
  if (ArrayBuffer.isView(v)) {
    return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  }
  return String(v);
}

function normalizeInjectedEngine(raw: InjectableSqliteEngine): SqliteEngineInstance {
  const candidate = raw as SqliteEngineInstance & Partial<CloudflareD1Database> & Partial<CloudflareSqlStorage>;
  if (typeof candidate.executeStatement === "function") {
    return candidate;
  }
  if (typeof candidate.prepare === "function") {
    const d1 = candidate as CloudflareD1Database;
    return {
      async executeStatement(sql: string, positionalParams?: SqlValue[]): Promise<QueryResultSet | null> {
        let stmt = d1.prepare(sql);
        if (positionalParams && positionalParams.length > 0 && typeof stmt.bind === "function") {
          stmt = stmt.bind(...positionalParams);
        }
        const isReturningOrQuery = /^\s*(SELECT|PRAGMA|WITH|VALUES|EXPLAIN)\b|\bRETURNING\b/i.test(sql);
        if (!isReturningOrQuery && typeof stmt.run === "function") {
          await stmt.run();
          return null;
        }
        if (typeof stmt.raw === "function") {
          const rawRows = await stmt.raw({ columnNames: true });
          if (!Array.isArray(rawRows) || rawRows.length === 0) {
            return { columns: [], rows: [] };
          }
          const first = rawRows[0];
          if (Array.isArray(first) && first.every((c) => typeof c === "string")) {
            const columns = first as string[];
            const rows = rawRows.slice(1).map((r) => (Array.isArray(r) ? r.map(coerceInjectedSqlValue) : []));
            return { columns, rows };
          }
        }
        if (typeof stmt.all === "function") {
          const res = await stmt.all();
          const objs = res?.results ?? [];
          if (objs.length === 0) {
            return { columns: [], rows: [] };
          }
          const columns = Object.keys(objs[0]!);
          const rows = objs.map((o) => columns.map((c) => coerceInjectedSqlValue(o[c])));
          return { columns, rows };
        }
        if (typeof stmt.run === "function") {
          await stmt.run();
        }
        return null;
      }
    };
  }
  if (typeof candidate.exec === "function") {
    return {
      ...candidate,
      async executeStatement(sql: string, positionalParams?: SqlValue[]): Promise<QueryResultSet | null> {
        const ret = await (candidate.exec as (...a: unknown[]) => unknown)(sql, ...(positionalParams ?? []));
        if (ret === null || ret === undefined) {
          return null;
        }
        if (Array.isArray(ret)) {
          const sets = ret as QueryResultSet[];
          return sets[sets.length - 1] ?? null;
        }
        const cursor = ret as CloudflareSqlStorageCursor;
        if (Array.isArray(cursor.columnNames) && typeof cursor.raw === "function") {
          const columns = [...cursor.columnNames];
          const rows = Array.from(cursor.raw(), (r) => Array.from(r, coerceInjectedSqlValue));
          return columns.length === 0 && rows.length === 0 ? null : { columns, rows };
        }
        if (typeof cursor.toArray === "function") {
          const objs = cursor.toArray();
          const columns = Array.isArray(cursor.columnNames)
            ? [...cursor.columnNames]
            : objs.length > 0
              ? Object.keys(objs[0]!)
              : [];
          const rows = objs.map((o) => columns.map((c) => coerceInjectedSqlValue(o[c])));
          return columns.length === 0 && rows.length === 0 ? null : { columns, rows };
        }
        if (typeof cursor[Symbol.iterator] === "function") {
          const objs = Array.from(cursor as Iterable<Record<string, unknown>>);
          const columns = Array.isArray(cursor.columnNames)
            ? [...cursor.columnNames]
            : objs.length > 0
              ? Object.keys(objs[0]!)
              : [];
          const rows = objs.map((o) => columns.map((c) => coerceInjectedSqlValue(o[c])));
          return columns.length === 0 && rows.length === 0 ? null : { columns, rows };
        }
        return null;
      }
    };
  }
  return candidate;
}

function splitDotCommandArgs(line: string): string[] {
  const bytes = encodeSqlText(line);
  const args: string[] = [];
  const isSpace = (byte: number) => byte === 32 || (byte >= 9 && byte <= 13);
  let end = bytes.indexOf(0);
  if (end < 0) end = bytes.length;
  while (end > 0 && isSpace(bytes[end - 1]!)) end--;
  if (bytes[end - 1] === 59) {
    end--;
    while (end > 0 && isSpace(bytes[end - 1]!)) end--;
  }
  let i = 0;
  while (i < end) {
    while (i < end && isSpace(bytes[i]!)) i++;
    if (i === end) break;
    const quote = bytes[i] === 34 || bytes[i] === 39 ? bytes[i++]! : 0;
    const start = i;
    while (i < end && (quote ? bytes[i] !== quote : !isSpace(bytes[i]!))) {
      if (quote === 34 && bytes[i] === 92 && i + 1 < end) i++;
      i++;
    }
    const stop = i;
    if (i < end) i++;
    let written = start;
    for (let read = start; read < stop; read++) {
      let byte = bytes[read]!;
      // Only double quotes resolve escapes, and numeric escapes are raw bytes.
      if (quote === 34 && byte === 92 && read + 1 < stop) {
        byte = bytes[++read]!;
        switch (byte) {
          case 97: byte = 7; break;  // a
          case 98: byte = 8; break;  // b
          case 116: byte = 9; break; // t
          case 110: byte = 10; break; // n
          case 118: byte = 11; break; // v
          case 102: byte = 12; break; // f
          case 114: byte = 13; break; // r
          case 120: { // x: at most two hex digits; no digits resolves to NUL.
            byte = 0;
            for (let count = 0; count < 2 && read + 1 < stop; count++) {
              const next = bytes[read + 1]!;
              const digit = next >= 48 && next <= 57 ? next - 48
                : next >= 65 && next <= 70 ? next - 55
                : next >= 97 && next <= 102 ? next - 87 : -1;
              if (digit < 0) break;
              byte = byte * 16 + digit;
              read++;
            }
            break;
          }
          default:
            if (byte >= 48 && byte <= 55) {
              byte -= 48;
              for (let count = 1; count < 3 && read + 1 < stop; count++) {
                const next = bytes[read + 1]!;
                if (next < 48 || next > 55) break;
                byte = (byte * 8 + next - 48) & 255;
                read++;
              }
            }
        }
      }
      bytes[written++] = byte;
    }
    const value = bytes.subarray(start, written);
    const nul = value.indexOf(0);
    args.push(decodeSqlText(nul < 0 ? value : value.subarray(0, nul)));
  }
  return args;
}

function isMutatingStatement(sql: string): boolean {
  const tokens = tokenizeSql(sql);
  let depth = 0;
  for (const token of tokens) {
    if (token.type === "punct" && token.value === "(") { depth++; continue; }
    if (token.type === "punct" && token.value === ")") { depth--; continue; }
    if (depth !== 0 || token.type !== "word") continue;
    const word = token.value.toUpperCase();
    if (["CREATE", "DROP", "ALTER", "INSERT", "REPLACE", "UPDATE", "DELETE", "VACUUM", "REINDEX", "ANALYZE"].includes(word)) return true;
    if (word === "PRAGMA") return tokens.some((item) => item.value === "=" || item.value === "(");
    if (["SELECT", "VALUES", "EXPLAIN"].includes(word)) return false;
  }
  return false;
}

export const settings = {
  commandName: "sqlite3",
  limits: {
    maxInputBytes: Infinity,
    maxOutputBytes: Infinity,
    maxRows: Infinity
  } satisfies Sqlite3Limits
} as const;

export function createSqlite3Command(options: Sqlite3CommandsOptions = {}): CommandDefinition {
  const limits = { ...settings.limits, ...options.limits };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) {
      throw new RangeError(`${name} must be a nonnegative safe integer or Infinity`);
    }
  }
  return {
    name: settings.commandName,
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    context.registerCleanup?.(() => fs.destroy());
    context = {...context, fs};
    try {
    const state: CliSessionState = {
      mode: "list",
      insertTable: "table",
      showHeaders: false,
      headersExplicit: false,
      colSeparator: "|",
      rowSeparator: "\n",
      nullValue: "",
      bail: false,
      echo: false,
      changes: false,
      readonly: false,
      widths: [],
      outputFile: null,
      dbPath: ":memory:",
      dirty: false,
      exitRequested: false,
      exitCode: 0
    };

    let inputBytes = 0;
    let outputBytes = 0;
    let limitExceeded = false;
    const enforceLimit = (name: keyof Sqlite3Limits, size: number | bigint) => {
      if (size > limits[name]) {
        limitExceeded = true;
        state.exitRequested = true;
        throw new RangeError(`${name} limit exceeded`);
      }
    };
    const readInputFile = async (path: string): Promise<Uint8Array> => {
      const remaining = limits.maxInputBytes - inputBytes;
      enforceLimit("maxInputBytes", BigInt(inputBytes) + (await statFusePath(context.fs, path, {signal: context.signal})).size);
      const bytes = await readFuseFile(context.fs, path, { ...(remaining === Infinity ? {} : { maxBytes: remaining }), signal: context.signal });
      inputBytes += bytes.byteLength;
      enforceLimit("maxInputBytes", inputBytes);
      return bytes;
    };
    const checkTableRows = (engine: SqliteEngineInstance) => {
      let rows = 0;
      for (const table of engine.tables?.values() ?? []) {
        rows += table.rows.length;
        enforceLimit("maxRows", rows);
      }
    };
    const countOutput = (bytes: number) => {
      enforceLimit("maxOutputBytes", outputBytes + bytes);
      outputBytes += bytes;
    };

    const writeStdout = async (text: string) => {
      countOutput(textEncoder.encode(text).byteLength);
      await writeText(context.stdout, text);
    };

    try {
    const preCommands: string[] = [];
    let initFile: string | null = null;
    const positional: string[] = [];

    const args = context.args;
    let i = 0;
    while (i < args.length) {
      const arg = args[i]!;
      if (arg === "--") {
        positional.push(...args.slice(i + 1));
        break;
      }
      if (arg === "-version" || arg === "--version") {
        await writeStdout(
          "3.45.0 2024-01-15 17:01:13 1066602b2b1976fe58b5150777cced894af17c803e068f5918390d6915b46e1d\n"
        );
        return { exitCode: 0 };
      }
      if (arg === "-help" || arg === "--help") {
        await writeStdout(
          "Usage: sqlite3 [OPTIONS] FILENAME [SQL]\nOptions:\n  -bail                stop after hitting an error\n  -batch               force batch I/O\n  -box                 set output mode to 'box'\n  -column              set output mode to 'column'\n  -cmd COMMAND         run \"COMMAND\" before reading stdin\n  -csv                 set output mode to 'csv'\n  -echo                print inputs before execution\n  -header              turn headers on\n  -noheader            turn headers off\n  -html                set output mode to HTML\n  -init FILENAME       read/process named file\n  -json                set output mode to 'json'\n  -line                set output mode to 'line'\n  -list                set output mode to 'list'\n  -markdown            set output mode to 'markdown'\n  -nullvalue TEXT      set text string for NULL values\n  -quote               set output mode to 'quote'\n  -readonly            open the database read-only\n  -separator SEP       set output column separator\n  -table               set output mode to 'table'\n  -tabs                set output mode to 'tabs'\n  -version             show SQLite version\n"
        );
        return { exitCode: 0 };
      }
      if (arg === "-csv" || arg === "--csv") {
        state.mode = "csv";
        state.colSeparator = ",";
      } else if (arg === "-json" || arg === "--json") {
        state.mode = "json";
      } else if (arg === "-line" || arg === "--line") {
        state.mode = "line";
      } else if (arg === "-list" || arg === "--list") {
        state.mode = "list";
        state.colSeparator = "|";
      } else if (arg === "-column" || arg === "--column") {
        state.mode = "column";
      } else if (arg === "-table" || arg === "--table") {
        state.mode = "table";
      } else if (arg === "-box" || arg === "--box") {
        state.mode = "box";
      } else if (arg === "-markdown" || arg === "--markdown") {
        state.mode = "markdown";
      } else if (arg === "-quote" || arg === "--quote") {
        state.mode = "quote";
      } else if (arg === "-tabs" || arg === "--tabs") {
        state.mode = "tabs";
        state.colSeparator = "\t";
      } else if (arg === "-html" || arg === "--html") {
        state.mode = "html";
      } else if (arg === "-ascii" || arg === "--ascii") {
        state.mode = "ascii";
        state.colSeparator = "\x1f";
        state.rowSeparator = "\x1e";
      } else if (arg === "-header" || arg === "--header") {
        state.headersExplicit = true;
        state.showHeaders = true;
      } else if (arg === "-noheader" || arg === "--noheader") {
        state.showHeaders = false;
        state.headersExplicit = true;
      } else if (arg === "-bail" || arg === "--bail") {
        state.bail = true;
      } else if (arg === "-echo" || arg === "--echo") {
        state.echo = true;
      } else if (arg === "-readonly" || arg === "--readonly") {
        state.readonly = true;
      } else if (arg === "-batch" || arg === "--batch" || arg === "-interactive" || arg === "--interactive") {
        // Accepted flags
      } else if (arg === "-separator" || arg === "--separator") {
        state.colSeparator = args[i + 1] ?? "|";
        i += 1;
      } else if (arg === "-nullvalue" || arg === "--nullvalue") {
        state.nullValue = args[i + 1] ?? "";
        i += 1;
      } else if (arg === "-cmd" || arg === "--cmd") {
        if (args[i + 1] !== undefined) {
          preCommands.push(args[i + 1]!);
        }
        i += 1;
      } else if (arg === "-init" || arg === "--init") {
        initFile = args[i + 1] ?? null;
        i += 1;
      } else if (arg.startsWith("-") && positional.length === 0) {
        await writeText(context.stderr, `sqlite3: Error: unknown option: ${arg}\n`);
        return { exitCode: 1 };
      } else {
        positional.push(arg);
      }
      i += 1;
    }

    let dbFilename = positional[0] ?? ":memory:";
    if (positional.length > 0 && positional[0] !== "") {
      state.dbPath = resolveVfsPath(context.cwd, positional[0]!);
    }

    const createDbInstance = async (dbPath: string, readonly: boolean): Promise<SqliteEngineInstance> => {
      if (options?.engine) {
        const raw = typeof options.engine === "function"
          ? await options.engine({ dbPath, readonly, context })
          : options.engine;
        return normalizeInjectedEngine(raw);
      }
      return new SqliteDatabase(limits.maxRows, (path, base) => readFsdir(
        context, path, base, readInputFile,
        bytes => { inputBytes += bytes; enforceLimit("maxInputBytes", inputBytes); },
        rows => enforceLimit("maxRows", rows)
      ), limits.maxOutputBytes);
    };

    let db: SqliteEngineInstance = await createDbInstance(state.dbPath, state.readonly);
    let dbLoadError: unknown;

    const execSingleStmt = async (stmt: string, positionalParams: SqlValue[] = []): Promise<QueryResultSet | null> => {
      if (dbLoadError) throw dbLoadError;
      await yieldTurn(context.signal);
      let sets: QueryResultSet[] = [];
      try {
        if (typeof db.executeStatement === "function") {
          const result = await (db.executeStatementAsync
            ? db.executeStatementAsync(stmt, context.signal, positionalParams)
            : db.executeStatement(stmt, positionalParams));
          if (result) sets = [result];
        } else if (typeof db.exec === "function") {
          sets = await db.exec(stmt, positionalParams);
        }
      } catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof RangeError) {
          if (error.message === "maxRows limit exceeded") enforceLimit("maxRows", Infinity);
          if (error.message === "maxOutputBytes limit exceeded") enforceLimit("maxOutputBytes", Infinity);
        }
        throw error;
      }
      for (const result of sets) enforceLimit("maxRows", result.rows.length);
      checkTableRows(db);
      if (!db.tables && limits.maxRows !== Infinity) {
        const query = async (sql: string): Promise<QueryResultSet | null> => {
          if (db.executeStatement) return await db.executeStatement(sql);
          const results = await db.exec?.(sql);
          return results?.[results.length - 1] ?? null;
        };
        const tables = await query("SELECT name FROM sqlite_master WHERE type='table';");
        let rows = 0;
        for (const [name] of tables?.rows ?? []) {
          const count = await query(`SELECT COUNT(*) FROM "${String(name).replaceAll('"', '""')}";`);
          rows += Number(count?.rows[0]?.[0] ?? 0);
          enforceLimit("maxRows", rows);
        }
      }
      return sets[sets.length - 1] ?? null;
    };

    const loadDbFromDisk = async (path: string) => {
      if (path === ":memory:") {
        return;
      }
      try {
        if (await vfsExists(context.fs, path)) {
          const bytes = await readInputFile(path);
          if (typeof db.loadFromBytes === "function") {
            await db.loadFromBytes(bytes);
            checkTableRows(db);
          } else if (bytes.byteLength > 0) {
            const tempDb = new SqliteDatabase();
            tempDb.loadFromBytes(bytes);
            checkTableRows(tempDb);
            for (const tbl of tempDb.tables.values()) {
              if (tbl.sql) {
                await execSingleStmt(tbl.sql);
              }
              const colNames = tbl.columns.map((c) => `"${c.name.replace(/"/g, '""')}"`).join(", ");
              for (const r of tbl.rows) {
                const vals = tbl.columns.map((c) => formatSqlQuote(r.data[c.name] ?? null)).join(", ");
                await execSingleStmt(`INSERT INTO "${tbl.name.replace(/"/g, '""')}" (${colNames}) VALUES (${vals});`);
              }
            }
            for (const idx of tempDb.indexes.values()) {
              if (idx.sql) {
                await execSingleStmt(idx.sql);
              }
            }
            for (const v of tempDb.views.values()) {
              if (v.sql) {
                await execSingleStmt(v.sql);
              }
            }
            for (const tr of tempDb.triggers.values()) {
              if (tr.sql) {
                await execSingleStmt(tr.sql);
              }
            }
          }
        }
      } catch (err) {
        context.signal.throwIfAborted();
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Error: in prepare, ${msg}`);
      }
    };

    const saveDbToDisk = async (path: string) => {
      if (path === ":memory:" || state.readonly) {
        return;
      }
      if (typeof db.serializeToBytes === "function") {
        const bytes = await db.serializeToBytes();
        countOutput(bytes.byteLength);
        await writeFileOutput(context, bytes, data => writeFuseFile(context.fs, path, data, { signal: context.signal }));
      } else {
        const tempDb = new SqliteDatabase();
        const masterRes = await execSingleStmt(
          "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'view' THEN 3 ELSE 4 END;"
        );
        for (const row of masterRes?.rows ?? []) {
          const sql = String(row[3] ?? "");
          if (sql) {
            try {
              tempDb.exec(sql);
            } catch {
              // Ignore unsupported DDL
            }
          }
        }
        for (const tbl of tempDb.tables.values()) {
          const rowsRes = await execSingleStmt(`SELECT * FROM "${tbl.name.replace(/"/g, '""')}";`);
          const colNames = (rowsRes?.columns ?? tbl.columns.map((c) => c.name))
            .map((c) => `"${c.replace(/"/g, '""')}"`)
            .join(", ");
          for (const r of rowsRes?.rows ?? []) {
            const vals = r.map((v) => formatSqlQuote(v ?? null)).join(", ");
            tempDb.exec(`INSERT INTO "${tbl.name.replace(/"/g, '""')}" (${colNames}) VALUES (${vals});`);
          }
        }
        const bytes = tempDb.serializeToBytes();
        countOutput(bytes.byteLength);
        await writeFileOutput(context, bytes, data => writeFuseFile(context.fs, path, data, { signal: context.signal }));
      }
    };

    try {
      await loadDbFromDisk(state.dbPath);
    } catch (err) {
      context.signal.throwIfAborted();
      await writeText(context.stderr, `${err instanceof Error ? err.message : String(err)}\n`);
      return { exitCode: 1 };
    }

    let outputCommands = 0;
    let outputAppend = true;
    const emitOutput = async (text: string | Iterable<string> | AsyncIterable<string>) => {
      if (text === "") return;
      const retained = await retainInput(encodeOutput(typeof text === "string" ? [text] : text, context.signal), context, countOutput);
      let failed = false;
      try {
        if (!retained.size) return;
        if (state.outputFile && state.outputFile !== "stdout") {
          await publishSqliteOutput(context, resolveVfsPath(context.cwd, state.outputFile), retained.bytes(), outputAppend);
          outputAppend = true;
        } else for await (const bytes of retained.bytes()) await writeBytes(context.stdout, bytes, context.signal);
      } catch (error) { failed = true; throw error; }
      finally { await retained.close().catch(error => { if (!failed) throw error; }); }
    };

    const executeDotCommand = async (line: string): Promise<void> => {
      const parts = splitDotCommandArgs(line);
      const cmd = (parts[0] ?? "").toLowerCase();

      if ([".headers", ".header", ".bail", ".echo", ".changes"].includes(cmd) && parts.length !== 2) {
        await writeText(context.stderr, `Usage: ${cmd === ".header" ? ".headers" : cmd} on|off\n`);
        state.exitCode = 1;
        state.exitRequested = state.bail;
        return;
      }

      let booleanValue = false;
      if ([".headers", ".header", ".bail", ".echo", ".changes"].includes(cmd)) {
        const parsed = parseSqliteBoolean(parts[1]!);
        if (parsed === undefined) {
          await writeText(context.stderr, `ERROR: Not a boolean value: "${parts[1]}". Assuming "no".\n`);
        }
        booleanValue = parsed ?? false;
      }

      if ([".q", ".qu", ".qui", ".quit", ".ex", ".exi", ".exit"].includes(cmd)) {
        state.exitRequested = true;
        if (cmd.startsWith(".ex") && parts[1] !== undefined) {
          state.exitCode = parseSqliteExitCode(parts[1]) ?? state.exitCode;
        }
        return;
      }

      if (cmd === ".mode") {
        setOutputMode(state, (parts[1] ?? "list").toLowerCase(), parts[2]);
        return;
      }

      if (cmd === ".headers" || cmd === ".header") {
        state.headersExplicit = true;
        state.showHeaders = booleanValue;
        return;
      }

      if (cmd === ".separator") {
        if (parts[1] !== undefined) {
          state.colSeparator = parts[1];
        }
        if (parts[2] !== undefined) {
          state.rowSeparator = parts[2];
        }
        return;
      }

      if (cmd === ".nullvalue") {
        if (parts.length !== 2) {
          await writeText(context.stderr, "Usage: .nullvalue STRING\n");
          state.exitCode = 1;
          state.exitRequested = state.bail;
          return;
        }
        state.nullValue = parts[1]!;
        return;
      }

      if (cmd === ".width") {
        state.widths = parts.slice(1).map((x) => Number(x) || 0);
        return;
      }

      if (cmd === ".print") {
        await emitOutput(`${parts.slice(1).join(" ")}\n`);
        return;
      }

      if (cmd === ".echo") {
        state.echo = booleanValue;
        return;
      }

      if (cmd === ".bail") {
        state.bail = booleanValue;
        return;
      }

      if (cmd === ".changes") {
        state.changes = booleanValue;
        return;
      }

      if (cmd === ".show") {
        const info = [
          `        echo: ${state.echo ? "on" : "off"}`,
          `     headers: ${state.showHeaders ? "on" : "off"}`,
          `        mode: ${state.mode}`,
          `   nullvalue: "${state.nullValue}"`,
          `      output: ${state.outputFile ?? "stdout"}`,
          `colseparator: "${state.colSeparator}"`,
          `rowseparator: "${state.rowSeparator === "\n" ? "\\n" : state.rowSeparator}"`,
          `       width: ${state.widths.map(width => `${width} `).join("")}`,
          `    filename: ${dbFilename}`
        ].join("\n");
        await emitOutput(`${info}\n`);
        return;
      }

      if ([".output", ".out", ".once"].includes(cmd) && parts[1] === "") {
        state.outputFile = null;
        outputCommands = 0;
        throw new Error('cannot open ""\nError: cannot write to ""');
      }

      if (cmd === ".output" || cmd === ".out" || cmd === ".once") {
        const target = parts[1] ?? "stdout";
        state.outputFile = target === "stdout" ? null : target;
        outputCommands = cmd === ".once" ? 2 : 0;
        outputAppend = cmd !== ".once";
        if (state.outputFile) {
          const abs = resolveVfsPath(context.cwd, state.outputFile);
          try {
            await publishSqliteOutput(context, abs, (async function* () {})());
          } catch (error) {
            state.outputFile = null;
            throw error;
          }
        }
        return;
      }

      if (dbLoadError && [".tables", ".schema", ".fullschema", ".indexes", ".indices", ".dump", ".import", ".save", ".backup", ".restore", ".parameter", ".param"].includes(cmd)) throw dbLoadError;

      if (cmd === ".tables") {
        const pattern = parts[1];
        const selected = (name: string) => !name.toLowerCase().startsWith("sqlite_") && (!pattern || matchLike(name, pattern, true));
        const names: string[] = [];
        if (db.tables && db.views) {
          for (const object of [...db.tables.values(), ...db.views.values()]) {
            if (selected(object.name)) names.push(object.temporary ? `temp.${object.name}` : object.name);
          }
        } else {
          for (const schema of ["main", "temp"]) {
            const res = await execSingleStmt(`SELECT name FROM ${schema === "main" ? "sqlite_master" : "sqlite_temp_master"} WHERE type IN ('table','view');`);
            for (const row of res?.rows ?? []) {
              const name = String(row[0] ?? "");
              if (selected(name)) names.push(schema === "temp" ? `temp.${name}` : name);
            }
          }
        }
        await emitOutput(formatCatalogNames(names));
        return;
      }

      if (cmd === ".schema" || cmd === ".fullschema") {
        let selection: ReturnType<typeof schemaSelection>;
        try { selection = schemaSelection(parts); }
        catch (error) {
          await writeText(context.stderr, `${(error as Error).message}\n`);
          state.exitCode = 1;
          state.exitRequested = state.bail;
          return;
        }
        if (selection.debugSql) { await emitOutput(selection.preamble + selection.debugSql); return; }
        const lines: string[] = [selection.preamble];
        for (const schema of ["main", "temp"]) {
          const rows = await execSingleStmt(`SELECT type, name, tbl_name, sql FROM ${schema === "main" ? "sqlite_master" : "sqlite_temp_master"} WHERE sql IS NOT NULL;`);
          for (const [type, rawName, rawTable, rawSql] of rows?.rows ?? []) {
            const name = String(rawName), table = String(rawTable);
            if (!selection.matches(name, table, schema)) continue;
            let sql = String(rawSql).trimEnd().replace(/;+$/, "");
            if (type === "view") {
              try {
                const columns = db instanceof SqliteDatabase
                  ? await runCooperatively(db.viewColumns(name, schema), context.signal)
                  : (await execSingleStmt(`PRAGMA "${schema}".table_info("${name.replaceAll('"', '""')}");`))?.rows.map(row => String(row[1]));
                if (columns?.length) sql += `\n/* ${schema === "temp" ? "temp." : ""}${schemaIdentifier(name)}(${columns.map(schemaIdentifier).join(",")}) */`;
              } catch (error) { context.signal.throwIfAborted(); if (limitExceeded) throw error; }
            }
            lines.push(schemaLine(sql, selection.indent, schema === "temp"));
          }
        }
        lines.push(selection.modules);
        await emitOutput(lines);
        return;
      }

      if (cmd === ".indexes" || cmd === ".indices") {
        const pattern = parts[1];
        let idxList: { name: string; tableName: string; temporary?: boolean }[];
        if (db.indexes) {
          idxList = [...db.indexes.values()];
        } else {
          idxList = [];
          for (const schema of ["main", "temp"]) {
            const res = await execSingleStmt(
              `SELECT name, tbl_name FROM ${schema === "main" ? "sqlite_master" : "sqlite_temp_master"} WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name;`
            );
            for (const row of res?.rows ?? []) {
              idxList.push({name: String(row[0] ?? ""), tableName: String(row[1] ?? ""), temporary: schema === "temp"});
            }
          }
        }
        const names = idxList
          .filter(idx => !pattern || matchLike(idx.tableName, pattern, true))
          .map(idx => idx.temporary ? `temp.${idx.name}` : idx.name);
        await emitOutput(formatCatalogNames(names));
        return;
      }

      if (cmd === ".databases") {
        await emitOutput(`main: ${state.dbPath === ":memory:" ? '"" r/w' : `${state.dbPath} ${state.readonly ? "r/o" : "r/w"}`}\n`);
        if ((await execSingleStmt("PRAGMA database_list"))?.rows.some(row => row[1] === "temp")) {
          await emitOutput('temp: "" r/w\n');
        }
        return;
      }

      if (cmd === ".dump") {
        const options = parseDumpOptions(parts);
        const selected = options.matches;
        async function* dump(): AsyncGenerator<string> {
          if (!options.dataOnly) yield "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n";
          if (db.tables) {
            const virtualTables = importedVirtualTableDumps(db);
            for (const [name, schema] of virtualTables) {
              if (!options.dataOnly && selected(name)) yield schema;
            }
            for (const tbl of db.tables.values()) {
              if (tbl.temporary || virtualTables.has(tbl.name) || tbl.name.startsWith("sqlite_") && tbl.name !== "sqlite_stat1") continue;
              if (!selected(tbl.name)) {
                continue;
              }
              if (!options.dataOnly) yield tbl.name === "sqlite_stat1" ? "ANALYZE sqlite_schema;\n" : `${tbl.sql.replace(/;*\s*$/, "")};\n`;
              const columns = tbl.columns.filter(column => !column.generatedExpr);
              const rowid = options.preserveRowids ? dumpRowid(tbl.columns.map(column => column.name), tbl.sql) : undefined;
              const columnList = rowid ? `("${rowid}",${columns.map(column => `"${column.name.replaceAll('"', '""')}"`).join(",")})` : "";
              for (const r of tbl.rows) {
                yield `INSERT INTO "${tbl.name.replaceAll('"', '""')}"${columnList} VALUES(`;
                if (rowid) {
                  if (r.rowid === undefined) throw new Error("engine does not expose rowids for --preserve-rowids");
                  yield `${r.rowid},`;
                }
                for (let column = 0; column < columns.length; column++) {
                  if (column) yield ",";
                  yield* sqlQuoteParts(r.data[columns[column]!.name] ?? null, options.newlines);
                }
                yield ");\n";
              }
            }
            if (options.all && !options.noSys && db instanceof SqliteDatabase) {
              for (const tbl of db.tables.values()) {
                if (tbl.temporary || !tbl.columns.some(column => column.autoIncrement)) continue;
                yield `DELETE FROM sqlite_sequence WHERE name=${formatSqlQuote(tbl.name)};\n`;
                if (tbl.maxAutoInc > 0) yield `INSERT INTO sqlite_sequence VALUES(${formatSqlQuote(tbl.name)},${tbl.maxAutoInc});\n`;
              }
            }
            for (const idx of db.indexes?.values() ?? []) {
              if (idx.temporary) continue;
              if (!options.dataOnly && selected(idx.name)) {
                yield `${idx.sql.replace(/;*\s*$/, "")};` + "\n";
              }
            }
            for (const v of db.views?.values() ?? []) {
              if (v.temporary) continue;
              if (!options.dataOnly && selected(v.name)) {
                yield `${v.sql.replace(/;*\s*$/, "")};` + "\n";
              }
            }
            for (const tr of db.triggers?.values() ?? []) {
              if (tr.temporary) continue;
              if (!options.dataOnly && selected(tr.name)) {
                yield `${tr.sql.replace(/;*\s*$/, "")};` + "\n";
              }
            }
          } else {
            const masterRes = await execSingleStmt(
              "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND (name NOT LIKE 'sqlite_%' OR name='sqlite_stat1');"
            );
            for (const row of masterRes?.rows ?? []) {
              const type = String(row[0] ?? "");
              const name = String(row[1] ?? "");
              const sql = String(row[3] ?? "");
              if (type === "table") {
                if (!selected(name)) {
                  continue;
                }
                const virtualSchema = virtualTableDump(name, sql);
                if (virtualSchema) {
                  if (!options.dataOnly) yield virtualSchema;
                  continue;
                }
                if (!options.dataOnly) yield name === "sqlite_stat1" ? "ANALYZE sqlite_schema;\n" : `${sql.replace(/;*\s*$/, "")};\n`;
                const identifier = `"${name.replaceAll('"', '""')}"`;
                const info = await execSingleStmt(`PRAGMA table_info(${identifier});`);
                const names = info?.rows.map(column => String(column[1])) ?? [];
                const rowid = options.preserveRowids ? dumpRowid(names, sql) : undefined;
                if (rowid) names.unshift(rowid);
                const columns = names.map(name => `"${name.replaceAll('"', '""')}"`).join(",");
                const columnList = rowid ? `(${columns})` : "";
                const rowsRes = await execSingleStmt(`SELECT ${columns || "*"} FROM ${identifier};`);
                for (const r of rowsRes?.rows ?? []) {
                  yield `INSERT INTO "${name.replaceAll('"', '""')}"${columnList} VALUES(`;
                  for (let column = 0; column < r.length; column++) {
                    if (column) yield ",";
                    yield* sqlQuoteParts(r[column] ?? null, options.newlines);
                  }
                  yield ");\n";
                }
              } else if (!options.dataOnly && selected(name)) {
                yield `${sql.replace(/;*\s*$/, "")};` + "\n";
              }
            }
          }
          if (!(db instanceof SqliteDatabase) && options.all && !options.noSys) {
            const sequence = await execSingleStmt("SELECT name FROM sqlite_master WHERE name='sqlite_sequence';");
            if (sequence?.rows.length) {
              yield "DELETE FROM sqlite_sequence;\n";
              const rows = await execSingleStmt("SELECT name,seq FROM sqlite_sequence;");
              for (const row of rows?.rows ?? []) {
                yield `INSERT INTO sqlite_sequence VALUES(${formatSqlQuote(row[0] ?? null)},${formatSqlQuote(row[1] ?? null)});\n`;
              }
            }
          }
          if (!options.dataOnly) yield "COMMIT;\n";
        }
        await emitOutput(dump());
        return;
      }

      if (cmd === ".import") {
        if (state.readonly) throw new Error("attempt to write a readonly database");
        let pIdx = 1;
        let formatOverride: "csv" | "ascii" | undefined;
        let skipRows = 0;
        while (pIdx < parts.length && parts[pIdx]!.startsWith("-")) {
          const flag = parts[pIdx]!;
          if (flag === "--csv" || flag === "--ascii") {
            formatOverride = flag === "--csv" ? "csv" : "ascii";
            pIdx += 1;
          } else if (flag === "--schema") {
            const schema = parts[pIdx + 1];
            if (schema === undefined) throw new Error("missing argument to --schema");
            if (schema.toLowerCase() !== "main") throw new Error(`unknown database ${schema}`);
            pIdx += 2;
          } else if (flag === "--skip") {
            skipRows = Number(parts[pIdx + 1]) || 0;
            pIdx += 2;
          } else {
            throw new Error(`unknown option: "${flag}"`);
          }
        }
        const fileArg = parts[pIdx] ?? "";
        const tableArg = parts[pIdx + 1] ?? "";
        const filePath = resolveVfsPath(context.cwd, fileArg);
        enforceLimit("maxInputBytes", BigInt(inputBytes) + (await statFusePath(context.fs, filePath, {signal: context.signal})).size);
        const input = await retainInput(readFuseFileStream(context.fs, filePath, { signal: context.signal, chunkSize: 16384 }), context, accountScript);
        let failed = false;
        try {
          const ascii = formatOverride === "ascii";
          const sep = ascii ? "\x1f" : formatOverride === "csv" ? "," : state.colSeparator;
          const rowSep = ascii ? "\x1e" : formatOverride === "csv" || state.mode === "csv" && state.rowSeparator === "\r\n" ? "\n" : state.rowSeparator;
          let importLine = 1;
          const rows = async function* (report = false): AsyncGenerator<string[]> {
            let diagnostics = "";
            const parser = new CsvRows(sep, message => { if (report) diagnostics += `${fileArg}:${message}`; }, ascii, rowSep);
            for await (const text of input.text()) {
              for (const row of parser.push(text)) {
                if (diagnostics) { await writeText(context.stderr, diagnostics); diagnostics = ""; }
                importLine = parser.rowLine; yield row;
              }
              if (diagnostics) { await writeText(context.stderr, diagnostics); diagnostics = ""; }
            }
            for (const row of parser.push("", true)) {
              if (diagnostics) { await writeText(context.stderr, diagnostics); diagnostics = ""; }
              importLine = parser.rowLine; yield row;
            }
            if (diagnostics) await writeText(context.stderr, diagnostics);
          };
          skipRows = Math.max(0, Math.trunc(skipRows));
          const selected = async function* (report = false): AsyncGenerator<string[]> {
            let index = 0;
            for await (const row of rows(report)) {
              context.signal.throwIfAborted();
              if (index++ >= skipRows) yield row;
            }
          };
          const records = selected();
          const first = await records.next().finally(() => records.return(undefined));
          let tbl = db.findTable ? db.findTable(tableArg) : undefined;
          let colCount = tbl ? tbl.columns.length : (first.value?.length ?? 0);
          let tableExists = Boolean(tbl);
          if (!tableExists && !db.findTable) {
            const checkRes = await execSingleStmt(
              `SELECT name FROM sqlite_master WHERE type='table' AND lower(name)=lower('${tableArg.replace(/'/g, "''")}');`
            );
            if ((checkRes?.rows.length ?? 0) > 0) {
              tableExists = true;
              const colRes = await execSingleStmt(`SELECT * FROM "${tableArg.replace(/"/g, '""')}" LIMIT 0;`);
              if (colRes && colRes.columns.length > 0) {
                colCount = colRes.columns.length;
              }
            }
          }
          if (first.done) {
            if (!tableExists) {
              await writeText(context.stderr, `${fileArg}: empty file\n`);
              state.exitCode = 1;
            }
            return;
          }
          if (!tableExists) {
            const { columns: headerCols, renames } = importColumns(first.value);
            if (renames.length) {
              await writeText(context.stderr, `Columns renamed during .import ${fileArg} due to duplicates:\n${renames.join(",\n")}\n`);
            }
            colCount = headerCols.length;
            const createSql = `CREATE TABLE "${tableArg}"(${headerCols.map((c) => `"${c.replaceAll('"', '""')}" TEXT`).join(", ")})`;
            await execSingleStmt(createSql);
            tbl = db.findTable ? db.findTable(tableArg) : undefined;
          }
          const targetTableName = tbl ? tbl.name : tableArg;
          const dataRows = async function* (): AsyncGenerator<string[]> {
            let header = !tableExists;
            for await (const row of selected(true)) {
              if (header) { header = false; continue; }
              if (row.length !== colCount) {
                await writeText(context.stderr, `${fileArg}:${importLine}: expected ${colCount} columns but found ${row.length} - ${row.length < colCount ? "filling the rest with NULL" : "extras ignored"}\n`);
              }
              yield row;
            }
          };
          const reportConstraint = async (error: SqliteConstraintError) => {
            await writeText(context.stderr, `${fileArg}:${importLine}: INSERT failed: ${error.message}\n`);
            state.exitCode = 1;
          };
          if (db instanceof SqliteDatabase && await db.bulkImportRowsAsync(targetTableName, dataRows(), context.signal, reportConstraint)) {
            state.dirty = true;
          } else {
            const batch: { values: string; line: number }[] = [];
            const flush = async () => {
              try {
                await execSingleStmt(`INSERT INTO "${targetTableName}" VALUES ${batch.map(row => row.values).join(", ")}`);
              } catch (error) {
                if (!(error instanceof SqliteConstraintError)) throw error;
                for (const row of batch) {
                  try {
                    await execSingleStmt(`INSERT INTO "${targetTableName}" VALUES ${row.values}`);
                  } catch (error) {
                    if (!(error instanceof SqliteConstraintError)) throw error;
                    await writeText(context.stderr, `${fileArg}:${row.line}: INSERT failed: ${error.message}\n`);
                    state.exitCode = 1;
                  }
                }
              }
              batch.length = 0;
            };
            for await (const r of dataRows()) {
              const valsSql = Array.from({ length: colCount }, (_, cIdx) => r[cIdx] === undefined ? "NULL" : `'${r[cIdx]!.replaceAll("'", "''")}'`).join(", ");
              batch.push({ values: `(${valsSql})`, line: importLine });
              // Keep the final INSERT single-row so changes() matches the native shell.
              if (r.length !== colCount || batch.length === 500) {
                const last = batch.pop()!;
                if (batch.length) await flush();
                batch.push(last);
                await flush();
              }
            }
            if (batch.length > 1) {
              const last = batch.pop()!;
              await flush();
              batch.push(last);
            }
            if (batch.length) await flush();
          }
          state.dirty = true;
          return;
        } catch (error) { failed = true; throw error; }
        finally { await input.close().catch(error => { if (!failed) throw error; }); }
      }

      if (cmd === ".read") {
        const filePath = resolveVfsPath(context.cwd, parts[1] ?? "");
        await processScript(scriptFileLines(filePath));
        return;
      }

      if (cmd === ".open") {
        let filename: string | undefined;
        let argumentError = "";
        let resetNew = false, readonly = false, ifExists = false;
        for (const argument of parts.slice(1)) {
          const option = argument.startsWith("--") ? argument.slice(1) : argument;
          if (option === "-new") resetNew = true;
          else if (option === "-readonly") readonly = true;
          else if (option === "-ifexists") ifExists = true;
          else if (option === "-normal") { /* ordinary file-backed connection */ }
          else if (argument.startsWith("-")) { argumentError = `unknown option: ${argument}`; break; }
          else if (filename !== undefined) { argumentError = `extra argument: "${argument}"`; break; }
          else filename = argument;
        }
        if (argumentError) {
          await writeText(context.stderr, `${argumentError}\n`);
          state.exitCode = 1;
          state.exitRequested = state.bail;
          return;
        }
        if (options.engine && typeof options.engine !== "function") {
          throw new Error(".open requires an engine factory when using an injected SQLite engine");
        }
        const nextPath = filename ? resolveVfsPath(context.cwd, filename) : ":memory:";
        if (!dbLoadError && db.inTransaction) await execSingleStmt("ROLLBACK");
        if (state.dirty && state.dbPath !== ":memory:") await saveDbToDisk(state.dbPath);
        const nextDb = await createDbInstance(nextPath, readonly);
        state.dirty = false;
        dbLoadError = undefined;
        state.readonly = readonly;
        dbFilename = filename ?? "";
        state.dbPath = nextPath;
        db = nextDb;
        if (state.dbPath !== ":memory:") {
          try {
            if (resetNew && await vfsExists(context.fs, state.dbPath)) {
              if ((await statFusePath(context.fs, state.dbPath, {signal: context.signal})).type !== "file") throw new Error("unable to open database file");
              await removeFusePath(context.fs, state.dbPath, {signal: context.signal});
            }
            if (!await vfsExists(context.fs, state.dbPath)) {
              if (readonly || ifExists) throw new Error("unable to open database file");
              await writeFileOutput(context, new Uint8Array(), data => writeFuseFile(context.fs, state.dbPath, data, {signal: context.signal}));
            }
            if ((await statFusePath(context.fs, state.dbPath, {signal: context.signal})).type !== "file") throw new Error("unable to open database file");
          } catch (error) {
            context.signal.throwIfAborted();
            if (limitExceeded) throw error;
            await writeText(context.stderr, `Error: unable to open database "${dbFilename}": unable to open database file\nNotice: using substitute in-memory database instead of "${dbFilename}"\n`);
            state.dbPath = ":memory:";
            state.readonly = false;
            db = await createDbInstance(state.dbPath, false);
            return;
          }
          try {
            await loadDbFromDisk(state.dbPath);
          } catch (error) {
            context.signal.throwIfAborted();
            if (limitExceeded) throw error;
            dbLoadError = error;
          }
        }
        return;
      }

      if (cmd === ".save" || cmd === ".backup") {
        const targetArg = parts.length >= 3 ? parts[2]! : parts[1]!;
        const targetPath = resolveVfsPath(context.cwd, targetArg);
        await saveDbToDisk(targetPath);
        return;
      }

      if (cmd === ".restore") {
        if (state.readonly) throw new Error("attempt to write a readonly database");
        const srcArg = parts.length >= 3 ? parts[2]! : parts[1]!;
        const srcPath = resolveVfsPath(context.cwd, srcArg);
        db.tables?.clear();
        db.indexes?.clear();
        db.views?.clear();
        db.triggers?.clear();
        await loadDbFromDisk(srcPath);
        state.dirty = true;
        return;
      }

      if (cmd === ".parameter" || cmd === ".param") {
        const sub = parts[1];
        if (sub === "set" && parts.length === 4) {
          const key = parts[2]!;
          const valRaw = parts[3]!;
          await execSingleStmt("CREATE TABLE IF NOT EXISTS temp.sqlite_parameters(\n  key TEXT PRIMARY KEY,\n  value\n) WITHOUT ROWID");
          let val: SqlValue = valRaw;
          try {
            val = (await execSingleStmt(parameterExpression(valRaw)))?.rows[0]?.[0] ?? null;
          } catch (error) {
            context.signal.throwIfAborted();
            if (limitExceeded) throw error;
          }
          await execSingleStmt("INSERT OR REPLACE INTO temp.sqlite_parameters(key,value) VALUES(?1,?2)", [key, val]);
        } else if (sub === "unset" && parts.length === 3) {
          if ((await execSingleStmt("SELECT name FROM sqlite_temp_master WHERE name='sqlite_parameters'"))?.rows.length) {
            await execSingleStmt("DELETE FROM temp.sqlite_parameters WHERE key=?1", [parts[2]!]);
          }
        } else if (sub === "clear" && parts.length === 2) {
          await execSingleStmt("DROP TABLE IF EXISTS temp.sqlite_parameters");
        } else if (sub === "list" && parts.length === 2) {
          const parameters = new Map<string, SqlValue>();
          if ((await execSingleStmt("SELECT name FROM sqlite_temp_master WHERE name='sqlite_parameters'"))?.rows.length) {
            for (const [key, value] of (await execSingleStmt("SELECT key,value FROM temp.sqlite_parameters"))?.rows ?? []) {
              parameters.set(String(key), value ?? null);
            }
          }
          for (const line of parameterList(parameters)) {
            await emitOutput(line);
          }
        } else if (sub === "init" && parts.length === 2) {
          await execSingleStmt("CREATE TABLE IF NOT EXISTS temp.sqlite_parameters(\n  key TEXT PRIMARY KEY,\n  value\n) WITHOUT ROWID");
        } else {
          await emitOutput(parameterUsage);
        }
        return;
      }

      if (cmd === ".help") {
        await emitOutput(
          ".backup ?DB? FILE        Backup DB to FILE\n.bail on|off             Stop after hitting an error\n.databases               List names and files of attached databases\n.dump ?OBJECTS?          Render database content as SQL\n.exit ?CODE?             Exit this program\n.headers on|off          Turn display of headers on or off\n.import FILE TABLE       Import data from FILE into TABLE\n.indexes ?TABLE?         Show names of indexes\n.mode MODE               Set output mode\n.nullvalue STRING        Use STRING in place of NULL values\n.open ?OPTIONS? ?FILE?   Close existing database and reopen FILE\n.output ?FILE?           Send output to FILE or stdout\n.print STRING...         Print literal STRING\n.quit                    Exit this program\n.read FILE               Read input from FILE\n.schema ?PATTERN?        Show the CREATE statements matching PATTERN\n.separator COL ?ROW?     Change the column and row separators\n.show                    Show the current values for various settings\n.tables ?TABLE?          List names of tables\n"
        );
        return;
      }
      throw new Error(`unknown command or invalid arguments:  "${cmd.slice(1)}". Enter ".help" for help`);
    };

    const runSqlStatement = async (stmt: string): Promise<void> => {
      if (state.echo) {
        await emitOutput(`${stmt}\n`);
      }
      const isMutating = isMutatingStatement(stmt);

      if (state.readonly && isMutating && !isTemporaryWrite(stmt,
        (await execSingleStmt("SELECT type,name,tbl_name,sql FROM temp.sqlite_schema"))?.rows ?? [])) {
        throw new Error("attempt to write a readonly database");
      }

      let res: QueryResultSet | null;
      try {
        res = await execSingleStmt(stmt);
      } catch (error) {
        // FAIL constraints can retain writes made before the rejected row.
        if (isMutating && error instanceof SqliteConstraintError) state.dirty = true;
        throw error;
      }
      if (isMutating) state.dirty = true;
      if (res) {
        const formatted = formatQueryParts(res, state);
        await emitOutput(formatted);
      }
      if (state.changes) {
        await emitOutput(`changes: ${db.lastChanges ?? 0}   total_changes: ${db.totalChanges ?? 0}\n`);
      }
    };

    const accountScript = (size: number) => {
      inputBytes += size;
      enforceLimit("maxInputBytes", inputBytes);
    };
    async function* scriptFileLines(path: string): AsyncGenerator<string> {
      enforceLimit("maxInputBytes", BigInt(inputBytes) + (await statFusePath(context.fs, path, {signal: context.signal})).size);
      yield* stagedScriptLines(readFuseFileStream(context.fs, path, { signal: context.signal, chunkSize: 16384 }), context, accountScript);
    }
    const processScript = async (script: string | AsyncIterable<string>, argument = false): Promise<boolean> => {
      if (typeof script === "string") {
        inputBytes += textEncoder.encode(script).byteLength;
        enforceLimit("maxInputBytes", inputBytes);
      }
      // Process script mixing dot-commands (lines starting with '.') and SQL statements
      const lines = typeof script === "string" ? script.split(/\r?\n/) : script;
      let sqlBuffer: string[] = [];
      let lineNumber = 0;
      let startLine = 1;

      const flushSqlBuffer = async (): Promise<boolean> => {
        const joined = sqlBuffer.join("\n").trim();
        sqlBuffer = [];
        if (!joined) {
          return true;
        }
        if (outputCommands && tokenizeSql(joined).every(token => token.raw === ";")) return true;
        const stmts = splitSqlStatements(joined);
        try {
          for (const st of stmts) {
            try {
              await runSqlStatement(st);
            } catch (err) {
              context.signal.throwIfAborted();
              const msg = err instanceof Error ? err.message : String(err);
              const constraint = err instanceof SqliteConstraintError;
              const runtime = msg.startsWith("stepping, ");
              const prefix = argument ? "Error: stepping," : `Runtime error near line ${startLine}:`;
              await writeText(context.stderr, constraint ? `${prefix} ${msg} (${err.code})\n`
                : runtime ? `${prefix} ${msg.slice("stepping, ".length)}\n` : `Error: ${msg}\n`);
              state.exitCode = constraint && argument ? err.code : 1;
              if (state.bail || argument) {
                return false;
              }
              if (constraint || runtime) return true;
            }
            if (state.exitRequested) {
              return false;
            }
          }
          return true;
        } finally {
          if (outputCommands) {
            outputCommands = 0;
            state.outputFile = null;
          }
        }
      };

      for await (const line of lines) {
        lineNumber += 1;
        if (sqlBuffer.length === 0) startLine = lineNumber;
        const trimmed = line.trim();
        if (sqlBuffer.length === 0 && trimmed.startsWith(".") && !/^\.\d/.test(trimmed)) {
          try {
            await executeDotCommand(line);
          } catch (err) {
            context.signal.throwIfAborted();
            const msg = err instanceof Error ? err.message : String(err);
            await writeText(context.stderr, `Error: ${msg}\n`);
            state.exitCode = 1;
            if (state.bail) {
              return false;
            }
          } finally {
            if (outputCommands && --outputCommands === 0) state.outputFile = null;
          }
          if (state.exitRequested) {
            return false;
          }
        } else {
          sqlBuffer.push(line);
          if (isSqlComplete(sqlBuffer.join("\n"))) {
            const ok = await flushSqlBuffer();
            if (!ok) {
              return false;
            }
          }
        }
      }

      return flushSqlBuffer();
    };

    if (initFile) {
      try {
        await processScript(scriptFileLines(resolveVfsPath(context.cwd, initFile)));
      } catch (err) {
        context.signal.throwIfAborted();
        await writeText(context.stderr, `Error: cannot read init file "${initFile}": ${err instanceof Error ? err.message : String(err)}\n`);
        return { exitCode: 1 };
      }
    }

    for (const cmdStr of preCommands) {
      if (state.exitRequested) break;
      const ok = await processScript(cmdStr, true);
      if (!ok || state.exitRequested) {
        break;
      }
    }

    if (!state.exitRequested) {
      if (positional.length >= 2) {
        for (let p = 1; p < positional.length; p += 1) {
          const ok = await processScript(positional[p]!, true);
          if (!ok || state.exitRequested) {
            break;
          }
        }
      } else {
        await processScript(stagedScriptLines(context.stdin, context, accountScript));
      }
    }

    if (!limitExceeded && state.dirty && state.dbPath !== ":memory:" && !state.readonly) {
      if (db.inTransaction) await execSingleStmt("ROLLBACK");
      await saveDbToDisk(state.dbPath);
    }

    return { exitCode: limitExceeded ? 1 : state.exitCode };
    } catch (error) {
      context.signal.throwIfAborted();
      await writeText(context.stderr, `Error: ${error instanceof Error ? error.message : String(error)}\n`);
      return { exitCode: 1 };
    }
    } finally { await fs.destroy(); }
    }
  };
}

export function createSqlite3Commands(options: Sqlite3CommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createSqlite3Command(options)]);
}

export function sqlite3Commands(options: Sqlite3CommandsOptions = {}): VirtualShellPlugin {
  const commands = createSqlite3Commands(options);
  return {
    name: "sqlite3-commands",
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
    }
  };
}

function importColumns(headers: string[]): { columns: string[]; renames: string[] } {
  const names = headers.map(name => name || "?");
  // SQLite identifiers fold ASCII case only.
  const folded = names.map(name => Array.from(name, char =>
    char >= "A" && char <= "Z" ? char.toLowerCase() : char).join(""));
  const counts = new Map<string, number>();
  for (const name of folded) counts.set(name, (counts.get(name) ?? 0) + 1);
  let width = 1;
  let columns: string[];
  for (;;) {
    columns = names.map((name, index) => counts.get(folded[index]!)! > 1
      ? `${name}_${String(index + 1).padStart(width, "0")}` : name);
    if (!folded.some((name, index) => counts.get(name)! > 1 &&
      counts.has(`${name}_${String(index + 1).padStart(width, "0")}`))) break;
    width++;
  }
  const renames = names.flatMap((name, index) => name === columns[index] ? [] :
    [`"${name.replaceAll('"', '""')}" to "${columns[index]!.replaceAll('"', '""')}"`]);
  return { columns, renames };
}

const fatalSyncSqliteDecoder = new TextDecoder("utf-8", { fatal: true });
export function evalSyncSqlite3(
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (filePath: string) => Uint8Array | undefined,
  writeFileSync?: (filePath: string, bytes: Uint8Array) => boolean,
): string | undefined {
  try {
    const state: CliSessionState = {
      mode: "list",
      insertTable: "table",
      showHeaders: false,
      headersExplicit: false,
      colSeparator: "|",
      rowSeparator: "\n",
      nullValue: "",
      bail: false,
      echo: false,
      changes: false,
      readonly: false,
      widths: [],
      outputFile: null,
      dbPath: ":memory:",
      dirty: false,
      exitRequested: false,
      exitCode: 0,
    };

    const preCommands: string[] = [];
    let initFile: string | null = null;
    const positional: string[] = [];

    let i = 0;
    while (i < opArgs.length) {
      const arg = opArgs[i]!;
      if (arg === "--") {
        positional.push(...opArgs.slice(i + 1));
        break;
      }
      if (arg === "-version" || arg === "--version") {
        return "3.45.0 2024-01-15 17:01:13 1066602b2b1976fe58b5150777cced894af17c803e068f5918390d6915b46e1d\n";
      }
      if (arg === "-help" || arg === "--help") {
        return "Usage: sqlite3 [OPTIONS] FILENAME [SQL]\nOptions:\n  -bail                stop after hitting an error\n  -batch               force batch I/O\n  -box                 set output mode to 'box'\n  -column              set output mode to 'column'\n  -cmd COMMAND         run \"COMMAND\" before reading stdin\n  -csv                 set output mode to 'csv'\n  -echo                print inputs before execution\n  -header              turn headers on\n  -noheader            turn headers off\n  -html                set output mode to HTML\n  -init FILENAME       read/process named file\n  -json                set output mode to 'json'\n  -line                set output mode to 'line'\n  -list                set output mode to 'list'\n  -markdown            set output mode to 'markdown'\n  -nullvalue TEXT      set text string for NULL values\n  -quote               set output mode to 'quote'\n  -readonly            open the database read-only\n  -separator SEP       set output column separator\n  -table               set output mode to 'table'\n  -tabs                set output mode to 'tabs'\n  -version             show SQLite version\n";
      }
      if (arg === "-csv" || arg === "--csv") {
        state.mode = "csv";
        state.colSeparator = ",";
      } else if (arg === "-json" || arg === "--json") {
        state.mode = "json";
      } else if (arg === "-line" || arg === "--line") {
        state.mode = "line";
      } else if (arg === "-list" || arg === "--list") {
        state.mode = "list";
        state.colSeparator = "|";
      } else if (arg === "-column" || arg === "--column") {
        state.mode = "column";
      } else if (arg === "-table" || arg === "--table") {
        state.mode = "table";
      } else if (arg === "-box" || arg === "--box") {
        state.mode = "box";
      } else if (arg === "-markdown" || arg === "--markdown") {
        state.mode = "markdown";
      } else if (arg === "-quote" || arg === "--quote") {
        state.mode = "quote";
      } else if (arg === "-tabs" || arg === "--tabs") {
        state.mode = "tabs";
        state.colSeparator = "\t";
      } else if (arg === "-html" || arg === "--html") {
        state.mode = "html";
      } else if (arg === "-ascii" || arg === "--ascii") {
        state.mode = "ascii";
        state.colSeparator = "\x1f";
        state.rowSeparator = "\x1e";
      } else if (arg === "-header" || arg === "--header") {
        state.headersExplicit = true;
        state.showHeaders = true;
      } else if (arg === "-noheader" || arg === "--noheader") {
        state.showHeaders = false;
        state.headersExplicit = true;
      } else if (arg === "-bail" || arg === "--bail") {
        state.bail = true;
      } else if (arg === "-echo" || arg === "--echo") {
        state.echo = true;
      } else if (arg === "-readonly" || arg === "--readonly") {
        state.readonly = true;
      } else if (arg === "-batch" || arg === "--batch" || arg === "-interactive" || arg === "--interactive") {
        // Accepted flags
      } else if (arg === "-separator" || arg === "--separator") {
        state.colSeparator = opArgs[i + 1] ?? "|";
        i += 1;
      } else if (arg === "-nullvalue" || arg === "--nullvalue") {
        state.nullValue = opArgs[i + 1] ?? "";
        i += 1;
      } else if (arg === "-cmd" || arg === "--cmd") {
        if (opArgs[i + 1] !== undefined) {
          preCommands.push(opArgs[i + 1]!);
        }
        i += 1;
      } else if (arg === "-init" || arg === "--init") {
        initFile = opArgs[i + 1] ?? null;
        i += 1;
      } else if (arg.startsWith("-") && positional.length === 0) {
        return undefined;
      } else {
        positional.push(arg);
      }
      i += 1;
    }

    if (positional.length > 0 && positional[0] !== "") {
      state.dbPath = positional[0]!;
    }

    const db = new SqliteDatabase();
    if (state.dbPath !== ":memory:") {
      if (!readFileSync) return undefined;
      const dbBytes = readFileSync(state.dbPath);
      if (dbBytes === undefined) {
        if (state.readonly) return undefined;
      } else {
        if (dbBytes.byteLength > 262144) return undefined;
        if (dbBytes.byteLength > 0) {
          db.loadFromBytes(dbBytes);
        }
      }
    }

    let out = "";
    const pendingSaves: Array<{ file: string; bytes: Uint8Array }> = [];
    const emitOutput = (text: string) => {
      if (state.outputFile && state.outputFile !== "stdout") {
        throw new Error("file output unsupported in sync sqlite3");
      }
      out += text;
    };

    const executeDotCommandSync = (line: string): boolean => {
      const parts = splitDotCommandArgs(line);
      const cmd = (parts[0] ?? "").toLowerCase();
      let booleanValue = false;
      if ([".headers", ".header", ".bail", ".echo", ".changes"].includes(cmd)) {
        if (parts.length !== 2) return false;
        const parsed = parseSqliteBoolean(parts[1]!);
        // This stdout-only fast path cannot preserve boolean warnings.
        if (parsed === undefined) return false;
        booleanValue = parsed;
      }
      if ([".q", ".qu", ".qui", ".quit", ".ex", ".exi", ".exit"].includes(cmd)) {
        state.exitRequested = true;
        if (cmd.startsWith(".ex") && parts[1] !== undefined) {
          state.exitCode = parseSqliteExitCode(parts[1]) ?? state.exitCode;
        }
        return state.exitCode === 0;
      }
      if (cmd === ".mode") {
        setOutputMode(state, (parts[1] ?? "list").toLowerCase(), parts[2]);
        return true;
      }
      if (cmd === ".headers" || cmd === ".header") {
        state.headersExplicit = true;
        state.showHeaders = booleanValue;
        return true;
      }
      if (cmd === ".separator") {
        if (parts[1] !== undefined) state.colSeparator = parts[1];
        if (parts[2] !== undefined) state.rowSeparator = parts[2];
        return true;
      }
      if (cmd === ".nullvalue") {
        if (parts.length !== 2) return false;
        state.nullValue = parts[1]!;
        return true;
      }
      if (cmd === ".width") {
        state.widths = parts.slice(1).map((x) => Number(x) || 0);
        return true;
      }
      if (cmd === ".print") {
        emitOutput(`${parts.slice(1).join(" ")}\n`);
        return true;
      }
      if (cmd === ".echo") {
        state.echo = booleanValue;
        return true;
      }
      if (cmd === ".bail") {
        state.bail = booleanValue;
        return true;
      }
      if (cmd === ".changes") {
        state.changes = booleanValue;
        return true;
      }
      if (cmd === ".show") {
        const info = [
          `        echo: ${state.echo ? "on" : "off"}`,
          `     headers: ${state.showHeaders ? "on" : "off"}`,
          `        mode: ${state.mode}`,
          `   nullvalue: "${state.nullValue}"`,
          `      output: ${state.outputFile ?? "stdout"}`,
          `colseparator: "${state.colSeparator}"`,
          `rowseparator: "${state.rowSeparator === "\n" ? "\\n" : state.rowSeparator}"`,
          `       width: ${state.widths.map(width => `${width} `).join("")}`,
          `    filename: ${positional[0] ?? ":memory:"}`
        ].join("\n");
        emitOutput(`${info}\n`);
        return true;
      }
      if (cmd === ".tables") {
        const pattern = parts[1];
        const selected = (name: string) => !name.toLowerCase().startsWith("sqlite_") && (!pattern || matchLike(name, pattern, true));
        const names: string[] = [];
        for (const object of [...db.tables.values(), ...db.views.values()]) {
          if (selected(object.name)) names.push(object.temporary ? `temp.${object.name}` : object.name);
        }
        emitOutput(formatCatalogNames(names));
        return true;
      }
      if (cmd === ".schema" || cmd === ".fullschema") {
        const selection = schemaSelection(parts);
        emitOutput(selection.preamble);
        if (selection.debugSql) { emitOutput(selection.debugSql); return true; }
        for (const schema of ["main", "temp"]) {
          const rows = db.executeStatement(`SELECT type, name, tbl_name, sql FROM ${schema === "main" ? "sqlite_master" : "sqlite_temp_master"} WHERE sql IS NOT NULL;`);
          for (const [type, rawName, rawTable, rawSql] of rows?.rows ?? []) {
            const name = String(rawName), table = String(rawTable);
            if (!selection.matches(name, table, schema)) continue;
            let sql = String(rawSql).trimEnd().replace(/;+$/, "");
            if (type === "view") {
              try {
                const columns = runSynchronously(db.viewColumns(name, schema));
                if (columns?.length) sql += `\n/* ${schema === "temp" ? "temp." : ""}${schemaIdentifier(name)}(${columns.map(schemaIdentifier).join(",")}) */`;
              } catch { /* Invalid views still expose their stored SQL. */ }
            }
            emitOutput(schemaLine(sql, selection.indent, schema === "temp"));
          }
        }
        emitOutput(selection.modules);
        return true;
      }
      if (cmd === ".indexes" || cmd === ".indices") {
        const pattern = parts[1];
        const names = [...db.indexes.values()]
          .filter(idx => !pattern || matchLike(idx.tableName, pattern, true))
          .map(idx => idx.temporary ? `temp.${idx.name}` : idx.name);
        emitOutput(formatCatalogNames(names));
        return true;
      }
      if (cmd === ".databases") {
        emitOutput(`main: ${state.dbPath === ":memory:" ? "\"\" r/w" : `${state.dbPath} ${state.readonly ? "r/o" : "r/w"}`}\n`);
        if (db.executeStatement("PRAGMA database_list")?.rows.some(row => row[1] === "temp")) {
          emitOutput('temp: "" r/w\n');
        }
        return true;
      }
      if (cmd === ".dump") {
        const options = parseDumpOptions(parts);
        const selected = options.matches;
        const dumpLines: string[] = options.dataOnly ? [] : ["PRAGMA foreign_keys=OFF;", "BEGIN TRANSACTION;"];
        const virtualTables = importedVirtualTableDumps(db);
        for (const [name, schema] of virtualTables) {
          if (!options.dataOnly && selected(name)) dumpLines.push(schema.trimEnd());
        }
        for (const tbl of db.tables.values()) {
          if (tbl.temporary || virtualTables.has(tbl.name) || tbl.name.startsWith("sqlite_") && tbl.name !== "sqlite_stat1") continue;
          if (!selected(tbl.name)) continue;
          if (!options.dataOnly) dumpLines.push(tbl.name === "sqlite_stat1" ? "ANALYZE sqlite_schema;" : `${tbl.sql.replace(/;*\s*$/, "")};`);
          const columns = tbl.columns.filter(column => !column.generatedExpr);
          const rowid = options.preserveRowids ? dumpRowid(tbl.columns.map(column => column.name), tbl.sql) : undefined;
          const columnList = rowid ? `("${rowid}",${columns.map(column => `"${column.name.replaceAll('"', '""')}"`).join(",")})` : "";
          for (const r of tbl.rows) {
            const vals = columns.map((c) => [...sqlQuoteParts(r.data[c.name] ?? null, options.newlines)].join("")).join(",");
            dumpLines.push(`INSERT INTO "${tbl.name.replaceAll('"', '""')}"${columnList} VALUES(${rowid ? `${r.rowid},` : ""}${vals});`);
          }
        }
        if (options.all && !options.noSys) {
          for (const tbl of db.tables.values()) {
            if (tbl.temporary || !tbl.columns.some(column => column.autoIncrement)) continue;
            dumpLines.push(`DELETE FROM sqlite_sequence WHERE name=${formatSqlQuote(tbl.name)};`);
            if (tbl.maxAutoInc > 0) dumpLines.push(`INSERT INTO sqlite_sequence VALUES(${formatSqlQuote(tbl.name)},${tbl.maxAutoInc});`);
          }
        }
        for (const idx of db.indexes.values()) {
          if (idx.temporary) continue;
          if (!options.dataOnly && selected(idx.name)) dumpLines.push(`${idx.sql.replace(/;*\s*$/, "")};`);
        }
        for (const v of db.views.values()) {
          if (v.temporary) continue;
          if (!options.dataOnly && selected(v.name)) dumpLines.push(`${v.sql.replace(/;*\s*$/, "")};`);
        }
        for (const tr of db.triggers.values()) {
          if (tr.temporary) continue;
          if (!options.dataOnly && selected(tr.name)) dumpLines.push(`${tr.sql.replace(/;*\s*$/, "")};`);
        }
        if (!options.dataOnly) dumpLines.push("COMMIT;");
        emitOutput(`${dumpLines.join("\n")}\n`);
        return true;
      }
      if (cmd === ".save" || cmd === ".backup") {
        const targetFile = parts[parts.length - 1];
        if (!targetFile || targetFile === "-" || !writeFileSync) return false;
        pendingSaves.push({ file: targetFile, bytes: db.serializeToBytes() });
        return true;
      }
      if (cmd === ".parameter" || cmd === ".param") {
        const sub = parts[1];
        if (sub === "set" && parts.length === 4) {
          const key = parts[2]!;
          const valRaw = parts[3]!;
          db.executeStatement("CREATE TABLE IF NOT EXISTS temp.sqlite_parameters(\n  key TEXT PRIMARY KEY,\n  value\n) WITHOUT ROWID");
          let val: SqlValue = valRaw;
          try {
            val = db.executeStatement(parameterExpression(valRaw))?.rows[0]?.[0] ?? null;
          } catch (error) {
            if (error instanceof RangeError) throw error;
          }
          db.executeStatement("INSERT OR REPLACE INTO temp.sqlite_parameters(key,value) VALUES(?1,?2)", [key, val]);
        } else if (sub === "unset" && parts.length === 3) {
          if ((db.executeStatement("SELECT name FROM sqlite_temp_master WHERE name='sqlite_parameters'"))?.rows.length) {
            db.executeStatement("DELETE FROM temp.sqlite_parameters WHERE key=?1", [parts[2]!]);
          }
        } else if (sub === "clear" && parts.length === 2) {
          db.executeStatement("DROP TABLE IF EXISTS temp.sqlite_parameters");
        } else if (sub === "list" && parts.length === 2) {
          const parameters = new Map<string, SqlValue>();
          if ((db.executeStatement("SELECT name FROM sqlite_temp_master WHERE name='sqlite_parameters'"))?.rows.length) {
            for (const [key, value] of (db.executeStatement("SELECT key,value FROM temp.sqlite_parameters"))?.rows ?? []) {
              parameters.set(String(key), value ?? null);
            }
          }
          for (const line of parameterList(parameters)) {
            emitOutput(line);
          }
        } else if (sub === "init" && parts.length === 2) {
          db.executeStatement("CREATE TABLE IF NOT EXISTS temp.sqlite_parameters(\n  key TEXT PRIMARY KEY,\n  value\n) WITHOUT ROWID");
        } else {
          emitOutput(parameterUsage);
        }
        return true;
      }
      if (cmd === ".read") {
        const srcFile = parts[1];
        if (!srcFile || !readFileSync) return false;
        const srcBytes = readFileSync(srcFile);
        if (!srcBytes) return false;
        if (srcBytes.includes(0)) return false;
        return processScriptSync(fatalSyncSqliteDecoder.decode(srcBytes));
      }
      if (cmd === ".import") {
        if ((state.dbPath !== ":memory:" && !writeFileSync) || state.readonly || !readFileSync) return false;
        let pIdx = 1;
        let formatOverride: "csv" | "ascii" | undefined;
        let skipRows = 0;
        while (pIdx < parts.length && parts[pIdx]!.startsWith("-")) {
          const flag = parts[pIdx]!;
          if (flag === "--csv" || flag === "--ascii") {
            formatOverride = flag === "--csv" ? "csv" : "ascii";
            pIdx += 1;
          } else if (flag === "--schema") {
            if (parts[pIdx + 1]?.toLowerCase() !== "main") return false;
            pIdx += 2;
          } else if (flag === "--skip") {
            skipRows = Number(parts[pIdx + 1]) || 0;
            pIdx += 2;
          } else {
            return false;
          }
        }
        const fileArg = parts[pIdx] ?? "";
        const tableArg = parts[pIdx + 1] ?? "";
        const fileBytes = readFileSync(fileArg);
        if (!fileBytes || fileBytes.byteLength > 16 * 1024 * 1024) return false;
        if (fileBytes.includes(0)) return false;
        const content = fatalSyncSqliteDecoder.decode(fileBytes);
        const ascii = formatOverride === "ascii";
        const sep = ascii ? "\x1f" : formatOverride === "csv" ? "," : state.colSeparator;
        const rowSep = ascii ? "\x1e" : formatOverride === "csv" || state.mode === "csv" && state.rowSeparator === "\r\n" ? "\n" : state.rowSeparator;
        let hasDiagnostics = false;
        const parser = new CsvRows(sep, () => { hasDiagnostics = true; }, ascii, rowSep);
        const parsedRows = [...parser.push(content, true)].slice(Math.max(0, skipRows));
        // The stdout-only fast path must defer imports that need diagnostics.
        if (hasDiagnostics) return false;
        let tbl = db.findTable(tableArg);
        if (parsedRows.length === 0) return Boolean(tbl);
        let dataRows = parsedRows;
        let colCount = tbl ? tbl.columns.length : (parsedRows[0]?.length ?? 0);
        if (!tbl) {
          const { columns: headerCols, renames } = importColumns(parsedRows[0]!);
          // This fast path cannot publish stderr; let the command report renaming.
          if (renames.length) return false;
          colCount = headerCols.length;
          dataRows = parsedRows.slice(1);
          const createSql = `CREATE TABLE "${tableArg}"(${headerCols.map((c) => `"${c.replaceAll('"', '""')}" TEXT`).join(", ")})`;
          db.executeStatement(createSql);
          tbl = db.findTable(tableArg);
        }
        if (dataRows.some(row => row.length !== colCount)) return false;
        const targetTableName = tbl ? tbl.name : tableArg;
        if (!db.bulkImportRows(targetTableName, dataRows)) {
          const values = dataRows.map(row => `(${row.map(value => `'${value.replaceAll("'", "''")}'`).join(", ")})`);
          for (let offset = 0; offset < values.length - 1; offset += 500) {
            db.executeStatement(`INSERT INTO "${targetTableName}" VALUES ${values.slice(offset, Math.min(offset + 500, values.length - 1)).join(", ")}`);
          }
          if (values.length) db.executeStatement(`INSERT INTO "${targetTableName}" VALUES ${values.at(-1)!}`);
        }
        state.dirty = true;
        return true;
      }
      return false;
    };

    const runSqlStatementSync = (stmt: string): boolean => {
      const trimmed = stmt.trim();
      if (!trimmed) return true;
      const isMutating = isMutatingStatement(trimmed);
      if (isMutating) {
        if (state.readonly) {
          if (!isTemporaryWrite(trimmed, db.executeStatement("SELECT type,name,tbl_name,sql FROM temp.sqlite_schema")?.rows ?? [])) return false;
        } else if (state.dbPath !== ":memory:" && !writeFileSync) return false;
      }
      if (state.echo) emitOutput(`${trimmed}\n`);
      const res = db.executeStatement(trimmed);
      if (isMutating) state.dirty = true;
      if (res) {
        emitOutput([...formatQueryParts(res, state)].join(""));
      }
      if (state.changes) {
        emitOutput(`changes: ${db.lastChanges ?? 0}   total_changes: ${db.totalChanges ?? 0}\n`);
      }
      return true;
    };

    const processScriptSync = (script: string): boolean => {
      const lines = script.split(/\r?\n/);
      let sqlBuffer: string[] = [];
      const flushSqlBuffer = (): boolean => {
        const joined = sqlBuffer.join("\n").trim();
        sqlBuffer = [];
        if (!joined) return true;
        const stmts = splitSqlStatements(joined);
        for (const st of stmts) {
          if (!runSqlStatementSync(st)) return false;
          if (state.exitRequested) return true;
        }
        return true;
      };
      for (const line of lines) {
        const trimmed = line.trim();
        if (sqlBuffer.length === 0 && trimmed.startsWith(".") && !/^\.\d/.test(trimmed)) {
          if (!executeDotCommandSync(line)) return false;
          if (state.exitRequested) return true;
        } else {
          sqlBuffer.push(line);
          if (isSqlComplete(sqlBuffer.join("\n"))) {
            if (!flushSqlBuffer()) return false;
            if (state.exitRequested) return true;
          }
        }
      }
      return flushSqlBuffer();
    };

    if (initFile) {
      if (!readFileSync) return undefined;
      const initBytes = readFileSync(initFile);
      if (!initBytes) return undefined;
      if (initBytes.includes(0) || !processScriptSync(fatalSyncSqliteDecoder.decode(initBytes))) return undefined;
    }

    for (const cmdStr of preCommands) {
      if (state.exitRequested) break;
      if (!processScriptSync(cmdStr)) return undefined;
    }

    if (!state.exitRequested) {
      if (positional.length >= 2) {
        for (let p = 1; p < positional.length; p += 1) {
          if (!processScriptSync(positional[p]!)) return undefined;
          if (state.exitRequested) break;
        }
      } else if (inBytes !== undefined) {
        if (inBytes.byteLength > 0 && (inBytes.includes(0) || !processScriptSync(fatalSyncSqliteDecoder.decode(inBytes)))) return undefined;
      } else if (preCommands.length === 0 && !initFile) {
        return undefined;
      }
    }

    // The string-only fast path cannot return invalid UTF-8 bytes losslessly.
    if (state.exitCode !== 0 || out.includes("\0") || /[\udc80-\udcff]/u.test(out)) return undefined;
    for (const save of pendingSaves) {
      if (!save.file || save.file.endsWith("/") || save.file.endsWith("/.") || save.file.includes("/./") || /(?:^|\/)\.\.(?:\/|$)/u.test(save.file)) return undefined;
    }
    if (state.dirty && state.dbPath !== ":memory:" && !state.readonly) {
      if (!state.dbPath || state.dbPath.endsWith("/") || state.dbPath.endsWith("/.") || state.dbPath.includes("/./") || /(?:^|\/)\.\.(?:\/|$)/u.test(state.dbPath)) return undefined;
    }
    for (const save of pendingSaves) {
      if (!writeFileSync || !writeFileSync(save.file, save.bytes)) return undefined;
    }
    if (state.dirty && state.dbPath !== ":memory:" && !state.readonly) {
      if (db.inTransaction) db.executeStatement("ROLLBACK");
      if (!writeFileSync || !writeFileSync(state.dbPath, db.serializeToBytes())) return undefined;
    }
    return out;
  } catch {
    return undefined;
  }
}
