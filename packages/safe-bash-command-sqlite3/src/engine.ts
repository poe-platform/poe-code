import {decodeJsonb, encodeJsonb, isJsonb} from "./jsonb.js";
import { readRtreeNodes, rtreeCoordinate, rtreeShadows } from "./rtree.js";
import { schemaIdentifier } from "./schema.js";
import { decodeSqlText, encodeSqlText } from "./text-bytes.js";
import { renameSqlTableReferences } from "./rename-table-references.js";
import { canonicalizeJson, JsonObject, JsonNumber, parseSqlJson } from "./json.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { decodeReal, formatReal, quoteReal } from "./real-output.js";
import { runSynchronously, runCooperatively, stepMap, stepFlatMap, stepFilter, stepSort, stepReduce, type SqlSteps, type StepResult } from "./execution.js";
import {
  type SqlValue,
  type StoredTableMeta,
  readSqliteDatabaseBytes,
  writeSqliteDatabaseBytes
} from "./btree.js";

// SQLite treats a lead byte and all following continuation bytes as one
// character, even when the sequence is not valid UTF-8.
function nextSqlTextOffset(bytes: Uint8Array, offset: number): number {
  if (bytes[offset++]! >= 0xc0) {
    while (offset < bytes.length && (bytes[offset]! & 0xc0) === 0x80) offset++;
  }
  return offset;
}

export function serializeSqlJson(value: unknown, preserveRealType = true): string {
  if (preserveRealType && value instanceof Uint8Array) return decodeJsonb(value);
  if (value instanceof JsonNumber) return value.source;
  if (value instanceof JsonText && preserveRealType) return value.valueOf();
  if (value instanceof String) return JSON.stringify(value.valueOf());
  if (typeof value === "bigint") return value.toString();
  if (value === Infinity) return "9e999";
  if (value === -Infinity) return "-9e999";
  if (value instanceof Number) {
    const number = value.valueOf();
    if (number === Infinity) return "9.0e+999";
    if (number === -Infinity) return "-9.0e+999";
    if (!Number.isFinite(number)) return "null";
    return preserveRealType ? formatReal(number, 15) : String(number);
  }
  if (Array.isArray(value)) return `[${value.map((item) => serializeSqlJson(item, preserveRealType)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${(value instanceof JsonObject ? value.entries : Object.entries(value)).map(([key, item]) => `${JSON.stringify(key)}:${serializeSqlJson(item, preserveRealType)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export type { SqlValue };

export class JsonText extends String {}

function jsonDocumentText(value: SqlValue): string {
  return value instanceof Uint8Array ? decodeJsonb(value) : toSqlString(value);
}

export interface QueryResultSet {
  columns: string[];
  rows: SqlValue[][];
}

type SourceMetadata = TableDef | { columns: Pick<ColumnDef, "name" | "type" | "collate">[]; fts5?: boolean | undefined };

type CteScope = Map<string, QueryResultSet | (() => SqlSteps<QueryResultSet>)>;

export interface ColumnDef {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: boolean;
  autoIncrement: boolean;
  unique: boolean;
  defaultExpr?: string | undefined;
  checkExpr?: string | undefined;
  collate?: string | undefined;
  generatedExpr?: string | undefined;
  generatedStored?: boolean | undefined;
}

export interface IndexDef {
  temporary?: boolean;
  name: string;
  tableName: string;
  unique: boolean;
  terms: { expr: ExprNode; column: string | null; collation: string; desc: boolean }[];
  sql: string;
}

export interface ViewDef {
  temporary?: boolean;
  name: string;
  columns?: string[] | undefined;
  selectSql: string;
  sql: string;
}

export interface TriggerDef {
  tableTemporary?: boolean;
  temporary?: boolean;
  name: string;
  timing: "BEFORE" | "AFTER" | "INSTEAD OF";
  event: "INSERT" | "UPDATE" | "DELETE";
  tableName: string;
  whenExpr?: string | undefined;
  bodySql: string;
  sql: string;
}

export interface TableRow {
  rowid: number | bigint;
  data: Record<string, SqlValue>;
}

interface ForeignKeyDef {
  columns: string[];
  table: string;
  target: string[];
  onDelete: string;
  onUpdate: string;
}

export interface TableDef {
  temporary?: boolean;
  name: string;
  sql: string;
  columns: ColumnDef[];
  rows: TableRow[];
  nextRowId: number | bigint;
  maxAutoInc: number | bigint;
  withoutRowId: boolean;
  strict: boolean;
  primaryKeyCols: string[];
  primaryKeyOrder?: { desc: boolean; collation: string | undefined }[] | undefined;
  uniqueColSets: string[][];
  implicitIndexes?: { columns: string[]; order: { desc: boolean; collation: string | undefined }[]; primary: boolean }[] | undefined;
  fts5?: boolean | undefined;
  rtree?: boolean | undefined;
  foreignKeys?: ForeignKeyDef[] | undefined;
}

// This bounded subset follows unicode61 for ASCII input. Reject other input
// instead of silently approximating Unicode categories or FTS query operators.
function* ftsTokens(text: string, query: boolean): SqlSteps<string[]> {
  const words: string[] = [];
  let word = "";
  for (const char of text + " ") {
    yield;
    const code = char.charCodeAt(0);
    const letter = code >= 65 && code <= 90 || code >= 97 && code <= 122;
    const digit = code >= 48 && code <= 57;
    if (code > 127 || query && !letter && !digit && !" \t\r\n".includes(char)) {
      throw new Error("unsupported FTS5 input: only ASCII text and bare alphanumeric query terms are supported");
    }
    if (letter || digit) word += char;
    else if (word) {
      if (query && ["AND", "OR", "NOT", "NEAR"].includes(word)) throw new Error("unsupported FTS5 query operator");
      words.push(word.toLowerCase());
      word = "";
    }
  }
  if (query && !words.length) throw new Error("unsupported FTS5 empty query");
  return words;
}

function schemaKey(name: string, temporary?: boolean): string {
  return temporary ? `temp\0${name}` : name;
}

function tableStorageColumns(table: TableDef): ColumnDef[] {
  const columns = table.columns.filter(column => !column.generatedExpr || column.generatedStored);
  if (!table.withoutRowId) return columns;
  const keys = table.primaryKeyCols.map((name) => name.toLowerCase());
  return [
    ...keys.map((name) => table.columns.find((column) => column.name.toLowerCase() === name)!),
    ...columns.filter((column) => !keys.includes(column.name.toLowerCase()))
  ];
}

interface SnapshotState {
  schemaOrder: string[];
  loadedMaster: StoredTableMeta[] | null;
  tables: Map<string, TableDef>;
  indexes: Map<string, IndexDef>;
  views: Map<string, ViewDef>;
  triggers: Map<string, TriggerDef>;
  userVersion: number;
  applicationId: number;
  schemaCookie: number;
}

const textDecoder = new TextDecoder("utf-8", { fatal: false });

export class SqliteConstraintError extends Error {
  readonly code = 19;
}

class SqliteRaiseError extends SqliteConstraintError {
  constructor(message: string, readonly action: string) { super(message); }
}

function cloneSqlValue(v: SqlValue): SqlValue {
  if (v instanceof Uint8Array) {
    return new Uint8Array(v);
  }
  if (v instanceof Number) {
    return new Number(v.valueOf());
  }
  return v;
}

function cloneTableDef(t: TableDef): TableDef {
  return {
    temporary: t.temporary ?? false,
    fts5: t.fts5,
    rtree: t.rtree,
    foreignKeys: t.foreignKeys?.map(key => ({ ...key, columns: [...key.columns], target: [...key.target] })),
    name: t.name,
    sql: t.sql,
    columns: t.columns.map((c) => ({ ...c })),
    rows: t.rows.map((r) => {
      const data: Record<string, SqlValue> = {};
      for (const [k, v] of Object.entries(r.data)) {
        data[k] = cloneSqlValue(v);
      }
      return { rowid: r.rowid, data };
    }),
    nextRowId: t.nextRowId,
    maxAutoInc: t.maxAutoInc,
    withoutRowId: t.withoutRowId,
    strict: t.strict,
    primaryKeyCols: [...t.primaryKeyCols],
    primaryKeyOrder: t.primaryKeyOrder?.map((key) => ({ ...key })),
    implicitIndexes: t.implicitIndexes?.map(index => ({ ...index, columns: [...index.columns], order: index.order.map(key => ({ ...key })) })),
    uniqueColSets: t.uniqueColSets.map((u) => [...u])
  };
}

// --- SQL Tokenizer ---
export interface Token {
  type: "word" | "string" | "ident" | "number" | "blob" | "op" | "punct" | "param";
  value: string;
  raw: string;
  leading?: string;
  parameter?: { index: number; name: string };
}

export function splitSqlStatements(sql: string): string[] {
  return Array.from(scanSqlStatements(sql), statement => statement.sql);
}

export function isSqlComplete(sql: string): boolean {
  for (const statement of scanSqlStatements(sql)) {
    if (!statement.complete) return false;
  }
  return true;
}

function* scanSqlStatements(sql: string): Generator<{sql: string; complete: boolean}> {
  let start = 0;
  let i = 0;
  let inTriggerBegin = 0;
  let afterCreateTrigger = false;
  let hasSql = false;

  while (i < sql.length) {
    const ch = sql[i]!;
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < sql.length && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) {
        i += 1;
      }
      if (i === sql.length) hasSql = true;
      i += 2;
      continue;
    }
    if (!/\s/.test(ch)) hasSql = true;
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "[") {
      i += 1;
      while (i < sql.length && sql[i] !== "]") {
        i += 1;
      }
      i += 1;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < sql.length && /[A-Za-z0-9_$]/.test(sql[j]!)) {
        j += 1;
      }
      const word = sql.slice(i, j).toUpperCase();
      if (word === "TRIGGER") {
        afterCreateTrigger = true;
      } else if (afterCreateTrigger && word === "BEGIN") {
        inTriggerBegin += 1;
      } else if (inTriggerBegin > 0 && word === "CASE") {
        inTriggerBegin += 1;
      } else if (inTriggerBegin > 0 && word === "END") {
        inTriggerBegin -= 1;
        if (inTriggerBegin === 0) {
          afterCreateTrigger = false;
        }
      }
      i = j;
      continue;
    }
    if (ch === ";" && inTriggerBegin === 0) {
      const stmt = sql.slice(start, i).trim();
      if (stmt.length > 0) {
        yield {sql: stmt, complete: true};
      }
      start = i + 1;
      afterCreateTrigger = false;
      hasSql = false;
    }
    i += 1;
  }
  const tail = sql.slice(start).trim();
  if (tail.length > 0) {
    yield {sql: tail, complete: !hasSql};
  }
}

export function tokenizeSql(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let previousEnd = 0;
  let largestSlot = 0;
  const namedSlots = new Map<string, number>();
  const slots = new Map<number, { index: number; name: string }>();
  const appendToken = (token: Token): void => {
    token.leading = sql.slice(previousEnd, i);
    previousEnd = i + token.raw.length;
    tokens.push(token);
  };
  while (i < sql.length) {
    const ch = sql[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < sql.length && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }
    if ((ch === "x" || ch === "X") && sql[i + 1] === "'") {
      let j = i + 2;
      while (j < sql.length && sql[j] !== "'") {
        j += 1;
      }
      const hex = sql.slice(i + 2, j);
      appendToken({ type: "blob", value: hex, raw: sql.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      let j = sql.indexOf(ch, i + 1);
      const escaped = j >= 0 && sql[j + 1] === ch;
      while (j >= 0 && sql[j + 1] === ch) {
        j = sql.indexOf(ch, j + 2);
      }
      if (j < 0) j = sql.length;
      // A small stored value must not keep the whole SQL statement alive.
      let value = "";
      if ((j - i - 1) * 2 >= sql.length) {
        const body = sql.slice(i + 1, j);
        value = escaped ? body.replaceAll(ch + ch, ch) : body;
      } else {
        for (let k = i + 1; k < j; k++) {
          value += sql[k]!;
          if (sql[k] === ch) k++;
        }
      }
      appendToken({ type: ch === "'" ? "string" : "ident", value, raw: sql.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (ch === "[") {
      let j = i + 1;
      while (j < sql.length && sql[j] !== "]") {
        j += 1;
      }
      appendToken({ type: "ident", value: sql.slice(i + 1, j), raw: sql.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (ch === "?" || ch === ":" || ch === "@" || ch === "$") {
      let j = i + 1;
      while (j < sql.length) {
        const next = sql[j]!;
        if (/[0-9]/.test(next) || (ch !== "?" && (/[A-Za-z_$]/.test(next) || next.charCodeAt(0) >= 128))) {
          j += 1;
        } else if (ch !== "?" && next === ":" && sql[j + 1] === ":") {
          j += 2;
        } else if (ch !== "?" && next === "(" && j > i + 1) {
          j += 1;
          while (j < sql.length && !/[\t\n\v\f\r ]/.test(sql[j]!)) {
            if (sql[j++] === ")") break;
          }
          break;
        } else {
          break;
        }
      }
      const name = sql.slice(i, j);
      const index = ch === "?" && name.length > 1
        ? Number(name.slice(1))
        : namedSlots.get(name) ?? largestSlot + 1;
      largestSlot = Math.max(largestSlot, index);
      let slot = slots.get(index);
      if (!slot) {
        slot = { index, name };
        slots.set(index, slot);
      } else if (slot.name === "?" && name !== "?") {
        // A later numbered alias supplies the CLI lookup name of an anonymous slot.
        slot.name = name;
      }
      if (name !== "?") namedSlots.set(name, index);
      appendToken({ type: "param", value: name, raw: name, parameter: slot });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(sql[i + 1] ?? ""))) {
      let j = i;
      if (ch === "0" && (sql[i + 1] === "x" || sql[i + 1] === "X")) {
        j += 2;
        while (j < sql.length && /[0-9a-fA-F]/.test(sql[j]!)) {
          j += 1;
        }
      } else {
        while (j < sql.length && /[0-9]/.test(sql[j]!)) {
          j += 1;
        }
        if (sql[j] === ".") {
          j += 1;
          while (j < sql.length && /[0-9]/.test(sql[j]!)) {
            j += 1;
          }
        }
        if (sql[j] === "e" || sql[j] === "E") {
          j += 1;
          if (sql[j] === "+" || sql[j] === "-") {
            j += 1;
          }
          while (j < sql.length && /[0-9]/.test(sql[j]!)) {
            j += 1;
          }
        }
      }
      const raw = sql.slice(i, j);
      appendToken({ type: "number", value: raw, raw });
      i = j;
      continue;
    }
    if (/[A-Za-z_\u0080-\uffff]/.test(ch)) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_$\u0080-\uffff]/.test(sql[j]!)) {
        j += 1;
      }
      const raw = sql.slice(i, j);
      appendToken({ type: "word", value: raw, raw });
      i = j;
      continue;
    }
    const three = sql.slice(i, i + 3);
    if (three === "->>") {
      appendToken({ type: "op", value: three, raw: three });
      i += 3;
      continue;
    }
    const two = sql.slice(i, i + 2);
    if (["||", "!=", "<>", "<=", ">=", "==", "<<", ">>", "->"].includes(two)) {
      appendToken({ type: "op", value: two, raw: two });
      i += 2;
      continue;
    }
    if (["(", ")", ",", ";", "."].includes(ch)) {
      appendToken({ type: "punct", value: ch, raw: ch });
      i += 1;
      continue;
    }
    appendToken({ type: "op", value: ch, raw: ch });
    i += 1;
  }
  return tokens;
}

// Argument ranges include scalar, aggregate, and window functions. Validate at
// parse time so empty results and short-circuit expressions cannot hide errors.
const functionArgumentCounts: Record<string, number | readonly [number, number]> = {
  TYPEOF: 1, LENGTH: 1, OCTET_LENGTH: 1, UPPER: 1, LOWER: 1,
  TRIM: [1, 2], LTRIM: [1, 2], RTRIM: [1, 2], SUBSTR: [2, 3], SUBSTRING: [2, 3],
  REPLACE: 3, INSTR: 2, PRINTF: [0, Infinity], FORMAT: [0, Infinity],
  CONCAT: [1, Infinity], CONCAT_WS: [2, Infinity], REVERSE: 1, REPEAT: 2,
  LPAD: [2, 3], RPAD: [2, 3], CHAR: [0, Infinity], UNICODE: 1, HEX: 1,
  UNHEX: [1, 2], QUOTE: 1, ABS: 1, ROUND: [1, 2], CEIL: 1, CEILING: 1,
  FLOOR: 1, TRUNC: 1, SIGN: 1, SQRT: 1, POW: 2, POWER: 2, EXP: 1, LN: 1,
  LOG: [1, 2], LOG10: 1, LOG2: 1, SIN: 1, COS: 1, TAN: 1, ASIN: 1,
  ACOS: 1, ATAN: 1, ATAN2: 2, PI: 0, DEGREES: 1, RADIANS: 1, MOD: 2,
  MIN: [1, Infinity], MAX: [1, Infinity], RANDOM: 0, RANDOMBLOB: 1, ZEROBLOB: 1,
  CHANGES: 0, TOTAL_CHANGES: 0, LAST_INSERT_ROWID: 0, SQLITE_VERSION: 0, SQLITE_SOURCE_ID: 0,
  LIKELIHOOD: 2, LIKELY: 1, UNLIKELY: 1, GLOB: 2, LIKE: [2, 3],
  DATE: [0, Infinity], TIME: [0, Infinity], DATETIME: [0, Infinity],
  JULIANDAY: [0, Infinity], UNIXEPOCH: [0, Infinity], STRFTIME: [0, Infinity],
  JSON: 1, JSONB: 1, JSON_VALID: [1, 2], JSON_QUOTE: 1,
  JSON_ARRAY: [0, Infinity], JSON_OBJECT: [0, Infinity], JSON_EXTRACT: [0, Infinity],
  JSON_TYPE: [1, 2], JSON_ARRAY_LENGTH: [1, 2], JSON_SET: [0, Infinity],
  JSON_INSERT: [0, Infinity], JSON_REPLACE: [0, Infinity], JSON_REMOVE: [0, Infinity], JSON_PATCH: 2,
  RAISE: [1, 2], COALESCE: [2, Infinity], IFNULL: 2, IIF: [2, Infinity], IF: [2, Infinity], NULLIF: 2,
  COUNT: [0, 1], SUM: 1, TOTAL: 1, AVG: 1, GROUP_CONCAT: [1, 2], STRING_AGG: 2,
  JSON_GROUP_ARRAY: 1, JSON_GROUP_OBJECT: 2,
  ROW_NUMBER: 0, RANK: 0, DENSE_RANK: 0, NTILE: 1, PERCENT_RANK: 0, CUME_DIST: 0,
  LAG: [1, 3], LEAD: [1, 3], FIRST_VALUE: 1, LAST_VALUE: 1, NTH_VALUE: 2
};

// --- Expression AST ---
export type ExprNode =
  | { kind: "literal"; value: SqlValue; booleanLiteral?: true; integerLiteral?: string }
  | { kind: "column"; table?: string | undefined; name: string; doubleQuoted?: boolean; token?: Token | undefined }
  | { kind: "star"; table?: string | undefined }
  | { kind: "param"; name: string; index: number }
  | { kind: "unary"; op: string; expr: ExprNode }
  | { kind: "row"; items: ExprNode[] }
  | { kind: "binary"; op: string; left: ExprNode; right: ExprNode }
  | { kind: "collate"; expr: ExprNode; collation: string }
  | { kind: "between"; expr: ExprNode; low: ExprNode; high: ExprNode; not: boolean }
  | { kind: "in_list"; expr: ExprNode; list: ExprNode[]; not: boolean }
  | { kind: "in_subquery"; expr: ExprNode; subquerySql: string; tokens?: Token[]; not: boolean }
  | { kind: "is_null"; expr: ExprNode; not: boolean }
  | { kind: "case"; base?: ExprNode | undefined; branches: { when: ExprNode; then: ExprNode }[]; elseExpr?: ExprNode | undefined }
  | { kind: "cast"; expr: ExprNode; targetType: string }
  | {
      kind: "func";
      name: string;
      args: ExprNode[];
      distinct?: boolean | undefined;
      star?: boolean | undefined;
      orderBy?: WindowSpec["orderBy"];
      filterWhere?: ExprNode | undefined;
      over?: {
        partitionBy: ExprNode[];
        orderBy: { expr: ExprNode; desc: boolean; nulls?: "FIRST" | "LAST" | undefined | undefined }[];
        frameBounds?: { type: "ROWS" | "RANGE" | "GROUPS"; start: WindowBound; end: WindowBound; exclude?: "CURRENT ROW" | "GROUP" | "TIES" | "NO OTHERS" } | undefined;
      } | undefined;
    }
  | { kind: "subquery"; sql: string; tokens?: Token[]; exists?: boolean; notExists?: boolean };

type WindowBound = number | { expr: ExprNode; direction: -1 | 1 };

type WindowSpec = NonNullable<Extract<ExprNode, { kind: "func" }>["over"]>;

interface ExprEvaluation {
  group: Record<string, SqlValue>[];
  window?: { rowIdx: number; results: Map<ExprNode, SqlValue[]> };
}

function isAggregateFunction(expr: ExprNode): boolean {
  if (expr.kind !== "func" || expr.over) return false;
  const name = expr.name.toUpperCase();
  return ["COUNT", "SUM", "TOTAL", "AVG", "MIN", "MAX", "GROUP_CONCAT", "STRING_AGG", "JSON_GROUP_ARRAY", "JSON_GROUP_OBJECT"].includes(name)
    && !((name === "MIN" || name === "MAX") && expr.args.length > 1);
}

function expressionChildren(expr: ExprNode): ExprNode[] {
  switch (expr.kind) {
    case "unary":
    case "collate":
    case "is_null":
    case "cast":
    case "in_subquery":
      return [expr.expr];
    case "row":
      return expr.items;
    case "binary":
      return [expr.left, expr.right];
    case "between":
      return [expr.expr, expr.low, expr.high];
    case "in_list":
      return [expr.expr, ...expr.list];
    case "func":
      return expr.args;
    case "case":
      return [
        ...(expr.base ? [expr.base] : []),
        ...expr.branches.flatMap((branch) => [branch.when, branch.then]),
        ...(expr.elseExpr ? [expr.elseExpr] : [])
      ];
    default:
      return [];
  }
}

function reconstructTokensSql(tokens: Token[]): string {
  let out = "";
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    const prev = tokens[i - 1];
    const noSpaceBefore =
      t.value === "," ||
      t.value === ")" ||
      t.value === "." ||
      t.value === ";" ||
      prev?.value === "(" ||
      prev?.value === ".";
    if (i > 0) {
      out += t.leading ?? (noSpaceBefore ? "" : " ");
    }
    out += t.raw;
  }
  return out;
}

function isFromClause(tokens: Token[], index: number): boolean {
  const isWord = (offset: number, word: string): boolean => {
    const token = tokens[index + offset];
    return token?.type === "word" && token.value.toUpperCase() === word;
  };
  return isWord(0, "FROM") && !(isWord(-1, "DISTINCT") && (
    isWord(-2, "IS") || (isWord(-2, "NOT") && isWord(-3, "IS"))
  ));
}

class ExprParser {
  public pos = 0;
  constructor(public tokens: Token[], private windows = new Map<string, WindowSpec>()) {}

  parseWindow(): WindowSpec {
    if (!this.matchValue("(")) {
      const name = this.tokens[this.pos++]?.value ?? "";
      const window = this.windows.get(foldAsciiCase(name));
      if (!window) throw new Error(`no such window: ${name}`);
      return window;
    }
    let partitionBy: ExprNode[] = [];
    let orderBy: { expr: ExprNode; desc: boolean; nulls?: "FIRST" | "LAST" | undefined }[] = [];
    let frameBounds: { type: "ROWS" | "RANGE" | "GROUPS"; start: WindowBound; end: WindowBound; exclude?: "CURRENT ROW" | "GROUP" | "TIES" | "NO OTHERS" } | undefined;
    const baseToken = this.peek();
    let base: WindowSpec | undefined;
    if (baseToken && (baseToken.type === "ident" || baseToken.type === "string" ||
        (baseToken.type === "word" && !["PARTITION", "ORDER", "ROWS", "RANGE", "GROUPS"].includes(baseToken.value.toUpperCase())))) {
      this.pos += 1;
      base = this.windows.get(foldAsciiCase(baseToken.value));
      if (!base) throw new Error(`no such window: ${baseToken.value}`);
      if (base.frameBounds) throw new Error(`cannot override frame specification of window: ${baseToken.value}`);
      partitionBy = base.partitionBy;
      orderBy = base.orderBy;
    }
    if (this.matchWord("PARTITION")) {
      if (base) throw new Error(`cannot override PARTITION clause of window: ${baseToken!.value}`);
      this.matchWord("BY");
      do {
        partitionBy.push(this.parseExpression());
      } while (this.matchValue(","));
    }
    if (this.matchWord("ORDER")) {
      if (base?.orderBy.length) throw new Error(`cannot override ORDER BY clause of window: ${baseToken!.value}`);
      orderBy = [];
      this.matchWord("BY");
      do {
        const expr = this.parseExpression();
        let desc = false;
        if (this.matchWord("DESC")) {
          desc = true;
        } else {
          this.matchWord("ASC");
        }
        let nulls: "FIRST" | "LAST" | undefined;
        if (this.matchWord("NULLS")) {
          if (this.matchWord("FIRST")) {
            nulls = "FIRST";
          } else if (this.matchWord("LAST")) {
            nulls = "LAST";
          }
        }
        orderBy.push({ expr, desc, nulls });
      } while (this.matchValue(","));
    }
    if (this.matchWord("ROWS") || this.matchWord("RANGE") || this.matchWord("GROUPS")) {
      const type = this.tokens[this.pos - 1]!.value.toUpperCase() as "ROWS" | "RANGE" | "GROUPS";
      let hasOffset = false;
      const parseBound = (): WindowBound => {
        if (this.matchWord("UNBOUNDED")) {
          if (this.matchWord("PRECEDING")) return -Infinity;
          if (this.matchWord("FOLLOWING")) return Infinity;
          throw new Error("invalid frame bound");
        }
        if (this.matchWord("CURRENT")) {
          if (!this.matchWord("ROW")) throw new Error("invalid frame bound");
          return 0;
        }
        hasOffset = true;
        const expr = this.parseExpression();
        if (this.matchWord("PRECEDING")) return { expr, direction: -1 };
        if (this.matchWord("FOLLOWING")) return { expr, direction: 1 };
        throw new Error("invalid frame bound");
      };
      const between = this.matchWord("BETWEEN");
      const start = parseBound();
      if (between && !this.matchWord("AND")) throw new Error("invalid frame specification");
      const end = between ? parseBound() : 0;
      const startKind = typeof start === "number" ? start : start.direction;
      const endKind = typeof end === "number" ? end : end.direction;
      if (start === Infinity || end === -Infinity || startKind > endKind) {
        throw new Error("unsupported frame specification");
      }
      frameBounds = { type, start, end };
      if (this.matchWord("EXCLUDE")) {
        if (this.matchWord("CURRENT") && this.matchWord("ROW")) {
          frameBounds.exclude = "CURRENT ROW";
        } else if (this.matchWord("GROUP")) {
          frameBounds.exclude = "GROUP";
        } else if (this.matchWord("TIES")) {
          frameBounds.exclude = "TIES";
        } else if (this.matchWord("NO") && this.matchWord("OTHERS")) {
          frameBounds.exclude = "NO OTHERS";
        } else {
          throw new Error("invalid EXCLUDE clause");
        }
      }
      if (type === "RANGE" && hasOffset && orderBy.length !== 1) {
        throw new Error("RANGE with offset PRECEDING/FOLLOWING requires one ORDER BY expression");
      }
    }
    if (!this.matchValue(")")) throw new Error("invalid window specification");
    return { partitionBy, orderBy, frameBounds };
  }

  peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  matchWord(word: string): boolean {
    const t = this.peek();
    if (t && t.type === "word" && t.value.toUpperCase() === word.toUpperCase()) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  isWord(word: string, offset = 0): boolean {
    const t = this.peek(offset);
    return Boolean(t && t.type === "word" && t.value.toUpperCase() === word.toUpperCase());
  }

  matchValue(val: string): boolean {
    const t = this.peek();
    if (t && t.value === val) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  parseExpression(): ExprNode {
    return this.parseOr();
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.matchWord("OR")) {
      const right = this.parseAnd();
      left = { kind: "binary", op: "OR", left, right };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseNot();
    while (this.matchWord("AND")) {
      const right = this.parseNot();
      left = { kind: "binary", op: "AND", left, right };
    }
    return left;
  }

  private parseNot(): ExprNode {
    if (this.matchWord("NOT")) {
      if (this.isWord("EXISTS")) {
        this.pos += 1;
        const tokens = this.consumeParenthesizedTokens();
        const subSql = reconstructTokensSql(tokens);
        return { kind: "subquery", sql: subSql, tokens, exists: true, notExists: true };
      }
      return { kind: "unary", op: "NOT", expr: this.parseNot() };
    }
    return this.parseComparison();
  }

  private parseComparison(): ExprNode {
    let left = this.parseBitwise();

    while (true) {
      let negated = false;
      const savePos = this.pos;
      if (this.matchWord("NOT")) {
        negated = true;
      }

      if (this.matchWord("BETWEEN")) {
        const low = this.parseBitwise();
        this.matchWord("AND");
        const high = this.parseBitwise();
        left = { kind: "between", expr: left, low, high, not: negated };
        continue;
      }

      if (this.matchWord("IN")) {
        if (this.matchValue("(")) {
          if (this.isWord("SELECT") || this.isWord("WITH") || this.isWord("VALUES")) {
            this.pos -= 1;
            const tokens = this.consumeParenthesizedTokens();
            const subSql = reconstructTokensSql(tokens);
            left = { kind: "in_subquery", expr: left, subquerySql: subSql, tokens, not: negated };
          } else {
            const list: ExprNode[] = [];
            if (!this.matchValue(")")) {
              do {
                list.push(this.parseExpression());
              } while (this.matchValue(","));
              this.matchValue(")");
            }
            left = { kind: "in_list", expr: left, list, not: negated };
          }
        } else {
          // IN table_name
          const tblTok = this.tokens[this.pos++];
          let tableSql = `"${(tblTok?.value ?? "").replaceAll('"', '""')}"`;
          if (this.matchValue(".")) tableSql += `."${(this.tokens[this.pos++]?.value ?? "").replaceAll('"', '""')}"`;
          left = { kind: "in_subquery", expr: left, subquerySql: `SELECT * FROM ${tableSql}`, not: negated };
        }
        continue;
      }

      if (this.matchWord("LIKE") || this.matchWord("GLOB") || this.matchWord("REGEXP") || this.matchWord("MATCH")) {
        const opWord = this.tokens[this.pos - 1]!.value.toUpperCase();
        let right = this.parseBitwise();
        if (this.matchWord("ESCAPE")) {
          const esc = this.parseBitwise();
          right = { kind: "func", name: "__like_escape__", args: [right, esc] };
        }
        const node: ExprNode = { kind: "binary", op: opWord, left, right };
        left = negated ? { kind: "unary", op: "NOT", expr: node } : node;
        continue;
      }

      if (negated) {
        this.pos = savePos;
      }

      if (this.matchWord("IS")) {
        const isNot = this.matchWord("NOT");
        if (this.matchWord("NULL") || this.matchWord("NULLS")) {
          left = { kind: "is_null", expr: left, not: isNot };
          continue;
        }
        if (this.matchWord("DISTINCT")) {
          this.matchWord("FROM");
          const right = this.parseBitwise();
          left = { kind: "binary", op: isNot ? "IS" : "IS NOT", left, right };
          continue;
        }
        const right = this.parseBitwise();
        left = { kind: "binary", op: isNot ? "IS NOT" : "IS", left, right };
        continue;
      }

      if (this.matchWord("ISNULL")) {
        left = { kind: "is_null", expr: left, not: false };
        continue;
      }
      if (this.matchWord("NOTNULL")) {
        left = { kind: "is_null", expr: left, not: true };
        continue;
      }

      const tok = this.peek();
      if (tok && tok.type === "op" && ["=", "==", "!=", "<>", "<", "<=", ">", ">="].includes(tok.value)) {
        this.pos += 1;
        const right = this.parseBitwise();
        left = { kind: "binary", op: tok.value, left, right };
        continue;
      }
      break;
    }

    return left;
  }

  private parseBitwise(): ExprNode {
    let left = this.parseAdditive();
    while (true) {
      const tok = this.peek();
      if (tok && tok.type === "op" && ["<<", ">>", "&", "|"].includes(tok.value)) {
        this.pos += 1;
        const right = this.parseAdditive();
        left = { kind: "binary", op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (true) {
      const tok = this.peek();
      if (tok && tok.type === "op" && ["+", "-"].includes(tok.value)) {
        this.pos += 1;
        const right = this.parseMultiplicative();
        left = { kind: "binary", op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseConcatenation();
    while (true) {
      const tok = this.peek();
      if (tok && tok.type === "op" && ["*", "/", "%"].includes(tok.value)) {
        this.pos += 1;
        const right = this.parseConcatenation();
        left = { kind: "binary", op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseConcatenation(): ExprNode {
    let left = this.parseUnary();
    while (true) {
      const tok = this.peek();
      if (!tok || tok.type !== "op" || !["||", "->", "->>"].includes(tok.value)) break;
      this.pos += 1;
      left = { kind: "binary", op: tok.value, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    const tok = this.peek();
    if (tok && tok.type === "op" && (tok.value === "-" || tok.value === "+" || tok.value === "~")) {
      this.pos += 1;
      const expr = this.parseUnary();
      // SQLite folds unary plus and parentheses before negating integer literals.
      let literal = expr;
      while (tok.value === "-" && literal.kind === "unary" && literal.op === "+") literal = literal.expr;
      if (tok.value === "-" && literal.kind === "literal" && literal.integerLiteral !== undefined) {
        const exact = BigInt(literal.integerLiteral);
        if (exact === -INT64_MIN) {
          if (literal.integerLiteral.toLowerCase().startsWith("0x")) {
            throw new Error(`hex literal too big: -${literal.integerLiteral}`);
          }
          return { kind: "literal", value: INT64_MIN };
        }
      }
      return { kind: "unary", op: tok.value, expr };
    }
    let expr = this.parsePrimary();
    while (this.matchWord("COLLATE")) {
      const colTok = this.tokens[this.pos++];
      expr = { kind: "collate", expr, collation: colTok?.value ?? "BINARY" };
    }
    return expr;
  }

  private consumeParenthesizedTokens(): Token[] {
    this.matchValue("(");
    let depth = 1;
    const inner: Token[] = [];
    while (this.pos < this.tokens.length && depth > 0) {
      const t = this.tokens[this.pos++]!;
      if (t.value === "(") {
        depth += 1;
      } else if (t.value === ")") {
        depth -= 1;
        if (depth === 0) {
          break;
        }
      }
      inner.push(t);
    }
    return inner;
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();
    if (!tok) {
      throw new Error("incomplete input");
    }

    if (this.matchWord("EXISTS")) {
      const tokens = this.consumeParenthesizedTokens();
      const subSql = reconstructTokensSql(tokens);
      return { kind: "subquery", sql: subSql, tokens, exists: true };
    }

    if (this.matchWord("CASE")) {
      let base: ExprNode | undefined;
      if (!this.isWord("WHEN")) {
        base = this.parseExpression();
      }
      const branches: { when: ExprNode; then: ExprNode }[] = [];
      while (this.matchWord("WHEN")) {
        const when = this.parseExpression();
        this.matchWord("THEN");
        const then = this.parseExpression();
        branches.push({ when, then });
      }
      let elseExpr: ExprNode | undefined;
      if (this.matchWord("ELSE")) {
        elseExpr = this.parseExpression();
      }
      this.matchWord("END");
      return { kind: "case", base, branches, elseExpr };
    }

    if (this.matchWord("CAST")) {
      this.matchValue("(");
      const expr = this.parseExpression();
      this.matchWord("AS");
      const typeParts: string[] = [];
      while (this.pos < this.tokens.length && this.peek()?.value !== ")") {
        const t = this.tokens[this.pos++]!;
        if (t.value === "(") {
          while (this.pos < this.tokens.length && this.peek()?.value !== ")") {
            this.pos += 1;
          }
          this.matchValue(")");
        } else {
          typeParts.push(t.value);
        }
      }
      this.matchValue(")");
      return { kind: "cast", expr, targetType: typeParts.join(" ").toUpperCase() };
    }

    if (tok.value === "(") {
      if (this.isWord("SELECT", 1) || this.isWord("WITH", 1) || this.isWord("VALUES", 1)) {
        const tokens = this.consumeParenthesizedTokens();
        const subSql = reconstructTokensSql(tokens);
        return { kind: "subquery", sql: subSql, tokens };
      }
      this.pos += 1;
      const expr = this.parseExpression();
      if (this.matchValue(",")) {
        const items = [expr];
        do { items.push(this.parseExpression()); } while (this.matchValue(","));
        if (!this.matchValue(")")) throw new Error("incomplete input");
        return { kind: "row", items };
      }
      if (!this.matchValue(")")) throw new Error("incomplete input");
      return expr;
    }

    if (tok.type === "number") {
      this.pos += 1;
      const spelling = tok.value.toLowerCase();
      if (spelling.startsWith("0x")) {
        const exact = BigInt(tok.value);
        if (exact > 0xffffffffffffffffn) throw new Error(`hex literal too big: ${tok.value}`);
        return { kind: "literal", value: integerResult(BigInt.asIntN(64, exact)), integerLiteral: tok.value };
      }
      if (spelling.includes(".") || spelling.includes("e")) {
        return { kind: "literal", value: new Number(Number(tok.value)) };
      }
      return { kind: "literal", value: integerResult(BigInt(tok.value)), integerLiteral: tok.value };
    }

    if (tok.type === "string") {
      this.pos += 1;
      return { kind: "literal", value: tok.value };
    }

    if (tok.type === "blob") {
      this.pos += 1;
      const hex = tok.value;
      const bytes = new Uint8Array(Math.floor(hex.length / 2));
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
      }
      return { kind: "literal", value: bytes };
    }

    if (tok.type === "param") {
      this.pos += 1;
      return { kind: "param", ...tok.parameter! };
    }

    if (tok.type === "op" && tok.value === "*") {
      this.pos += 1;
      return { kind: "star" };
    }

    if (tok.type === "word") {
      const upper = tok.value.toUpperCase();
      if (upper === "NULL") {
        this.pos += 1;
        return { kind: "literal", value: null };
      }
      if (upper === "TRUE") {
        this.pos += 1;
        return { kind: "literal", value: 1, booleanLiteral: true };
      }
      if (upper === "FALSE") {
        this.pos += 1;
        return { kind: "literal", value: 0, booleanLiteral: true };
      }
      if (upper === "CURRENT_TIMESTAMP") {
        this.pos += 1;
        return { kind: "func", name: "datetime", args: [{ kind: "literal", value: "now" }] };
      }
      if (upper === "CURRENT_DATE") {
        this.pos += 1;
        return { kind: "func", name: "date", args: [{ kind: "literal", value: "now" }] };
      }
      if (upper === "CURRENT_TIME") {
        this.pos += 1;
        return { kind: "func", name: "time", args: [{ kind: "literal", value: "now" }] };
      }
    }

    if (tok.type === "word" || tok.type === "ident") {
      this.pos += 1;
      const name = tok.value;

      // Function call
      if (this.peek()?.value === "(") {
        this.pos += 1;
        let distinct = false;
        let star = false;
        const args: ExprNode[] = [];
        if (this.matchValue("*")) {
          star = true;
        } else if (this.peek()?.value !== ")") {
          if (this.matchWord("DISTINCT")) {
            distinct = true;
          } else {
            this.matchWord("ALL");
          }
          do {
            args.push(this.parseExpression());
          } while (this.matchValue(","));
        }
        const orderBy: WindowSpec["orderBy"] = [];
        if (this.matchWord("ORDER")) {
          if (!this.matchWord("BY")) throw new Error('expected BY after ORDER');
          do {
            const expr = this.parseExpression();
            const desc = this.matchWord("DESC");
            if (!desc) this.matchWord("ASC");
            let nulls: "FIRST" | "LAST" | undefined;
            if (this.matchWord("NULLS")) {
              if (this.matchWord("FIRST")) nulls = "FIRST";
              else {
                if (!this.matchWord("LAST")) throw new Error('expected FIRST or LAST after NULLS');
                nulls = "LAST";
              }
            }
            orderBy.push({ expr, desc, nulls });
          } while (this.matchValue(","));
        }
        this.matchValue(")");

        const count = functionArgumentCounts[name.toUpperCase()];
        if (count === undefined) throw new Error(`in prepare, no such function: ${name}`);
        const [min, max] = typeof count === "number" ? [count, count] : count;
        if (args.length < min || args.length > max) {
          throw new Error(`in prepare, wrong number of arguments to function ${name}()`);
        }

        let filterWhere: ExprNode | undefined;
        if (this.matchWord("FILTER")) {
          this.matchValue("(");
          this.matchWord("WHERE");
          filterWhere = this.parseExpression();
          this.matchValue(")");
        }

        const over = this.matchWord("OVER") ? this.parseWindow() : undefined;
        if (over && distinct) throw new Error("DISTINCT is not supported for window functions");
        if (over && filterWhere && !isAggregateFunction({ kind: "func", name, args })) {
          throw new Error("FILTER clause may only be used with aggregate window functions");
        }

        return { kind: "func", name, args, distinct, star, orderBy, filterWhere, over };
      }

      // Table.column or Table.*
      if (this.matchValue(".")) {
        const next = this.peek();
        if (next && next.value === "*") {
          this.pos += 1;
          return { kind: "star", table: name };
        }
        const colTok = this.tokens[this.pos++];
        if (this.matchValue(".")) {
          // schema.table.column
          const realColTok = this.tokens[this.pos++];
          return { kind: "column", table: `${name}.${colTok?.value ?? ""}`, name: realColTok?.value ?? "", token: realColTok };
        }
        return { kind: "column", table: name, name: colTok?.value ?? "", token: colTok };
      }

      return { kind: "column", name, doubleQuoted: tok.raw.startsWith('"'), token: tok };
    }

    this.pos += 1;
    return { kind: "literal", value: null };
  }
}

export function parseExprSql(sql: string): ExprNode {
  const parser = new ExprParser(tokenizeSql(sql));
  return parser.parseExpression();
}

// --- Value Comparison & Coercion Helpers ---
function typeRank(v: SqlValue): number {
  if (v === null || v === undefined) {
    return 0;
  }
  if (typeof v === "number" || typeof v === "bigint" || v instanceof Number) {
    return 1;
  }
  if (typeof v === "string" || v instanceof String) {
    return 2;
  }
  return 3; // Uint8Array blob
}

function foldAsciiCase(value: string): string {
  let folded = "";
  for (const char of value) {
    const code = char.charCodeAt(0);
    folded += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : char;
  }
  return folded;
}

export function compareSqlValues(a: SqlValue, b: SqlValue, collation = "BINARY"): number {
  const rA = typeRank(a);
  const rB = typeRank(b);
  if (rA !== rB) {
    return rA - rB;
  }
  if (rA === 0) {
    return 0;
  }
  if (rA === 1) {
    const nA = a instanceof Number ? a.valueOf() : (a as number | bigint);
    const nB = b instanceof Number ? b.valueOf() : (b as number | bigint);
    return nA < nB ? -1 : nA > nB ? 1 : 0;
  }
  if (rA === 2) {
    let sA = String(a);
    let sB = String(b);
    const col = collation.toUpperCase();
    if (col === "RTRIM") {
      sA = sA.replace(/ +$/, "");
      sB = sB.replace(/ +$/, "");
    } else if (col === "NOCASE") {
      sA = foldAsciiCase(sA);
      sB = foldAsciiCase(sB);
    }
    a = encodeSqlText(sA);
    b = encodeSqlText(sB);
  }
  const uA = a as Uint8Array;
  const uB = b as Uint8Array;
  const minLen = Math.min(uA.byteLength, uB.byteLength);
  const noCase = rA === 2 && collation.toUpperCase() === "NOCASE";
  for (let i = 0; i < minLen; i += 1) {
    if (uA[i]! !== uB[i]!) {
      return uA[i]! - uB[i]!;
    }
    // SQLite's NOCASE stops at NUL, then breaks ties by the full byte length.
    if (noCase && uA[i] === 0) break;
  }
  return uA.byteLength - uB.byteLength;
}

function toSqlNumber(v: SqlValue): number {
  if (v === null || v === undefined) {
    return 0;
  }
  if (typeof v === "bigint") {
    return Number(v);
  }
  if (v instanceof Number) {
    return v.valueOf();
  }
  if (typeof v === "number") {
    return v;
  }
  if (typeof v === "string" || v instanceof String) {
    const trimmed = String(v).trim();
    const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(trimmed);
    return m ? Number(m[0]) : 0;
  }
  return 0;
}

// Math functions require a complete numeric argument, unlike SQL casts.
function toMathNumber(value: SqlValue): number {
  if (typeof value === "number" || value instanceof Number || typeof value === "bigint") {
    return Number(value);
  }
  if (typeof value === "string" || value instanceof String) {
    const raw = String(value);
    let start = 0, end = raw.length;
    while (start < end && " \t\n\v\f\r".includes(raw[start]!)) start += 1;
    while (end > start && " \t\n\v\f\r".includes(raw[end - 1]!)) end -= 1;
    const text = raw.slice(start, end);
    if (text && [...text].every(char => "0123456789.+-eE".includes(char))) return Number(text);
  }
  return NaN;
}

const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;

function compactInteger(value: bigint): number | bigint {
  return Number.isSafeInteger(Number(value)) ? Number(value) : value;
}

function nextInteger(value: number | bigint): number | bigint {
  return compactInteger(BigInt(value) + 1n);
}

function maxInteger(a: number | bigint, b: number | bigint): number | bigint {
  return a > b ? a : b;
}

function integerResult(value: bigint): SqlValue {
  if (value < INT64_MIN || value > INT64_MAX) return new Number(Number(value));
  return Number.isSafeInteger(Number(value)) ? Number(value) : value;
}

function integerPrefix(value: SqlValue): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" || value instanceof Number) {
    const number = Math.trunc(Number(value));
    if (number >= Number(INT64_MAX)) return INT64_MAX;
    if (number <= Number(INT64_MIN)) return INT64_MIN;
    return Number.isFinite(number) ? BigInt(number) : 0n;
  }
  let text = toSqlString(value);
  let offset = 0;
  while (offset < text.length && " \t\n\v\f\r".includes(text[offset]!)) offset += 1;
  text = text.slice(offset);
  let end = text[0] === "+" || text[0] === "-" ? 1 : 0;
  const start = end;
  while (end < text.length && "0123456789".includes(text[end]!)) end += 1;
  return end === start ? 0n : BigInt(text.slice(0, end));
}

function arithmeticNumber(value: SqlValue): SqlValue {
  if (typeof value === "bigint" || typeof value === "number" || value instanceof Number) return value;
  const text = toSqlString(value).trimStart();
  let end = text[0] === "+" || text[0] === "-" ? 1 : 0;
  let digits = 0;
  while (end < text.length && "0123456789".includes(text[end]!)) { end += 1; digits += 1; }
  let real = false;
  if (text[end] === ".") {
    real = true;
    end += 1;
    while (end < text.length && "0123456789".includes(text[end]!)) { end += 1; digits += 1; }
  }
  if (!digits) return 0;
  if (text[end] === "e" || text[end] === "E") {
    let exponentEnd = end + 1;
    if (text[exponentEnd] === "+" || text[exponentEnd] === "-") exponentEnd += 1;
    const exponentStart = exponentEnd;
    while (exponentEnd < text.length && "0123456789".includes(text[exponentEnd]!)) exponentEnd += 1;
    if (exponentEnd > exponentStart) { end = exponentEnd; real = true; }
  }
  return real ? new Number(Number(text.slice(0, end))) : integerResult(BigInt(text.slice(0, end)));
}

// SQLite derives affinity from the declared type in this precedence order.
function columnAffinity(declaredType: string): "INTEGER" | "TEXT" | "BLOB" | "REAL" | "NUMERIC" {
  const type = declaredType.toUpperCase();
  if (type.includes("INT")) return "INTEGER";
  if (["CHAR", "CLOB", "TEXT"].some(part => type.includes(part))) return "TEXT";
  if (type === "" || type.includes("BLOB")) return "BLOB";
  if (["REAL", "FLOA", "DOUB"].some(part => type.includes(part))) return "REAL";
  return "NUMERIC";
}

function strictColumnTypeError(column: ColumnDef, tableName: string): string | undefined {
  if (!column.type) return `missing datatype for ${tableName}.${column.name}`;
  if (!["INT", "INTEGER", "REAL", "TEXT", "BLOB", "ANY"].includes(column.type.toUpperCase())) {
    return `unknown datatype for ${tableName}.${column.name}: "${column.type}"`;
  }
  return undefined;
}

function applyColumnAffinity(storedValue: SqlValue, declaredType: string, strict: boolean): SqlValue {
  let value = storedValue instanceof String ? storedValue.valueOf() : storedValue;
  if (value === null || value instanceof Uint8Array) return value;
  const type = declaredType.toUpperCase();
  // STRICT ANY preserves the storage class; ordinary ANY has NUMERIC affinity.
  if (strict && type === "ANY") return value;
  const affinity = columnAffinity(type);
  if (affinity === "TEXT") {
    return toSqlString(value);
  }
  if (affinity === "BLOB") return value;
  const real = affinity === "REAL";
  if (typeof value === "string") {
    const text = value.trim();
    if (!text || ![...text].every((char) => "0123456789.+-eE".includes(char)) || Number.isNaN(Number(text))) return value;
    const digits = text[0] === "+" || text[0] === "-" ? text.slice(1) : text;
    if (digits && [...digits].every((char) => "0123456789".includes(char))) {
      const exact = BigInt(text);
      if (exact >= -9223372036854775808n && exact <= 9223372036854775807n) {
        if (real) return new Number(Number(exact));
        return Number.isSafeInteger(Number(exact)) ? Number(exact) : exact;
      }
    }
    value = new Number(Number(text));
  }
  if (typeof value === "bigint") return real ? new Number(Number(value)) : value;
  const number = value instanceof Number ? value.valueOf() : value;
  if (real) return new Number(number);
  // INTEGER and NUMERIC affinity store integral reals as signed 64-bit integers.
  if (Number.isInteger(number) && number >= -9223372036854775808 && number < 9223372036854775808) return number;
  return new Number(number);
}

export function toSqlString(v: SqlValue): string {
  if (v === null || v === undefined) {
    return "";
  }
  if (typeof v === "string" || v instanceof String) {
    return String(v);
  }
  if (typeof v === "bigint") {
    return v.toString();
  }
  if (v instanceof Number) {
    return formatReal(v.valueOf(), 15);
  }
  if (typeof v === "number") {
    return Number.isInteger(v) ? String(v) : formatReal(v, 15);
  }
  return decodeSqlText(v);
}

export function isTruthy(v: SqlValue): boolean {
  if (v === null || v === undefined) {
    return false;
  }
  if (typeof v === "bigint") {
    return v !== 0n;
  }
  if (v instanceof Number) {
    return v.valueOf() !== 0;
  }
  if (typeof v === "number") {
    return v !== 0;
  }
  if (typeof v === "string") {
    return toSqlNumber(v) !== 0;
  }
  return false;
}

function sqlEquals(a: SqlValue, b: SqlValue, collation = "BINARY"): boolean | null {
  if (a === null || a === undefined || b === null || b === undefined) {
    return null;
  }
  if (typeof a === "number" && typeof b === "string") {
    const n = Number(b.trim());
    if (b.trim() !== "" && !Number.isNaN(n)) {
      return a === n;
    }
  }
  if (typeof a === "string" && typeof b === "number") {
    const n = Number(a.trim());
    if (a.trim() !== "" && !Number.isNaN(n)) {
      return n === b;
    }
  }
  return compareSqlValues(a, b, collation) === 0;
}

function likeEscape(value: SqlValue): string {
  const escape = toSqlString(value).split("\0")[0]!;
  if ([...escape].length !== 1) {
    throw new Error("stepping, ESCAPE expression must be a single character");
  }
  return escape;
}

export function matchLike(str: string, pattern: string, caseInsensitive: boolean, escapeChar = ""): boolean {
  str = str.split("\0", 1)[0]!;
  pattern = pattern.split("\0", 1)[0]!;
  const characters = [...pattern];
  let regexStr = "^";
  for (let i = 0; i < characters.length; i += 1) {
    let c = characters[i]!;
    const escaped = escapeChar && c === escapeChar;
    if (escaped) {
      i += 1;
      if (i === characters.length) return false;
      c = characters[i]!;
    }
    if (!escaped && c === "%") {
      regexStr += "[\\s\\S]*";
    } else if (!escaped && c === "_") {
      regexStr += "[\\s\\S]";
    } else if (caseInsensitive && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z"))) {
      regexStr += `[${c.toUpperCase()}${c.toLowerCase()}]`;
    } else {
      regexStr += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  regexStr += "$";
  return new RegExp(regexStr, "u").test(str);
}

export function matchGlob(str: string, pattern: string): boolean {
  str = str.split("\0", 1)[0]!;
  pattern = pattern.split("\0", 1)[0]!;
  let regexStr = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i]!;
    if (c === "*") {
      regexStr += "[\\s\\S]*";
    } else if (c === "?") {
      regexStr += "[\\s\\S]";
    } else if (c === "[") {
      let j = i + 1;
      if (pattern[j] === "^") {
        j += 1;
      }
      if (pattern[j] === "]") {
        j += 1;
      }
      while (j < pattern.length && pattern[j] !== "]") {
        j += 1;
      }
      if (j === pattern.length) return false;
      const cls = pattern.slice(i + 1, j);
      const neg = cls.startsWith("^");
      const body = neg ? cls.slice(1) : cls;
      const chars = [...body];
      let ranges = "";
      for (let k = 0; k < chars.length; k++) {
        const start = chars[k]!.codePointAt(0)!;
        ranges += `\\u{${start.toString(16)}}`;
        if ((k !== 0 || chars[k] !== "]") && chars[k + 1] === "-" && chars[k + 2] !== undefined) {
          const end = chars[k + 2]!.codePointAt(0)!;
          if (start <= end) ranges += `-\\u{${end.toString(16)}}`;
          k += 2;
        }
      }
      regexStr += `[${neg ? "^" : ""}${ranges}]`;
      i = j;
    } else {
      regexStr += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  regexStr += "$";
  return new RegExp(regexStr, "u").test(str);
}

// --- Date/Time Helpers ---
function validSqliteDate(date: Date): boolean {
  // SQLite accepts Julian days from zero through 9999-12-31, including BCE years.
  return date.getTime() >= -210866760000000 && date.getTime() < 253402300800000;
}

function parseSqliteDateTime(args: SqlValue[]): { date: Date; calendar: [number, number, number]; seconds: number; hours: number; subsec: boolean } | null {
  let d: Date;
  let seconds: number | undefined;
  let hours: number | undefined;
  let endOfDay = false;
  let subsec = false;
  let calendar: [number, number, number] | undefined;
  let floorDays = 0;
  let pendingMilliseconds = 0n;
  const first = args[0];
  let modStart = 1;
  if (first === undefined || args.some(value => value === null)) {
    return null;
  }
  if (typeof first === "string" && first.toLowerCase() === "now") {
    d = new Date();
  } else if (!Number.isNaN(toMathNumber(first))) {
    const num = toMathNumber(first);
    const secondArg = typeof args[1] === "string" ? args[1].toLowerCase() : "";
    const julian = num >= 0 && num < 5373484.5;
    let millis: number;
    if (secondArg === "unixepoch" || (secondArg === "auto" && !julian)) {
      millis = num * 1000 + 210866760000000;
    } else if (julian) {
      millis = num * 86400000;
    } else {
      return null;
    }
    millis = Math.floor(millis + 0.5);
    if (!(millis >= 0 && millis < 464269060800000)) return null;
    d = new Date(millis - 210866760000000);
    if (secondArg === "unixepoch" || secondArg === "auto" || secondArg === "julianday") modStart = 2;
  } else {
    let str = String(first).trim();
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(str);
    if (dateOnly) {
      str = `${str}T00:00:00Z`;
    } else {
      const parts = /^(?:(\d{4}-\d{2}-\d{2})[ T]+)?(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*([Zz]|[+-]\d{2}:\d{2})?$/.exec(str);
      if (!parts) {
        return null;
      }
      if (!parts[3] || parts[3].toUpperCase() === "Z" || parts[3].slice(1) === "00:00") hours = Number(parts[2]!.slice(0, 2));
      endOfDay = parts[2]!.startsWith("24:");
      const time = endOfDay ? `00${parts[2]!.slice(2)}` : parts[2];
      str = `${parts[1] ?? "2000-01-01"}T${time}${parts[3]?.toUpperCase() ?? "Z"}`;
    }
    d = new Date(str);
    const month = Number(str.slice(5, 7)) - 1;
    const day = Number(str.slice(8, 10));
    const zoneStart = Math.max(str.indexOf("+", 16), str.indexOf("-", 16));
    const offset = zoneStart < 0 ? 0 : Number(str.slice(zoneStart + 1).replace(":", ""));
    if (offset === 0 && String(first).trim()[2] !== ":" && !Number.isNaN(d.getTime())) {
      // Keep SQLite's display/calendar fields separate from the normalized instant.
      calendar = [Number(str.slice(0, 4)), month, day];
      floorDays = d.getUTCMonth() === month ? 0 : d.getUTCDate();
    }
    if (endOfDay) d.setUTCDate(d.getUTCDate() + 1);
    if (str[16] === ":" && str[19] === ".") {
      let fraction = 0;
      let scale = 1;
      let i = 20;
      for (; i < str.length && str[i]! >= "0" && str[i]! <= "9"; i += 1) {
        fraction = fraction * 10 + str.charCodeAt(i) - 48;
        scale *= 10;
      }
      const wholeSeconds = Number(str.slice(17, 19));
      seconds = wholeSeconds + Math.min(fraction / scale, 0.999);
      // Match SQLite's parseHhMmSs/computeJD: cap the fraction, then round
      // seconds and fraction together (their floating-point sum matters).
      const milliseconds = Math.trunc(seconds * 1000 + 0.5);
      d.setUTCMilliseconds(milliseconds - wholeSeconds * 1000);
      // A nonzero timezone makes SQLite recompute HMS from integer milliseconds.
      if ((str[i] === "+" || str[i] === "-") && Number(str.slice(i + 1).replace(":", "")) !== 0) {
        seconds = undefined;
      }
    }
  }
  if (Number.isNaN(d.getTime())) {
    return null;
  }

  for (let i = modStart; i < args.length; i += 1) {
    if (args[i] === null) return null;
    const modRaw = String(args[i] ?? "").toLowerCase();
    if (modRaw === "subsec" || modRaw === "subsecond") {
      subsec = true;
      continue;
    }
    if (modRaw === "utc" || modRaw === "localtime") {
      continue;
    }
    if (modRaw === "unixepoch" || modRaw === "julianday" || (modRaw === "auto" && i !== 1)) {
      return null;
    }
    if (modRaw === "auto") continue;
    const retainedHours = hours;
    seconds = undefined;
    hours = undefined;
    if (modRaw === "floor") {
      pendingMilliseconds -= BigInt(floorDays * 86400000);
      calendar = undefined;
      continue;
    }
    if (modRaw === "ceiling") {
      floorDays = 0;
      calendar = undefined;
      continue;
    }
    const separator = [...modRaw].findIndex(char => " \t\n\r\v\f".includes(char));
    const numeric = modRaw.slice(0, separator);
    const suffix = modRaw.slice(separator).trimStart();
    const unit = suffix.endsWith("s") ? suffix.slice(0, -1) : suffix;
    const shifts: Record<string, [number, number]> = {
      second: [Math.fround(4.6427e14), 1],
      minute: [Math.fround(7.7379e12), 60],
      hour: [Math.fround(1.2897e11), 3600],
      day: [5373485, 86400],
      month: [176546, 30 * 86400],
      year: [14713, 365 * 86400]
    };
    const shiftUnit = shifts[unit];
    const numericShift = separator > 0 && numeric[0] !== "." && shiftUnit
      && [...numeric].every(char => "+-.0123456789e".includes(char));
    let amount = Number(numeric);
    if (numericShift && (!Number.isFinite(amount) || Math.abs(amount) >= shiftUnit[0])) return null;
    if (numericShift && unit !== "month" && unit !== "year") {
      const milliseconds = Math.trunc(amount * shiftUnit[1] * 1000 + (amount < 0 ? -0.5 : 0.5));
      // Keep fixed shifts on the integer timeline until a calendar field is needed.
      pendingMilliseconds += BigInt(milliseconds);
      floorDays = 0;
      calendar = undefined;
      continue;
    }
    if (pendingMilliseconds !== 0n) {
      d = new Date(Number(BigInt(d.getTime()) + pendingMilliseconds));
      pendingMilliseconds = 0n;
      if (Number.isNaN(d.getTime())) return null;
    }
    const [year, month, day] = calendar ?? [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
    calendar = undefined;
    if (modRaw === "start of day") {
      if (!validSqliteDate(d)) return null;
      d.setUTCFullYear(year, month, day);
      d.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (modRaw === "start of month") {
      if (!validSqliteDate(d)) return null;
      d.setUTCFullYear(year, month, 1);
      d.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (modRaw === "start of year") {
      if (!validSqliteDate(d)) return null;
      d.setUTCFullYear(year, 0, 1);
      d.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const wkMatch = /^weekday\s+([0-6])$/.exec(modRaw);
    if (wkMatch) {
      if (!validSqliteDate(d)) return null;
      const target = Number(wkMatch[1]);
      while (d.getUTCDay() !== target) {
        d.setUTCDate(d.getUTCDate() + 1);
      }
      continue;
    }
    const shift = /^([+-])(?:(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?|(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)$/.exec(modRaw);
    if (shift) {
      const sign = shift[1] === "-" ? -1 : 1;
      const years = Number(shift[2] ?? 0);
      const months = Number(shift[3] ?? 0);
      const days = Number(shift[4] ?? 0);
      const hours = Number(shift[5] ?? shift[9] ?? 0);
      const minutes = Number(shift[6] ?? shift[10] ?? 0);
      const wholeSeconds = Number(shift[7] ?? shift[11] ?? 0);
      const fraction = Math.min(Number(shift[8] ?? shift[12] ?? 0), 0.999);
      if (months > 11 || days > 30 || hours > 24 || minutes > 59 || wholeSeconds > 59) {
        return null;
      }
      // Normalize once after shifting both calendar fields, preserving leap days
      // until the target year and month have both been selected.
      floorDays = 0;
      if (shift[2]) {
        if (!validSqliteDate(d)) return null;
        const targetYear = year + sign * years + Math.floor((month + sign * months) / 12);
        if (targetYear < -4713 || targetYear > 9999) return null;
        d.setUTCFullYear(year + sign * years, month + sign * months, day);
        floorDays = d.getUTCDate() === day ? 0 : d.getUTCDate();
        if (retainedHours === 24) d.setUTCDate(d.getUTCDate() + 1);
      }
      const milliseconds = Math.round((wholeSeconds + fraction) * 1000);
      d = new Date(d.getTime() + sign * (days * 86400000 + (hours % 24) * 3600000 + minutes * 60000 + milliseconds));
      continue;
    }
    if (numericShift) {
      floorDays = 0;
      if (unit === "year") {
        if (!validSqliteDate(d)) return null;
        const targetYear = year + Math.trunc(amount);
        if (targetYear < -4713 || targetYear > 9999) return null;
        d.setUTCFullYear(targetYear, month, day);
        floorDays = d.getUTCDate() === day ? 0 : d.getUTCDate();
        amount -= Math.trunc(amount);
      } else if (unit === "month") {
        if (!validSqliteDate(d)) return null;
        const targetMonth = month + Math.trunc(amount);
        const targetYear = year + Math.floor(targetMonth / 12);
        if (targetYear < -4713 || targetYear > 9999) return null;
        d.setUTCFullYear(year, targetMonth, day);
        floorDays = d.getUTCDate() === day ? 0 : d.getUTCDate();
        amount -= Math.trunc(amount);
      }
      if (retainedHours === 24) d.setUTCDate(d.getUTCDate() + 1);
      // Round the shift, not the resulting timestamp; negative ties round away from zero.
      const milliseconds = Math.trunc(amount * shiftUnit[1] * 1000 + (amount < 0 ? -0.5 : 0.5));
      d = new Date(d.getTime() + milliseconds);
      continue;
    }
    return null;
  }
  if (pendingMilliseconds !== 0n) {
    d = new Date(Number(BigInt(d.getTime()) + pendingMilliseconds));
  }
  // Fixed-duration shifts may leave the range and return before final formatting.
  if (!validSqliteDate(d)) return null;
  // SQLite only invalidates an unmodified input calendar when its day exceeds 28.
  if (args.length === 1 && calendar && calendar[2] > 28) calendar = undefined;
  return { date: d, calendar: calendar ?? [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()], seconds: seconds ?? d.getUTCSeconds() + d.getUTCMilliseconds() / 1000, hours: hours ?? d.getUTCHours(), subsec };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return n < 0 ? `-${String(-n).padStart(3, "0")}` : String(n).padStart(4, "0");
}

function formatStrftime(fmt: string, { date: d, calendar: [Y, month, day], seconds, hours: H, subsec }: { date: Date; calendar: [number, number, number]; seconds: number; hours: number; subsec: boolean }): string | null {
  const m = month + 1;
  const M = d.getUTCMinutes();
  const S = d.getUTCSeconds();
  const january = new Date(d.getTime());
  january.setUTCFullYear(Y, 0, 1);
  january.setUTCHours(H);
  const doy = Math.trunc((d.getTime() - january.getTime() + 43200000) / 86400000) + 1;
  const dow = d.getUTCDay();
  let output = "";
  for (let i = 0; i < fmt.length; i++) {
    const char = fmt[i]!;
    if (char === "\0") break;
    if (char !== "%") {
      output += char;
      continue;
    }
    const spec = fmt[++i];
    switch (spec) {
      case "G":
      case "g":
      case "V": {
        // The Thursday in an ISO week determines its year.
        const thursday = new Date(d.getTime());
        thursday.setUTCDate(d.getUTCDate() + 3 - ((dow + 6) % 7));
        const isoYear = thursday.getUTCFullYear();
        if (spec === "G") output += pad4(isoYear);
        else if (spec === "g") output += pad2(isoYear % 100);
        else {
          const isoJanuary = new Date(thursday.getTime());
          isoJanuary.setUTCMonth(0, 1);
          output += pad2(Math.floor((thursday.getTime() - isoJanuary.getTime()) / 604800000) + 1);
        }
        break;
      }
      case "Y": output += pad4(Y); break;
      case "m": output += pad2(m); break;
      case "d": output += pad2(day); break;
      case "e": output += String(day).padStart(2, " "); break;
      case "H": output += pad2(H); break;
      case "k": output += String(H).padStart(2, " "); break;
      case "I": output += pad2(H % 12 || 12); break;
      case "l": output += String(H % 12 || 12).padStart(2, " "); break;
      case "M": output += pad2(M); break;
      case "S": output += pad2(S); break;
      case "f": output += seconds.toFixed(3).padStart(6, "0"); break;
      case "j": output += String(doy).padStart(3, "0"); break;
      case "w": output += String(dow); break;
      case "u": output += String(dow === 0 ? 7 : dow); break;
      case "U": output += pad2(Math.floor((doy + 6 - dow) / 7)); break;
      case "W": output += pad2(Math.floor((doy + 6 - ((dow + 6) % 7)) / 7)); break;
      case "F": output += `${pad4(Y)}-${pad2(m)}-${pad2(day)}`; break;
      case "T": output += `${pad2(H)}:${pad2(M)}:${pad2(S)}`; break;
      case "R": output += `${pad2(H)}:${pad2(M)}`; break;
      case "p": output += H < 12 ? "AM" : "PM"; break;
      case "P": output += H < 12 ? "am" : "pm"; break;
      case "s": output += subsec ? (d.getTime() / 1000).toFixed(3) : String(Math.floor(d.getTime() / 1000)); break;
      case "J": output += sqlPrintf("%.16g", [(d.getTime() + 210866760000000) / 86400000], Infinity); break;
      case "%": output += "%"; break;
      default: return null;
    }
  }
  return output;
}

// --- JSON Path Helper ---
type JsonPathSegment = string | number | { fromEnd: number } | { invalid: "array" | "path" };

function parseJsonPathSegments(path: string): JsonPathSegment[] {
  if (!path.startsWith("$")) {
    throw new Error(`stepping, bad JSON path: '${path}'`);
  }
  const segs: JsonPathSegment[] = [];
  let i = 1;
  while (i < path.length) {
    if (path[i] === ".") {
      i += 1;
      if (path[i] === '"') {
        let end = i + 1;
        while (end < path.length && path[end] !== '"') {
          end += path[end] === "\\" ? 2 : 1;
        }
        if (end >= path.length) {
          segs.push({ invalid: "path" });
          break;
        }
        const label = path.slice(i, end + 1);
        try {
          segs.push(JSON.parse(label) as string);
        } catch {
          segs.push(path.slice(i + 1, end));
        }
        i = end + 1;
        continue;
      }
      let j = i;
      while (j < path.length && path[j] !== "." && path[j] !== "[") j += 1;
      if (j === i) {
        segs.push({ invalid: "path" });
        break;
      }
      segs.push(path.slice(i, j));
      i = j;
    } else if (path[i] === "[") {
      const end = path.indexOf("]", i + 1);
      const inside = path.slice(i + 1, end);
      const digits = inside.startsWith("#-") ? inside.slice(2) : inside;
      if (end === -1 || (inside !== "#" &&
        (digits.length === 0 || ![...digits].every(char => char >= "0" && char <= "9")))) {
        segs.push({ invalid: "array" });
        break;
      }
      segs.push(inside === "#" ? { fromEnd: 0 } : inside.startsWith("#-")
        ? { fromEnd: Number(digits) } : Number(digits));
      i = end + 1;
    } else {
      segs.push({ invalid: "path" });
      break;
    }
  }
  return segs;
}

function resolveJsonPathSegment(cur: unknown, segment: JsonPathSegment, path: string): string | number | undefined {
  if (cur === undefined) return undefined;
  // SQLite only validates an array subscript after reaching an array.
  if (typeof segment === "object" && "invalid" in segment) {
    if (segment.invalid === "array" && !Array.isArray(cur)) return undefined;
    throw new Error(`stepping, bad JSON path: '${path}'`);
  }
  if (typeof segment === "string") {
    return cur !== null && typeof cur === "object" && !(cur instanceof Number) && !Array.isArray(cur) ? segment : undefined;
  }
  if (!Array.isArray(cur)) return undefined;
  const index = typeof segment === "number" ? segment : cur.length - segment.fromEnd;
  return index >= 0 && index <= cur.length ? index : undefined;
}

function extractByJsonPath(root: unknown, path: string): unknown {
  const segs = parseJsonPathSegments(path);
  let cur: any = root;
  for (const segment of segs) {
    const s = resolveJsonPathSegment(cur, segment, path);
    if (s === undefined) {
      return undefined;
    }
    if (cur === null || cur === undefined || typeof cur !== "object") {
      return undefined;
    }
    if (Array.isArray(cur)) {
      if (typeof s === "number") {
        const idx = s < 0 ? cur.length + s : s;
        cur = cur[idx];
      } else {
        return undefined;
      }
    } else {
      cur = cur instanceof JsonObject ? cur.get(String(s)) : cur?.[s];
    }
  }
  return cur;
}

function setByJsonPath(
  root: any,
  path: string,
  val: unknown,
  mode: "set" | "insert" | "replace"
): any {
  const segs = parseJsonPathSegments(path);
  if (segs.length === 0) {
    return mode === "insert" ? root : val;
  }
  const clone = parseSqlJson(serializeSqlJson(root));
  let cur: any = clone;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const s = resolveJsonPathSegment(cur, segs[i]!, path);
    if (s === undefined) {
      return root;
    }
    if (!(cur instanceof JsonObject ? cur.has(String(s)) : Object.hasOwn(cur, s))) {
      if (mode === "replace") return root;
      const next = segs[i + 1]!;
      const array = typeof next === "number" ||
        (typeof next === "object" && !("invalid" in next && next.invalid === "path"));
      const child = array ? [] : new JsonObject();
      if (cur instanceof JsonObject) cur.set(String(s), child);
      else cur[s] = child;
    }
    cur = cur instanceof JsonObject ? cur.get(String(s)) : cur[s];
  }
  const last = resolveJsonPathSegment(cur, segs[segs.length - 1]!, path);
  if (last === undefined) {
    return root;
  }
  const exists = cur instanceof JsonObject ? cur.has(String(last)) : Object.hasOwn(cur, last);
  if (mode === "insert" && exists) {
    return clone;
  }
  if (mode === "replace" && !exists) {
    return clone;
  }
  if (cur instanceof JsonObject) cur.set(String(last), val);
  else cur[last] = val;
  return clone;
}

function removeByJsonPath(root: any, path: string): any {
  const segs = parseJsonPathSegments(path);
  if (segs.length === 0) {
    return undefined;
  }
  const clone = parseSqlJson(serializeSqlJson(root));
  let cur: any = clone;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const s = resolveJsonPathSegment(cur, segs[i]!, path);
    if (s === undefined) {
      return clone;
    }
    cur = cur instanceof JsonObject ? cur.get(String(s)) : cur?.[s];
    if (cur === undefined) {
      return clone;
    }
  }
  const last = resolveJsonPathSegment(cur, segs[segs.length - 1]!, path);
  if (last === undefined) {
    return clone;
  }
  if (Array.isArray(cur) && typeof last === "number") {
    const idx = last < 0 ? cur.length + last : last;
    if (idx >= 0 && idx < cur.length) {
      cur.splice(idx, 1);
    }
  } else if (cur && typeof cur === "object") {
    if (cur instanceof JsonObject) cur.delete(String(last));
    else delete cur[last];
  }
  return clone;
}

function jsonValueToSql(v: unknown, unquoteScalar: boolean): SqlValue {
  if (v === undefined) {
    return null;
  }
  if (!unquoteScalar) {
    return serializeSqlJson(v);
  }
  if (v === null) {
    return null;
  }
  if (typeof v === "boolean") {
    return v ? 1 : 0;
  }
  if (v instanceof JsonNumber) {
    return v.type === "integer" ? integerResult(BigInt(v.source)) : new Number(v.valueOf());
  }
  if (typeof v === "number") {
    return v;
  }
  if (typeof v === "string") {
    return v;
  }
  return serializeSqlJson(v);
}

function sqlPrintf(format: string, args: SqlValue[], maxBytes: number): string {
  let argIdx = 0;
  let outputBytes = 0;
  const result = format.split("\0", 1)[0]!.replace(/%([-+ #0!,]*(?:\d+|\*)?(?:\.(?:\d*|\*))?)(?:ll|l)?([szdiufeEgGoxXpcqQw%])/g, (full, flags: string, spec: string) => {
    if (spec === "%") return "%";
    let flagEnd = 0;
    while (flagEnd < flags.length && "-+ #0!,".includes(flags[flagEnd]!)) flagEnd++;
    let modifiers = flags.slice(0, flagEnd);
    const fields = flags.slice(flagEnd).split(".");
    const fieldNumber = (field: string) => {
      if (field !== "*") return Number(field);
      const integer = integerPrefix(args[argIdx++] ?? null);
      return Number(BigInt.asIntN(32, integer < INT64_MIN ? INT64_MIN : integer > INT64_MAX ? INT64_MAX : integer));
    };
    const signedWidth = fieldNumber(fields[0]!);
    if (signedWidth < 0) modifiers += "-";
    const width = Math.abs(signedWidth);
    const precision = fields.length > 1 ? Math.abs(fieldNumber(fields[1]!)) : undefined;
    flags = modifiers + width + (precision === undefined ? "" : `.${precision}`);
    const raw: SqlValue = args[argIdx++] ?? null;
    const alternateFloat = modifiers.includes("!");
    let out = "";
    if (spec === "c") {
      const bytes = encodeSqlText(toSqlString(raw));
      // SQL %c copies up to four bytes, without normalizing malformed UTF-8.
      const first = bytes.length ? bytes.subarray(0, Math.min(4, nextSqlTextOffset(bytes, 0))) : Uint8Array.of(0);
      const character = decodeSqlText(first);
      const count = Math.max(1, precision ?? 1);
      const leftAlign = modifiers.includes("-");
      let remainingWidth = width - (count - 1);
      const leading = count > 1 && remainingWidth > 1 && !leftAlign ? remainingWidth - 1 : 0;
      if (leading) remainingWidth = 0;
      // SQLite adjusts the last copy's width by its continuation bytes, even
      // when the first byte is itself a stray continuation byte.
      if (remainingWidth > 0) for (const byte of first) if ((byte & 0xc0) === 0x80) remainingWidth++;
      const padding = Math.max(0, remainingWidth - first.length);
      outputBytes += first.length * count + leading + padding;
      if (!Number.isSafeInteger(outputBytes) || outputBytes > maxBytes) throw new RangeError("maxOutputBytes limit exceeded");
      const repeated = character.repeat(count - 1);
      const spaces = " ".repeat(padding);
      return " ".repeat(leading) + repeated + (leftAlign ? character + spaces : spaces + character);
    } else if ("szqQw".includes(spec)) {
      const quoted = spec === "Q" && raw !== null;
      const text = raw === null ? (spec === "Q" ? "NULL" : spec === "q" || spec === "w" ? "(NULL)" : "") : toSqlString(raw);
      let bytes = encodeSqlText(text);
      const nul = bytes.indexOf(0);
      if (nul >= 0) bytes = bytes.subarray(0, nul);
      let end = 0;
      if (alternateFloat) {
        for (let count = 0; end < bytes.length && count < (precision ?? Infinity); count++) end = nextSqlTextOffset(bytes, end);
      } else end = Math.min(bytes.length, precision ?? bytes.length);
      bytes = bytes.subarray(0, end);
      const quote = spec === "w" ? 34 : spec === "q" || spec === "Q" ? 39 : -1;
      let escapes = 0;
      for (const byte of bytes) if (byte === quote) escapes++;
      const byteLength = bytes.length + escapes + (quoted ? 2 : 0);
      let length = byteLength;
      // SQLite's printf width subtracts continuation bytes, including lone ones.
      if (alternateFloat) for (const byte of bytes) if ((byte & 0xc0) === 0x80) length--;
      const padding = Math.max(0, width - length);
      outputBytes += byteLength + padding;
      if (!Number.isSafeInteger(outputBytes) || outputBytes > maxBytes) throw new RangeError("maxOutputBytes limit exceeded");
      out = decodeSqlText(bytes);
      if (spec === "q" || spec === "Q") out = out.replaceAll("'", "''");
      else if (spec === "w") out = out.replaceAll('"', '""');
      if (quoted) out = `'${out}'`;
      const spaces = " ".repeat(padding);
      return modifiers.includes("-") ? out + spaces : spaces + out;
    } else if (spec === "d" || spec === "i" || spec === "u") {
      const integer = integerPrefix(raw);
      const clamped = integer < INT64_MIN ? INT64_MIN : integer > INT64_MAX ? INT64_MAX : integer;
      out = String(spec === "u" ? BigInt.asUintN(64, clamped) : clamped);
      const sign = out.startsWith("-") ? "-" : spec === "u" ? "" : modifiers[Math.max(modifiers.lastIndexOf("+"), modifiers.lastIndexOf(" "))] ?? "";
      if (out.startsWith("-")) out = out.slice(1);
      const precisionIndex = flags.indexOf(".");
      const precision = precisionIndex < 0 ? 0 : Number(flags.slice(precisionIndex + 1));
      out = out.padStart(Math.max(precision, modifiers.includes("0") ? width - sign.length : 0), "0");
      if (modifiers.includes(",")) {
        // SQLite groups after zero padding, before adding the sign and spaces.
        const groups = [];
        for (let end = out.length; end > 0; end -= 3) groups.push(out.slice(Math.max(0, end - 3), end));
        out = groups.reverse().join(",");
      }
      out = sign + out;
    } else if (spec === "o" || spec === "x" || spec === "X" || spec === "p") {
      const integer = integerPrefix(raw);
      const clamped = integer < INT64_MIN ? INT64_MIN : integer > INT64_MAX ? INT64_MAX : integer;
      out = BigInt.asUintN(64, clamped).toString(spec === "o" ? 8 : 16);
      if (spec !== "x") out = out.toUpperCase();
      const precisionIndex = flags.indexOf(".");
      const precision = precisionIndex < 0 ? 0 : Number(flags.slice(precisionIndex + 1));
      // SQLite pads digits before adding the alternate-form prefix.
      const zeroPad = modifiers.includes("0");
      const digits = Math.max(out.length, precision, zeroPad ? width : 0);
      const prefix = modifiers.includes("#") && clamped !== 0n
        ? spec === "o" ? "0" : spec === "X" ? "0X" : "0x" : "";
      const size = Math.max(width, digits + prefix.length);
      if (!Number.isSafeInteger(size) || outputBytes + size > maxBytes) {
        throw new RangeError("maxOutputBytes limit exceeded");
      }
      outputBytes += size;
      out = prefix + out.padStart(digits, "0");
    } else if (spec === "f") {
      const prec = precision ?? 6;
      const value = toSqlNumber(raw);
      const leftAlign = modifiers.includes("-");
      const zeroPad = modifiers.includes("0");
      const alternate = modifiers.includes("#");
      let sign = value < 0 ? "-" : modifiers.lastIndexOf("+") > modifiers.lastIndexOf(" ") ? "+" : modifiers.includes(" ") ? " " : "";
      // Bound width and precision before conversion or allocating padding.
      if (!Number.isSafeInteger(prec) || !Number.isSafeInteger(width) || outputBytes + Math.max(prec, width) > maxBytes) {
        throw new RangeError("maxOutputBytes limit exceeded");
      }
      if (!Number.isFinite(value) && !zeroPad) {
        out = Number.isNaN(value) ? "NaN" : sign + "Inf";
      } else if (Number.isNaN(value)) {
        out = "null";
      } else {
        const decoded = value === 0 ? { digits: "0", exponent: 0 }
          : !Number.isFinite(value) ? { digits: "9", exponent: 999 } : decodeReal(value);
        let { digits } = decoded;
        let point = digits.length + decoded.exponent;
        let round = point + prec;
        if (round === 0 && digits[0]! >= "5") {
          digits = "0" + digits;
          point++;
          round = 1;
        }
        const maximum = alternateFloat ? 26 : 16;
        if (round > 0 && (round < digits.length || digits.length > maximum)) {
          round = Math.min(round, maximum);
          const rounded = (BigInt(digits.slice(0, round)) + (digits[round]! >= "5" ? 1n : 0n)).toString();
          if (rounded.length > round) point++;
          digits = rounded;
        }
        if (alternate && !modifiers.includes("+") && !modifiers.includes(" ") && point <= -prec) sign = "";
        const integerLength = Math.max(1, point);
        const commas = modifiers.includes(",") ? Math.floor((integerLength - 1) / 3) : 0;
        const size = sign.length + integerLength + commas + (prec > 0 || alternate || alternateFloat ? 1 + Math.max(prec, alternateFloat ? 1 : 0) : 0);
        if (outputBytes + Math.max(size, width) > maxBytes) throw new RangeError("maxOutputBytes limit exceeded");
        out = point > 0 ? digits.slice(0, point).padEnd(point, "0") : "0";
        if (commas) {
          const groups = [];
          for (let end = out.length; end > 0; end -= 3) groups.push(out.slice(Math.max(0, end - 3), end));
          out = groups.reverse().join(",");
        }
        if (prec > 0 || alternate || alternateFloat) {
          const leading = Math.min(prec, Math.max(0, -point));
          out += "." + ("0".repeat(leading) + digits.slice(Math.max(0, point), Math.max(0, point) + prec - leading)).padEnd(prec, "0");
        }
        if (alternateFloat) {
          while (out.endsWith("0")) out = out.slice(0, -1);
          if (out.endsWith(".")) out += "0";
        }
        if (zeroPad && !leftAlign) out = out.padStart(Math.max(0, width - sign.length), "0");
        out = sign + out;
      }
      out = leftAlign ? out.padEnd(width, " ") : out.padStart(width, " ");
      outputBytes += out.length;
      if (outputBytes > maxBytes) throw new RangeError("maxOutputBytes limit exceeded");
      return out;
    } else if ("eEgG".includes(spec)) {
      const precisionIndex = flags.indexOf(".");
      const precision = precisionIndex < 0 ? 6 : Number(flags.slice(precisionIndex + 1));
      const general = spec === "g" || spec === "G";
      const significant = general ? Math.max(1, precision) : precision + 1;
      const value = toSqlNumber(raw);
      const zeroPad = modifiers.includes("0");
      const alternate = modifiers.includes("#");
      const sign = value < 0 ? "-" : modifiers.includes("+") ? "+" : modifiers.includes(" ") ? " " : "";
      if (!Number.isFinite(value) && !zeroPad) {
        out = Number.isNaN(value) ? "NaN" : "Inf";
      } else {
        const magnitude = Number.isFinite(value) ? Math.abs(value) : Number.isNaN(value) ? 0 : 9;
        const decoded = formatReal(magnitude, Math.min(significant, alternateFloat ? 26 : 16));
        const [coefficient = "", power = "0"] = decoded.split("e");
        let exponent = Number(power) + (coefficient.includes(".") ? coefficient.indexOf(".") : coefficient.length) - 1;
        let digits = coefficient.replace(".", "");
        while (digits.length > 1 && digits.startsWith("0")) { digits = digits.slice(1); exponent--; }
        if (magnitude === 0) exponent = 0;
        while (digits.length > 1 && digits.endsWith("0")) digits = digits.slice(0, -1);
        if (!Number.isFinite(value) && !Number.isNaN(value)) exponent = 999;
        const scientific = !general || exponent < -4 || exponent >= significant;
        if ((!general && !alternateFloat) || (general && alternate)) digits = digits.padEnd(significant, "0");
        const point = scientific ? 1 : exponent + 1;
        out = point <= 0 ? `0.${"0".repeat(-point)}${digits}`
          : point >= digits.length ? digits.padEnd(point, "0")
          : `${digits.slice(0, point)}.${digits.slice(point)}`;
        if (!out.includes(".")) {
          if (alternateFloat) out += ".0";
          else if (alternate) out += ".";
        }
        if (scientific) out += `${spec === "E" || spec === "G" ? "E" : "e"}${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(2, "0")}`;
      }
      const padding = Math.max(0, width - sign.length - out.length);
      return modifiers.includes("-") ? sign + out + " ".repeat(padding)
        : zeroPad ? sign + "0".repeat(padding) + out : " ".repeat(padding) + sign + out;
    }
    if (out.length < width) {
      const leftAlign = modifiers.includes("-");
      const padChar = modifiers.includes("0") && !leftAlign ? "0" : " ";
      out = leftAlign ? out.padEnd(width, " ") : out.padStart(width, padChar);
    }
    return out;
  });
  if (encodeSqlText(result).length > maxBytes) throw new RangeError("maxOutputBytes limit exceeded");
  return result;
}

// --- SQLite Engine Class ---
export class SqliteDatabase {
  constructor(
    private readonly maxRows = Infinity,
    private readonly fsdir?: (path: string, base?: string) => Promise<SqlValue[][]>,
    private readonly maxOutputBytes = Infinity
  ) {}

  private checkRowCount(count: number): void {
    if (count > this.maxRows) throw new RangeError("maxRows limit exceeded");
  }

  public async executeStatementAsync(
    sql: string,
    signal: AbortSignal,
    positionalParams: SqlValue[] = []
  ): Promise<QueryResultSet | null> {
    return this.nameResultColumns(await runCooperatively(this.executeStatementSteps(sql, positionalParams), signal));
  }

  private readonly rowTables = new WeakMap<Record<string, SqlValue>, SourceMetadata>();
  private readonly resultMetadata = new WeakMap<QueryResultSet, SourceMetadata>();
  private readonly subqueryTypes = new WeakMap<ExprNode, string>();

  public tables = new Map<string, TableDef>();
  public indexes = new Map<string, IndexDef>();
  public views = new Map<string, ViewDef>();
  public triggers = new Map<string, TriggerDef>();
  public loadedMaster: StoredTableMeta[] | null = null;
  private schemaOrder: string[] = [];
  private tempSchemaOpened = false;
  public parameters = new Map<string, SqlValue>();
  public userVersion = 0;
  public applicationId = 0;
  public schemaCookie = 1;
  public foreignKeys = false;
  public journalMode = "memory";
  public synchronous = 2;
  public lastInsertRowid: number | bigint = 0;
  public lastChanges = 0;
  public totalChanges = 0;
  private statementChanges: { count: number; started: boolean; published: boolean } | undefined;
  public get inTransaction(): boolean {
    return this.txSnapshot !== null || this.savepoints.length > 0;
  }
  private foreignKeyDepth = 0;
  private outerRows: Record<string, SqlValue>[] = [];
  private preparing = false;
  private indirectSqlDepth = 0;
  private readonly preparingViews = new Set<string>();
  private columnRename: {
    table: TableDef;
    column: string;
    references: Set<Token>;
    literals: Set<Token>;
    views: Map<ViewDef, Token[]>;
    scopes: WeakMap<Record<string, SqlValue>, {
      sources: StepResult<ReturnType<SqliteDatabase["evaluateFromClause"]>>["schema"];
      aliases?: Set<string>;
      preferAliases?: boolean;
    }>;
  } | undefined;
  private txSnapshot: SnapshotState | null = null;
  private savepoints: {name: string; snapshot: SnapshotState}[] = [];

  private *captureSnapshot(): SqlSteps<SnapshotState> {
    const tables = new Map<string, TableDef>();
    for (const [k, v] of this.tables) {
      yield;
      tables.set(k, cloneTableDef(v));
    }
    return {
      tables,
      schemaOrder: [...this.schemaOrder],
      loadedMaster: this.loadedMaster?.map(entry => ({...entry})) ?? null,
      indexes: new Map(this.indexes),
      views: new Map(this.views),
      triggers: new Map(this.triggers),
      userVersion: this.userVersion,
      applicationId: this.applicationId,
      schemaCookie: this.schemaCookie
    };
  }

  private *restoreSnapshot(snap: SnapshotState): SqlSteps<void> {
    this.tables = new Map();
    for (const [k, v] of snap.tables) {
      yield;
      this.tables.set(k, cloneTableDef(v));
    }
    this.schemaOrder = [...snap.schemaOrder];
    this.loadedMaster = snap.loadedMaster?.map(entry => ({...entry})) ?? null;
    this.indexes = new Map(snap.indexes);
    this.views = new Map(snap.views);
    this.triggers = new Map(snap.triggers);
    this.userVersion = snap.userVersion;
    this.applicationId = snap.applicationId;
    this.schemaCookie = snap.schemaCookie;
  }

  public loadFromBytes(bytes: Uint8Array): void {
    return runSynchronously(this.loadFromBytesSteps(bytes));
  }

  private *loadFromBytesSteps(bytes: Uint8Array): SqlSteps<void> {
    if (bytes.byteLength === 0) {
      this.schemaOrder = [];
      this.loadedMaster = null;
      return;
    }
    const image = readSqliteDatabaseBytes(bytes);
    if (!image) {
      // Check if it's plain SQL dump text
      const text = textDecoder.decode(bytes);
      if (/^\s*(CREATE|INSERT|BEGIN|PRAGMA|--)/i.test(text)) {
        yield* this.execSteps(text);
        return;
      }
      throw new Error("file is not a database");
    }
    this.userVersion = image.userVersion;
    this.applicationId = image.applicationId;
    this.schemaCookie = image.schemaCookie;
    this.loadedMaster = image.master.map((m) => {
      return { ...m };
    });

    const preservedMaster = image.master.map((m) => {
      return { ...m };
    });
    for (const m of image.master) {
      yield;
      if (m.name.startsWith("sqlite_autoindex_") || m.name.toLowerCase() === "sqlite_sequence") {
        continue;
      }
      if (m.sql) {
        try {
          yield* this.execSteps(m.sql);
        } catch {
          // Ignore malformed legacy DDL if any
        }
      }
    }
    this.loadedMaster = preservedMaster;
    this.schemaOrder = preservedMaster.map(entry => `${entry.type}:${entry.name}`);

    for (const [tblName, rawRows] of image.tableRows.entries()) {
      yield;
      const tbl = this.findTable(tblName, "main");
      if (!tbl) {
        continue;
      }
      tbl.rows = [];
      let maxRowid: number | bigint = rawRows[0]?.rowid ?? 0;
      const storageColumns = tableStorageColumns(tbl);
      for (const r of rawRows) {
        yield;
        const data: Record<string, SqlValue> = {};
        let valIdx = 0;

        for (const col of storageColumns) {
          yield;
          if (
            col.primaryKey &&
            col.type.toUpperCase() === "INTEGER" &&
            !tbl.withoutRowId &&
            tbl.primaryKeyCols.length === 1
          ) {
            const cellVal = r.values[valIdx];
            data[col.name] = cellVal === null || cellVal === undefined ? r.rowid : cellVal;
          } else {
            let cellVal = r.values[valIdx] ?? null;
            if (
              typeof cellVal === "number" &&
              Number.isInteger(cellVal) &&
              /(REAL|FLOA|DOUB)/i.test(col.type)
            ) {
              cellVal = new Number(cellVal);
            }
            data[col.name] = cellVal;
          }
          valIdx += 1;
        }
        tbl.rows.push({ rowid: r.rowid, data });
        if (r.rowid > maxRowid) {
          maxRowid = r.rowid;
        }
      }
      tbl.nextRowId = nextInteger(maxRowid);
      tbl.maxAutoInc = maxInteger(tbl.maxAutoInc, maxRowid);
    }

    for (const table of [...this.tables.values()]) {
      if (!table.rtree) continue;
      const nodes = new Map<bigint, Uint8Array>();
      for (const row of image.tableRows.get(`${table.name}_node`) ?? []) {
        yield;
        if (!(row.values[1] instanceof Uint8Array)) throw new Error("malformed RTree node");
        nodes.set(BigInt(row.rowid), row.values[1]);
      }
      const rows = yield* readRtreeNodes(nodes, (table.columns.length - 1) / 2, this.maxRows);
      table.rows = rows.map(values => ({ rowid: values[0] as number | bigint,
        data: Object.fromEntries(table.columns.map((col, c) => [col.name, values[c]!])) }));
      table.nextRowId = table.rows.reduce((next, row) => maxInteger(next, nextInteger(row.rowid)), 1 as number | bigint);
      for (const suffix of ["node", "rowid", "parent"]) this.tables.delete(`${table.name}_${suffix}`);
    }

    const seqRows = image.tableRows.get("sqlite_sequence");
    if (seqRows) {
      for (const r of seqRows) {
        yield;
        const tName = String(r.values[0] ?? "");
        const seqVal = r.values[1] ?? 0;
        const tbl = this.findTable(tName, "main");
        if (tbl && (typeof seqVal === "bigint" || typeof seqVal === "number" && Number.isInteger(seqVal))) {
          tbl.maxAutoInc = maxInteger(tbl.maxAutoInc, seqVal);
          tbl.nextRowId = maxInteger(tbl.nextRowId, nextInteger(seqVal));
        }
      }
    }

    if (image.metaJson) {
      try {
        const meta = JSON.parse(image.metaJson) as {
          autoInc?: Record<string, number>;
        };
        if (meta.autoInc) {
          for (const [k, v] of Object.entries(meta.autoInc)) {
            yield;
            const tbl = this.findTable(k, "main");
            if (tbl) {
              tbl.maxAutoInc = maxInteger(tbl.maxAutoInc, v);
              tbl.nextRowId = maxInteger(tbl.nextRowId, nextInteger(v));
            }
          }
        }
      } catch {
        // Ignore
      }
    }
  }

  public serializeToBytes(): Uint8Array {
    return runSynchronously(this.serializeToBytesSteps());
  }

  private *serializeToBytesSteps(): SqlSteps<Uint8Array> {
    if ([...this.tables.values()].some((table) => table.fts5 && !table.temporary)) {
      throw new Error("unsupported FTS5 binary persistence; use a SQL dump");
    }
    const master: StoredTableMeta[] = [];
    const tableRows = new Map<string, { rowid: number | bigint; values: SqlValue[] }[]>();
    const indexRows = new Map<string, SqlValue[][]>();
    const seqRows: { rowid: number | bigint; values: SqlValue[] }[] = [];
    let hasAutoIncTable = false;

    let rootPageCounter = 2;
    for (const tbl of this.tables.values()) {
      yield;
      if (tbl.temporary) continue;
      if (tbl.rtree) {
        master.push({ type: "table", name: tbl.name, tbl_name: tbl.name, rootpage: 0, sql: tbl.sql });
        const shadows = yield* rtreeShadows(tbl.rows.map(row => tbl.columns.map(col => row.data[col.name] ?? null)), (tbl.columns.length - 1) / 2);
        for (const shadow of shadows) {
          const name = `${tbl.name}_${shadow.suffix}`;
          master.push({ type: "table", name, tbl_name: name, rootpage: rootPageCounter++,
            sql: `CREATE TABLE "${name.replaceAll('"', '""')}"(${shadow.columns})` });
          tableRows.set(name, shadow.rows);
        }
        continue;
      }
      master.push({
        type: "table",
        name: tbl.name,
        tbl_name: tbl.name,
        rootpage: rootPageCounter++,
        sql: tbl.sql,
        withoutRowId: tbl.withoutRowId
      });
      if (tbl.columns.some(column => column.autoIncrement)) {
        hasAutoIncTable = true;
        if (tbl.maxAutoInc > 0) {
          seqRows.push({
            rowid: seqRows.length + 1,
            values: [tbl.name, tbl.maxAutoInc]
          });
        }
      }
      const storageColumns = tableStorageColumns(tbl);
      const orderedRows = tbl.withoutRowId
        ? yield* stepSort([...tbl.rows], function* (left, right) {
            for (let i = 0; i < tbl.primaryKeyCols.length; i++) {
              yield;
              const column = storageColumns[i]!;
              const order = tbl.primaryKeyOrder?.[i];
              const comparison = compareSqlValues(left.data[column.name] ?? null, right.data[column.name] ?? null,
                order?.collation ?? column.collate ?? "BINARY");
              if (comparison) return order?.desc ? -comparison : comparison;
            }
            return 0;
          }, this)
        : tbl.rows;
      const rows = yield* stepMap(orderedRows, function* (r) { yield;
        return {
          rowid: r.rowid,
          values: storageColumns.map((c) => {
            const isRowidAlias =
              c.primaryKey &&
              c.type.toUpperCase() === "INTEGER" &&
              !tbl.withoutRowId &&
              tbl.primaryKeyCols.length === 1;
            return isRowidAlias ? null : (r.data[c.name] ?? null);
          })
        };
      }, this);
      tableRows.set(tbl.name, rows);
      const indexes: NonNullable<TableDef["implicitIndexes"]> = [];
      for (const index of tbl.implicitIndexes ?? []) {
        yield;
        const columns = index.columns.map(name => tbl.columns.find(column => column.name.toLowerCase() === name.toLowerCase())!);
        if (index.primary && !tbl.withoutRowId && columns.length === 1 && columns[0]!.type.toUpperCase() === "INTEGER") continue;
        if (indexes.some(existing => existing.columns.length === index.columns.length && existing.columns.every((name, i) =>
          name.toLowerCase() === index.columns[i]!.toLowerCase() &&
          (existing.order[i]?.collation ?? columns[i]!.collate ?? "BINARY").toUpperCase() ===
          (index.order[i]?.collation ?? columns[i]!.collate ?? "BINARY").toUpperCase()))) continue;
        indexes.push(index);
        if (index.primary && tbl.withoutRowId) continue;
        const name = `sqlite_autoindex_${tbl.name}_${indexes.length}`;
        const keyColumns = [...columns];
        const order = [...index.order];
        if (tbl.withoutRowId) {
          for (let i = 0; i < tbl.primaryKeyCols.length; i++) {
            const column = tbl.columns.find(column => column.name.toLowerCase() === tbl.primaryKeyCols[i]!.toLowerCase())!;
            if (keyColumns.includes(column)) continue;
            keyColumns.push(column);
            order.push(tbl.primaryKeyOrder?.[i] ?? { desc: false, collation: column.collate });
          }
        }
        const entries = yield* stepMap(tbl.rows, function* (row) {
          yield;
          const values = keyColumns.map(column => row.data[column.name] ?? null);
          if (!tbl.withoutRowId) values.push(row.rowid);
          return values;
        }, this);
        indexRows.set(name, yield* stepSort(entries, function* (left, right) {
          for (let i = 0; i < left.length; i++) {
            yield;
            const comparison = compareSqlValues(left[i]!, right[i]!, order[i]?.collation ?? keyColumns[i]?.collate ?? "BINARY");
            if (comparison) return order[i]?.desc ? -comparison : comparison;
          }
          return 0;
        }, this));
        master.push({ type: "index", name, tbl_name: tbl.name, rootpage: rootPageCounter++, sql: null, indexPresorted: true });
      }
    }

    if ((hasAutoIncTable || seqRows.length > 0 || this.schemaOrder.includes("table:sqlite_sequence")) && !this.findTable("sqlite_sequence", "main")) {
      master.push({
        type: "table",
        name: "sqlite_sequence",
        tbl_name: "sqlite_sequence",
        rootpage: rootPageCounter++,
        sql: "CREATE TABLE sqlite_sequence(name,seq)"
      });
      tableRows.set("sqlite_sequence", seqRows);
    }

    for (const idx of this.indexes.values()) {
      yield;
      if (idx.temporary) continue;
      master.push({
        type: "index",
        name: idx.name,
        indexPresorted: true,
        tbl_name: idx.tableName,
        rootpage: rootPageCounter++,
        sql: idx.sql
      });
      const tbl = this.findTable(idx.tableName, idx.temporary ? "temp" : "main");
      if (tbl) {
        const terms = [...idx.terms];
        if (tbl.withoutRowId) {
          for (let i = 0; i < tbl.primaryKeyCols.length; i++) {
            const column = tbl.columns.find(col => col.name.toLowerCase() === tbl.primaryKeyCols[i]!.toLowerCase())!;
            const collation = tbl.primaryKeyOrder?.[i]?.collation ?? column.collate ?? "BINARY";
            if (terms.some(term => term.column === column.name && term.collation.toUpperCase() === collation.toUpperCase())) continue;
            terms.push({ expr: { kind: "column", name: column.name }, column: column.name,
              collation, desc: tbl.primaryKeyOrder?.[i]?.desc ?? false });
          }
        }
        const entries = yield* stepMap(tbl.rows, function* (row) {
          const bindings = this.tableBindings(tbl, row);
          const values = yield* stepMap(terms, function* (term) {
            return yield* this.evalExprSteps(term.expr, bindings, []);
          }, this);
          if (!tbl.withoutRowId) values.push(row.rowid);
          return values;
        }, this);
        indexRows.set(idx.name, yield* stepSort(entries, function* (left, right) {
          for (let i = 0; i < left.length; i++) {
            yield;
            const comparison = compareSqlValues(left[i]!, right[i]!, terms[i]?.collation ?? "BINARY");
            if (comparison) return terms[i]?.desc ? -comparison : comparison;
          }
          return 0;
        }, this));
      }
    }
    for (const v of this.views.values()) {
      yield;
      if (v.temporary) continue;
      master.push({
        type: "view",
        name: v.name,
        tbl_name: v.name,
        rootpage: 0,
        sql: v.sql
      });
    }
    for (const tr of this.triggers.values()) {
      yield;
      if (tr.temporary) continue;
      master.push({
        type: "trigger",
        name: tr.name,
        tbl_name: tr.tableName,
        rootpage: 0,
        sql: tr.sql
      });
    }

    const schemaOrder = new Map(this.schemaOrder.map((key, index) => [key, index]));
    master.sort((a, b) => (schemaOrder.get(`${a.type}:${a.name}`) ?? Infinity) - (schemaOrder.get(`${b.type}:${b.name}`) ?? Infinity));
    return writeSqliteDatabaseBytes({
      userVersion: this.userVersion,
      applicationId: this.applicationId,
      schemaCookie: this.schemaCookie,
      master,
      tableRows,
      indexRows
    });
  }

  private prepareBulkImport(tableName: string) {
    const tbl = this.findTable(tableName);
    if (!tbl) return undefined;
    const lowerTbl = tbl.name.toLowerCase();
    const hasTriggers = Array.from(this.triggers.values()).some((tr) => tr.tableName.toLowerCase() === lowerTbl && !!tr.tableTemporary === !!tbl.temporary);
    const hasComplexCols = tbl.columns.some(
      (c) => Boolean(c.checkExpr || c.generatedExpr || (c.primaryKey && c.type.toUpperCase() === "INTEGER" && !tbl.withoutRowId && tbl.primaryKeyCols.length === 1))
    );
    if (this.foreignKeys || hasTriggers || hasComplexCols) {
      return undefined;
    }
    const cols = tbl.columns, colCount = cols.length;
    return {
      insert: function* (this: SqliteDatabase, r: readonly string[]): SqlSteps<boolean> {
        this.lastChanges = 0;
        const data: Record<string, SqlValue> = {};
        for (let cIdx = 0; cIdx < colCount; cIdx++) {
          const col = cols[cIdx]!;
          const raw = r[cIdx] ?? null;
          const val = applyColumnAffinity(raw, col.type, tbl.strict);
          if (col.notNull && (val === null || val === undefined)) {
            throw new SqliteConstraintError(`NOT NULL constraint failed: ${tbl.name}.${col.name}`);
          }
          data[col.name] = val;
        }
        yield* this.validateStrictTypes(tbl, data);
        const rowid = this.allocateRowid(tbl);
        const candidate: TableRow = { rowid, data };
        const conflict = yield* this.checkConstraintsAndConflicts(tbl, candidate);
        if (conflict) {
          throw new SqliteConstraintError(`UNIQUE constraint failed: ${conflict.indexName ? `index '${conflict.indexName}'` : conflict.columns.map(column => `${tbl.name}.${column}`).join(", ")}`);
        }
        this.checkRowCount(tbl.rows.length + 1);
        tbl.rows.push(candidate);
        tbl.nextRowId = maxInteger(tbl.nextRowId, nextInteger(rowid));
        if (rowid > tbl.maxAutoInc) tbl.maxAutoInc = rowid;
        if (!tbl.withoutRowId) this.lastInsertRowid = rowid;
        this.lastChanges = 1;
        this.totalChanges++;
        return true;
      }.bind(this)
    };
  }

  public bulkImportRows(tableName: string, rows: readonly (readonly string[])[]): boolean {
    const plan = this.prepareBulkImport(tableName);
    if (!plan) return false;
    for (const row of rows) if (!runSynchronously(plan.insert(row))) return false;
    return true;
  }

  public async bulkImportRowsAsync(tableName: string, rows: AsyncIterable<readonly string[]>, signal: AbortSignal, onConstraint?: (error: SqliteConstraintError) => Promise<void>): Promise<boolean> {
    const plan = this.prepareBulkImport(tableName);
    if (!plan) return false;
    let work = 0;
    for await (const row of rows) {
      if (++work % 512 === 0) await yieldTurn(signal);
      signal.throwIfAborted();
      try {
        if (!await runCooperatively(plan.insert(row), signal)) return false;
      } catch (error) {
        if (!(error instanceof SqliteConstraintError) || !onConstraint) throw error;
        await onConstraint(error);
      }
    }
    signal.throwIfAborted(); return true;
  }

  private lookupSchema: string | undefined;

  public findTable(name: string, schema = this.lookupSchema): TableDef | undefined {
    const lower = name.toLowerCase();
    if (schema !== undefined && !["main", "temp"].includes(schema.toLowerCase())) return undefined;
    let main: TableDef | undefined;
    for (const table of this.tables.values()) {
      if (table.name.toLowerCase() !== lower) continue;
      if (schema !== undefined && !!table.temporary !== (schema.toLowerCase() === "temp")) continue;
      if (table.temporary) return table;
      main = table;
    }
    return main;
  }

  public *viewColumns(name: string, schema = "main"): SqlSteps<string[]> {
    const preparing = this.preparing;
    this.preparing = true;
    try {
      const result = yield* this.executeStatementSteps(`SELECT * FROM "${schema}"."${name.replaceAll('"', '""')}"`);
      return result?.columns ?? [];
    } finally {
      this.preparing = preparing;
    }
  }

  public findView(name: string, schema = this.lookupSchema): ViewDef | undefined {
    const lower = name.toLowerCase();
    let main: ViewDef | undefined;
    for (const v of this.views.values()) {
      if (v.name.toLowerCase() !== lower) continue;
      if (schema !== undefined && !!v.temporary !== (schema.toLowerCase() === "temp")) continue;
      if (v.temporary) return v;
      main = v;
    }
    return main;
  }

  public exec(sql: string, positionalParams: SqlValue[] = []): QueryResultSet[] {
    return runSynchronously(this.execSteps(sql, positionalParams));
  }

  private *execSteps(sql: string, positionalParams: SqlValue[] = []): SqlSteps<QueryResultSet[]> {
    const stmts = splitSqlStatements(sql);
    const results: QueryResultSet[] = [];
    for (const stmt of stmts) {
      yield;
      const res = yield* this.executeStatementSteps(stmt, positionalParams);
      if (res) {
        this.nameResultColumns(res);
        results.push(res);
      }
    }
    return results;
  }

  public executeStatement(
    rawSql: string,
    positionalParams: SqlValue[] = [],
    cteScope: CteScope = new Map()
  ): QueryResultSet | null {
    return this.nameResultColumns(runSynchronously(this.executeStatementSteps(rawSql, positionalParams, cteScope)));
  }

  private nameResultColumns(result: QueryResultSet | null): QueryResultSet | null {
    // Display labels can differ from the expression names used to bind a
    // subquery, CTE or view. Apply them only when returning a public result.
    const metadata = result && this.resultMetadata.get(result);
    if (metadata) result!.columns = metadata.columns.map(column => column.name);
    return result;
  }

  private *executeStatementSteps(
    rawSql: string,
    positionalParams: SqlValue[] = [],
    cteScope: CteScope = new Map(),
    preparedTokens?: Token[],
    targetRows?: TableRow[]
  ): SqlSteps<QueryResultSet | null> {
    const sql = rawSql.trim().replace(/;+\s*$/, "");
    if (!sql) {
      return null;
    }
    const tokens = preparedTokens ?? tokenizeSql(sql);
    // Slots are sparse; use SQLite's signed 32-bit ceiling rather than a build-specific limit.
    const maxParameterIndex = 2147483647;
    for (const token of tokens) {
      if (token.parameter && (token.parameter.index < 1 || token.parameter.index > maxParameterIndex)) {
        throw new Error(token.value.startsWith("?") && token.value.length > 1
          ? `in prepare, variable number must be between ?1 and ?${maxParameterIndex}`
          : "in prepare, too many SQL variables");
      }
    }
    const bindingTable = this.findTable("sqlite_parameters", "temp");
    if (bindingTable?.temporary && tokens.some(token => token.parameter)) {
      // Capture shell bindings before mutation; RETURNING and nested queries use
      // the same values that were bound when the statement was prepared.
      positionalParams = Object.assign([], positionalParams);
      const bindings = new Map(bindingTable.rows.map(row => [row.data.key, row.data.value]));
      for (const {parameter} of tokens) {
        if (!parameter || parameter.index - 1 in positionalParams) continue;
        const name = parameter.name === "?" ? `?${parameter.index}` : parameter.name;
        positionalParams[parameter.index - 1] = bindings.get(name) ?? null;
      }
    }
    if (tokens.length === 0) {
      return null;
    }

    const first = tokens[0]!.value.toUpperCase();

    if (first === "EXPLAIN") {
      return {
        columns: ["id", "parent", "notused", "detail"],
        rows: [[0, 0, 0, `SCAN (${sql.replace(/^EXPLAIN\s+(?:QUERY\s+PLAN\s+)?/i, "")})`]]
      };
    }

    if (first === "BEGIN") {
      if (!this.inTransaction) {
        this.txSnapshot = yield* this.captureSnapshot();
      }
      return null;
    }

    if (first === "COMMIT" || first === "END") {
      this.txSnapshot = null;
      this.savepoints.length = 0;
      return null;
    }

    if (first === "ROLLBACK") {
      const toIdx = tokens.findIndex((t) => {
        return t.value.toUpperCase() === "TO";
      });
      if (toIdx !== -1) {
        let spIdx = toIdx + 1;
        if (tokens[spIdx]?.value.toUpperCase() === "SAVEPOINT") {
          spIdx += 1;
        }
        const spName = (tokens[spIdx]?.value ?? "").toLowerCase();
        let index = this.savepoints.length - 1;
        while (index >= 0 && this.savepoints[index]!.name !== spName) index--;
        const savepoint = this.savepoints[index];
        if (!savepoint) {
          throw new Error(`no such savepoint: ${spName}`);
        }
        yield* this.restoreSnapshot(savepoint.snapshot);
        this.savepoints.length = index + 1;
        return null;
      }
      const snapshot = this.txSnapshot ?? this.savepoints[0]?.snapshot;
      if (snapshot) {
        yield* this.restoreSnapshot(snapshot);
      }
      this.txSnapshot = null;
      this.savepoints.length = 0;
      return null;
    }

    if (first === "SAVEPOINT") {
      const spName = (tokens[1]?.value ?? "").toLowerCase();
      this.savepoints.push({name: spName, snapshot: yield* this.captureSnapshot()});
      return null;
    }

    if (first === "RELEASE") {
      const spIdx = tokens[1]?.value.toUpperCase() === "SAVEPOINT" ? 2 : 1;
      const spName = (tokens[spIdx]?.value ?? "").toLowerCase();
      let index = this.savepoints.length - 1;
      while (index >= 0 && this.savepoints[index]!.name !== spName) index--;
      if (index < 0) {
        throw new Error(`no such savepoint: ${spName}`);
      }
      this.savepoints.length = index;
      return null;
    }

    if (first === "ATTACH" || first === "DETACH") {
      throw new Error(`${first} is unsupported by the built-in SQLite engine`);
    }

    if (
      first === "VACUUM" ||
      first === "ANALYZE" ||
      first === "REINDEX"
    ) {
      return null;
    }

    if (first === "PRAGMA") {
      return yield* this.executePragma(tokens);
    }

    if (first === "CREATE") {
      yield* this.executeCreate(sql, tokens, positionalParams);
      this.loadedMaster = null;
      this.schemaCookie += 1;
      return null;
    }

    if (first === "DROP") {
      this.executeDrop(tokens);
      this.schemaCookie += 1;
      return null;
    }

    if (first === "ALTER") {
      yield* this.executeAlter(tokens);
      this.loadedMaster = null;
      this.schemaCookie += 1;
      return null;
    }

    if (["INSERT", "REPLACE", "UPDATE", "DELETE"].includes(first)) {
      const rollbackOnConflict = first === "INSERT" && tokens[1]?.value.toUpperCase() === "OR" &&
        tokens[2]?.value.toUpperCase() === "ROLLBACK";
      const rollbackSnapshot = rollbackOnConflict
        ? this.txSnapshot ?? this.savepoints[0]?.snapshot ?? (yield* this.captureSnapshot())
        : null;
      const failOnConflict = tokens[1]?.value.toUpperCase() === "OR" && tokens[2]?.value.toUpperCase() === "FAIL";
      const snapshot = this.foreignKeyDepth === 0 ? yield* this.captureSnapshot() : null;
      const existingRows = new Set<TableRow>();
      if (this.foreignKeys && snapshot) {
        for (const table of this.tables.values()) {
          for (const row of table.rows) { yield; existingRows.add(row); }
        }
      }
      const callerChanges = this.statementChanges;
      const progress = { count: 0, started: false, published: false };
      this.statementChanges = progress;
      this.foreignKeyDepth++;
      try {
        let result: QueryResultSet | null;
        if (first === "UPDATE") result = yield* this.executeUpdate(tokens, positionalParams, cteScope, targetRows);
        else if (first === "DELETE") result = yield* this.executeDelete(tokens, positionalParams, cteScope, targetRows);
        else result = yield* this.executeInsert(sql, tokens, positionalParams, cteScope);
        if (this.foreignKeys && snapshot) yield* this.validateForeignKeys(snapshot, existingRows);
        return result;
      } catch (caughtError) {
        let error = caughtError;
        const keepChanges = error instanceof SqliteRaiseError ? error.action === "FAIL" : failOnConflict;
        if (this.foreignKeys && snapshot && keepChanges && error instanceof SqliteConstraintError && error.message !== "FOREIGN KEY constraint failed") {
          // FAIL keeps earlier rows, but foreign-key violations still abort the statement.
          try {
            yield* this.validateForeignKeys(snapshot, existingRows);
          } catch (foreignKeyError) {
            error = foreignKeyError;
          }
        }
        if (snapshot && error instanceof SqliteRaiseError && error.action === "ROLLBACK") {
          yield* this.restoreSnapshot(this.txSnapshot ?? this.savepoints[0]?.snapshot ?? snapshot);
          this.txSnapshot = null;
          this.savepoints.length = 0;
        } else if (rollbackSnapshot && !(error instanceof SqliteRaiseError) && error instanceof SqliteConstraintError && error.message !== "FOREIGN KEY constraint failed") {
          yield* this.restoreSnapshot(rollbackSnapshot);
          this.txSnapshot = null;
          this.savepoints.length = 0;
        } else if (snapshot && !(keepChanges && error instanceof SqliteConstraintError && error.message !== "FOREIGN KEY constraint failed")) {
          yield* this.restoreSnapshot(snapshot);
        }
        if (progress.started) {
          const count = keepChanges && error instanceof SqliteConstraintError && error.message !== "FOREIGN KEY constraint failed" ? progress.count : 0;
          this.lastChanges = count;
          this.totalChanges += count - (progress.published ? progress.count : 0);
        }
        if (keepChanges && error instanceof SqliteConstraintError && !(error instanceof SqliteRaiseError) && error.message !== "FOREIGN KEY constraint failed") {
          throw new SqliteRaiseError(error.message, "FAIL");
        }
        throw error;
      } finally {
        this.statementChanges = callerChanges;
        this.foreignKeyDepth--;
      }
    }

    if (first === "WITH") {
      return yield* this.executeWith(tokens, positionalParams, cteScope);
    }

    if (first === "SELECT" || first === "VALUES") {
      return yield* this.executeSelectCompound(tokens, positionalParams, cteScope);
    }

    throw new Error(`near "${tokens[0]!.raw}": syntax error`);
  }

  private *executePragma(tokens: Token[]): SqlSteps<QueryResultSet | null> {
    // PRAGMA [schema.]name [= value | (value)]
    let idx = 1;
    const schema = tokens[idx + 1]?.value === "." ? tokens[idx]!.value : undefined;
    if (schema !== undefined) idx += 2;
    if (schema?.toLowerCase() === "temp") this.tempSchemaOpened = true;
    const name = (tokens[idx]?.value ?? "").toLowerCase();
    idx += 1;
    let arg: string | undefined;
    let isAssign = false;
    if (tokens[idx]?.value === "=") {
      isAssign = true;
      arg = tokens[idx + 1]?.value;
    } else if (tokens[idx]?.value === "(") {
      arg = tokens[idx + 1]?.value;
    }

    if (name === "user_version") {
      if (isAssign && arg !== undefined) {
        this.userVersion = Number(arg) || 0;
        return null;
      }
      return { columns: ["user_version"], rows: [[this.userVersion]] };
    }
    if (name === "application_id") {
      if (isAssign && arg !== undefined) {
        this.applicationId = Number(arg) || 0;
        return null;
      }
      return { columns: ["application_id"], rows: [[this.applicationId]] };
    }
    if (name === "schema_version") {
      return { columns: ["schema_version"], rows: [[this.schemaCookie]] };
    }
    if (name === "foreign_keys") {
      if (arg !== undefined) {
        const u = arg.toUpperCase();
        if (!this.inTransaction) this.foreignKeys = u === "1" || u === "ON" || u === "TRUE";
        return null;
      }
      return { columns: ["foreign_keys"], rows: [[this.foreignKeys ? 1 : 0]] };
    }
    if (name === "journal_mode") {
      // SafeFS has no shared-memory WAL protocol. Keep the current journal mode.
      if (arg !== undefined && arg.toLowerCase() !== "wal") {
        this.journalMode = arg.toLowerCase();
      }
      return { columns: ["journal_mode"], rows: [[this.journalMode]] };
    }
    if (name === "synchronous") {
      if (arg !== undefined) {
        this.synchronous = Number(arg) || 2;
        return null;
      }
      return { columns: ["synchronous"], rows: [[this.synchronous]] };
    }
    if (name === "page_size") {
      return { columns: ["page_size"], rows: [[4096]] };
    }
    if (name === "page_count") {
      return { columns: ["page_count"], rows: [[Math.max(1, this.tables.size + 1)]] };
    }
    if (name === "freelist_count") {
      return { columns: ["freelist_count"], rows: [[0]] };
    }
    if (name === "encoding") {
      return { columns: ["encoding"], rows: [["UTF-8"]] };
    }
    if (name === "integrity_check" || name === "quick_check") {
      return { columns: [name], rows: [["ok"]] };
    }
    if (name === "database_list") {
      return {
        columns: ["seq", "name", "file"],
        rows: this.tempSchemaOpened ? [[0, "main", ""], [1, "temp", ""]] : [[0, "main", ""]]
      };
    }
    if (name === "table_info" || name === "table_xinfo") {
      const cols = ["cid", "name", "type", "notnull", "dflt_value", "pk"];
      if (name === "table_xinfo") cols.push("hidden");
      const tbl = this.findTable(arg ?? "", schema);
      if (!tbl) {
        const view = this.findView(arg ?? "");
        if (!view) return {columns: cols, rows: []};
        const preparing = this.preparing;
        this.preparing = true;
        try {
          const result = yield* this.executeStatementSteps(`SELECT * FROM "${view.name.replaceAll('"', '""')}"`);
          const metadata = result && this.resultMetadata.get(result);
          const rows = (result?.columns ?? []).map((column, index) => {
            const row: SqlValue[] = [index, column, metadata?.columns[index]?.type ?? "", 0, null, 0];
            if (name === "table_xinfo") row.push(0);
            return row;
          });
          return {columns: cols, rows};
        } finally {
          this.preparing = preparing;
        }
      }
      const rows: SqlValue[][] = tbl.columns
        .filter(c => name === "table_xinfo" || !c.generatedExpr)
        .map((c, i) => {
          const pkIdx = tbl.primaryKeyCols.findIndex(p => p.toLowerCase() === c.name.toLowerCase());
          const row: SqlValue[] = [i, c.name, c.type, c.notNull ? 1 : 0, c.defaultExpr ?? null, pkIdx >= 0 ? pkIdx + 1 : c.primaryKey ? 1 : 0];
          if (name === "table_xinfo") row.push(c.generatedExpr ? c.generatedStored ? 3 : 2 : 0);
          return row;
        });
      return { columns: cols, rows };
    }
    if (name === "index_list") {
      const table = this.findTable(arg ?? "", schema);
      const rows: SqlValue[][] = [];
      let seq = 0;
      for (const idxDef of this.indexes.values()) {
        yield;
        if (table && idxDef.tableName.toLowerCase() === table.name.toLowerCase() && !!idxDef.temporary === !!table.temporary) {
          rows.push([seq++, idxDef.name, idxDef.unique ? 1 : 0, "c", 0]);
        }
      }
      return { columns: ["seq", "name", "unique", "origin", "partial"], rows };
    }
    if (name === "index_info") {
      const iName = (arg ?? "").toLowerCase();
      for (const idxDef of [...this.indexes.values()].sort((a, b) => Number(!!b.temporary) - Number(!!a.temporary))) {
        yield;
        if (schema !== undefined && schema.toLowerCase() !== (idxDef.temporary ? "temp" : "main")) continue;
        if (idxDef.name.toLowerCase() === iName) {
          const tbl = this.findTable(idxDef.tableName, idxDef.temporary ? "temp" : "main");
          const rows: SqlValue[][] = idxDef.terms.map(({ column: colName }, seqno) => {
            if (colName === null) return [seqno, -2, null];
            const cid =
              tbl?.columns.findIndex((c) => c.name.toLowerCase() === colName.toLowerCase()) ?? 0;
            return [seqno, cid, colName];
          });
          return { columns: ["seqno", "cid", "name"], rows };
        }
      }
      return { columns: ["seqno", "cid", "name"], rows: [] };
    }
    if (name === "foreign_key_check") {
      const database = (schema ?? "main").toLowerCase();
      if (!["main", "temp"].includes(database)) throw new Error(`unknown database ${schema}`);
      const selected = arg === undefined ? undefined : this.findTable(arg, schema);
      if (arg !== undefined && !selected) throw new Error(`no such table: ${arg}`);
      const rows: SqlValue[][] = [];
      for (const child of selected ? [selected] : this.tables.values()) {
        yield;
        if (!selected && !!child.temporary !== (database === "temp")) continue;
        const keys = [];
        for (const key of child.foreignKeys ?? []) {
          yield;
          const parent = this.findTable(key.table, child.temporary ? "temp" : "main");
          keys.push({key, parent, columns: parent ? this.foreignKeyColumns(parent, key) : []});
        }
        if (!keys.length) continue;
        for (const row of child.rows) {
          yield;
          for (const [id, {key, parent, columns}] of keys.entries()) {
            yield;
            if (key.columns.some(name => {
              const column = child.columns.find(column => column.name.toLowerCase() === name.toLowerCase());
              return column && row.data[column.name] == null;
            })) continue;
            let found = false;
            for (const target of parent?.rows ?? []) {
              yield;
              if (this.foreignKeyMatches(child, row, key, columns, target.data)) { found = true; break; }
            }
            if (!found) {
              this.checkRowCount(rows.length + 1);
              rows.push([child.name, child.withoutRowId ? null : row.rowid, key.table, id]);
            }
          }
        }
      }
      return {columns: ["table", "rowid", "parent", "fkid"], rows};
    }
    if (name === "foreign_key_list") {
      return {
        columns: ["id", "seq", "table", "from", "to", "on_update", "on_delete", "match"],
        rows: (this.findTable(arg ?? "", schema)?.foreignKeys ?? []).flatMap((key, id) =>
          key.columns.map((column, seq) => [id, seq, key.table, column, key.target[seq] ?? null, key.onUpdate, key.onDelete, "NONE"]))
      };
    }
    if (name === "compile_options") {
      return {
        columns: ["compile_options"],
        rows: [
          ["ENABLE_FTS5"],
          ["ENABLE_JSON1"],
          ["ENABLE_MATH_FUNCTIONS"],
          ["ENABLE_RTREE"],
          ["THREADSAFE=1"]
        ]
      };
    }
    return null;
  }

  private *executeCreate(
    sql: string,
    tokens: Token[],
    positionalParams: SqlValue[]
  ): SqlSteps<void> {
    let idx = 1;
    let unique = false;
    let temporary = false;
    if (
      tokens[idx]?.value.toUpperCase() === "TEMP" ||
      tokens[idx]?.value.toUpperCase() === "TEMPORARY"
    ) {
      temporary = true;
      idx += 1;
    }
    if (tokens[idx]?.value.toUpperCase() === "UNIQUE") {
      unique = true;
      idx += 1;
    }
    const virtual = tokens[idx]?.value.toUpperCase() === "VIRTUAL";
    if (virtual) idx += 1;
    const kind = (tokens[idx]?.value ?? "").toUpperCase();
    if (virtual && kind !== "TABLE") throw new Error("unsupported virtual table declaration");
    idx += 1;
    let ifNotExists = false;
    if (
      tokens[idx]?.value.toUpperCase() === "IF" &&
      tokens[idx + 1]?.value.toUpperCase() === "NOT" &&
      tokens[idx + 2]?.value.toUpperCase() === "EXISTS"
    ) {
      ifNotExists = true;
      idx += 3;
    }
    const schema = tokens[idx + 1]?.value === "." ? tokens[idx]!.value.toLowerCase() : undefined;
    if (schema !== undefined) {
      if (!["main", "temp"].includes(schema)) throw new Error(`unknown database ${schema}`);
      if (temporary && schema !== "temp") throw new Error("temporary table name must be unqualified");
      temporary ||= schema === "temp";
      idx += 2;
    }
    if (temporary) this.tempSchemaOpened = true;
    const objName = tokens[idx]?.value ?? "";
    sql = `CREATE ${virtual ? "VIRTUAL " : unique ? "UNIQUE " : ""}${kind} ${reconstructTokensSql(tokens.slice(idx))}`;
    idx += 1;

    if (kind === "TABLE") {
      const schema = temporary ? "temp" : "main";
      if ([...this.tables.values()].some(table => table.rtree && !!table.temporary === temporary &&
        ["node", "rowid", "parent"].some(suffix => `${table.name}_${suffix}`.toLowerCase() === objName.toLowerCase()))) {
        if (ifNotExists) return;
        throw new Error(`table ${objName} already exists`);
      }
      if (this.findView(objName, schema)) {
        if (ifNotExists) return;
        throw new Error(`view ${objName} already exists`);
      }
      if (this.findTable(objName, schema)) {
        if (ifNotExists) {
          return;
        }
        throw new Error(`table ${objName} already exists`);
      }

      if (virtual) {
        const rtree = tokens[idx + 1]?.value.toLowerCase() === "rtree";
        if (tokens[idx]?.value.toUpperCase() !== "USING" ||
            !rtree && tokens[idx + 1]?.value.toLowerCase() !== "fts5" ||
            tokens[idx + 2]?.value !== "(") {
          throw new Error("unsupported virtual table module; only fts5 and rtree are supported");
        }
        const columns: ColumnDef[] = [];
        idx += 3;
        while (idx < tokens.length && tokens[idx]?.value !== ")") {
          yield;
          const token = tokens[idx++];
          if (!token || !["word", "ident", "string"].includes(token.type) ||
              ![",", ")"].includes(tokens[idx]?.value ?? "")) {
            throw new Error(`unsupported ${rtree ? "RTree" : "FTS5"} column or option`);
          }
          const name = token.value;
          if (!rtree && ["rank", "rowid", objName.toLowerCase()].includes(name.toLowerCase())) {
            throw new Error("unsupported FTS5 reserved column name");
          }
          if (columns.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
            throw new Error(`duplicate column name: ${name}`);
          }
          columns.push({ name, type: "", notNull: false, primaryKey: false, autoIncrement: false, unique: false });
          if (tokens[idx]?.value !== ",") break;
          idx += 1;
          if (tokens[idx]?.value === ")") throw new Error("unsupported FTS5 trailing comma");
        }
        if (!columns.length || tokens[idx]?.value !== ")" || idx !== tokens.length - 1) {
          throw new Error("unsupported FTS5 table definition");
        }
        if (rtree) {
          for (const suffix of ["node", "rowid", "parent"]) {
            const name = `${objName}_${suffix}`;
            if (this.findTable(name, schema) || this.findView(name, schema)) throw new Error(`table ${name} already exists`);
          }
          if (columns.length < 3 || columns.length > 11 || columns.length % 2 !== 1) {
            throw new Error("RTree requires an id and 1 to 5 coordinate pairs");
          }
          for (let c = 0; c < columns.length; c++) {
            columns[c]!.type = c ? "REAL" : "INTEGER";
            columns[c]!.primaryKey = c === 0;
          }
        }
        this.schemaOrder.push(`table:${schemaKey(objName, temporary)}`);
        this.tables.set(schemaKey(objName, temporary), {
        temporary,
          name: objName, sql, columns, rows: [], nextRowId: 1, maxAutoInc: 0,
          withoutRowId: false, strict: false, primaryKeyCols: rtree ? [columns[0]!.name] : [], uniqueColSets: [], fts5: !rtree, rtree
        });
        return;
      }

      // Check CREATE TABLE ... AS SELECT
      const asIdx = tokens.findIndex((t, i) => {
        return i >= idx && t.value.toUpperCase() === "AS";
      });
      if (asIdx !== -1 && tokens[idx]?.value !== "(") {
        const selectTokens = tokens.slice(asIdx + 1);
        const res = yield* this.executeSelectCompound(
          selectTokens,
          positionalParams,
          new Map()
        );
        res.columns = yield* this.derivedColumnNames(res.columns);
        const metadata = this.resultMetadata.get(res);
        const columns: ColumnDef[] = res.columns.map((c, index) => {
          const affinity = columnAffinity(metadata?.columns[index]?.type ?? "");
          return {
            name: c,
            type: affinity === "INTEGER" ? "INT" : affinity === "NUMERIC" ? "NUM" : affinity === "BLOB" ? "" : affinity,
            notNull: false,
            primaryKey: false,
            autoIncrement: false,
            unique: false
          };
        });
        const rows: TableRow[] = yield* stepMap(res.rows, function* (r, rIdx) { yield;
          const data: Record<string, SqlValue> = {};
          res.columns.forEach((c, cIdx) => {
            data[c] = r[cIdx] ?? null;
          });
          return { rowid: rIdx + 1, data };
        }, this);
        // SQLite estimates identifier bytes (including quotes) to choose line breaks.
        const schemaLength = [objName, ...res.columns].reduce((length, name) =>
          length + new TextEncoder().encode(name.replaceAll('"', '""')).length + 2, columns.length * 5);
        const multiline = schemaLength >= 50;
        this.schemaOrder.push(`table:${schemaKey(objName, temporary)}`);
        this.tables.set(schemaKey(objName, temporary), {
        temporary,
          name: objName,
          sql: `CREATE TABLE ${schemaIdentifier(objName)}(${multiline ? "\n  " : ""}${columns
            .map((c) => {
              return `${schemaIdentifier(c.name)}${c.type ? ` ${c.type}` : ""}`;
            })
            .join(multiline ? ",\n  " : ",")}${multiline ? "\n" : ""})`,
          columns,
          rows,
          nextRowId: rows.length + 1,
          maxAutoInc: rows.length,
          withoutRowId: false,
          strict: false,
          primaryKeyCols: [],
          uniqueColSets: []
        });
        return;
      }

      // Parse column definitions inside (...)
      let openParen = idx;
      while (openParen < tokens.length && tokens[openParen]?.value !== "(") {
        yield;
        openParen += 1;
      }
      let depth = 1;
      let closeParen = openParen + 1;
      const bodyParts: Token[][] = [];
      let curPart: Token[] = [];
      while (closeParen < tokens.length && depth > 0) {
        yield;
        const t = tokens[closeParen]!;
        if (t.value === "(") {
          depth += 1;
          curPart.push(t);
        } else if (t.value === ")") {
          depth -= 1;
          if (depth === 0) {
            if (curPart.length > 0) {
              bodyParts.push(curPart);
            }
            break;
          }
          curPart.push(t);
        } else if (t.value === "," && depth === 1) {
          bodyParts.push(curPart);
          curPart = [];
        } else {
          curPart.push(t);
        }
        closeParen += 1;
      }

      const trailingTokens = tokens.slice(closeParen + 1).map((t) => {
        return t.value.toUpperCase();
      });
      const withoutRowId = trailingTokens.includes("WITHOUT") && trailingTokens.includes("ROWID");
      const strict = trailingTokens.includes("STRICT");

      const columns: ColumnDef[] = [];
      const primaryKeyCols: string[] = [];
      const primaryKeyOrder: NonNullable<TableDef["primaryKeyOrder"]> = [];
      const uniqueColSets: string[][] = [];
      const implicitIndexes: NonNullable<TableDef["implicitIndexes"]> = [];
      const foreignKeys: ForeignKeyDef[] = [];

      for (const part of bodyParts) {
        yield;
        if (part.length === 0) {
          continue;
        }
        let pIdx = 0;
        if (part[pIdx]?.value.toUpperCase() === "CONSTRAINT") {
          pIdx += 2;
        }
        const firstWord = (part[pIdx]?.value ?? "").toUpperCase();
        const reference = part.findIndex(token => token.type === "word" && token.value.toUpperCase() === "REFERENCES");
        if (reference !== -1) {
          let cursor = reference + 1;
          const table = part[cursor++]!.value;
          const readColumns = (start: number): string[] => {
            const names: string[] = [];
            for (let i = start + 1; i < part.length && part[i]!.value !== ")"; i++) {
              if (part[i]!.value !== ",") names.push(part[i]!.value);
            }
            return names;
          };
          const target = part[cursor]?.value === "(" ? readColumns(cursor) : [];
          const key: ForeignKeyDef = {
            table, target, columns: firstWord === "FOREIGN" ? readColumns(pIdx + 2) : [part[0]!.value],
            onDelete: "NO ACTION", onUpdate: "NO ACTION"
          };
          for (; cursor < part.length; cursor++) {
            if (part[cursor]?.value.toUpperCase() === "DEFERRABLE" && part[cursor - 1]?.value.toUpperCase() !== "NOT") {
              throw new Error("unsupported deferred foreign key");
            }
            if (part[cursor]?.value.toUpperCase() !== "ON") continue;
            const event = part[++cursor]?.value.toUpperCase();
            let action = part[++cursor]?.value.toUpperCase() ?? "";
            if (action === "SET" || action === "NO") action += " " + part[++cursor]?.value.toUpperCase();
            if (!["CASCADE", "SET NULL", "SET DEFAULT", "RESTRICT", "NO ACTION"].includes(action)) throw new Error("invalid foreign key action");
            if (event === "DELETE") key.onDelete = action;
            else if (event === "UPDATE") key.onUpdate = action;
          }
          foreignKeys.unshift(key);
        }
        if (firstWord === "PRIMARY" && part[pIdx + 1]?.value.toUpperCase() === "KEY") {
          pIdx += 2;
          if (part[pIdx]?.value === "(") {
            pIdx += 1;
            while (pIdx < part.length && part[pIdx]?.value !== ")") {
              yield;
              if (part[pIdx]!.value === ",") { pIdx++; continue; }
              primaryKeyCols.push(part[pIdx++]!.value);
              let collation: string | undefined;
              if (part[pIdx]?.value.toUpperCase() === "COLLATE") {
                collation = part[pIdx + 1]?.value;
                pIdx += 2;
              }
              const direction = part[pIdx]?.value.toUpperCase();
              primaryKeyOrder.push({ desc: direction === "DESC", collation });
              if (direction === "ASC" || direction === "DESC") pIdx++;
            }
          }
          implicitIndexes.push({ columns: primaryKeyCols, order: primaryKeyOrder, primary: true });
          continue;
        }
        if (firstWord === "UNIQUE") {
          pIdx += 1;
          const uCols: string[] = [];
          const order: NonNullable<TableDef["primaryKeyOrder"]> = [];
          if (part[pIdx]?.value === "(") {
            pIdx++;
            while (pIdx < part.length && part[pIdx]?.value !== ")") {
              yield;
              if (part[pIdx]!.value === ",") { pIdx++; continue; }
              uCols.push(part[pIdx++]!.value);
              let collation: string | undefined;
              if (part[pIdx]?.value.toUpperCase() === "COLLATE") {
                collation = part[pIdx + 1]?.value;
                pIdx += 2;
              }
              const direction = part[pIdx]?.value.toUpperCase();
              order.push({ desc: direction === "DESC", collation });
              if (direction === "ASC" || direction === "DESC") pIdx++;
            }
          }
          if (uCols.length > 0) {
            uniqueColSets.push(uCols);
            implicitIndexes.push({ columns: uCols, order, primary: false });
          }
          continue;
        }
        if (firstWord === "CHECK" || firstWord === "FOREIGN") {
          continue;
        }

        const colDef = this.parseColumnDefTokens(part);
        const typeError = strict && strictColumnTypeError(colDef, objName);
        if (typeError) throw new Error(`in prepare, ${typeError}`);
        columns.push(colDef);
        if (colDef.primaryKey && !primaryKeyCols.includes(colDef.name)) {
          primaryKeyCols.push(colDef.name);
          const primaryIndex = part.findIndex((token) => token.type === "word" && token.value.toUpperCase() === "PRIMARY");
          primaryKeyOrder.push({ desc: part[primaryIndex + 2]?.value.toUpperCase() === "DESC", collation: colDef.collate });
        }
        if (colDef.unique) {
          uniqueColSets.push([colDef.name]);
        }
        for (let i = 1; i < part.length; i++) {
          if (part[i]?.type !== "word") continue;
          const keyword = part[i]!.value.toUpperCase();
          if (keyword === "UNIQUE" || (keyword === "PRIMARY" && part[i + 1]?.value.toUpperCase() === "KEY")) {
            implicitIndexes.push({ columns: [colDef.name], primary: keyword === "PRIMARY",
              order: [{ desc: keyword === "PRIMARY" && part[i + 2]?.value.toUpperCase() === "DESC", collation: colDef.collate }] });
          }
        }
      }

      if (primaryKeyCols.length === 1) {
        const pkCol = columns.find((c) => {
          return c.name.toLowerCase() === primaryKeyCols[0]!.toLowerCase();
        });
        if (pkCol) {
          pkCol.primaryKey = true;
        }
      }

      this.schemaOrder.push(`table:${schemaKey(objName, temporary)}`);
      if (columns.some(column => column.autoIncrement) && !this.schemaOrder.includes(`table:${schemaKey("sqlite_sequence", temporary)}`)) this.schemaOrder.push(`table:${schemaKey("sqlite_sequence", temporary)}`);
      this.tables.set(schemaKey(objName, temporary), {
        temporary,
        name: objName,
        sql,
        columns,
        rows: [],
        nextRowId: 1,
        maxAutoInc: 0,
        withoutRowId,
        strict,
        primaryKeyCols,
        primaryKeyOrder,
        uniqueColSets,
        implicitIndexes,
        foreignKeys
      });
      return;
    }

    if (kind === "INDEX") {
      // ON table_name (col1, col2...)
      const onIdx = tokens.findIndex((t, i) => {
        return i >= idx && t.value.toUpperCase() === "ON";
      });
      const tableName = tokens[onIdx + 1]?.value ?? "";
      const tbl = this.findTable(tableName, schema ?? (temporary ? "temp" : undefined));
      if (!tbl) throw new Error(`no such table: ${tableName}`);
      if ([...this.indexes.values()].some(index => index.name.toLowerCase() === objName.toLowerCase() && !!index.temporary === !!tbl.temporary)) {
        if (ifNotExists) return;
        throw new Error(`index ${objName} already exists`);
      }
      if (tbl.name.toLowerCase() === "sqlite_parameters") throw new Error("table sqlite_parameters may not be indexed");
      const terms: IndexDef["terms"] = [];
      const bindings = this.tableBindings(tbl);
      const parser = new ExprParser(tokens);
      parser.pos = onIdx + 2;
      if (!parser.matchValue("(")) throw new Error("expected index columns");
      do {
        yield;
        let expr = parser.parseExpression();
        let collation = this.expressionCollation(expr, bindings, "").toUpperCase();
        let columnExpr = expr;
        while (columnExpr.kind === "collate") columnExpr = columnExpr.expr;
        // SQLite accepts single-quoted identifiers in an indexed-column term.
        if (columnExpr.kind === "literal" && typeof columnExpr.value === "string") {
          expr = columnExpr = { kind: "column", name: columnExpr.value };
        }
        collation ||= this.expressionCollation(expr, bindings).toUpperCase();
        if (!["BINARY", "NOCASE", "RTRIM"].includes(collation)) throw new Error(`no such collation sequence: ${collation}`);
        const pending = [expr];
        while (pending.length) {
          yield;
          const node = pending.pop()!;
          if (node.kind === "subquery" || node.kind === "in_subquery") throw new Error("subqueries prohibited in index expressions");
          if (node.kind === "param") throw new Error("parameters prohibited in index expressions");
          if (node.kind === "column") {
            if (node.table) throw new Error('the "." operator prohibited in index expressions');
            if (!["true", "false"].includes(node.name.toLowerCase()) && !tbl.columns.some(col => col.name.toLowerCase() === node.name.toLowerCase())) {
              throw new Error(`no such column: ${node.name}`);
            }
          }
          if (node.kind === "func") {
            if (node.over || isAggregateFunction(node)) throw new Error(`misuse of ${node.name}()`);
            if (["RANDOM", "RANDOMBLOB", "CHANGES", "TOTAL_CHANGES", "LAST_INSERT_ROWID", "SQLITE_VERSION", "SQLITE_SOURCE_ID"].includes(node.name.toUpperCase())) {
              throw new Error("non-deterministic functions prohibited in index expressions");
            }
          }
          pending.push(...expressionChildren(node));
        }
        yield* this.validateColumns(expr, bindings, [], new Map());
        const column = columnExpr.kind === "column"
          ? tbl.columns.find(col => col.name.toLowerCase() === columnExpr.name.toLowerCase())?.name ?? null
          : null;
        const desc = parser.matchValue("DESC");
        if (!desc) parser.matchValue("ASC");
        terms.push({ expr, column, collation, desc });
      } while (parser.matchValue(","));
      if (!parser.matchValue(")")) throw new Error("expected index column separator");
      if (unique) {
        const keys: SqlValue[][] = [];
        for (const row of tbl.rows) {
          const bindings = this.tableBindings(tbl, row);
          const key: SqlValue[] = [];
          for (const term of terms) {
            const value = yield* this.evalExprSteps(term.expr, bindings, []);
            if (value === null) break;
            key.push(value);
          }
          if (key.length === terms.length) keys.push(key);
        }
        function* compareKeys(left: SqlValue[], right: SqlValue[]): SqlSteps<number> {
          for (let c = 0; c < terms.length; c++) {
            yield;
            const order = compareSqlValues(left[c]!, right[c]!, terms[c]!.collation);
            if (order !== 0) return order;
          }
          return 0;
        }
        yield* stepSort(keys, compareKeys, this);
        for (let i = 1; i < keys.length; i++) {
          if ((yield* compareKeys(keys[i - 1]!, keys[i]!)) === 0) throw new SqliteConstraintError(`UNIQUE constraint failed: ${terms.some(term => term.column === null) ? `index '${objName}'` : terms.map(term => `${tbl.name}.${term.column}`).join(", ")}`);
        }
      }
      this.schemaOrder.push(`index:${schemaKey(objName, tbl.temporary)}`);
      this.indexes.set(schemaKey(objName, tbl.temporary), { temporary: !!tbl.temporary, name: objName, tableName: tbl.name, unique, terms, sql });
      return;
    }

    if (kind === "VIEW") {
      const schema = temporary ? "temp" : "main";
      const existing = this.findView(objName, schema) ? "view" : this.findTable(objName, schema) ? "table" : undefined;
      if (existing) {
        if (ifNotExists) {
          return;
        }
        throw new Error(`${existing} ${objName} already exists`);
      }
      let viewCols: string[] | undefined;
      if (tokens[idx]?.value === "(") {
        viewCols = [];
        idx += 1;
        while (idx < tokens.length && tokens[idx]?.value !== ")") {
          yield;
          if (tokens[idx]!.value !== ",") {
            viewCols.push(tokens[idx]!.value);
          }
          idx += 1;
        }
        idx += 1;
      }
      const asIdx = tokens.findIndex((t, i) => {
        return i >= idx && t.value.toUpperCase() === "AS";
      });
      const selectSql = reconstructTokensSql(tokens.slice(asIdx + 1));
      const key = schemaKey(objName, temporary);
      this.schemaOrder.push(`view:${key}`);
      this.views.set(key, {
        temporary,
        name: objName,
        columns: viewCols,
        selectSql,
        sql
      });
      return;
    }

    if (kind === "TRIGGER") {
      let timing: TriggerDef["timing"] = "AFTER";
      const tWord = (tokens[idx]?.value ?? "").toUpperCase();
      if (tWord === "BEFORE") {
        timing = "BEFORE";
        idx += 1;
      } else if (tWord === "AFTER") {
        timing = "AFTER";
        idx += 1;
      } else if (tWord === "INSTEAD") {
        timing = "INSTEAD OF";
        idx += 2;
      }
      let event: TriggerDef["event"] = "INSERT";
      const eWord = (tokens[idx]?.value ?? "").toUpperCase();
      if (eWord === "INSERT" || eWord === "UPDATE" || eWord === "DELETE") {
        event = eWord;
        idx += 1;
      }
      if (tokens[idx]?.value.toUpperCase() === "OF") {
        idx += 1;
        while (idx < tokens.length && tokens[idx]?.value.toUpperCase() !== "ON") {
          yield;
          idx += 1;
        }
      }
      if (tokens[idx]?.value.toUpperCase() === "ON") {
        idx += 1;
      }
      const tableSchema = tokens[idx + 1]?.value === "." ? tokens[idx]!.value : temporary ? undefined : schema;
      if (tokens[idx + 1]?.value === ".") idx += 2;
      const tableName = tokens[idx]?.value ?? "";
      const table = this.findTable(tableName, tableSchema);
      const view = this.findView(tableName, tableSchema);
      const target = view && (view.temporary || !table?.temporary) ? view : table;
      if (!target) throw new Error(`no such table: ${tableName}`);
      temporary ||= !!target.temporary;
      if ([...this.triggers.values()].some(trigger => trigger.name.toLowerCase() === objName.toLowerCase() && !!trigger.temporary === temporary)) {
        if (ifNotExists) return;
        throw new Error(`trigger ${objName} already exists`);
      }
      if (tableName.toLowerCase() === "sqlite_parameters") throw new Error("cannot create trigger on system table");
      idx += 1;
      if (
        tokens[idx]?.value.toUpperCase() === "FOR" &&
        tokens[idx + 1]?.value.toUpperCase() === "EACH" &&
        tokens[idx + 2]?.value.toUpperCase() === "ROW"
      ) {
        idx += 3;
      }
      let whenExpr: string | undefined;
      if (tokens[idx]?.value.toUpperCase() === "WHEN") {
        idx += 1;
        const whenToks: Token[] = [];
        while (idx < tokens.length && tokens[idx]?.value.toUpperCase() !== "BEGIN") {
          yield;
          whenToks.push(tokens[idx]!);
          idx += 1;
        }
        whenExpr = reconstructTokensSql(whenToks);
      }
      const beginMatch = /\bBEGIN\b([\s\S]*)\bEND\s*$/i.exec(sql);
      const bodySql = beginMatch ? beginMatch[1]!.trim() : "";
      this.schemaOrder.push(`trigger:${schemaKey(objName, temporary)}`);
      this.triggers.set(schemaKey(objName, temporary), {
        tableTemporary: !!target.temporary,
        temporary,
        name: objName,
        timing,
        event,
        tableName,
        whenExpr,
        bodySql,
        sql
      });
    }
  }

  private parseColumnDefTokens(part: Token[]): ColumnDef {
    const colName = part[0]!.value;
    let p = 1;
    const constraintKeywords = new Set([
      "PRIMARY",
      "NOT",
      "NULL",
      "UNIQUE",
      "DEFAULT",
      "CHECK",
      "COLLATE",
      "REFERENCES",
      "GENERATED",
      "AS",
      "CONSTRAINT",
      "AUTOINCREMENT"
    ]);
    while (p < part.length && !constraintKeywords.has(part[p]!.value.toUpperCase())) {
      if (part[p]!.value === "(") {
        p += 1;
        while (p < part.length && part[p]!.value !== ")") p += 1;
      }
      p += 1;
    }
    const typeTokens = part.slice(1, p);
    const declaredType = typeTokens.length === 1 ? typeTokens[0]!.value : reconstructTokensSql(typeTokens);

    let notNull = false;
    let primaryKey = false;
    let autoIncrement = false;
    let unique = false;
    let defaultExpr: string | undefined;
    let checkExpr: string | undefined;
    let collate: string | undefined;
    let generatedExpr: string | undefined;
    let generatedStored: boolean | undefined;

    while (p < part.length) {
      const w = part[p]!.value.toUpperCase();
      if (w === "NOT" && part[p + 1]?.value.toUpperCase() === "NULL") {
        notNull = true;
        p += 2;
      } else if (w === "PRIMARY" && part[p + 1]?.value.toUpperCase() === "KEY") {
        primaryKey = true;
        p += 2;
        if (part[p]?.value.toUpperCase() === "ASC" || part[p]?.value.toUpperCase() === "DESC") {
          p += 1;
        }
        if (part[p]?.value.toUpperCase() === "AUTOINCREMENT") {
          autoIncrement = true;
          p += 1;
        }
      } else if (w === "AUTOINCREMENT") {
        autoIncrement = true;
        p += 1;
      } else if (w === "UNIQUE") {
        unique = true;
        p += 1;
      } else if (w === "COLLATE") {
        collate = part[p + 1]?.value;
        p += 2;
      } else if (w === "DEFAULT" && part[p - 1]?.value.toUpperCase() !== "SET") {
        p += 1;
        if (part[p]?.value === "(") {
          let depth = 1;
          p += 1;
          const exprToks: Token[] = [];
          while (p < part.length && depth > 0) {
            if (part[p]!.value === "(") {
              depth += 1;
            } else if (part[p]!.value === ")") {
              depth -= 1;
              if (depth === 0) {
                p += 1;
                break;
              }
            }
            exprToks.push(part[p]!);
            p += 1;
          }
          defaultExpr = reconstructTokensSql(exprToks);
        } else if (part[p]?.value === "-" || part[p]?.value === "+") {
          defaultExpr = `${part[p]!.raw}${part[p + 1]?.raw ?? "0"}`;
          p += 2;
        } else {
          defaultExpr = part[p]?.raw;
          p += 1;
        }
      } else if (w === "CHECK") {
        p += 1;
        if (part[p]?.value === "(") {
          let depth = 1;
          p += 1;
          const exprToks: Token[] = [];
          while (p < part.length && depth > 0) {
            if (part[p]!.value === "(") {
              depth += 1;
            } else if (part[p]!.value === ")") {
              depth -= 1;
              if (depth === 0) {
                p += 1;
                break;
              }
            }
            exprToks.push(part[p]!);
            p += 1;
          }
          checkExpr = reconstructTokensSql(exprToks);
        }
      } else if (w === "GENERATED" || w === "AS") {
        while (p < part.length && part[p]?.value !== "(") {
          p += 1;
        }
        if (part[p]?.value === "(") {
          let depth = 1;
          p += 1;
          const exprToks: Token[] = [];
          while (p < part.length && depth > 0) {
            if (part[p]!.value === "(") {
              depth += 1;
            } else if (part[p]!.value === ")") {
              depth -= 1;
              if (depth === 0) {
                p += 1;
                break;
              }
            }
            exprToks.push(part[p]!);
            p += 1;
          }
          generatedExpr = reconstructTokensSql(exprToks);
          generatedStored = part[p]?.value.toUpperCase() === "STORED";
        }
      } else {
        p += 1;
      }
    }

    const canonicalType = declaredType.toUpperCase();
    return {
      name: colName,
      type: ["INT", "INTEGER", "REAL", "TEXT", "BLOB", "ANY"].includes(canonicalType) ? canonicalType : declaredType,
      notNull,
      primaryKey,
      autoIncrement,
      unique,
      defaultExpr,
      checkExpr,
      collate,
      generatedExpr,
      generatedStored
    };
  }

  private executeDrop(tokens: Token[]): void {
    this.loadedMaster = null;
    const kind = (tokens[1]?.value ?? "").toUpperCase();
    let idx = 2;
    let ifExists = false;
    if (tokens[idx]?.value.toUpperCase() === "IF" && tokens[idx + 1]?.value.toUpperCase() === "EXISTS") {
      ifExists = true;
      idx += 2;
    }
    const schema = tokens[idx + 1]?.value === "." ? tokens[idx]!.value : undefined;
    if (schema !== undefined) idx += 2;
    const name = tokens[idx]?.value ?? "";

    if (kind === "TABLE") {
      const tbl = this.findTable(name, schema);
      const view = this.findView(name, schema);
      if (view && (view.temporary || !tbl?.temporary)) {
        throw new Error(`use DROP VIEW to delete view ${name}`);
      }
      if (!tbl) {
        if (ifExists) {
          return;
        }
        throw new Error(`no such table: ${schema ? schema + "." : ""}${name}`);
      }
      this.tables.delete(schemaKey(tbl.name, tbl.temporary));
      for (const [k, v] of this.indexes) {
        if (v.tableName.toLowerCase() === tbl.name.toLowerCase() && !!v.temporary === !!tbl.temporary) {
          this.indexes.delete(k);
        }
      }
      for (const [k, v] of this.triggers) {
        if (v.tableName.toLowerCase() === tbl.name.toLowerCase() && !!v.tableTemporary === !!tbl.temporary) {
          this.triggers.delete(k);
        }
      }
    } else if (kind === "VIEW") {
      const v = this.findView(name, schema);
      const table = this.findTable(name, schema);
      if (table && (!v || table.temporary && !v.temporary)) {
        throw new Error(`use DROP TABLE to delete table ${name}`);
      }
      if (!v) {
        if (ifExists) {
          return;
        }
        throw new Error(`no such view: ${name}`);
      }
      this.views.delete(schemaKey(v.name, v.temporary));
    } else if (kind === "INDEX" || kind === "TRIGGER") {
      const objects = kind === "INDEX" ? this.indexes : this.triggers;
      let found: string | undefined;
      for (const [key, object] of objects) {
        if (object.name.toLowerCase() !== name.toLowerCase()) continue;
        if (schema !== undefined && schema.toLowerCase() !== (object.temporary ? "temp" : "main")) continue;
        found = key;
        if (object.temporary) break;
      }
      if (found === undefined) {
        if (ifExists) return;
        throw new Error(`no such ${kind.toLowerCase()}: ${schema ? schema + "." : ""}${name}`);
      }
      objects.delete(found);
    }
    const remaining = new Set([
      ...[...this.tables.keys()].map(name => `table:${name}`),
      ...[...this.indexes.keys()].map(name => `index:${name}`),
      ...[...this.views.keys()].map(name => `view:${name}`),
      ...[...this.triggers.keys()].map(name => `trigger:${name}`),
    ]);
    this.schemaOrder = this.schemaOrder.filter(key => key === "table:sqlite_sequence" || key === `table:${schemaKey("sqlite_sequence", true)}` || remaining.has(key));
  }

  private *renameColumnViews(table: TableDef, column: string, newName: string): SqlSteps<Map<string, ViewDef>> {
    const views = this.views;
    const columns = table.columns;
    const rename = this.columnRename = {
      table, column: column.toLowerCase(), references: new Set<Token>(), literals: new Set<Token>(),
      views: new Map<ViewDef, Token[]>(), scopes: new WeakMap(),
    };
    for (const view of views.values()) rename.views.set(view, tokenizeSql(view.selectSql));
    const validate = function* (this: SqliteDatabase): SqlSteps<void> {
      for (const view of this.views.values()) {
        try {
          yield* this.viewColumns(view.name, view.temporary ? "temp" : "main");
        } catch (error) {
          throw new Error(`error in view ${view.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }.bind(this);
    try {
      // Preparation binds references without reading rows or evaluating functions.
      yield* validate();
      const updated = new Map(views);
      const raw = `"${newName.replaceAll('"', '""')}"`;
      for (const [key, view] of views) {
        const tokens = rename.views.get(view)!;
        if (!tokens.some(token => rename.references.has(token) || rename.literals.has(token))) continue;
        const schemaTokens = tokenizeSql(view.sql);
        const as = schemaTokens.findIndex(token => token.type === "word" && token.value.toUpperCase() === "AS");
        for (const [index, token] of tokens.entries()) {
          if (!rename.references.has(token) && !rename.literals.has(token)) continue;
          const replacement: Token = rename.literals.has(token)
            ? {...token, type: "string", raw: `'${token.value.replaceAll("'", "''")}'`}
            : {...token, type: "ident", value: newName, raw};
          tokens[index] = replacement;
          schemaTokens[as + 1 + index] = {...replacement, leading: schemaTokens[as + 1 + index]?.leading ?? " "};
        }
        updated.set(key, {...view, selectSql: reconstructTokensSql(tokens), sql: reconstructTokensSql(schemaTokens)});
      }
      // Validate the prospective schema before changing any stored rows or metadata.
      rename.views.clear();
      table.columns = columns.map(col => col.name.toLowerCase() === rename.column ? {...col, name: newName} : col);
      this.views = updated;
      yield* validate();
      return updated;
    } finally {
      table.columns = columns;
      this.views = views;
      this.columnRename = undefined;
    }
  }

  private *executeAlter(tokens: Token[]): SqlSteps<void> {
    // ALTER TABLE name RENAME TO new_name | RENAME [COLUMN] old TO new | ADD [COLUMN] col_def | DROP [COLUMN] col
    let idx = 2;
    const schema = tokens[idx + 1]?.value === "." ? tokens[idx]!.value : undefined;
    if (schema !== undefined) idx += 2;
    const tblName = tokens[idx]?.value ?? "";
    const tbl = this.findTable(tblName, schema);
    if (!tbl) {
      throw new Error(`no such table: ${schema ? schema + "." : ""}${tblName}`);
    }
    if (tbl.name.toLowerCase() === "sqlite_parameters") throw new Error("table sqlite_parameters may not be altered");
    idx += 1;
    const action = (tokens[idx]?.value ?? "").toUpperCase();
    idx += 1;

    if (action === "RENAME") {
      if (tokens[idx]?.value.toUpperCase() === "TO") {
        if (tokens.length !== idx + 2) {
          throw new Error("in prepare, syntax error in ALTER TABLE RENAME TO");
        }
        const newName = tokens[idx + 1]?.value ?? "";
        if (this.findTable(newName, tbl.temporary ? "temp" : "main") || !tbl.temporary && this.findView(newName) || [...this.indexes.values()].some(index => index.name.toLowerCase() === newName.toLowerCase() && !!index.temporary === !!tbl.temporary)) {
          throw new Error(`in prepare, there is already another table or index with this name: ${newName}`);
        }
        for (const [name, index] of this.indexes) {
          if (index.tableName.toLowerCase() !== tbl.name.toLowerCase() || !!index.temporary !== !!tbl.temporary) continue;
          const indexTokens = tokenizeSql(index.sql);
          const owner = indexTokens.findIndex(token => token.type === "word" && token.value.toUpperCase() === "ON") + 1;
          indexTokens[owner] = {type: "ident", value: newName, raw: `"${newName.replaceAll('"', '""')}"`, leading: indexTokens[owner]?.leading ?? " "};
          this.indexes.set(name, {...index, tableName: newName, sql: reconstructTokensSql(indexTokens)});
        }
        for (const [name, trigger] of this.triggers) {
          if (trigger.tableName.toLowerCase() !== tbl.name.toLowerCase() || !!trigger.tableTemporary !== !!tbl.temporary) continue;
          const triggerTokens = tokenizeSql(trigger.sql);
          let owner = triggerTokens.findIndex(token => token.type === "word" && token.value.toUpperCase() === "ON") + 1;
          if (triggerTokens[owner + 1]?.value === ".") owner += 2;
          triggerTokens[owner] = {type: "ident", value: newName, raw: `"${newName.replaceAll('"', '""')}"`, leading: triggerTokens[owner]?.leading ?? " "};
          this.triggers.set(name, {...trigger, tableName: newName, sql: reconstructTokensSql(triggerTokens)});
        }
        const tableSchema = tbl.temporary ? "temp" : "main";
        for (const [name, view] of this.views) {
          this.views.set(name, {...view,
            selectSql: renameSqlTableReferences(view.selectSql, tbl.name, newName, tableSchema, "main"),
            sql: renameSqlTableReferences(view.sql, tbl.name, newName, tableSchema, "main")});
        }
        for (const [name, trigger] of this.triggers) {
          const unqualifiedSchema = trigger.temporary && this.findTable(tbl.name)?.temporary ? "temp" : "main";
          this.triggers.set(name, {...trigger,
            bodySql: renameSqlTableReferences(trigger.bodySql, tbl.name, newName, tableSchema, unqualifiedSchema),
            whenExpr: trigger.whenExpr === undefined ? undefined : renameSqlTableReferences(trigger.whenExpr, tbl.name, newName, tableSchema, unqualifiedSchema),
            sql: renameSqlTableReferences(trigger.sql, tbl.name, newName, tableSchema, unqualifiedSchema)});
        }
        for (const child of this.tables.values()) {
          if (!!child.temporary !== !!tbl.temporary) continue;
          if (!child.foreignKeys?.some(key => key.table.toLowerCase() === tbl.name.toLowerCase())) continue;
          const childTokens = tokenizeSql(child.sql);
          let depth = 0;
          for (let i = 0; i < childTokens.length; i++) {
            const token = childTokens[i]!;
            if (token.type === "punct" && token.value === "(") depth++;
            else if (token.type === "punct" && token.value === ")") depth--;
            else if (depth === 1 && token.type === "word" && token.value.toUpperCase() === "REFERENCES") {
              const target = childTokens[++i]!;
              if (target.value.toLowerCase() === tbl.name.toLowerCase()) {
                childTokens[i] = {...target, type: "ident", value: newName, raw: `"${newName.replaceAll('"', '""')}"`};
              }
            }
          }
          child.sql = reconstructTokensSql(childTokens);
          for (const key of child.foreignKeys) {
            if (key.table.toLowerCase() === tbl.name.toLowerCase()) key.table = newName;
          }
        }
        this.schemaOrder = this.schemaOrder.map(key => key === `table:${schemaKey(tbl.name, tbl.temporary)}` ? `table:${schemaKey(newName, tbl.temporary)}` : key);
        this.tables.delete(schemaKey(tbl.name, tbl.temporary));
        tbl.name = newName;
        const schemaTokens = tokenizeSql(tbl.sql);
        let owner = schemaTokens.findIndex(token => token.type === "word" && token.value.toUpperCase() === "TABLE") + 1;
        if (schemaTokens[owner]?.value.toUpperCase() === "IF") owner += 3;
        if (schemaTokens[owner + 1]?.value === ".") owner += 2;
        schemaTokens[owner] = {type: "ident", value: newName, raw: `"${newName.replaceAll('"', '""')}"`, leading: schemaTokens[owner]?.leading ?? " "};
        tbl.sql = reconstructTokensSql(schemaTokens);
        this.tables.set(schemaKey(newName, tbl.temporary), tbl);
        return;
      }
      if (tokens[idx]?.value.toUpperCase() === "COLUMN") {
        idx += 1;
      }
      const oldCol = tokens[idx]?.value ?? "";
      const newCol = tokens[idx + 2]?.value ?? "";
      if (tokens[idx + 1]?.value.toUpperCase() !== "TO" || tokens.length !== idx + 3 || !newCol) {
        throw new Error("in prepare, syntax error in ALTER TABLE RENAME COLUMN");
      }
      const colObj = tbl.columns.find((c) => {
        return c.name.toLowerCase() === oldCol.toLowerCase();
      });
      if (!colObj) {
        throw new Error(`in prepare, no such column: "${oldCol}"`);
      }
      if (tbl.columns.some(column => column !== colObj && column.name.toLowerCase() === newCol.toLowerCase())) {
        throw new Error(`in prepare, duplicate column name: ${newCol}`);
      }
      const realOld = colObj.name;
      const views = yield* this.renameColumnViews(tbl, realOld, newCol);
      colObj.name = newCol;
      for (const columns of [tbl.primaryKeyCols, ...tbl.uniqueColSets, ...(tbl.implicitIndexes ?? []).map(index => index.columns)]) {
        for (let i = 0; i < columns.length; i++) {
          if (columns[i]!.toLowerCase() === realOld.toLowerCase()) columns[i] = newCol;
        }
      }
      for (const r of tbl.rows) {
        yield;
        if (newCol !== realOld) {
          r.data[newCol] = r.data[realOld] ?? null;
          delete r.data[realOld];
        }
      }
      const newColRaw = tokens[idx + 2]?.raw ?? newCol;
      const schemaTokens = tokenizeSql(tbl.sql);
      const open = schemaTokens.findIndex(token => token.type === "punct" && token.value === "(");
      const close = schemaTokens.map(token => token.type === "punct" ? token.value : "").lastIndexOf(")");
      for (const part of this.splitTopLevelComma(schemaTokens.slice(open + 1, close))) {
        const start = part[0]?.type === "word" && part[0].value.toUpperCase() === "CONSTRAINT" ? 2 : 0;
        const keyword = part[start]?.type === "word" ? part[start].value.toUpperCase() : "";
        let names: Token[];
        if (keyword === "UNIQUE" || keyword === "PRIMARY") {
          const keyStart = start + (keyword === "PRIMARY" ? 3 : 2);
          const keyEnd = part.findIndex((token, i) => i >= keyStart && token.type === "punct" && token.value === ")");
          names = this.splitTopLevelComma(part.slice(keyStart, keyEnd)).map(key => key[0]!);
        } else if (keyword === "CHECK" || keyword === "FOREIGN") {
          continue;
        } else {
          names = [part[0]!];
        }
        for (const token of names) {
          if (token.value.toLowerCase() !== realOld.toLowerCase()) continue;
          token.value = newCol;
          token.raw = newColRaw;
          token.type = tokens[idx + 2]!.type;
        }
      }
      tbl.sql = reconstructTokensSql(schemaTokens);
      this.views = views;
      return;
    }

    if (action === "ADD") {
      if (tokens[idx]?.value.toUpperCase() === "COLUMN") {
        idx += 1;
      }
      const colDef = this.parseColumnDefTokens(tokens.slice(idx));
      const typeError = tbl.strict && strictColumnTypeError(colDef, tbl.name);
      if (typeError) throw new Error(`in prepare, error in table ${tbl.name} after add column: ${typeError}`);
      tbl.columns.push(colDef);
      const defVal = colDef.defaultExpr
        ? yield* this.evalScalarSql(colDef.defaultExpr, {}, [])
        : null;
      for (const r of tbl.rows) {
        yield;
        r.data[colDef.name] = applyColumnAffinity(defVal, colDef.type, tbl.strict);
      }
      const schemaTokens = tokenizeSql(tbl.sql);
      const closingIndex = schemaTokens.map((token) => token.value).lastIndexOf(")");
      schemaTokens.splice(closingIndex, 0, ...tokenizeSql(","), ...tokens.slice(idx));
      tbl.sql = reconstructTokensSql(schemaTokens);
      return;
    }

    if (action === "DROP") {
      if (tokens[idx]?.value.toUpperCase() === "COLUMN") {
        idx += 1;
      }
      const dropCol = tokens[idx]?.value ?? "";
      const colIdx = tbl.columns.findIndex((c) => {
        return c.name.toLowerCase() === dropCol.toLowerCase();
      });
      if (colIdx === -1) {
        throw new Error(`in prepare, no such column: "${dropCol}"`);
      }
      const realName = tbl.columns[colIdx]!.name;
      tbl.columns.splice(colIdx, 1);
      for (const r of tbl.rows) {
        yield;
        delete r.data[realName];
      }
      const schemaTokens = tokenizeSql(tbl.sql);
      const openIdx = schemaTokens.findIndex((tk) => tk.value === "(");
      const closeIdx = schemaTokens.map((tk) => tk.value).lastIndexOf(")");
      if (openIdx !== -1 && closeIdx > openIdx) {
        const inner = schemaTokens.slice(openIdx + 1, closeIdx);
        const parts: typeof inner[] = [];
        let cur: typeof inner = [];
        let d = 0;
        for (const tk of inner) {
          if (tk.value === "(") d += 1;
          else if (tk.value === ")") d -= 1;
          if (d === 0 && tk.value === ",") {
            parts.push(cur);
            cur = [];
          } else {
            cur.push(tk);
          }
        }
        if (cur.length > 0) parts.push(cur);
        const kept = parts.filter((p) => (p[0]?.value ?? "").toLowerCase() !== realName.toLowerCase());
        const rebuiltInner: typeof inner = [];
        kept.forEach((p, idxP) => {
          if (idxP > 0) rebuiltInner.push(...tokenizeSql(","));
          rebuiltInner.push(...p);
        });
        tbl.sql = reconstructTokensSql([
          ...schemaTokens.slice(0, openIdx + 1),
          ...rebuiltInner,
          ...schemaTokens.slice(closeIdx),
        ]);
      }
    }
  }

  private *fireTriggers(
    table: TableDef,
    timing: TriggerDef["timing"],
    event: TriggerDef["event"],
    oldRow?: Record<string, SqlValue>,
    newRow?: Record<string, SqlValue>
  ): SqlSteps<boolean> {
    this.indirectSqlDepth++;
    try {
      for (const tr of this.triggers.values()) {
        yield;
        if (
          tr.tableName.toLowerCase() === table.name.toLowerCase() &&
          !!tr.tableTemporary === !!table.temporary &&
          tr.timing === timing &&
          tr.event === event
        ) {
          const lookupSchema = this.lookupSchema;
          const lastChanges = this.lastChanges;
          const lastInsertRowid = this.lastInsertRowid;
          this.lookupSchema = tr.temporary ? undefined : "main";
          try {
            const ctx: Record<string, SqlValue> = {};
            if (oldRow) {
              for (const [k, v] of Object.entries(oldRow)) {
                yield;
                ctx[`OLD.${k}`] = v;
                ctx[`old.${k}`] = v;
              }
            }
            if (newRow) {
              for (const [k, v] of Object.entries(newRow)) {
                yield;
                ctx[`NEW.${k}`] = v;
                ctx[`new.${k}`] = v;
              }
            }
            if (tr.whenExpr) {
              const cond = yield* this.evalExprSteps(parseExprSql(tr.whenExpr), ctx, []);
              if (!isTruthy(cond)) {
                continue;
              }
            }
            let body = tr.bodySql;
            // Substitute NEW.col and OLD.col references with SQL literals in trigger body
            body = body.replace(
              /\b(NEW|OLD)\.([A-Za-z0-9_]+)\b/gi,
              (_, prefix: string, col: string) => {
                const source = prefix.toUpperCase() === "NEW" ? newRow : oldRow;
                if (!source) {
                  return "NULL";
                }
                const matchKey = Object.keys(source).find((k) => k.toLowerCase() === col.toLowerCase());
                const val = matchKey ? source[matchKey] : null;
                return this.toSqlLiteral(val ?? null);
              }
            );
            yield* this.execSteps(body);
          } catch (err) {
            if (err instanceof SqliteRaiseError && err.action === "IGNORE") {
              return false;
            }
            throw err;
          } finally {
            this.lookupSchema = lookupSchema;
            this.lastChanges = lastChanges;
            this.lastInsertRowid = lastInsertRowid;
          }
        }
      }
      return true;
    } finally {
      this.indirectSqlDepth--;
    }
  }

  private toSqlLiteral(val: SqlValue): string {
    if (val === null || val === undefined) {
      return "NULL";
    }
    if (typeof val === "number") {
      return String(val);
    }
    if (typeof val === "bigint") {
      return val.toString();
    }
    if (val instanceof Number) {
      const n = val.valueOf();
      return Number.isFinite(n) && Number.isInteger(n) ? `${n}.0` : String(n);
    }
    if (typeof val === "string" || val instanceof String) {
      return `'${String(val).replace(/'/g, "''")}'`;
    }
    let hex = "";
    for (const b of val as Uint8Array) {
      hex += b.toString(16).padStart(2, "0").toUpperCase();
    }
    return `X'${hex}'`;
  }

  private foreignKeyColumns(parent: TableDef, key: ForeignKeyDef): ColumnDef[] {
    const names = key.target.length ? key.target : parent.primaryKeyCols;
    const columns = names.map(name => parent.columns.find(column => column.name.toLowerCase() === name.toLowerCase()));
    const uniqueSets = [parent.primaryKeyCols, ...parent.uniqueColSets,
      ...[...this.indexes.values()].filter(index => index.unique && index.tableName.toLowerCase() === parent.name.toLowerCase() && !!index.temporary === !!parent.temporary).map(index => index.terms.map(term => term.column))];
    if (names.length !== key.columns.length || columns.some(column => !column) || !uniqueSets.some(set =>
      set.length === names.length && set.every((name, i) => name?.toLowerCase() === names[i]!.toLowerCase()))) {
      throw new Error(`foreign key mismatch - referencing ${parent.name}`);
    }
    return columns as ColumnDef[];
  }

  private foreignKeyMatches(child: TableDef, row: TableRow, key: ForeignKeyDef, columns: ColumnDef[], parent: Record<string, SqlValue>): boolean {
    return key.columns.every((name, i) => {
      const column = child.columns.find(column => column.name.toLowerCase() === name.toLowerCase());
      if (!column) throw new Error(`unknown column ${name} in foreign key definition`);
      const value = row.data[column.name] ?? null;
      const target = columns[i]!;
      return value !== null && sqlEquals(applyColumnAffinity(value, target.type, false), parent[target.name] ?? null, target.collate) === true;
    });
  }

  private *validateForeignKeys(before: SnapshotState, existingRows: Set<TableRow>): SqlSteps<void> {
    for (const child of this.tables.values()) {
      for (const key of child.foreignKeys ?? []) {
        yield;
        const parent = this.findTable(key.table, child.temporary ? "temp" : "main");
        for (const row of child.rows) {
          yield;
          if (key.columns.some(name => {
            const column = child.columns.find(column => column.name.toLowerCase() === name.toLowerCase());
            return column && row.data[column.name] == null;
          })) continue;
          if (!parent) throw new Error(`no such table: ${key.table}`);
          const columns = this.foreignKeyColumns(parent, key);
          let found = false;
          for (const target of parent.rows) {
            yield;
            if (this.foreignKeyMatches(child, row, key, columns, target.data)) { found = true; break; }
          }
          if (!found) {
            // Enabling enforcement does not validate orphan rows written while it was off.
            const oldChild = before.tables.get(schemaKey(child.name, child.temporary));
            const oldRow = oldChild?.rows.find(old => old.rowid === row.rowid);
            const unchanged = existingRows.has(row) && oldRow && key.columns.every(name => {
              const column = child.columns.find(column => column.name.toLowerCase() === name.toLowerCase())!;
              return sqlEquals(oldRow.data[column.name] ?? null, row.data[column.name] ?? null) === true;
            });
            if (unchanged) {
              let previouslyValid = false;
              const oldParent = before.tables.get(schemaKey(parent.name, parent.temporary));
              for (const target of oldParent?.rows ?? []) {
                yield;
                if (this.foreignKeyMatches(child, oldRow, key, columns, target.data)) { previouslyValid = true; break; }
              }
              if (!previouslyValid) continue;
            }
            throw new SqliteConstraintError("FOREIGN KEY constraint failed");
          }
        }
      }
    }
  }

  private *applyForeignKeyActions(parent: TableDef, oldData: Record<string, SqlValue>, newData?: Record<string, SqlValue>): SqlSteps<void> {
    if (!this.foreignKeys) return;
    if (this.foreignKeyDepth > 100) throw new Error("too many levels of foreign key recursion");
    const quote = (name: string): string => '"' + name.split('"').join('""') + '"';
    for (const child of this.tables.values()) {
      for (const key of child.foreignKeys ?? []) {
        yield;
        if (key.table.toLowerCase() !== parent.name.toLowerCase() || !!child.temporary !== !!parent.temporary) continue;
        const columns = this.foreignKeyColumns(parent, key);
        if (newData && columns.every(column => sqlEquals(oldData[column.name] ?? null, newData[column.name] ?? null, column.collate) === true)) continue;
        const action = newData ? key.onUpdate : key.onDelete;
        if (action === "NO ACTION") continue;
        const matches: TableRow[] = [];
        for (const row of child.rows) {
          yield;
          if (this.foreignKeyMatches(child, row, key, columns, oldData)) matches.push(row);
        }
        if (action === "RESTRICT" && matches.length) throw new SqliteConstraintError("FOREIGN KEY constraint failed");
        if (!matches.length) continue;
        // Execute all matches as one ordinary write so constraints and triggers run
        // before its counters are published, without building a predicate per row.
        const lastChanges = this.lastChanges;
        try {
          if (action === "CASCADE" && !newData) {
            yield* this.executeStatementSteps(`DELETE FROM ${child.temporary ? "temp" : "main"}.${quote(child.name)}`, [], undefined, undefined, matches);
          } else {
            const assignments = key.columns.map((name, i) => {
              const column = child.columns.find(column => column.name.toLowerCase() === name.toLowerCase())!;
              const value = action === "CASCADE" ? this.toSqlLiteral(newData![columns[i]!.name] ?? null)
                : action === "SET DEFAULT" ? column.defaultExpr ?? "NULL" : "NULL";
              return `${quote(name)} = ${value}`;
            });
            yield* this.executeStatementSteps(`UPDATE ${child.temporary ? "temp" : "main"}.${quote(child.name)} SET ${assignments.join(", ")}`, [], undefined, undefined, matches);
          }
        } finally {
          this.lastChanges = lastChanges;
        }
      }
    }
  }

  private *validateStrictTypes(tbl: TableDef, data: Record<string, SqlValue>): SqlSteps<void> {
    if (tbl.rtree) {
      for (let c = 1; c < tbl.columns.length; c += 2) {
        yield;
        const lower = tbl.columns[c]!.name, upper = tbl.columns[c + 1]!.name;
        const min = toSqlNumber(data[lower] instanceof Uint8Array ? toSqlString(data[lower]!) : data[lower] ?? null);
        const max = toSqlNumber(data[upper] instanceof Uint8Array ? toSqlString(data[upper]!) : data[upper] ?? null);
        if (min > max) throw new SqliteConstraintError(`rtree constraint failed: ${tbl.name}.(${lower}<=${upper})`);
        data[lower] = new Number(rtreeCoordinate(min, true));
        data[upper] = new Number(rtreeCoordinate(max, false));
      }
    }
    if (!tbl.strict) return;
    for (const col of tbl.columns) {
      yield;
      const value = data[col.name] ?? null;
      const type = col.type.toUpperCase();
      if (value === null || type === "ANY") continue;
      const storage = typeof value === "string" || value instanceof String ? "TEXT"
        : value instanceof Uint8Array ? "BLOB"
        : typeof value === "bigint" || typeof value === "number" && Number.isInteger(value) ? "INTEGER"
        : "REAL";
      if (storage !== (type === "INT" ? "INTEGER" : type) && !(type === "REAL" && storage === "INTEGER")) {
        throw new SqliteConstraintError(`cannot store ${storage} value in ${type} column ${tbl.name}.${col.name}`);
      }
    }
  }

  private *checkConstraintsAndConflicts(
    tbl: TableDef,
    candidate: TableRow,
    excludeRowid?: number | bigint,
    replaceNotNull = false
  ): SqlSteps<{ row: TableRow; columns: string[]; indexName?: string | undefined } | null> {
    // NOT NULL and CHECK constraints
    for (const col of tbl.columns) {
      yield;
      let val = candidate.data[col.name] ?? null;
      if (replaceNotNull && col.notNull && val === null && col.defaultExpr) {
        val = applyColumnAffinity(yield* this.evalScalarSql(col.defaultExpr, {}, []), col.type, tbl.strict);
        candidate.data[col.name] = val;
      }
      if (col.notNull && val === null) {
        if (col.primaryKey && col.type.toUpperCase() === "INTEGER" && !tbl.withoutRowId) {
          candidate.data[col.name] = candidate.rowid;
        } else {
          throw new SqliteConstraintError(`NOT NULL constraint failed: ${tbl.name}.${col.name}`);
        }
      }
      if (col.checkExpr && val !== null) {
        const ok = yield* this.evalExprSteps(parseExprSql(col.checkExpr), candidate.data, []);
        if (ok !== null && !isTruthy(ok)) {
          throw new SqliteConstraintError(`CHECK constraint failed: ${col.checkExpr}`);
        }
      }
    }

    if (replaceNotNull) yield* this.validateStrictTypes(tbl, candidate.data);

    // Check PRIMARY KEY and UNIQUE constraints against existing rows
    const keySets: string[][] = [];
    if (tbl.primaryKeyCols.length > 0) {
      keySets.push(tbl.primaryKeyCols);
    }
    for (const u of tbl.uniqueColSets) {
      yield;
      keySets.push(u);
    }
    const resolvedKeySets: { cKey: string; collate: string; expr: ExprNode | null; indexName?: string | undefined }[][] = yield* stepMap(keySets, function* (kSet) { yield;
      return kSet.map((colName) => {
        const realCol = tbl.columns.find((c) => {
          return c.name.toLowerCase() === colName.toLowerCase();
        });
        return { cKey: realCol ? realCol.name : colName, collate: realCol?.collate ?? "BINARY", expr: null };
      });
    }, this);

    // Table constraints and indexes have independent lifetimes and collations.
    for (const index of this.indexes.values()) {
      yield;
      if (index.unique && index.tableName.toLowerCase() === tbl.name.toLowerCase() && !!index.temporary === !!tbl.temporary) {
        const indexName = index.terms.some(term => term.column === null) ? index.name : undefined;
        resolvedKeySets.push(index.terms.map(term => ({ cKey: term.column ?? "", collate: term.collation,
          expr: term.column === null ? term.expr : null, indexName })));
      }
    }
    if (resolvedKeySets.length === 0 && candidate.rowid >= tbl.nextRowId) {
      return null;
    }
    const canUseFastIndex =
      excludeRowid === undefined &&
      tbl.rows.length > 32 &&
      resolvedKeySets.every((ks) => ks.every((k) => k.collate === "BINARY" && k.expr === null));
    if (canUseFastIndex) {
      type FastIndex = {
        len: number;
        lastRow: TableRow | undefined;
        byRowid: Map<number | bigint, TableRow>;
        byKeySets: Map<string, TableRow>[];
      };
      const encodeKey = (row: TableRow, ks: { cKey: string }[]): string | null => {
        if (ks.length === 1) {
          const v = row.data[ks[0]!.cKey] ?? null;
          if (v === null) return null;
          return `${typeof v}:${String(v)}`;
        }
        const parts: string[] = [];
        for (const { cKey } of ks) {
          const v = row.data[cKey] ?? null;
          if (v === null) return null;
          parts.push(`${typeof v}:${String(v)}`);
        }
        return parts.join("\x1f");
      };
      const indexRow = (idx: FastIndex, row: TableRow) => {
        idx.byRowid.set(row.rowid, row);
        for (let i = 0; i < resolvedKeySets.length; i += 1) {
          const k = encodeKey(row, resolvedKeySets[i]!);
          if (k !== null) {
            idx.byKeySets[i]!.set(k, row);
          }
        }
      };
      let fastIdx = (tbl as unknown as { __fastConflictIndex?: FastIndex }).__fastConflictIndex;
      if (
        !fastIdx ||
        fastIdx.byKeySets.length !== resolvedKeySets.length ||
        (fastIdx.len !== tbl.rows.length &&
          !(fastIdx.len + 1 === tbl.rows.length && fastIdx.lastRow === tbl.rows[tbl.rows.length - 2]))
      ) {
        fastIdx = {
          len: tbl.rows.length,
          lastRow: tbl.rows[tbl.rows.length - 1],
          byRowid: new Map(),
          byKeySets: resolvedKeySets.map(() => new Map())
        };
        for (const r of tbl.rows) {
          indexRow(fastIdx, r);
        }
        (tbl as unknown as { __fastConflictIndex?: FastIndex }).__fastConflictIndex = fastIdx;
      } else if (fastIdx.len + 1 === tbl.rows.length) {
        const added = tbl.rows[tbl.rows.length - 1]!;
        indexRow(fastIdx, added);
        fastIdx.len = tbl.rows.length;
        fastIdx.lastRow = added;
      }
      const byId = fastIdx.byRowid.get(candidate.rowid);
      if (byId) return { row: byId, columns: [tbl.columns.find(col => col.primaryKey && col.type.toUpperCase() === "INTEGER")?.name ?? "rowid"] };
      for (let i = 0; i < resolvedKeySets.length; i += 1) {
        const k = encodeKey(candidate, resolvedKeySets[i]!);
        if (k !== null) {
          const hit = fastIdx.byKeySets[i]!.get(k);
          if (hit) return { row: hit, columns: resolvedKeySets[i]!.map(key => key.cKey) };
        }
      }
      return null;
    }

    for (const existing of tbl.rows) {
      yield;
      if (excludeRowid !== undefined && existing.rowid === excludeRowid) {
        continue;
      }
      if (existing.rowid === candidate.rowid) {
        return { row: existing, columns: [tbl.columns.find(col => col.primaryKey && col.type.toUpperCase() === "INTEGER")?.name ?? "rowid"] };
      }
      for (const kSet of resolvedKeySets) {
        yield;
        let allEqual = true;
        for (const { cKey, collate, expr } of kSet) {
          yield;
          const v1 = expr ? yield* this.evalExprSteps(expr, this.tableBindings(tbl, candidate), []) : candidate.data[cKey] ?? null;
          const v2 = expr ? yield* this.evalExprSteps(expr, this.tableBindings(tbl, existing), []) : existing.data[cKey] ?? null;
          if (v1 === null || v2 === null || !sqlEquals(v1, v2, collate)) {
            allEqual = false;
            break;
          }
        }
        if (allEqual) {
          return { row: existing, columns: kSet.map(key => key.cKey), indexName: kSet[0]?.indexName };
        }
      }
    }
    return null;
  }

  private allocateRowid(tbl: TableDef): number | bigint {
    const next = tbl.columns.some(col => col.autoIncrement) ? maxInteger(tbl.nextRowId, nextInteger(tbl.maxAutoInc)) : tbl.nextRowId;
    if (next <= INT64_MAX) return next;
    if (tbl.columns.some(col => col.autoIncrement)) throw new Error("database or disk is full");
    // SQLite chooses a positive unused random rowid after reaching INT64_MAX.
    for (let attempts = 0; attempts < 100; attempts++) {
      const rowid = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER) + 1;
      if (!tbl.rows.some(row => row.rowid === rowid)) return rowid;
    }
    throw new Error("database or disk is full");
  }

  private synchronizeRowid(tbl: TableDef, candidate: TableRow, assigned: string[]): void {
    if (tbl.withoutRowId) return;
    const primary = tbl.columns.find(col => col.primaryKey && col.type.toUpperCase() === "INTEGER" && tbl.primaryKeyCols.length === 1);
    for (const name of assigned) {
      const column = tbl.columns.find(col => col.name.toLowerCase() === name.toLowerCase());
      if (column ? column !== primary : !["rowid", "_rowid_", "oid"].includes(name.toLowerCase())) continue;
      const key = column?.name ?? name;
      const value = candidate.data[key];
      if (value !== null && value !== undefined) {
        const integer = tbl.rtree ? integerPrefix(value) : 0n;
        const numeric = tbl.rtree ? compactInteger(integer < INT64_MIN ? INT64_MIN : integer > INT64_MAX ? INT64_MAX : integer) : applyColumnAffinity(value, "INTEGER", false);
        const number = numeric instanceof Number ? numeric.valueOf() : numeric;
        if (typeof number !== "bigint" && (typeof number !== "number" || !Number.isInteger(number) || number <= Number(INT64_MIN))) throw new Error("datatype mismatch");
        const exact = BigInt(number);
        if (exact < INT64_MIN || exact > INT64_MAX) throw new Error("datatype mismatch");
        candidate.rowid = compactInteger(exact);
      }
      if (!column) delete candidate.data[key];
    }
    if (primary) candidate.data[primary.name] = candidate.rowid;
  }

  private *viewWriteTarget(view: ViewDef, event: TriggerDef["event"]): SqlSteps<TableDef> {
    if (![...this.triggers.values()].some(trigger =>
      trigger.tableName.toLowerCase() === view.name.toLowerCase() &&
      !!trigger.tableTemporary === !!view.temporary &&
      trigger.timing === "INSTEAD OF" && trigger.event === event
    )) throw new Error(`cannot modify ${view.name} because it is a view`);

    // Snapshot the projection before any trigger changes its backing tables.
    const name = `"${view.name.replaceAll('"', '""')}"`;
    const result = (yield* this.executeStatementSteps(
      `SELECT * FROM ${view.temporary ? "temp" : "main"}.${name}${event === "INSERT" ? " LIMIT 0" : ""}`,
      [], new Map()
    ))!;
    return {
      name: view.name, temporary: !!view.temporary, sql: view.sql,
      columns: result.columns.map(name => ({
        name, type: "", notNull: false, primaryKey: false, autoIncrement: false, unique: false
      })),
      rows: yield* stepMap(result.rows, function* (values, index) {
        yield;
        return {rowid: index + 1, data: Object.fromEntries(result.columns.map((name, i) => [name, values[i] ?? null]))};
      }, this),
      nextRowId: 1, maxAutoInc: 0, withoutRowId: true, strict: false,
      primaryKeyCols: [], uniqueColSets: []
    };
  }

  private *executeInsert(
    _sql: string,
    tokens: Token[],
    positionalParams: SqlValue[],
    cteScope: CteScope
  ): SqlSteps<QueryResultSet | null> {
    let idx = 0;
    let conflictAction: "ABORT" | "REPLACE" | "IGNORE" = "ABORT";
    if (tokens[idx]?.value.toUpperCase() === "REPLACE") {
      conflictAction = "REPLACE";
      idx += 1;
    } else {
      idx += 1; // INSERT
      if (tokens[idx]?.value.toUpperCase() === "OR") {
        const mode = (tokens[idx + 1]?.value ?? "").toUpperCase();
        if (mode === "REPLACE") {
          conflictAction = "REPLACE";
        } else if (mode === "IGNORE") {
          conflictAction = "IGNORE";
        }
        idx += 2;
      }
    }
    if (tokens[idx]?.value.toUpperCase() === "INTO") {
      idx += 1;
    }
    const schema = tokens[idx + 1]?.value === "." ? tokens[idx]!.value : undefined;
    if (schema !== undefined) idx += 2;
    const tableName = tokens[idx]?.value ?? "";
    idx += 1;

    let tbl = this.findTable(tableName, schema);
    const view = this.findView(tableName, schema);
    const isView = view && (view.temporary || !tbl?.temporary);
    if (isView) tbl = yield* this.viewWriteTarget(view, "INSERT");
    if (!tbl) {
      throw new Error(`no such table: ${schema ? schema + "." : ""}${tableName}`);
    }

    let alias: string | undefined;
    if (tokens[idx]?.value.toUpperCase() === "AS") {
      alias = tokens[idx + 1]?.value;
      if (!alias) throw new Error("near AS: syntax error");
      idx += 2;
    }

    const explicitColumns = tokens[idx]?.value === "(";
    let targetCols = tbl.columns.filter(c => !c.generatedExpr).map((c) => {
      return c.name;
    });
    if (explicitColumns) {
      targetCols = [];
      idx += 1;
      while (idx < tokens.length && tokens[idx]?.value !== ")") {
        yield;
        if (tokens[idx]!.value !== ",") {
          const cName = tokens[idx]!.value;
          const colMatch = tbl.columns.find((c) => {
            return c.name.toLowerCase() === cName.toLowerCase();
          });
          targetCols.push(colMatch ? colMatch.name : cName);
        }
        idx += 1;
      }
      idx += 1;
    }

    // Check RETURNING and ON CONFLICT clauses at tail
    let returningIdx = -1;
    let onConflictIdx = -1;
    let pDepth = 0;
    for (let i = idx; i < tokens.length; i += 1) {
      yield;
      if (tokens[i]!.value === "(") {
        pDepth += 1;
      } else if (tokens[i]!.value === ")") {
        pDepth -= 1;
      } else if (pDepth === 0) {
        const u = tokens[i]!.value.toUpperCase();
        if (u === "ON" && tokens[i + 1]?.value.toUpperCase() === "CONFLICT") {
          onConflictIdx = i;
        } else if (u === "RETURNING") {
          returningIdx = i;
        }
      }
    }

    const endValuesIdx =
      onConflictIdx !== -1 ? onConflictIdx : returningIdx !== -1 ? returningIdx : tokens.length;
    const valueRows: SqlValue[][] = [];
    let valueCount = 0;

    if (
      tokens[idx]?.value.toUpperCase() === "DEFAULT" &&
      tokens[idx + 1]?.value.toUpperCase() === "VALUES"
    ) {
      valueRows.push([]);
      targetCols = [];
    } else if (tokens[idx]?.value.toUpperCase() === "VALUES") {
      idx += 1;
      while (idx < endValuesIdx) {
        yield;
        if (tokens[idx]?.value === "(") {
          idx += 1;
          const rowToks: Token[][] = [];
          let cur: Token[] = [];
          let d = 1;
          while (idx < endValuesIdx && d > 0) {
            yield;
            const t = tokens[idx++]!;
            if (t.value === "(") {
              d += 1;
              cur.push(t);
            } else if (t.value === ")") {
              d -= 1;
              if (d === 0) {
                rowToks.push(cur);
                break;
              }
              cur.push(t);
            } else if (t.value === "," && d === 1) {
              rowToks.push(cur);
              cur = [];
            } else {
              cur.push(t);
            }
          }
          if (valueRows.length > 0 && rowToks.length !== valueCount) {
            throw new Error("in prepare, all VALUES must have the same number of terms");
          }
          valueCount = rowToks.length;
          const evaledRow = yield* stepMap(rowToks, function* (rt) {
            return yield* this.evalExprSteps(
              new ExprParser(rt).parseExpression(),
              {},
              positionalParams
            );
          }, this);
          valueRows.push(evaledRow);
        } else {
          idx += 1;
        }
      }
    } else {
      // INSERT INTO ... SELECT ...
      const selectRes = yield* this.executeSelectCompound(
        tokens.slice(idx, endValuesIdx),
        positionalParams,
        cteScope
      );
      valueCount = selectRes.columns.length;
      for (const r of selectRes.rows) {
        yield;
        valueRows.push(r);
      }
    }

    if (valueCount !== targetCols.length) {
      throw new Error(explicitColumns
        ? `in prepare, ${valueCount} values for ${targetCols.length} columns`
        : `in prepare, table ${tableName} has ${targetCols.length} columns but ${valueCount} values were supplied`);
    }

    // Parse ON CONFLICT clause if present
    let upsertDoNothing = false;
    let upsertSetPairs: { col: string; expr: ExprNode }[] = [];
    let upsertWhere: ExprNode | undefined;
    if (onConflictIdx !== -1) {
      let uIdx = onConflictIdx + 2;
      if (tokens[uIdx]?.value === "(") {
        while (uIdx < tokens.length && tokens[uIdx]?.value !== ")") {
          yield;
          uIdx += 1;
        }
        uIdx += 1;
      }
      if (tokens[uIdx]?.value.toUpperCase() === "WHERE") {
        while (uIdx < tokens.length && tokens[uIdx]?.value.toUpperCase() !== "DO") {
          yield;
          uIdx += 1;
        }
      }
      if (tokens[uIdx]?.value.toUpperCase() === "DO") {
        uIdx += 1;
        if (tokens[uIdx]?.value.toUpperCase() === "NOTHING") {
          upsertDoNothing = true;
        } else if (tokens[uIdx]?.value.toUpperCase() === "UPDATE") {
          uIdx += 2; // UPDATE SET
          const endUpsert = returningIdx !== -1 ? returningIdx : tokens.length;
          const parsedSet = this.parseSetAssignments(tokens.slice(uIdx, endUpsert));
          upsertSetPairs = parsedSet.assignments;
          upsertWhere = parsedSet.whereExpr;
        }
      }
    }

    const targetBindings = this.tableBindings(tbl, undefined, alias);
    const upsertBindings = { ...targetBindings };
    for (const column of tbl.columns) {
      yield;
      upsertBindings[`excluded.${column.name}`] = null;
    }
    for (const assignment of upsertSetPairs) {
      yield;
      yield* this.validateColumns(
        { kind: "column", name: assignment.col },
        targetBindings,
        positionalParams,
        cteScope
      );
      yield* this.validateColumns(assignment.expr, upsertBindings, positionalParams, cteScope);
    }
    yield* this.validateColumns(upsertWhere, upsertBindings, positionalParams, cteScope);

    let insertedCount = 0;
    const returningTokens = returningIdx === -1 ? null : tokens.slice(returningIdx + 1);
    const returned = returningTokens ? yield* this.evaluateReturning(tbl, [], returningTokens, positionalParams, cteScope) : null;
    const progress = this.statementChanges!;
    progress.started = true;

    for (const vRow of valueRows) {
      yield;
      const data: Record<string, SqlValue> = {};
      this.rowTables.set(data, tbl);
      for (const col of tbl.columns) {
        yield;
        if (col.defaultExpr !== undefined) {
          data[col.name] = yield* this.evalScalarSql(col.defaultExpr, {}, positionalParams);
        } else {
          data[col.name] = null;
        }
      }

      for (let c = 0; c < targetCols.length; c += 1) {
        yield;
        data[targetCols[c]!] = vRow[c] ?? null;
      }

      for (const col of tbl.columns) {
        yield;
        if (!tbl.rtree) data[col.name] = applyColumnAffinity(data[col.name] ?? null, col.type, tbl.strict);
      }

      if (isView) {
        if (yield* this.fireTriggers(tbl, "INSTEAD OF", "INSERT", undefined, data)) {
          if (returningTokens) returned!.rows.push(...(yield* this.evaluateReturning(tbl, [{rowid: -1, data}], returningTokens, positionalParams, cteScope)).rows);
        }
        continue;
      }

      // Determine rowid
      let rowid = tbl.nextRowId;
      for (const col of tbl.columns) {
        yield;
        if (col.autoIncrement) {
          rowid = maxInteger(rowid, nextInteger(tbl.maxAutoInc));
        }
        if (
          col.primaryKey &&
          col.type.toUpperCase() === "INTEGER" &&
          !tbl.withoutRowId &&
          tbl.primaryKeyCols.length === 1
        ) {
          const explicit = data[col.name];
          if (typeof explicit === "bigint" || typeof explicit === "number" && Number.isInteger(explicit)) {
            rowid = explicit;
          }
        }
      }

      const candidate: TableRow = { rowid, data };
      this.synchronizeRowid(tbl, candidate, targetCols);
      rowid = candidate.rowid;
      if (rowid > INT64_MAX) {
        rowid = this.allocateRowid(tbl);
        candidate.rowid = rowid;
        const primary = tbl.columns.find(col => col.primaryKey && col.type.toUpperCase() === "INTEGER" && tbl.primaryKeyCols.length === 1);
        if (primary) candidate.data[primary.name] = rowid;
      }
      for (const col of tbl.columns) {
        yield;
        if (col.generatedExpr) {
          data[col.name] = applyColumnAffinity(
            yield* this.evalScalarSql(col.generatedExpr, data, positionalParams),
            col.type,
            tbl.strict
          );
        }
      }

      yield* this.validateStrictTypes(tbl, data);
      if (!(yield* this.fireTriggers(tbl, "BEFORE", "INSERT", undefined, candidate.data))) {
        continue;
      }

      const conflict = yield* this.checkConstraintsAndConflicts(tbl, candidate);
      if (conflict) {
        const conflictRow = conflict.row;
        if (upsertDoNothing || conflictAction === "IGNORE") {
          continue;
        }
        if (upsertSetPairs.length > 0) {
          const ctx = this.tableBindings(tbl, conflictRow, alias);
          for (const [k, v] of Object.entries(conflictRow.data)) {
            yield;
            ctx[`${tbl.name}.${k}`] = v;
          }
          for (const [k, v] of Object.entries(candidate.data)) {
            yield;
            ctx[`excluded.${k}`] = v;
            ctx[`EXCLUDED.${k}`] = v;
          }
          if (upsertWhere) {
            const cond = yield* this.evalExprSteps(upsertWhere, ctx, positionalParams);
            if (!isTruthy(cond)) {
              continue;
            }
          }
          const oldData = { ...conflictRow.data };
          const newData = { ...conflictRow.data };
          for (const assign of upsertSetPairs) {
            yield;
            const realCol = tbl.columns.find((c) => {
              return c.name.toLowerCase() === assign.col.toLowerCase();
            });
            const colKey = realCol ? realCol.name : assign.col;
            newData[colKey] = applyColumnAffinity(
              yield* this.evalExprSteps(assign.expr, ctx, positionalParams),
              tbl.rtree ? "" : realCol?.type ?? "",
              tbl.strict
            );
          }
          yield* this.validateStrictTypes(tbl, newData);
          if (!(yield* this.fireTriggers(tbl, "BEFORE", "UPDATE", oldData, newData))) {
            continue;
          }
          conflictRow.data = newData;
          insertedCount += 1;
          progress.count = insertedCount;
          yield* this.applyForeignKeyActions(tbl, oldData, newData);
          if (returningTokens) returned!.rows.push(...(yield* this.evaluateReturning(tbl, [conflictRow], returningTokens, positionalParams, cteScope)).rows);
          yield* this.fireTriggers(tbl, "AFTER", "UPDATE", oldData, newData);
          continue;
        }
        if (conflictAction === "REPLACE") {
          const idxToRemove = tbl.rows.indexOf(conflictRow);
          if (idxToRemove !== -1) {
            tbl.rows.splice(idxToRemove, 1);
            yield* this.applyForeignKeyActions(tbl, conflictRow.data);
          }
        } else {
          throw new SqliteConstraintError(`UNIQUE constraint failed: ${conflict.indexName ? `index '${conflict.indexName}'` : conflict.columns.map(column => `${tbl.name}.${column}`).join(", ")}`);
        }
      }

      if (tbl.rtree) this.checkRowCount(tbl.rows.length + 1);
      tbl.rows.push(candidate);
      if (tbl.rows.length === 1 || rowid >= tbl.nextRowId) {
        tbl.nextRowId = nextInteger(rowid);
      }
      if (rowid > tbl.maxAutoInc) {
        tbl.maxAutoInc = rowid;
      }
      if (!tbl.withoutRowId) this.lastInsertRowid = rowid;
      insertedCount += 1;
      progress.count = insertedCount;
      if (returningTokens) returned!.rows.push(...(yield* this.evaluateReturning(tbl, [candidate], returningTokens, positionalParams, cteScope)).rows);
      yield* this.fireTriggers(tbl, "AFTER", "INSERT", undefined, candidate.data);
    }

    this.lastChanges = insertedCount;
    this.totalChanges += insertedCount;
    progress.published = true;

    return returned;
  }

  private parseSetAssignments(tokens: Token[]): {
    assignments: { col: string; expr: ExprNode }[];
    whereExpr?: ExprNode | undefined;
  } {
    const assignments: { col: string; expr: ExprNode }[] = [];
    let i = 0;
    let whereExpr: ExprNode | undefined;

    while (i < tokens.length) {
      if (tokens[i]!.value.toUpperCase() === "WHERE" || isFromClause(tokens, i)) {
        if (tokens[i]!.value.toUpperCase() === "WHERE") {
          whereExpr = new ExprParser(tokens.slice(i + 1)).parseExpression();
        }
        break;
      }
      if (tokens[i]!.value === "(") {
        // Multi-column assignment (c1, c2) = (e1, e2)
        const cols: string[] = [];
        i += 1;
        while (i < tokens.length && tokens[i]!.value !== ")") {
          if (tokens[i]!.value !== ",") {
            cols.push(tokens[i]!.value);
          }
          i += 1;
        }
        i += 2; // ) =
        if (tokens[i]?.value === "(") {
          i += 1;
          const exprs: ExprNode[] = [];
          let d = 1;
          let cur: Token[] = [];
          while (i < tokens.length && d > 0) {
            const t = tokens[i++]!;
            if (t.value === "(") {
              d += 1;
              cur.push(t);
            } else if (t.value === ")") {
              d -= 1;
              if (d === 0) {
                exprs.push(new ExprParser(cur).parseExpression());
                break;
              }
              cur.push(t);
            } else if (t.value === "," && d === 1) {
              exprs.push(new ExprParser(cur).parseExpression());
              cur = [];
            } else {
              cur.push(t);
            }
          }
          cols.forEach((c, idx) => {
            assignments.push({ col: c, expr: exprs[idx] ?? { kind: "literal", value: null } });
          });
        }
        if (tokens[i]?.value === ",") {
          i += 1;
        }
        continue;
      }

      const col = tokens[i]!.value;
      i += 2; // col =
      const exprToks: Token[] = [];
      let d = 0;
      while (i < tokens.length) {
        const t = tokens[i]!;
        if (t.value === "(") {
          d += 1;
        } else if (t.value === ")") {
          d -= 1;
        } else if (d === 0 && (t.value === "," || t.value.toUpperCase() === "WHERE" || isFromClause(tokens, i))) {
          break;
        }
        exprToks.push(t);
        i += 1;
      }
      assignments.push({ col, expr: new ExprParser(exprToks).parseExpression() });
      if (tokens[i]?.value === ",") {
        i += 1;
      }
    }

    return { assignments, whereExpr };
  }

  private tableBindings(tbl: TableDef, row?: TableRow, alias?: string): Record<string, SqlValue> {
    const bindings: Record<string, SqlValue> = {};
    for (const column of [...tbl.columns.map((col) => col.name), "rowid", "_rowid_", "oid"]) {
      const value = row ? (Object.hasOwn(row.data, column) ? row.data[column]! : row.rowid) : null;
      bindings[column] = value;
      bindings[`${tbl.name}.${column}`] = value;
      if (alias) bindings[`${alias}.${column}`] = value;
    }
    this.rowTables.set(bindings, tbl);
    return bindings;
  }

  private *executeUpdate(
    tokens: Token[],
    positionalParams: SqlValue[],
    _cteScope: CteScope,
    targetRows?: TableRow[]
  ): SqlSteps<QueryResultSet | null> {
    let idx = 1;
    let conflictAction = "ABORT";
    if (tokens[idx]?.value.toUpperCase() === "OR") {
      conflictAction = tokens[idx + 1]?.value.toUpperCase() ?? "ABORT";
      idx += 2;
    }
    const schema = tokens[idx + 1]?.value === "." ? tokens[idx]!.value : undefined;
    if (schema !== undefined) idx += 2;
    const tableName = tokens[idx]?.value ?? "";
    idx += 1;
    let tbl = this.findTable(tableName, schema);
    const view = this.findView(tableName, schema);
    const isView = view && (view.temporary || !tbl?.temporary);
    if (isView) tbl = yield* this.viewWriteTarget(view, "UPDATE");
    if (!tbl) {
      throw new Error(`no such table: ${schema ? schema + "." : ""}${tableName}`);
    }
    let alias: string | undefined;
    if (tokens[idx]?.value.toUpperCase() === "AS") idx += 1;
    if (tokens[idx]?.value.toUpperCase() !== "SET") alias = tokens[idx++]?.value;
    if (tokens[idx]?.value.toUpperCase() !== "SET") throw new Error("near UPDATE: syntax error");
    idx += 1;

    let returningIdx = -1;
    let pDepth = 0;
    for (let i = idx; i < tokens.length; i += 1) {
      yield;
      if (tokens[i]!.value === "(") {
        pDepth += 1;
      } else if (tokens[i]!.value === ")") {
        pDepth -= 1;
      } else if (pDepth === 0 && tokens[i]!.value.toUpperCase() === "RETURNING") {
        returningIdx = i;
        break;
      }
    }

    const sliceEnd = returningIdx !== -1 ? returningIdx : tokens.length;
    let fromIdx = -1;
    let whereIdx = sliceEnd;
    let depth = 0;
    for (let i = idx; i < sliceEnd; i += 1) {
      yield;
      const token = tokens[i]!.value.toUpperCase();
      if (token === "(") depth += 1;
      else if (token === ")") depth -= 1;
      else if (depth === 0 && isFromClause(tokens, i)) fromIdx = i;
      else if (depth === 0 && token === "WHERE") whereIdx = i;
    }
    const setTokens =
      fromIdx === -1
        ? tokens.slice(idx, sliceEnd)
        : [...tokens.slice(idx, fromIdx), ...tokens.slice(whereIdx, sliceEnd)];
    const { assignments, whereExpr } = this.parseSetAssignments(setTokens);
    const source =
      fromIdx === -1
        ? { rows: [{}], schema: [] }
        : yield* this.evaluateFromClause(
            tokens.slice(fromIdx + 1, whereIdx),
            positionalParams,
            _cteScope
          );
    const targetBindings = this.tableBindings(tbl, undefined, alias);
    const bindings = { ...targetBindings };
    for (const table of source.schema) {
      yield;
      for (const column of table.columns) {
        yield;
        bindings[column] = null;
        bindings[`${table.tableAlias}.${column}`] = null;
      }
    }
    for (const assignment of assignments) {
      yield;
      yield* this.validateColumns(
        { kind: "column", name: assignment.col },
        targetBindings,
        positionalParams,
        _cteScope
      );
      yield* this.validateColumns(assignment.expr, bindings, positionalParams, _cteScope);
    }
    yield* this.validateColumns(whereExpr, bindings, positionalParams, _cteScope);
    const returningTokens = returningIdx === -1 ? null : tokens.slice(returningIdx + 1);
    const returned = returningTokens ? yield* this.evaluateReturning(tbl, [], returningTokens, positionalParams, _cteScope) : null;
    const progress = this.statementChanges!;
    progress.started = true;

    let updated = 0;

    // Materialize matching contexts before writes, including self-joins.
    const matches = yield* stepFlatMap(targetRows ?? tbl.rows, function* (row) {
      const target = this.tableBindings(tbl, row, alias);
      for (const other of source.rows) {
        yield;
        const ctx = { ...other, ...target };
        this.rowTables.set(ctx, tbl);
        if (
          !whereExpr ||
          isTruthy(yield* this.evalExprSteps(whereExpr, ctx, positionalParams, _cteScope))
        )
          return [{ row, ctx }];
      }
      return [];
    }, this);
    const replacedRows = new Set<TableRow>();
    for (const { row, ctx } of matches) {
      yield;
      if (replacedRows.has(row)) continue;
      const oldData = { ...row.data };
      const newData = { ...row.data };
      this.rowTables.set(newData, tbl);
      for (const assign of assignments) {
        yield;
        const realCol = tbl.columns.find((c) => {
          return c.name.toLowerCase() === assign.col.toLowerCase();
        });
        const colKey = realCol ? realCol.name : assign.col;
        newData[colKey] = applyColumnAffinity(
          yield* this.evalExprSteps(assign.expr, ctx, positionalParams, _cteScope),
          tbl.rtree ? "" : realCol?.type ?? "",
          tbl.strict
        );
      }
      for (const col of tbl.columns) {
        yield;
        if (col.generatedExpr) {
          newData[col.name] = applyColumnAffinity(
            yield* this.evalScalarSql(col.generatedExpr, newData, positionalParams),
            col.type,
            tbl.strict
          );
        }
      }
      if (isView) {
        if (yield* this.fireTriggers(tbl, "INSTEAD OF", "UPDATE", oldData, newData)) {
          if (returningTokens) returned!.rows.push(...(yield* this.evaluateReturning(tbl, [{rowid: row.rowid, data: newData}], returningTokens, positionalParams, _cteScope)).rows);
        }
        continue;
      }
      yield* this.validateStrictTypes(tbl, newData);
      if (!(yield* this.fireTriggers(tbl, "BEFORE", "UPDATE", oldData, newData))) {
        continue;
      }
      const candidate: TableRow = { rowid: row.rowid, data: newData };
      this.synchronizeRowid(tbl, candidate, assignments.map(assignment => assignment.col));
      let conflict: { row: TableRow; columns: string[]; indexName?: string | undefined } | null;
      try {
        conflict = yield* this.checkConstraintsAndConflicts(tbl, candidate, row.rowid, conflictAction === "REPLACE");
      } catch (error) {
        if (conflictAction === "IGNORE" && error instanceof SqliteConstraintError) continue;
        throw error;
      }
      if (conflict && conflictAction === "IGNORE") continue;
      while (conflict) {
        if (conflictAction !== "REPLACE") throw new SqliteConstraintError(`UNIQUE constraint failed: ${conflict.indexName ? `index '${conflict.indexName}'` : conflict.columns.map(column => `${tbl.name}.${column}`).join(", ")}`);
        replacedRows.add(conflict.row);
        tbl.rows.splice(tbl.rows.indexOf(conflict.row), 1);
        yield* this.applyForeignKeyActions(tbl, conflict.row.data);
        conflict = yield* this.checkConstraintsAndConflicts(tbl, candidate, row.rowid);
      }
      row.data = newData;
      row.rowid = candidate.rowid;
      yield* this.applyForeignKeyActions(tbl, oldData, newData);
      tbl.nextRowId = tbl.rows.length ? nextInteger(tbl.rows.reduce<number | bigint>((max, row) => maxInteger(max, row.rowid), tbl.rows[0]!.rowid)) : 1;
      tbl.maxAutoInc = maxInteger(tbl.maxAutoInc, row.rowid);
      updated += 1;
      progress.count = updated;
      if (returningTokens) returned!.rows.push(...(yield* this.evaluateReturning(tbl, [row], returningTokens, positionalParams, _cteScope)).rows);
      yield* this.fireTriggers(tbl, "AFTER", "UPDATE", oldData, newData);
    }

    this.lastChanges = updated;
    this.totalChanges += updated;
    progress.published = true;

    return returned;
  }

  private *executeDelete(
    tokens: Token[],
    positionalParams: SqlValue[],
    _cteScope: CteScope,
    targetRows?: TableRow[]
  ): SqlSteps<QueryResultSet | null> {
    let idx = 1;
    if (tokens[idx]?.value.toUpperCase() === "FROM") {
      idx += 1;
    }
    const schema = tokens[idx + 1]?.value === "." ? tokens[idx]!.value : undefined;
    if (schema !== undefined) idx += 2;
    const tableName = tokens[idx]?.value ?? "";
    idx += 1;
    let tbl = this.findTable(tableName, schema);
    const view = this.findView(tableName, schema);
    const isView = view && (view.temporary || !tbl?.temporary);
    if (isView) tbl = yield* this.viewWriteTarget(view, "DELETE");
    if (!tbl) {
      throw new Error(`no such table: ${schema ? schema + "." : ""}${tableName}`);
    }

    let alias: string | undefined;
    if (tokens[idx]?.value.toUpperCase() === "AS") {
      idx += 1;
      alias = tokens[idx++]?.value;
      if (!alias) throw new Error("near AS: syntax error");
    } else if (tokens[idx] && !["WHERE", "RETURNING"].includes(tokens[idx]!.value.toUpperCase())) {
      alias = tokens[idx++]!.value;
    }
    if (tokens[idx] && !["WHERE", "RETURNING"].includes(tokens[idx]!.value.toUpperCase())) {
      throw new Error(`near ${tokens[idx]!.value}: syntax error`);
    }

    let returningIdx = -1;
    let pDepth = 0;
    for (let i = idx; i < tokens.length; i += 1) {
      yield;
      if (tokens[i]!.value === "(") {
        pDepth += 1;
      } else if (tokens[i]!.value === ")") {
        pDepth -= 1;
      } else if (pDepth === 0 && tokens[i]!.value.toUpperCase() === "RETURNING") {
        returningIdx = i;
        break;
      }
    }

    const sliceEnd = returningIdx !== -1 ? returningIdx : tokens.length;
    let whereExpr: ExprNode | undefined;
    if (idx < sliceEnd && tokens[idx]?.value.toUpperCase() === "WHERE") {
      whereExpr = new ExprParser(tokens.slice(idx + 1, sliceEnd)).parseExpression();
    }

    yield* this.validateColumns(
      whereExpr,
      this.tableBindings(tbl, undefined, alias),
      positionalParams,
      _cteScope
    );
    const returningTokens = returningIdx === -1 ? null : tokens.slice(returningIdx + 1);
    const returned = returningTokens ? yield* this.evaluateReturning(tbl, [], returningTokens, positionalParams, _cteScope) : null;
    const progress = this.statementChanges!;
    progress.started = true;
    let deleted = 0;

    for (const row of [...(targetRows ?? tbl.rows)]) {
      yield;
      if (!tbl.rows.includes(row)) continue;
      const ctx = this.tableBindings(tbl, row, alias);
      if (whereExpr) {
        const cond = yield* this.evalExprSteps(whereExpr, ctx, positionalParams, _cteScope);
        if (!isTruthy(cond)) {
          continue;
        }
      }
      if (isView) {
        if (yield* this.fireTriggers(tbl, "INSTEAD OF", "DELETE", row.data, undefined)) {
          if (returningTokens) returned!.rows.push(...(yield* this.evaluateReturning(tbl, [row], returningTokens, positionalParams, _cteScope)).rows);
        }
        continue;
      }
      if (!(yield* this.fireTriggers(tbl, "BEFORE", "DELETE", row.data, undefined))) {
        continue;
      }
      const rowIndex = tbl.rows.indexOf(row);
      if (rowIndex === -1) continue;
      tbl.rows.splice(rowIndex, 1);
      if (nextInteger(row.rowid) === tbl.nextRowId) tbl.nextRowId = tbl.rows.length ? nextInteger(tbl.rows.reduce<number | bigint>((max, row) => maxInteger(max, row.rowid), tbl.rows[0]!.rowid)) : 1;
      deleted += 1;
      progress.count = deleted;
      yield* this.applyForeignKeyActions(tbl, row.data);
      if (returningTokens) returned!.rows.push(...(yield* this.evaluateReturning(tbl, [row], returningTokens, positionalParams, _cteScope)).rows);
      yield* this.fireTriggers(tbl, "AFTER", "DELETE", row.data, undefined);
    }

    this.lastChanges = deleted;
    this.totalChanges += this.lastChanges;
    progress.published = true;

    return returned;
  }

  private *evaluateReturning(
    tbl: TableDef,
    rows: TableRow[],
    returningTokens: Token[],
    positionalParams: SqlValue[],
    cteScope: CteScope = new Map()
  ): SqlSteps<QueryResultSet> {
    const items = this.splitTopLevelComma(returningTokens);
    const outCols: string[] = [];
    const exprs: ExprNode[] = [];
    for (const itemToks of items) {
      yield;
      if (itemToks.length === 1 && itemToks[0]!.value === "*") {
        for (const c of tbl.columns) {
          yield;
          outCols.push(c.name);
          exprs.push({ kind: "column", name: c.name });
        }
      } else {
        const { expr, alias } = this.parseSelectTarget(itemToks);
        outCols.push(alias);
        exprs.push(expr);
      }
    }
    const bindings = this.tableBindings(tbl);
    for (const expr of exprs) {
      yield;
      yield* this.validateColumns(expr, bindings, positionalParams, cteScope);
    }
    const outRows: SqlValue[][] = yield* stepMap(rows, function* (r) {
      const ctx = this.tableBindings(tbl, r);
      return yield* stepMap(exprs, function* (e) {
        return yield* this.evalExprSteps(e, ctx, positionalParams, cteScope);
      }, this);
    }, this);
    return { columns: outCols, rows: outRows };
  }

  private *executeWith(
    tokens: Token[],
    positionalParams: SqlValue[],
    outerCtes: CteScope
  ): SqlSteps<QueryResultSet | null> {
    const cteMap = new Map(outerCtes);
    const localNames = new Set<string>();
    const definitionRows = this.outerRows.slice();
    let outerDemand: { name: string; rows: number } | undefined;
    let idx = 1;
    if (tokens[idx]?.type === "word" && tokens[idx]?.value.toUpperCase() === "RECURSIVE") {
      idx += 1;
    }

    while (idx < tokens.length) {
      yield;
      const cteName = tokens[idx]!.value;
      if (localNames.has(cteName.toLowerCase())) {
        throw new Error(`in prepare, duplicate WITH table name: ${cteName}`);
      }
      localNames.add(cteName.toLowerCase());
      idx += 1;
      let explicitCols: string[] | undefined;
      if (tokens[idx]?.value === "(") {
        explicitCols = [];
        idx += 1;
        while (idx < tokens.length && tokens[idx]?.value !== ")") {
          yield;
          if (tokens[idx]!.value !== ",") {
            explicitCols.push(tokens[idx]!.value);
          }
          idx += 1;
        }
        idx += 1;
      }
      if (tokens[idx]?.value.toUpperCase() !== "AS") {
        throw new Error(tokens[idx] ? `near "${tokens[idx]!.raw}": syntax error` : "incomplete input");
      }
      idx += 1;
      const materialized = tokens[idx]?.value.toUpperCase() === "MATERIALIZED";
      if (
        tokens[idx]?.value.toUpperCase() === "NOT" &&
        tokens[idx + 1]?.value.toUpperCase() === "MATERIALIZED"
      ) {
        idx += 2;
      } else if (tokens[idx]?.value.toUpperCase() === "MATERIALIZED") {
        idx += 1;
      }

      if (tokens[idx]?.value !== "(") {
        throw new Error(tokens[idx] ? `near "${tokens[idx]!.raw}": syntax error` : "incomplete input");
      }
      idx += 1;
      let depth = 1;
      const bodyTokens: Token[] = [];
      while (idx < tokens.length && depth > 0) {
        yield;
        const t = tokens[idx++]!;
        if (t.value === "(") {
          depth += 1;
        } else if (t.value === ")") {
          depth -= 1;
          if (depth === 0) {
            break;
          }
        }
        bodyTokens.push(t);
      }

      if (depth !== 0) throw new Error("incomplete input");
      if (bodyTokens.length === 0) throw new Error('near ")": syntax error');

      let result: QueryResultSet | undefined;
      let evaluating = false;
      cteMap.set(cteName.toLowerCase(), function* (this: SqliteDatabase) {
        if (result) return result;
        if (evaluating) throw new Error(`circular reference: ${cteName}`);
        evaluating = true;
        const callerRows = this.outerRows;
        this.outerRows = definitionRows.slice();
        try {
          if (this.tableReferenceDepths(bodyTokens, cteName).length > 0) {
            result = yield* this.evalRecursiveCte(
              cteName, explicitCols, bodyTokens, positionalParams, cteMap,
              !materialized && outerDemand?.name === cteName.toLowerCase() ? outerDemand.rows : Infinity
            );
          } else {
            const res = yield* this.executeSelectCompound(bodyTokens, positionalParams, cteMap);
            const columns = explicitCols && explicitCols.length > 0 ? explicitCols : res.columns;
            if (columns.length !== res.columns.length) {
              throw new Error(`in prepare, table ${cteName} has ${res.columns.length} values for ${columns.length} columns`);
            }
            res.columns = columns;
            result = res;
          }
          return result;
        } finally {
          if (this.preparing) result = undefined;
          this.outerRows = callerRows;
          evaluating = false;
        }
      }.bind(this));

      if (tokens[idx]?.value === ",") {
        idx += 1;
      } else {
        break;
      }
    }

    const mainTokens = tokens.slice(idx);
    if (mainTokens.length === 0) throw new Error("incomplete input");
    // Only a single direct consumer may bound the cached CTE result.
    if (localNames.size === 1) {
      outerDemand = yield* this.recursiveOuterDemand(mainTokens, positionalParams);
    }
    const mainSql = reconstructTokensSql(mainTokens);
    return yield* this.executeStatementSteps(mainSql, positionalParams, cteMap, mainTokens);
  }

  private *recursiveOuterDemand(
    tokens: Token[], positionalParams: SqlValue[]
  ): SqlSteps<{ name: string; rows: number } | undefined> {
    if (tokens[0]?.value.toUpperCase() !== "SELECT") return;
    if (tokens[1]?.value.toUpperCase() === "DISTINCT") return;
    let depth = 0;
    let from = -1;
    let limit = -1;
    for (let i = 1; i < tokens.length; i += 1) {
      yield;
      const token = tokens[i]!;
      if (token.value === "(") depth += 1;
      else if (token.value === ")") depth -= 1;
      else if (depth === 0 && token.type === "word") {
        const keyword = token.value.toUpperCase();
        if (keyword === "FROM") from = i;
        else if (keyword === "LIMIT") limit = i;
        else if (["WHERE", "GROUP", "HAVING", "WINDOW", "ORDER", "UNION", "INTERSECT", "EXCEPT"].includes(keyword)) return;
      }
    }
    if (from < 0 || limit < from) return;
    const source = tokens.slice(from + 1, limit);
    if (!(source.length === 1 ||
      (source.length === 2 && ["word", "ident"].includes(source[1]!.type)) ||
      (source.length === 3 && source[1]?.value.toUpperCase() === "AS" && ["word", "ident"].includes(source[2]!.type)))) return;
    if (!source[0] || !["word", "ident"].includes(source[0].type)) return;
    const start = tokens[1]?.value.toUpperCase() === "ALL" ? 2 : 1;
    for (const item of this.splitTopLevelComma(tokens.slice(start, from))) {
      if (item.length === 1 && item[0]?.value === "*" ||
          item.length === 3 && item[1]?.value === "." && item[2]?.value === "*") continue;
      const expressions = [this.parseSelectTarget(item).expr];
      while (expressions.length > 0) {
        yield;
        const expr = expressions.pop()!;
        if (isAggregateFunction(expr) || expr.kind === "subquery" || expr.kind === "in_subquery" ||
            (expr.kind === "func" && expr.over)) return;
        expressions.push(...expressionChildren(expr));
      }
    }
    const tail = tokens.slice(limit + 1);
    // Do not evaluate volatile or subquery LIMIT expressions twice.
    if (tail.some(token => token.type !== "number" &&
      !["+", "-", ",", "OFFSET"].includes(token.value.toUpperCase()))) return;
    const { limitVal, offsetVal } = yield* this.evaluateLimit(tail, positionalParams);
    if (limitVal < 0) return;
    return { name: source[0]!.value.toLowerCase(), rows: limitVal === 0 ? 0 : limitVal + Math.max(0, offsetVal) };
  }

  private tableReferenceDepths(tokens: Token[], name: string): number[] {
    const depths: number[] = [];
    const lower = name.toLowerCase();
    const fromClauses = [false];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.type === "punct" && token.value === "(") {
        fromClauses.push(false);
      } else if (token.type === "punct" && token.value === ")") {
        fromClauses.pop();
      } else {
        const keyword = token.type === "word" ? token.value.toUpperCase() : "";
        const depth = fromClauses.length - 1;
        if (["WHERE", "GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT", "UNION", "EXCEPT", "INTERSECT"].includes(keyword)) {
          fromClauses[depth] = false;
        }
        if (keyword === "FROM" || keyword === "JOIN" ||
            (fromClauses[depth] && token.type === "punct" && token.value === ",")) {
          fromClauses[depth] = true;
          const source = tokens[i + 1];
          if (source && source.value.toLowerCase() === lower && tokens[i + 2]?.value !== ".") depths.push(depth);
        }
      }
    }
    return depths;
  }

  private *evalRecursiveCte(
    cteName: string,
    explicitCols: string[] | undefined,
    bodyTokens: Token[],
    positionalParams: SqlValue[],
    cteMap: CteScope,
    maxResultRows = Infinity
  ): SqlSteps<{ columns: string[]; rows: SqlValue[][] }> {
    // Split at the UNION before the first member that references this CTE.
    let d = 0;
    let unionIdx = -1;
    let unionAll = false;
    let memberStart = 0;
    for (let i = 0; i < bodyTokens.length; i += 1) {
      yield;
      const t = bodyTokens[i]!;
      if (t.value === "(") {
        d += 1;
      } else if (t.value === ")") {
        d -= 1;
      } else if (d === 0 && t.type === "word" && t.value.toUpperCase() === "UNION") {
        if (this.tableReferenceDepths(bodyTokens.slice(memberStart, i), cteName).length > 0) break;
        unionIdx = i;
        unionAll = bodyTokens[i + 1]?.type === "word" && bodyTokens[i + 1]?.value.toUpperCase() === "ALL";
        memberStart = i + (unionAll ? 2 : 1);
      }
    }

    if (unionIdx === -1) {
      const res = yield* this.executeSelectCompound(bodyTokens, positionalParams, cteMap);
      const result = { columns: explicitCols ?? res.columns, rows: res.rows };
      const metadata = this.resultMetadata.get(res);
      if (metadata) this.resultMetadata.set(result, metadata);
      return result;
    }

    const anchorTokens = bodyTokens.slice(0, unionIdx);
    const recursiveBody = bodyTokens.slice(unionIdx + (unionAll ? 2 : 1));
    let orderIdx = -1;
    let limitIdx = -1;
    d = 0;
    for (let i = 0; i < recursiveBody.length; i += 1) {
      yield;
      const token = recursiveBody[i]!;
      if (token.value === "(") d += 1;
      else if (token.value === ")") d -= 1;
      else if (d === 0 && token.type === "word") {
        if (token.value.toUpperCase() === "ORDER" && recursiveBody[i + 1]?.value.toUpperCase() === "BY") orderIdx = i;
        if (token.value.toUpperCase() === "LIMIT") limitIdx = i;
      }
    }
    const recTokens = recursiveBody.slice(0, orderIdx >= 0 ? orderIdx : limitIdx >= 0 ? limitIdx : undefined);
    const orderTokens = orderIdx >= 0
      ? [...tokenizeSql("SELECT * FROM __recursive_queue__"), ...recursiveBody.slice(orderIdx, limitIdx >= 0 ? limitIdx : undefined)]
      : undefined;
    const limitTokens = limitIdx >= 0 ? recursiveBody.slice(limitIdx + 1) : undefined;

    const anchorRes = yield* this.executeSelectCompound(anchorTokens, positionalParams, cteMap);
    const cols = explicitCols && explicitCols.length > 0 ? explicitCols : anchorRes.columns;
    if (cols.length !== anchorRes.columns.length) {
      throw new Error(`in prepare, table ${cteName} has ${anchorRes.columns.length} values for ${cols.length} columns`);
    }
    const result: QueryResultSet = { columns: cols, rows: [] };
    const metadata = this.resultMetadata.get(anchorRes);
    if (metadata) this.resultMetadata.set(result, metadata);
    const scope = new Map(cteMap);
    scope.set(cteName.toLowerCase(), result);
    const preparing = this.preparing;
    this.preparing = true;
    try {
      const recursiveRes = yield* this.executeSelectCompound(recTokens, positionalParams, scope, cteName);
      if (recursiveRes.columns.length !== anchorRes.columns.length) {
        throw new Error(`in prepare, SELECTs to the left and right of ${unionAll ? "UNION ALL" : "UNION"} do not have the same number of result columns`);
      }
      // Prepare tail expressions even when no rows will be visited.
      if (orderTokens) {
        scope.set("__recursive_queue__", result);
        yield* this.executeSingleSelect(orderTokens, positionalParams, scope);
      }
      if (limitTokens) {
        yield* this.executeSingleSelect(
          [...tokenizeSql("SELECT 1 LIMIT"), ...limitTokens],
          positionalParams, scope
        );
      }
    } finally {
      this.preparing = preparing;
    }
    if (this.preparing) return result;
    const { limitVal, offsetVal } = limitTokens
      ? yield* this.evaluateLimit(limitTokens, positionalParams)
      : { limitVal: -1, offsetVal: 0 };
    const allRows: SqlValue[][] = [];
    let queue: SqlValue[][] = [];
    const seenKeys = new Set<string>();
    let visited = 0;
    let pendingRows = anchorRes.rows;
    const stepMap = new Map(cteMap);
    const cteKey = cteName.toLowerCase();
    while (allRows.length < maxResultRows && (limitVal < 0 || allRows.length < limitVal)) {
      for (const row of pendingRows) {
        yield;
        if (!unionAll) {
          const key = serializeSqlJson(row, false);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
        }
        this.checkRowCount(visited + queue.length + 1);
        queue.push(row);
      }
      if (queue.length === 0) break;
      if (orderTokens) {
        result.rows = queue;
        stepMap.set("__recursive_queue__", result);
        queue = (yield* this.executeSingleSelect(orderTokens, positionalParams, stepMap)).rows;
      }
      const row = queue.shift()!;
      visited += 1;
      if (visited > offsetVal) allRows.push(row);
      if (allRows.length >= maxResultRows || (limitVal >= 0 && allRows.length >= limitVal)) break;
      result.rows = [row];
      stepMap.set(cteKey, result);
      pendingRows = (yield* this.executeSelectCompound(recTokens, positionalParams, stepMap)).rows;
    }

    result.rows = allRows;
    return result;
  }

  private readonly singleSelectCache = new WeakMap<
    Token[],
    {
      distinct: boolean;
      fromTokens: Token[] | undefined;
      whereExpr: ExprNode | undefined;
      groupByTokens: Token[] | undefined;
      havingTokens: Token[] | undefined;
      orderByTokens: Token[] | undefined;
      limitTokens: Token[] | undefined;
      targetItems: Token[][];
      staticTargets: { expr: ExprNode; alias: string }[] | undefined;
      windows: Map<string, WindowSpec>;
      recursiveStep?: (scope: CteScope) => SqlSteps<QueryResultSet>;
    }
  >();

  private *executeSelectCompound(
    tokens: Token[],
    positionalParams: SqlValue[],
    cteScope: CteScope,
    recursiveCte?: string
  ): SqlSteps<QueryResultSet> {
    const recursiveStep = this.singleSelectCache.get(tokens)?.recursiveStep;
    if (recursiveStep && !this.preparing) return yield* recursiveStep(cteScope);
    if (tokens[0]?.value.toUpperCase() === "WITH") {
      return (
        (yield* this.executeWith(tokens, positionalParams, cteScope)) ?? {
          columns: [],
          rows: []
        }
      );
    }
    // Split by top-level UNION / UNION ALL / INTERSECT / EXCEPT
    // Note: ORDER BY and LIMIT at the very end apply to the entire compound query
    const segments: {
      op: "NONE" | "UNION" | "UNION ALL" | "INTERSECT" | "EXCEPT";
      tokens: Token[];
    }[] = [];
    let d = 0;
    let start = 0;
    let pendingOp: "NONE" | "UNION" | "UNION ALL" | "INTERSECT" | "EXCEPT" = "NONE";

    for (let i = 0; i < tokens.length; i += 1) {
      yield;
      const t = tokens[i]!;
      if (t.value === "(") {
        d += 1;
      } else if (t.value === ")") {
        d -= 1;
      } else if (d === 0 && t.type === "word") {
        const u = t.value.toUpperCase();
        if (u === "UNION" || u === "INTERSECT" || u === "EXCEPT") {
          segments.push({ op: pendingOp, tokens: tokens.slice(start, i) });
          if (u === "UNION" && tokens[i + 1]?.type === "word" && tokens[i + 1]?.value.toUpperCase() === "ALL") {
            pendingOp = "UNION ALL";
            i += 1;
          } else {
            pendingOp = u as "UNION" | "INTERSECT" | "EXCEPT";
          }
          start = i + 1;
        }
      }
    }

    if (segments.length === 0) {
      return yield* this.executeSingleSelect(tokens, positionalParams, cteScope, recursiveCte);
    }

    // Check if the last segment has top-level ORDER BY / LIMIT
    const lastSegTokens = tokens.slice(start);
    let orderLimitStart = -1;
    d = 0;
    for (let i = 0; i < lastSegTokens.length; i += 1) {
      yield;
      const t = lastSegTokens[i]!;
      if (t.value === "(") {
        d += 1;
      } else if (t.value === ")") {
        d -= 1;
      } else if (d === 0 && t.type === "word") {
        const u = t.value.toUpperCase();
        if (
          (u === "ORDER" && lastSegTokens[i + 1]?.type === "word" && lastSegTokens[i + 1]?.value.toUpperCase() === "BY") ||
          u === "LIMIT"
        ) {
          orderLimitStart = i;
          break;
        }
      }
    }

    const tailClauses = orderLimitStart !== -1 ? lastSegTokens.slice(orderLimitStart) : [];
    const cleanLastTokens =
      orderLimitStart !== -1 ? lastSegTokens.slice(0, orderLimitStart) : lastSegTokens;
    segments.push({ op: pendingOp, tokens: cleanLastTokens });

    let acc: QueryResultSet = { columns: [], rows: [] };
    const collations: string[] = [];
    const results: QueryResultSet[] = [];
    for (const seg of segments) {
      const res = yield* this.executeSingleSelect(seg.tokens, positionalParams, cteScope, recursiveCte);
      if (results.length > 0 && res.columns.length !== results[0]!.columns.length) {
        throw new Error(`in prepare, SELECTs to the left and right of ${seg.op} do not have the same number of result columns`);
      }
      results.push(res);
      for (let i = 0; i < res.columns.length; i += 1) {
        yield;
        collations[i] ||= this.resultMetadata.get(res)?.columns[i]?.collate ?? "";
      }
    }
    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
      yield;
      const seg = segments[segmentIndex]!;
      const res = results[segmentIndex]!;
      if (seg.op === "NONE") {
        acc = res;
      } else if (seg.op === "UNION ALL") {
        this.checkRowCount(acc.rows.length + res.rows.length);
        acc.rows.push(...res.rows);
      } else if (seg.op === "UNION") {
        const combined = [...acc.rows, ...res.rows];
        acc.rows = yield* this.deduplicateResultRows(combined, collations);
      } else if (seg.op === "INTERSECT" || seg.op === "EXCEPT") {
        const left = yield* this.deduplicateResultRows(acc.rows, collations);
        const right = yield* this.deduplicateResultRows(res.rows, collations);
        const rows: SqlValue[][] = [];
        let rightIndex = 0;
        for (const row of left) {
          yield;
          let order = -1;
          while (rightIndex < right.length) {
            order = yield* this.compareResultRows(row, right[rightIndex]!, collations);
            if (order <= 0) break;
            rightIndex += 1;
          }
          const found = rightIndex < right.length && order === 0;
          if (found === (seg.op === "INTERSECT")) rows.push(row);
        }
        acc.rows = rows;
      }
    }

    if (tailClauses.length > 0) {
      // Apply ORDER BY / LIMIT on `acc` by wrapping in a temp CTE
      const tmpScope = new Map(cteScope);
      tmpScope.set("__compound_res__", acc);
      const wrapToks = [...tokenizeSql("SELECT * FROM __compound_res__"), ...tailClauses];
      const result = yield* this.executeSingleSelect(wrapToks, positionalParams, tmpScope);
      const metadata = this.resultMetadata.get(acc);
      if (metadata) this.resultMetadata.set(result, metadata);
      return result;
    }

    return acc;
  }

  private *compareResultRows(a: SqlValue[], b: SqlValue[], collations: string[]): SqlSteps<number> {
    for (let i = 0; i < a.length; i += 1) {
      yield;
      const order = compareSqlValues(a[i]!, b[i]!, collations[i] || "BINARY");
      if (order !== 0) return order;
    }
    return 0;
  }

  private *deduplicateResultRows(rows: SqlValue[][], collations?: string[]): SqlSteps<SqlValue[][]> {
    const out: SqlValue[][] = [];
    if (collations) {
      const compare = this.compareResultRows.bind(this);
      yield* stepSort(rows, function* (a, b) { return yield* compare(a, b, collations); }, this);
      for (const row of rows) {
        yield;
        // SQLite's UNION index replaces an equal key with the latest row.
        if (out.length > 0 && (yield* compare(out[out.length - 1]!, row, collations)) === 0) {
          out[out.length - 1] = row;
        } else {
          out.push(row);
        }
      }
      return out;
    }
    const seen = new Set<string>();
    for (const r of rows) {
      yield;
      const k = serializeSqlJson(r, false);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(r);
      }
    }
    return out;
  }

  private *executeSingleSelect(
    tokens: Token[],
    positionalParams: SqlValue[],
    cteScope: CteScope,
    recursiveCte?: string
  ): SqlSteps<QueryResultSet> {
    if (recursiveCte) {
      const references = this.tableReferenceDepths(tokens, recursiveCte);
      const directCount = references.filter(depth => depth === 0).length;
      if (directCount > 1) {
        throw new Error(`multiple references to recursive table: ${recursiveCte}`);
      }
      if (references.length > directCount) {
        throw new Error(directCount === 0
          ? `circular reference: ${recursiveCte}`
          : `multiple recursive references: ${recursiveCte}`);
      }
    }
    if (tokens[0]?.value.toUpperCase() === "VALUES") {
      let idx = 1;
      const rows: SqlValue[][] = [];
      let maxCols = 0;
      while (idx < tokens.length) {
        yield;
        if (tokens[idx]?.value === "(") {
          idx += 1;
          const exprs: Token[][] = [];
          let cur: Token[] = [];
          let d = 1;
          while (idx < tokens.length && d > 0) {
            yield;
            const t = tokens[idx++]!;
            if (t.value === "(") {
              d += 1;
              cur.push(t);
            } else if (t.value === ")") {
              d -= 1;
              if (d === 0) {
                exprs.push(cur);
                break;
              }
              cur.push(t);
            } else if (t.value === "," && d === 1) {
              exprs.push(cur);
              cur = [];
            } else {
              cur.push(t);
            }
          }
          maxCols = Math.max(maxCols, exprs.length);
          if (this.preparing) continue;
          const r = yield* stepMap(exprs, function* (et) {
            return yield* this.evalExprSteps(
              new ExprParser(et).parseExpression(),
              {},
              positionalParams
            );
          }, this);
          rows.push(r);
        } else {
          idx += 1;
        }
      }
      const columns = Array.from({ length: maxCols }, (_, i) => `column${i + 1}`);
      return { columns, rows };
    }

    // Parse SELECT clauses at depth 0
    let plan = this.singleSelectCache.get(tokens);
    if (!plan) {
      let idx = 1; // Skip SELECT
      let distinct = false;
      if (tokens[idx]?.value.toUpperCase() === "DISTINCT") {
        distinct = true;
        idx += 1;
      } else if (tokens[idx]?.value.toUpperCase() === "ALL") {
        idx += 1;
      }

      const clausePositions: { name: string; pos: number }[] = [];
      let d = 0;
      for (let i = idx; i < tokens.length; i += 1) {
        yield;
        const t = tokens[i]!;
        if (t.value === "(") {
          d += 1;
        } else if (t.value === ")") {
          d -= 1;
        } else if (d === 0 && t.type === "word") {
          const u = t.value.toUpperCase();
          if (isFromClause(tokens, i) || u === "WHERE" || u === "HAVING" || u === "WINDOW" || u === "LIMIT") {
            clausePositions.push({ name: u, pos: i });
          } else if (u === "GROUP" && tokens[i + 1]?.value.toUpperCase() === "BY") {
            clausePositions.push({ name: "GROUP BY", pos: i });
            i += 1;
          } else if (u === "ORDER" && tokens[i + 1]?.value.toUpperCase() === "BY") {
            clausePositions.push({ name: "ORDER BY", pos: i });
            i += 1;
          }
        }
      }

      const selectEnd = clausePositions[0]?.pos ?? tokens.length;
      const selectListTokens = tokens.slice(idx, selectEnd);

      const getClauseTokens = (clauseName: string): Token[] | undefined => {
        const cIdx = clausePositions.findIndex((c) => c.name === clauseName);
        if (cIdx === -1) {
          return undefined;
        }
        const startTok = clausePositions[cIdx]!.pos + (clauseName.includes(" ") ? 2 : 1);
        const endTok = clausePositions[cIdx + 1]?.pos ?? tokens.length;
        return tokens.slice(startTok, endTok);
      };

      const windows = new Map<string, WindowSpec>();
      for (const definition of this.splitTopLevelComma(getClauseTokens("WINDOW") ?? [])) {
        const parser = new ExprParser(definition, windows);
        const name = definition[parser.pos++]!.value;
        if (!parser.matchWord("AS")) throw new Error("invalid WINDOW clause");
        const window = parser.parseWindow();
        windows.set(foldAsciiCase(name), window);
      }
      const fromTokens = getClauseTokens("FROM");
      if (fromTokens?.length === 0) throw new Error("incomplete input");
      const whereTokens = getClauseTokens("WHERE");
      if (whereTokens?.length === 0) throw new Error("incomplete input");
      const groupByTokens = getClauseTokens("GROUP BY");
      const havingTokens = getClauseTokens("HAVING");
      const orderByTokens = getClauseTokens("ORDER BY");
      const limitTokens = getClauseTokens("LIMIT");
      const whereExpr =
        whereTokens && whereTokens.length > 0
          ? new ExprParser(whereTokens).parseExpression()
          : undefined;
      const targetItems = this.splitTopLevelComma(selectListTokens);
      const hasWildcard = targetItems.some((itemToks) => {
        return (
          (itemToks.length === 1 && itemToks[0]!.value === "*") ||
          (itemToks.length === 3 && itemToks[1]!.value === "." && itemToks[2]!.value === "*")
        );
      });
      const staticTargets = hasWildcard
        ? undefined
        : targetItems.map((itemToks) => {
            return this.parseSelectTarget(itemToks, windows);
          });
      plan = {
        distinct,
        fromTokens,
        whereExpr,
        groupByTokens,
        havingTokens,
        orderByTokens,
        limitTokens,
        targetItems,
        staticTargets,
        windows
      };
      this.singleSelectCache.set(tokens, plan);
    }

    const {
      distinct,
      fromTokens,
      whereExpr,
      groupByTokens,
      havingTokens,
      orderByTokens,
      limitTokens,
      targetItems,
      staticTargets,
      windows
    } = plan;

    // 1. Evaluate FROM & JOINs into row contexts
    let workingRows: Record<string, SqlValue>[] = [{}];
    let sourceSchema: { tableAlias: string; columns: string[]; table?: SourceMetadata | undefined; ftsTable?: TableDef | undefined; hidden?: Set<string>; shared?: Set<string> }[] = [];

    if (fromTokens && fromTokens.length > 0) {
      const built = yield* this.evaluateFromClause(fromTokens, positionalParams, cteScope);
      workingRows = built.rows;
      sourceSchema = built.schema;
    }

    // Expand SELECT targets
    let selectTargets: { expr: ExprNode; alias: string; explicitAlias?: boolean }[];
    if (staticTargets) {
      selectTargets = staticTargets;
    } else {
      selectTargets = [];
      for (const itemToks of targetItems) {
        yield;
        if (itemToks.length === 1 && itemToks[0]!.value === "*") {
          for (const src of sourceSchema) {
            yield;
            for (const col of src.columns) {
              yield;
              if (src.hidden?.has(col.toLowerCase())) continue;
              selectTargets.push({
                expr: { kind: "column", table: src.shared?.has(col.toLowerCase()) ? undefined : src.tableAlias || undefined, name: col },
                alias: col
              });
            }
          }
        } else if (
          itemToks.length === 3 &&
          itemToks[1]!.value === "." &&
          itemToks[2]!.value === "*"
        ) {
          const tblAlias = itemToks[0]!.value;
          const src = sourceSchema.find((s) => {
            return s.tableAlias.toLowerCase() === tblAlias.toLowerCase();
          });
          if (!src) throw new Error(`in prepare, no such table: ${tblAlias}`);
          for (const col of src.columns) {
            yield;
            selectTargets.push({
              expr: { kind: "column", table: src.tableAlias, name: col },
              alias: col
            });
          }
        } else {
          selectTargets.push(this.parseSelectTarget(itemToks, windows));
        }
      }
    }

    // Collation belongs to the source schema, even when a source has no rows.
    const collationTables: Record<string, Record<string, SqlValue>> = {};
    for (const source of sourceSchema) {
      yield;
      if (source.table) {
        const row: Record<string, SqlValue> = Object.fromEntries(source.columns.map(name => [name, null]));
        this.rowTables.set(row, source.table);
        collationTables[source.tableAlias] = row;
      }
    }
    const collationContext = {
      __tables: collationTables,
      __sources: Object.values(collationTables)
    } as unknown as Record<string, SqlValue>;
    const resultCollations = selectTargets.map(target =>
      this.expressionCollation(target.expr, collationContext, ""));

    // Resolve identifiers against the schema before evaluating any rows. This
    // catches errors in empty tables and branches that evaluation never visits.
    const bindings: Record<string, SqlValue> = {...collationContext};
    const ftsBindings: Record<string, TableDef> = {};
    bindings.__fts = ftsBindings as unknown as SqlValue;
    for (const source of sourceSchema) {
      yield;
      if (source.ftsTable) ftsBindings[source.tableAlias] = source.ftsTable;
      for (const column of [...source.columns, "rowid", "_rowid_", "oid"]) {
        yield;
        bindings[column] = null;
        bindings[`${source.tableAlias}.${column}`] = null;
      }
    }
    this.columnRename?.scopes.set(bindings, {sources: sourceSchema});
    for (const target of selectTargets) {
      yield;
      yield* this.validateColumns(target.expr, bindings, positionalParams, cteScope);
    }
    const aliasBindings = { ...bindings };
    for (const target of selectTargets) {
      yield;
      aliasBindings[target.alias] = null;
    }
    const renameScope = this.columnRename ? {
      sources: sourceSchema,
      aliases: new Set(selectTargets.filter(target => target.explicitAlias).map(target => target.alias.toLowerCase())),
      preferAliases: false,
    } : undefined;
    if (renameScope) this.columnRename!.scopes.set(aliasBindings, renameScope);
    yield* this.validateColumns(whereExpr, aliasBindings, positionalParams, cteScope);
    for (const clause of [groupByTokens, havingTokens, orderByTokens]) {
      yield;
      if (clause) {
        if (renameScope) renameScope.preferAliases = clause === orderByTokens;
        for (const expression of this.splitTopLevelComma(clause)) {
          yield;
          yield* this.validateColumns(
            new ExprParser(expression).parseExpression(),
            aliasBindings,
            positionalParams,
            cteScope
          );
        }
      }
    }

    if (limitTokens) {
      let depth = 0;
      let start = 0;
      for (let i = 0; i <= limitTokens.length; i += 1) {
        yield;
        const token = limitTokens[i]?.value;
        if (token === "(") depth += 1;
        if (token === ")") depth -= 1;
        if (
          i === limitTokens.length ||
          (depth === 0 && (token === "," || token?.toUpperCase() === "OFFSET"))
        ) {
          yield* this.validateColumns(
            new ExprParser(limitTokens.slice(start, i)).parseExpression(),
            {},
            positionalParams,
            cteScope
          );
          start = i + 1;
        }
      }
    }

    if (recursiveCte && this.tableReferenceDepths(tokens, recursiveCte).length > 0) {
      if (groupByTokens?.length) throw new Error("recursive aggregate queries not supported");
      const expressions = selectTargets.map(target => target.expr);
      if (havingTokens) expressions.push(new ExprParser(havingTokens, windows).parseExpression());
      while (expressions.length > 0) {
        yield;
        const expr = expressions.pop()!;
        if (expr.kind === "func" && expr.over) {
          throw new Error("cannot use window functions in recursive queries");
        }
        if (isAggregateFunction(expr)) throw new Error("recursive aggregate queries not supported");
        expressions.push(...expressionChildren(expr));
      }
    }

    const result: QueryResultSet = { columns: selectTargets.map(target => target.alias), rows: [] };
    this.resultMetadata.set(result, { columns: selectTargets.map((target, index) => {
      let name = target.alias;
      const expr = target.expr;
      if (!target.explicitAlias && expr.kind === "column" && ["rowid", "_rowid_", "oid"].includes(expr.name.toLowerCase())) {
        const sources = expr.table
          ? sourceSchema.filter(source => source.tableAlias.toLowerCase() === expr.table!.toLowerCase())
          : sourceSchema;
        // Declared columns shadow hidden rowids, including across joins.
        const declared = sources.flatMap(source => source.columns).find(column => column.toLowerCase() === expr.name.toLowerCase());
        const table = sources[0]?.table;
        if (declared !== undefined) name = declared;
        else if (table && "primaryKeyCols" in table && !table.withoutRowId) {
          name = table.columns.find(column => column.primaryKey && column.type.toUpperCase() === "INTEGER" && table.primaryKeyCols.length === 1)?.name ?? "rowid";
        }
      }
      return {
        name,
        type: this.expressionDeclaredType(target.expr, collationContext) ?? "",
        collate: resultCollations[index]
      };
    }) });
    let predicate = whereExpr;
    if (whereExpr && (!this.preparing || recursiveCte)) {
      // Expand aliases into their expressions so affinity and collation survive.
      // Keep the cached WHERE tree intact, and prefer source columns to aliases.
      predicate = structuredClone(whereExpr);
      const pending = [predicate];
      const sourceNames = new Set(Object.keys(bindings).map(name => name.toLowerCase()));
      while (pending.length > 0) {
        yield;
        const expr = pending.pop()!;
        if (expr.kind === "column" && !expr.table && !sourceNames.has(expr.name.toLowerCase())) {
          const target = selectTargets.find(target => target.alias.toLowerCase() === expr.name.toLowerCase());
          if (target) {
            Object.assign(expr, target.expr);
            continue;
          }
        }
        pending.push(...expressionChildren(expr));
      }
    }

    // The recursive member has already been checked against its fixed schema.
    // Keep only its expressions and metadata; source rows and values stay live.
    if (recursiveCte && fromTokens && !distinct && !groupByTokens && !havingTokens &&
        !orderByTokens && !limitTokens && this.tableReferenceDepths(tokens, recursiveCte).length > 0) {
      const metadata = this.resultMetadata.get(result)!;
      plan.recursiveStep = function* (this: SqliteDatabase, scope: CteScope): SqlSteps<QueryResultSet> {
        const source = yield* this.evaluateFromClause(fromTokens, positionalParams, scope);
        const next: QueryResultSet = { columns: result.columns, rows: [] };
        this.resultMetadata.set(next, metadata);
        for (const row of source.rows) {
          yield;
          if (predicate && !isTruthy(yield* this.evalExprSteps(predicate, row, positionalParams, scope))) continue;
          const values: SqlValue[] = [];
          for (const target of selectTargets) {
            yield;
            const value = yield* this.evalExprSteps(target.expr, row, positionalParams, scope);
            if (!(target.alias in row)) row[target.alias] = value;
            values.push(value);
          }
          next.rows.push(values);
        }
        return next;
      }.bind(this);
    }
    if (this.preparing) return result;

    // Evaluate WHERE after resolving identifiers.
    if (predicate) {
      workingRows = yield* stepFilter(workingRows, function* (row) {
        return isTruthy(yield* this.evalExprSteps(predicate, row, positionalParams, cteScope));
      }, this);
    }

    // Check if query has aggregates or GROUP BY
    const hasGroupBy = Boolean(groupByTokens && groupByTokens.length > 0);
    const hasAggregateInSelect = selectTargets.some((t) => {
      return this.containsAggregate(t.expr);
    });
    const hasAggregateInHaving = havingTokens
      ? this.containsAggregate(new ExprParser(havingTokens).parseExpression())
      : false;
    const isAggregatedQuery = hasGroupBy || hasAggregateInSelect || hasAggregateInHaving;

    let groupedRows: {
      representative: Record<string, SqlValue>;
      group: Record<string, SqlValue>[];
    }[] = [];

    if (isAggregatedQuery) {
      if (hasGroupBy) {
        const groupExprs = this.splitTopLevelComma(groupByTokens!).map((gt) => {
          const expr = new ExprParser(gt).parseExpression();
          if (expr.kind === "literal" && typeof expr.value === "number" && Number.isInteger(expr.value)) {
            return selectTargets[expr.value - 1]?.expr ?? expr;
          } else if (expr.kind === "column" && !expr.table &&
            !sourceSchema.some(source => source.columns.some(column => column.toLowerCase() === expr.name.toLowerCase()))) {
            return selectTargets.find(target => target.alias.toLowerCase() === expr.name.toLowerCase())?.expr ?? expr;
          }
          return expr;
        });
        const collations = groupExprs.map(expr => this.expressionCollation(expr, workingRows[0] ?? {}).toUpperCase());
        const groups = new Map<
          string,
          { keys: SqlValue[]; representative: Record<string, SqlValue>; group: Record<string, SqlValue>[] }
        >();
        for (const row of workingRows) {
          yield;
          const keyVals = yield* stepMap(groupExprs, function* (ge, i) {
            const value = yield* this.evalExprSteps(ge, row, positionalParams, cteScope);
            if (typeof value !== "string" && !(value instanceof String)) return value;
            const text = String(value);
            if (collations[i] === "NOCASE") return foldAsciiCase(text);
            if (collations[i] === "RTRIM") {
              let end = text.length;
              while (end > 0 && text[end - 1] === " ") end -= 1;
              return text.slice(0, end);
            }
            return value;
          }, this);
          const keyStr = serializeSqlJson(
            keyVals.map((v) => {
              return [typeRank(v), v];
            }),
            false
          );
          const existing = groups.get(keyStr);
          if (existing) {
            existing.group.push(row);
          } else {
            groups.set(keyStr, { keys: keyVals, representative: row, group: [row] });
          }
        }
        const orderedGroups = Array.from(groups.values());
        yield* stepSort(orderedGroups, function* (a, b) {
          for (let i = 0; i < groupExprs.length; i += 1) {
            yield;
            const comparison = compareSqlValues(a.keys[i]!, b.keys[i]!, collations[i]);
            if (comparison !== 0) return comparison;
          }
          return 0;
        }, this);
        groupedRows = orderedGroups;
      } else {
        groupedRows = [{ representative: workingRows[0] ?? { ...bindings }, group: workingRows }];
      }

      // SQLite binds bare columns to a row supplying a MIN/MAX aggregate.
      // With multiple extrema, any one of their supplying rows is permitted.
      const pending = selectTargets.map(target => target.expr);
      if (havingTokens?.length) pending.push(new ExprParser(havingTokens).parseExpression());
      if (orderByTokens) {
        pending.push(...this.splitTopLevelComma(orderByTokens).map(tokens => new ExprParser(tokens).parseExpression()));
      }
      let extremum: Extract<ExprNode, { kind: "func" }> | undefined;
      while (pending.length > 0) {
        yield;
        const expr = pending.pop()!;
        if (expr.kind === "func" && isAggregateFunction(expr) &&
          ["MIN", "MAX"].includes(expr.name.toUpperCase())) {
          extremum = expr;
          break;
        }
        pending.push(...expressionChildren(expr));
      }
      if (extremum) {
        for (const g of groupedRows) {
          yield;
          yield* this.evalAggregateFunction(extremum, g.group, positionalParams, cteScope, g);
        }
      }

      if (havingTokens && havingTokens.length > 0) {
        const havingExpr = new ExprParser(havingTokens).parseExpression();
        groupedRows = yield* stepFilter(groupedRows, function* (g) {
          // Provide select aliases in representative context
          const repCtx = { ...g.representative };
          for (const st of selectTargets) {
            yield;
            if (!(st.alias in repCtx)) {
              repCtx[st.alias] = yield* this.evalExprSteps(st.expr, g.representative, positionalParams, cteScope, { group: g.group });
            }
          }
          return isTruthy(
            yield* this.evalExprSteps(havingExpr, repCtx, positionalParams, cteScope, { group: g.group })
          );
        }, this);
      }
    } else {
      groupedRows = yield* stepMap(workingRows, function* (r, idx) { yield;
        workingRows[idx] = undefined as any;
        return { representative: r, group: [r] };
      }, this);
    }
    workingRows = [];

    // Evaluate window functions if any target has OVER (...)
    const windowResults = new Map<ExprNode, SqlValue[]>();
    for (const st of selectTargets) {
      yield;
      yield* this.collectWindowExprs(
        st.expr,
        groupedRows,
        positionalParams,
        cteScope,
        windowResults
      );
    }

    const firstWindowPeek = windowResults.keys().next().value;
    const needsPostProjectionCtx = Boolean(
      (orderByTokens && orderByTokens.length > 0) ||
      (!orderByTokens?.length && firstWindowPeek?.kind === "func" && firstWindowPeek.over)
    );
    const emptyCtx: Record<string, SqlValue> = {};
    const emptyGroup: Record<string, SqlValue>[] = [];
    const distinctCollations = distinct
      ? selectTargets.map(target => this.expressionCollation(target.expr, groupedRows[0]?.representative ?? {}).toUpperCase())
      : [];

    // Build projection rows + augmented sort contexts
    let projected: {
      values: SqlValue[];
      ctx: Record<string, SqlValue>;
      group: Record<string, SqlValue>[];
    }[] = yield* stepMap(groupedRows, function* (g, rowIdx) {
      groupedRows[rowIdx] = undefined as any;
      const repCtx = g.representative;
      const values = yield* stepMap(selectTargets, function* (st) {
        const val = yield* this.evalExprSteps(
          st.expr, repCtx, positionalParams, cteScope,
          { group: g.group, window: { rowIdx: rowIdx, results: windowResults } }
        );
        if (!(st.alias in repCtx)) {
          repCtx[st.alias] = val;
        }
        return val;
      }, this);
      return {
        values,
        ctx: needsPostProjectionCtx ? repCtx : emptyCtx,
        group: needsPostProjectionCtx ? g.group : emptyGroup
      };
    }, this);
    groupedRows = [];

    // Match SQLite's first window traversal when no outer ordering overrides it.
    // Keep the original indices above so independent windows retain their values.
    const firstWindow = windowResults.keys().next().value;
    if (!orderByTokens?.length && firstWindow?.kind === "func" && firstWindow.over) {
      const sortSpecs = [
        ...firstWindow.over.partitionBy.map((expr) => ({ expr, desc: false, nulls: undefined })),
        ...firstWindow.over.orderBy
      ];
      if (sortSpecs.length > 0) {
        const keyed = yield* stepMap(projected, function* (row) {
          const keys = yield* stepMap(sortSpecs, function* (spec) {
            return yield* this.evalExprSteps(spec.expr, row.ctx, positionalParams, cteScope, { group: row.group });
          }, this);
          return { row, keys };
        }, this);
        yield* stepSort(keyed, function* (a, b) {
          for (let i = 0; i < sortSpecs.length; i++) {
            yield;
            const vA = a.keys[i]!;
            const vB = b.keys[i]!;
            const nulls = sortSpecs[i]!.nulls;
            if (nulls && (vA === null) !== (vB === null)) {
              return (vA === null) === (nulls === "FIRST") ? -1 : 1;
            }
            const cmp = compareSqlValues(vA, vB);
            if (cmp !== 0) return sortSpecs[i]!.desc ? -cmp : cmp;
          }
          return 0;
        }, this);
        projected = yield* stepMap(keyed, function* (entry) { yield; return entry.row; }, this);
      }
    }

    // 4. Deduplicate if SELECT DISTINCT
    let finalProjected = projected;
    if (distinct) {
      const seen = new Set<string>();
      finalProjected = yield* stepFilter(projected, function* (p) { yield;
        const keys = yield* stepMap(p.values, function* (value, i) { yield;
          if (typeof value !== "string" && !(value instanceof String)) return value;
          const text = String(value);
          if (distinctCollations[i] === "NOCASE") return foldAsciiCase(text);
          if (distinctCollations[i] === "RTRIM") {
            let end = text.length;
            while (end > 0 && text[end - 1] === " ") end -= 1;
            return text.slice(0, end);
          }
          return value;
        }, this);
        const k = serializeSqlJson(keys, false);
        if (seen.has(k)) {
          return false;
        }
        seen.add(k);
        return true;
      }, this);
    }

    // 5. Evaluate ORDER BY
    if (orderByTokens && orderByTokens.length > 0) {
      const orderSpecs = this.splitTopLevelComma(orderByTokens).map((ot, term) => {
        const p = new ExprParser(ot, windows);
        let expr = p.parseExpression();
        let literal = expr;
        let sign = 1;
        while (literal.kind === "unary" && (literal.op === "+" || literal.op === "-")) {
          if (literal.op === "-") sign = -sign;
          literal = literal.expr;
        }
        if (literal.kind === "literal" && typeof literal.value === "number" && Number.isInteger(literal.value)) {
          const position = sign * literal.value;
          if (position < 1 || position > selectTargets.length) {
            const number = term + 1;
            const suffix = number % 100 >= 11 && number % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][number % 10] ?? "th";
            throw new Error(`in prepare, ${number}${suffix} ORDER BY term out of range - should be between 1 and ${selectTargets.length}`);
          }
          expr = {kind: "literal", value: position};
        }
        let desc = false;
        // Result aliases and column positions inherit the projected expression's collation.
        const target = expr.kind === "literal" && typeof expr.value === "number" && Number.isInteger(expr.value)
          ? selectTargets[expr.value - 1]
          : expr.kind === "column" && !expr.table
            ? selectTargets.find(target => target.alias.toLowerCase() === expr.name.toLowerCase())
            : undefined;
        const collation = this.expressionCollation(target?.expr ?? expr, collationContext);
        if (p.matchWord("DESC")) {
          desc = true;
        } else {
          p.matchWord("ASC");
        }
        let nulls: "FIRST" | "LAST" | undefined;
        if (p.matchWord("NULLS")) {
          if (p.matchWord("FIRST")) {
            nulls = "FIRST";
          } else if (p.matchWord("LAST")) {
            nulls = "LAST";
          }
        }
        return { expr, desc, nulls, collation };
      });

      yield* stepSort(finalProjected, function* (a, b) {
        for (const spec of orderSpecs) {
          yield;
          let vA: SqlValue;
          let vB: SqlValue;
          if (
            spec.expr.kind === "literal" &&
            typeof spec.expr.value === "number" &&
            Number.isInteger(spec.expr.value)
          ) {
            const colIdx = spec.expr.value - 1;
            vA = a.values[colIdx] ?? null;
            vB = b.values[colIdx] ?? null;
          } else {
            vA = yield* this.evalExprSteps(spec.expr, a.ctx, positionalParams, cteScope, { group: a.group });
            vB = yield* this.evalExprSteps(spec.expr, b.ctx, positionalParams, cteScope, { group: b.group });
          }

          if (vA === null && vB === null) {
            continue;
          }
          if (vA === null) {
            if (spec.nulls === "FIRST") {
              return -1;
            }
            if (spec.nulls === "LAST") {
              return 1;
            }
            return spec.desc ? 1 : -1;
          }
          if (vB === null) {
            if (spec.nulls === "FIRST") {
              return 1;
            }
            if (spec.nulls === "LAST") {
              return -1;
            }
            return spec.desc ? -1 : 1;
          }

          const cmp = compareSqlValues(vA, vB, spec.collation);
          if (cmp !== 0) {
            return spec.desc ? -cmp : cmp;
          }
        }
        return 0;
      }, this);
    }

    // 6. Evaluate LIMIT / OFFSET
    if (limitTokens && limitTokens.length > 0) {
      const { limitVal, offsetVal } = yield* this.evaluateLimit(limitTokens, positionalParams);

      if (offsetVal > 0) {
        finalProjected = finalProjected.slice(offsetVal);
      }
      if (limitVal >= 0) {
        finalProjected = finalProjected.slice(0, limitVal);
      }
    }

    result.rows = finalProjected.map((p) => p.values.map((value) => value instanceof String ? value.valueOf() : value));
    return result;
  }

  private *evaluateLimit(
    limitTokens: Token[],
    positionalParams: SqlValue[]
  ): SqlSteps<{ limitVal: number; offsetVal: number }> {
    const offsetIdx = limitTokens.findIndex((t) => {
      return t.value.toUpperCase() === "OFFSET";
    });
    const commaIdx = limitTokens.findIndex((t) => {
      return t.value === ",";
    });
    let limitVal = -1;
    let offsetVal = 0;

    if (offsetIdx !== -1) {
      limitVal = Math.trunc(
        toSqlNumber(
          yield* this.evalExprSteps(
            new ExprParser(limitTokens.slice(0, offsetIdx)).parseExpression(),
            {},
            positionalParams
          )
        )
      );
      offsetVal = Math.trunc(
        toSqlNumber(
          yield* this.evalExprSteps(
            new ExprParser(limitTokens.slice(offsetIdx + 1)).parseExpression(),
            {},
            positionalParams
          )
        )
      );
    } else if (commaIdx !== -1) {
      // LIMIT offset, count
      offsetVal = Math.trunc(
        toSqlNumber(
          yield* this.evalExprSteps(
            new ExprParser(limitTokens.slice(0, commaIdx)).parseExpression(),
            {},
            positionalParams
          )
        )
      );
      limitVal = Math.trunc(
        toSqlNumber(
          yield* this.evalExprSteps(
            new ExprParser(limitTokens.slice(commaIdx + 1)).parseExpression(),
            {},
            positionalParams
          )
        )
      );
    } else {
      limitVal = Math.trunc(
        toSqlNumber(
          yield* this.evalExprSteps(
            new ExprParser(limitTokens).parseExpression(),
            {},
            positionalParams
          )
        )
      );
    }
    return { limitVal, offsetVal };
  }

  private *evaluateFromClause(
    fromTokens: Token[],
    positionalParams: SqlValue[],
    cteScope: CteScope
  ): SqlSteps<{
    rows: Record<string, SqlValue>[];
    schema: { tableAlias: string; columns: string[]; table?: SourceMetadata | undefined; ftsTable?: TableDef | undefined; hidden?: Set<string>; shared?: Set<string> }[];
  }> {
    // Parse sequence of table sources and JOIN operators
    interface JoinItem {
      joinType: "INNER" | "LEFT" | "RIGHT" | "FULL" | "CROSS";
      natural: boolean;
      sourceTokens: Token[];
      onTokens?: Token[] | undefined;
      usingCols?: string[] | undefined;
    }

    const items: JoinItem[] = [];
    let i = 0;

    const consumeJoinSource = (): Token[] => {
      const src: Token[] = [];
      let d = 0;
      while (i < fromTokens.length) {
        const t = fromTokens[i]!;
        if (t.value === "(") {
          d += 1;
        } else if (t.value === ")") {
          d -= 1;
        } else if (d === 0) {
          const u = t.type === "word" ? t.value.toUpperCase() : "";
          if (
            t.value === "," ||
            u === "JOIN" ||
            u === "INNER" ||
            u === "LEFT" ||
            u === "RIGHT" ||
            u === "FULL" ||
            u === "CROSS" ||
            u === "NATURAL" ||
            u === "ON" ||
            u === "USING"
          ) {
            break;
          }
        }
        src.push(t);
        i += 1;
      }
      return src;
    };

    const consumeCondition = (): { onTokens?: Token[]; usingCols?: string[] } => {
      if (fromTokens[i]?.type === "word" && fromTokens[i]?.value.toUpperCase() === "ON") {
        i += 1;
        const onToks: Token[] = [];
        let d = 0;
        while (i < fromTokens.length) {
          const t = fromTokens[i]!;
          if (t.value === "(") {
            d += 1;
          } else if (t.value === ")") {
            d -= 1;
          } else if (d === 0) {
            const u = t.type === "word" ? t.value.toUpperCase() : "";
            if (
              t.value === "," ||
              u === "JOIN" ||
              u === "INNER" ||
              u === "LEFT" ||
              u === "RIGHT" ||
              u === "FULL" ||
              u === "CROSS" ||
              u === "NATURAL"
            ) {
              break;
            }
          }
          onToks.push(t);
          i += 1;
        }
        return { onTokens: onToks };
      }
      if (fromTokens[i]?.type === "word" && fromTokens[i]?.value.toUpperCase() === "USING") {
        i += 1;
        const usingCols: string[] = [];
        if (fromTokens[i]?.value === "(") {
          i += 1;
          while (i < fromTokens.length && fromTokens[i]?.value !== ")") {
            if (fromTokens[i]!.value !== ",") {
              usingCols.push(fromTokens[i]!.value);
            }
            i += 1;
          }
          i += 1;
        }
        return { usingCols };
      }
      return {};
    };

    const firstSrc = consumeJoinSource();
    items.push({ joinType: "INNER", natural: false, sourceTokens: firstSrc });

    while (i < fromTokens.length) {
      yield;
      let joinType: JoinItem["joinType"] = "INNER";
      let natural = false;
      if (fromTokens[i]?.value === ",") {
        joinType = "CROSS";
        i += 1;
      } else {
        while (i < fromTokens.length) {
          yield;
          const u = fromTokens[i]!.type === "word" ? fromTokens[i]!.value.toUpperCase() : "";
          if (u === "NATURAL") {
            natural = true;
            i += 1;
          } else if (u === "LEFT") {
            joinType = "LEFT";
            i += 1;
          } else if (u === "RIGHT") {
            joinType = "RIGHT";
            i += 1;
          } else if (u === "FULL") {
            joinType = "FULL";
            i += 1;
          } else if (u === "CROSS") {
            joinType = "CROSS";
            i += 1;
          } else if (u === "INNER" || u === "OUTER") {
            i += 1;
          } else if (u === "JOIN") {
            i += 1;
            break;
          } else {
            break;
          }
        }
      }

      const src = consumeJoinSource();
      const cond = consumeCondition();
      items.push({
        joinType,
        natural,
        sourceTokens: src,
        onTokens: cond.onTokens,
        usingCols: cond.usingCols
      });
    }

    let currentRows: Record<string, SqlValue>[] = [];
    const schema: { tableAlias: string; columns: string[]; table?: SourceMetadata | undefined; ftsTable?: TableDef | undefined; hidden?: Set<string>; shared?: Set<string> }[] = [];

    for (let itemIdx = 0; itemIdx < items.length; itemIdx += 1) {
      yield;
      const item = items[itemIdx]!;
      const preparationScope: Record<string, SqlValue> = {};
      this.columnRename?.scopes.set(preparationScope, {sources: schema});
      if (this.preparing || currentRows.length === 0) {
        for (const source of schema) {
          yield;
          for (const column of [...source.columns, "rowid", "_rowid_", "oid"]) {
            yield;
            preparationScope[column] = null;
            preparationScope[`${source.tableAlias}.${column}`] = null;
          }
        }
      }
      const resolved = yield* this.resolveSingleTableSource(
        item.sourceTokens,
        this.preparing || currentRows.length === 0 ? [preparationScope] : currentRows,
        positionalParams,
        cteScope,
        itemIdx > 0 && currentRows.length === 0
      );
      const prevCols = new Set(
        yield* stepFlatMap(schema, function* (s) { yield;
          return s.columns.map((c) => {
            return c.toLowerCase();
          });
        }, this)
      );
      const leftSchema = schema.slice();
      const rightSchema = resolved.schema ?? [{ tableAlias: resolved.alias, columns: resolved.columns, table: resolved.table, ftsTable: resolved.ftsTable }];
      if (resolved.qualifiedAlias) {
        // Retain both spellings without expanding the same source twice in SELECT *.
        rightSchema.push({ tableAlias: resolved.qualifiedAlias, columns: resolved.columns,
          table: resolved.table, hidden: new Set(resolved.columns.map(column => column.toLowerCase())) });
        for (const row of resolved.rows) {
          yield;
          const tables = (row as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
          if (tables) tables[resolved.qualifiedAlias] = tables[resolved.alias]!;
          else for (const column of resolved.columns) {
            yield;
            row[`${resolved.qualifiedAlias}.${column}`] = row[`${resolved.alias}.${column}`] ?? null;
          }
          const rowids = (row as any).__rowids as Record<string, SqlValue> | undefined;
          if (rowids) rowids[resolved.qualifiedAlias] = rowids[resolved.alias]!;
        }
      }
      schema.push(...rightSchema);

      if (itemIdx === 0) {
        currentRows = resolved.rows;
        continue;
      }

      // Perform join between currentRows and resolved
      const nextRows: Record<string, SqlValue>[] = [];
      const onExpr = item.onTokens ? new ExprParser(item.onTokens).parseExpression() : undefined;
      const joinBindings: Record<string, SqlValue> = {};
      this.columnRename?.scopes.set(joinBindings, {sources: schema});
      for (const source of schema) {
        yield;
        for (const column of [...source.columns, "rowid", "_rowid_", "oid"]) {
          yield;
          joinBindings[column] = null;
          joinBindings[`${source.tableAlias}.${column}`] = null;
        }
      }
      yield* this.validateColumns(onExpr, joinBindings, positionalParams, cteScope);
      const usingList = item.natural
        ? yield* stepFilter(resolved.columns, function* (c) { yield;
            return prevCols.has(c.toLowerCase());
          }, this)
        : item.usingCols;

      if (usingList) {
        if (this.columnRename) {
          for (const column of usingList) {
            if (!prevCols.has(column.toLowerCase()) || !resolved.columns.some(name => name.toLowerCase() === column.toLowerCase())) {
              throw new Error(`cannot join using column ${column} - column not present in both tables`);
            }
          }
        }
        const shared = new Set(usingList.map((column) => column.toLowerCase()));
        for (const source of rightSchema) {
          source.hidden = new Set([...(source.hidden ?? []), ...shared]);
        }
        for (const source of schema) {
          source.shared = new Set([...(source.shared ?? []), ...shared]);
        }
      }
      const collationTables: Record<string, Record<string, SqlValue>> = {};
      for (const source of schema) {
        if (source.table) {
          const row: Record<string, SqlValue> = {};
          for (const column of [...source.columns, "rowid", "_rowid_", "oid"]) row[column] = null;
          this.rowTables.set(row, source.table);
          collationTables[source.tableAlias] = row;
        }
      }
      const collationContext = {
        __tables: collationTables,
        __sources: Object.values(collationTables)
      } as unknown as Record<string, SqlValue>;
      const usingCollations = new Map(usingList?.map(name => [name,
        this.expressionCollation({ kind: "column", name }, collationContext)]));
      const rightMatched = new Set<number>();

      // Hash a right column against a key computed from the already-bound left row.
      let equiJoinSpec: {
        leftExpr: ExprNode;
        rightExpr: ExprNode;
        rightTable: string | undefined;
        rightCol: string;
        isPureSingleEqui: boolean;
        collation: string;
      } | undefined;
      const rightAliases = new Set(rightSchema.map(source => source.tableAlias.toLowerCase()));
      const rightColSet = new Set(resolved.columns.map((c) => c.toLowerCase()));
      const leftAliasSet = new Set(leftSchema.map((s) => s.tableAlias.toLowerCase()));

      const classifyJoinCol = (colExpr: Extract<ExprNode, { kind: "column" }>): "left" | "right" | undefined => {
        if (colExpr.table) {
          const tLower = colExpr.table.toLowerCase();
          if (rightAliases.has(tLower)) return "right";
          if (leftAliasSet.has(tLower)) return "left";
          return undefined;
        }
        const cLower = colExpr.name.toLowerCase();
        const inLeft = prevCols.has(cLower);
        const inRight = rightColSet.has(cLower);
        if (inLeft && !inRight) return "left";
        if (inRight && !inLeft) return "right";
        return undefined;
      };

      const isOuterJoinKey = (expr: ExprNode): boolean => {
        expr = this.resolveBooleanLiteral(expr, collationContext);
        switch (expr.kind) {
          case "column": return classifyJoinCol(expr) === "left";
          case "literal":
          case "param": return true;
          case "unary":
          case "binary":
          case "collate":
          case "cast":
          case "case":
          case "between":
          case "in_list":
          case "is_null":
            return expressionChildren(expr).every(isOuterJoinKey);
          // Functions and subqueries may be volatile or depend on other rows.
          default: return false;
        }
      };

      const findEquiPair = (expr: ExprNode | undefined, topLevel: boolean): void => {
        if (!expr || equiJoinSpec) return;
        if (expr.kind === "binary" && (expr.op === "=" || expr.op === "==")) {
          for (const [left, right] of [[expr.left, expr.right], [expr.right, expr.left]] as const) {
            let column = right;
            while (column.kind === "collate") column = column.expr;
            if (column.kind !== "column" || classifyJoinCol(column) !== "right" || !isOuterJoinKey(left)) continue;
            equiJoinSpec = {
              leftExpr: left,
              rightExpr: right,
              rightTable: column.table ?? resolved.alias,
              rightCol: column.name,
              collation: this.expressionCollation(expr, collationContext,
                this.expressionCollation(expr.left, collationContext, this.expressionCollation(expr.right, collationContext))),
              isPureSingleEqui: topLevel
            };
            break;
          }
        } else if (expr.kind === "binary" && expr.op === "AND") {
          findEquiPair(expr.left, false);
          findEquiPair(expr.right, false);
        }
      };

      if (!resolved.isCorrelated) {
        if (onExpr) {
          findEquiPair(onExpr, true);
        } else if (usingList && usingList.length > 0) {
          equiJoinSpec = {
            leftExpr: { kind: "column", name: usingList[0]! },
            rightExpr: { kind: "column", table: resolved.alias, name: usingList[0]! },
            rightTable: resolved.alias,
            rightCol: usingList[0]!,
            collation: usingCollations.get(usingList[0]!)!,
            isPureSingleEqui: usingList.length === 1
          };
        }
      }

      // Apply exactly the same affinity rules as comparison evaluation before hashing.
      const leftAffinity = equiJoinSpec && this.expressionAffinity(equiJoinSpec.leftExpr, collationContext);
      const rightAffinity = equiJoinSpec && this.expressionAffinity(equiJoinSpec.rightExpr, collationContext);
      const leftCoercion = rightAffinity === "NUMERIC" && leftAffinity !== "NUMERIC" ? "NUMERIC"
        : rightAffinity === "TEXT" && leftAffinity === undefined ? "TEXT" : undefined;
      const rightCoercion = leftAffinity === "NUMERIC" && rightAffinity !== "NUMERIC" ? "NUMERIC"
        : leftAffinity === "TEXT" && rightAffinity === undefined ? "TEXT" : undefined;
      const getHashJoinKey = (val: SqlValue): string | undefined => {
        if (val === null || val === undefined) return;
        if (typeof val === "number" || typeof val === "bigint" || val instanceof Number) {
          // Rounded integer keys may collide; the exact comparison below rejects them.
          return "num:" + String(Number(val));
        }
        if (typeof val === "string" || val instanceof String) {
          let text = String(val);
          const collation = equiJoinSpec?.collation.toUpperCase();
          if (collation === "NOCASE") {
            text = foldAsciiCase(text);
            const nul = text.indexOf("\0");
            if (nul >= 0) return "nocase:" + encodeSqlText(text).byteLength + ":" + text.slice(0, nul);
          }
          if (collation === "RTRIM") text = text.replace(/ +$/, "");
          return "str:" + text;
        }
        return "blob:" + String(val);
      };

      let rightHashIndex: Map<string, number[]> | undefined;
      if (equiJoinSpec && resolved.rows.length > 0) {
        rightHashIndex = new Map<string, number[]>();
        for (let rIdx = 0; rIdx < resolved.rows.length; rIdx += 1) {
          yield;
          let rVal = this.lookupColInRow(resolved.rows[rIdx]!, equiJoinSpec.rightTable, equiJoinSpec.rightCol);
          if (rightCoercion) rVal = applyColumnAffinity(rVal, rightCoercion, false);
          const key = getHashJoinKey(rVal);
          if (key === undefined) continue;
          let bucket = rightHashIndex.get(key);
          if (!bucket) {
            bucket = [];
            rightHashIndex.set(key, bucket);
          }
          bucket.push(rIdx);
        }
      }

      for (let lIdx = 0; lIdx < currentRows.length; lIdx += 1) {
        const leftRow = currentRows[lIdx]!;
        currentRows[lIdx] = undefined as any;
        yield;
        const candidateRightRows = resolved.isCorrelated
          ? (yield* this.resolveSingleTableSource(
              item.sourceTokens,
              [leftRow],
              positionalParams,
              cteScope
            )).rows
          : resolved.rows;

        let matchedLeft = false;
        let candidateIndices: readonly number[] | undefined;
        let leftEquiVal: SqlValue = null;
        if (rightHashIndex && equiJoinSpec) {
          leftEquiVal = yield* this.evalExprSteps(equiJoinSpec.leftExpr, leftRow, positionalParams, cteScope);
          if (leftCoercion) leftEquiVal = applyColumnAffinity(leftEquiVal, leftCoercion, false);
          const key = getHashJoinKey(leftEquiVal);
          candidateIndices = key === undefined ? [] : rightHashIndex.get(key) ?? [];
        }

        const totalCandidates = candidateIndices ? candidateIndices.length : candidateRightRows.length;
        for (let cPos = 0; cPos < totalCandidates; cPos += 1) {
          yield;
          const rIdx = candidateIndices ? candidateIndices[cPos]! : cPos;
          const rightRow = candidateRightRows[rIdx]!;

          if (equiJoinSpec) {
            let rVal = this.lookupColInRow(rightRow, equiJoinSpec.rightTable, equiJoinSpec.rightCol);
            if (rightCoercion) rVal = applyColumnAffinity(rVal, rightCoercion, false);
            if (leftEquiVal === null || rVal === null || compareSqlValues(leftEquiVal, rVal, equiJoinSpec.collation) !== 0) {
              continue;
            }
          }

          const canMutateInPlace =
            !matchedLeft &&
            totalCandidates === 1 &&
            Boolean(equiJoinSpec && equiJoinSpec.isPureSingleEqui);
          let merged: Record<string, SqlValue>;
          const lTables = (leftRow as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
          const rTables = (rightRow as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
          if (lTables && rTables) {
            if (canMutateInPlace) {
              Object.assign(lTables, rTables);
              if ((leftRow as any).__rowids && (rightRow as any).__rowids) {
                Object.assign((leftRow as any).__rowids, (rightRow as any).__rowids);
              }
              ((leftRow as any).__sources as Record<string, SqlValue>[]).push(...((rightRow as any).__sources ?? []));
              merged = leftRow;
            } else {
              merged = {
                __rowid: (leftRow as any).__rowid,
                __tables: { ...lTables, ...rTables },
                __rowids: { ...(leftRow as any).__rowids, ...(rightRow as any).__rowids },
                __sources: [...((leftRow as any).__sources ?? []), ...((rightRow as any).__sources ?? [])]
              } as unknown as Record<string, SqlValue>;
            }
          } else {
            merged = canMutateInPlace ? leftRow : { ...leftRow };
            if (lTables && !canMutateInPlace) {
              (merged as any).__tables = { ...lTables };
              (merged as any).__rowids = { ...(leftRow as any).__rowids };
              (merged as any).__sources = [...((leftRow as any).__sources ?? [])];
            }
            if (rTables) {
              (merged as any).__tables = { ...((merged as any).__tables ?? {}), ...rTables };
              (merged as any).__rowids = { ...((merged as any).__rowids ?? {}), ...(rightRow as any).__rowids };
              (merged as any).__sources = [...((merged as any).__sources ?? []), ...((rightRow as any).__sources ?? [])];
            }
            for (const k in rightRow) {
              if (k.startsWith("__")) continue;
              const v = rightRow[k]!;
              if (k.includes(".") || !(k in merged) || merged[k] === null) {
                merged[k] = v;
              }
            }
          }

          let matches = true;
          if (onExpr && !(equiJoinSpec && equiJoinSpec.isPureSingleEqui)) {
            matches = isTruthy(
              yield* this.evalExprSteps(onExpr, merged, positionalParams, cteScope)
            );
          } else if (usingList && usingList.length > 0 && !(equiJoinSpec && equiJoinSpec.isPureSingleEqui)) {
            for (const uCol of usingList) {
              yield;
              const lVal = this.lookupColInRow(leftRow, undefined, uCol);
              const rVal = this.lookupColInRow(rightRow, resolved.alias, uCol);
              if (lVal === null || rVal === null || !sqlEquals(lVal, rVal, usingCollations.get(uCol))) {
                matches = false;
                break;
              }
            }
          }

          if (matches) {
            matchedLeft = true;
            rightMatched.add(rIdx);
            this.checkRowCount(nextRows.length + 1);
            nextRows.push(merged);
          }
        }

        if (!matchedLeft && (item.joinType === "LEFT" || item.joinType === "FULL")) {
          const nullPadded = { ...leftRow };
          const lTables = (leftRow as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
          if (lTables) {
            (nullPadded as any).__tables = { ...lTables };
            (nullPadded as any).__rowids = { ...(leftRow as any).__rowids };
            (nullPadded as any).__sources = [...((leftRow as any).__sources ?? [])];
          }
          for (const source of rightSchema) {
            yield;
            const nullObj: Record<string, SqlValue> = {};
            for (const col of source.columns) {
              yield;
              nullObj[col] = null;
              if (!lTables) {
                nullPadded[`${source.tableAlias}.${col}`] = null;
                if (!(col in nullPadded)) nullPadded[col] = null;
              }
            }
            if (lTables) {
              (nullPadded as any).__tables[source.tableAlias] = nullObj;
              (nullPadded as any).__rowids[source.tableAlias] = null;
              (nullPadded as any).__sources.push(nullObj);
            }
          }
          this.checkRowCount(nextRows.length + 1);
          nextRows.push(nullPadded);
        }
      }

      if (item.joinType === "RIGHT" || item.joinType === "FULL") {
        for (let rIdx = 0; rIdx < resolved.rows.length; rIdx += 1) {
          yield;
          if (!rightMatched.has(rIdx)) {
            const rightRow = resolved.rows[rIdx]!;
            const rTables = (rightRow as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
            if (rTables) {
              const tablesMap: Record<string, Record<string, SqlValue>> = {};
              const rowidsMap: Record<string, SqlValue> = {};
              const sourcesList: Record<string, SqlValue>[] = [];
              for (const s of leftSchema) {
                const nullLeft: Record<string, SqlValue> = {};
                for (const col of s.columns) {
                  nullLeft[col] = null;
                }
                tablesMap[s.tableAlias] = nullLeft;
                rowidsMap[s.tableAlias] = null;
                sourcesList.push(nullLeft);
              }
              Object.assign(tablesMap, rTables);
              if ((rightRow as any).__rowids) Object.assign(rowidsMap, (rightRow as any).__rowids);
              sourcesList.push(...((rightRow as any).__sources ?? []));
              this.checkRowCount(nextRows.length + 1);
              nextRows.push({
                __rowid: (rightRow as any).__rowid ?? null,
                __tables: tablesMap,
                __rowids: rowidsMap,
                __sources: sourcesList
              } as unknown as Record<string, SqlValue>);
            } else {
              const nullPadded: Record<string, SqlValue> = {};
              for (const s of leftSchema) {
                yield;
                for (const col of s.columns) {
                  yield;
                  nullPadded[`${s.tableAlias}.${col}`] = null;
                  nullPadded[col] = null;
                }
              }
              Object.assign(nullPadded, rightRow);
              this.checkRowCount(nextRows.length + 1);
              nextRows.push(nullPadded);
            }
          }
        }
      }

      currentRows = nextRows;
    }

    return { rows: currentRows, schema };
  }

  private *derivedColumnNames(columns: string[]): SqlSteps<string[]> {
    const usedNames = new Set<string>();
    return yield* stepMap(columns, function* (column, index) {
      let name = column.toLowerCase() === "true" || column.toLowerCase() === "false" ? `column${index + 1}` : column;
      if (usedNames.has(name.toLowerCase())) {
        let end = name.length;
        while (end > 0 && name[end - 1]! >= "0" && name[end - 1]! <= "9") {
          yield;
          end -= 1;
        }
        const base = name[end - 1] === ":" ? name.slice(0, end - 1) : name;
        let suffix = 1;
        do {
          yield;
          name = `${base}:${suffix++}`;
        } while (usedNames.has(name.toLowerCase()));
      }
      usedNames.add(name.toLowerCase());
      return name;
    }, this);
  }

  private *bindQuerySource(result: QueryResultSet, alias: string, columns: string[]): SqlSteps<{
    alias: string; columns: string[]; rows: Record<string, SqlValue>[]; table: SourceMetadata;
  }> {
    columns = yield* this.derivedColumnNames(columns);
    const metadata = this.resultMetadata.get(result);
    const table: SourceMetadata = { columns: columns.map((name, index) => ({
      name, type: metadata?.columns[index]?.type ?? "", collate: metadata?.columns[index]?.collate
    })) };
    const rows = yield* stepMap(result.rows, function* (values) {
      yield;
      const data: Record<string, SqlValue> = {};
      columns.forEach((name, index) => { data[name] = values[index] ?? null; });
      this.rowTables.set(data, table);
      return { __tables: { [alias]: data }, __sources: [data] } as unknown as Record<string, SqlValue>;
    }, this);
    return { alias, columns, rows, table };
  }

  private *resolveSingleTableSource(
    srcTokens: Token[],
    outerRows: Record<string, SqlValue>[],
    positionalParams: SqlValue[],
    cteScope: CteScope,
    prepareTvf = false
  ): SqlSteps<{
    alias: string;
    qualifiedAlias?: string;
    columns: string[];
    rows: Record<string, SqlValue>[];
    schema?: StepResult<ReturnType<SqliteDatabase["evaluateFromClause"]>>["schema"];
    isCorrelated?: boolean;
    ftsTable?: TableDef | undefined;
    table?: SourceMetadata | undefined;
  }> {
    if (srcTokens.length === 0) {
      return { alias: "", columns: [], rows: [{}] };
    }

    // Parenthesized table group or subquery, optionally followed by an alias.
    if (srcTokens[0]!.value === "(") {
      let d = 1;
      let p = 1;
      const inner: Token[] = [];
      while (p < srcTokens.length && d > 0) {
        yield;
        const t = srcTokens[p++]!;
        if (t.value === "(") {
          d += 1;
        } else if (t.value === ")") {
          d -= 1;
          if (d === 0) {
            break;
          }
        }
        inner.push(t);
      }
      if (srcTokens[p]?.value.toUpperCase() === "AS") {
        p += 1;
      }
      if (d !== 0 || inner.length === 0) throw new Error('near ")": syntax error');
      const keyword = inner[0]!.type === "word" ? inner[0]!.value.toUpperCase() : "";
      if (keyword !== "SELECT" && keyword !== "WITH" && keyword !== "VALUES") {
        const grouped = yield* this.evaluateFromClause(inner, positionalParams, cteScope);
        const columns = grouped.schema.flatMap(source =>
          source.columns.filter(column => !source.hidden?.has(column.toLowerCase())));
        const alias = srcTokens[p]?.value ?? "";
        if (alias) {
          for (const row of grouped.rows) {
            yield;
            const values: Record<string, SqlValue> = {};
            for (const column of columns) {
              yield;
              values[column] = this.lookupColInRow(row, undefined, column);
            }
            const tables = (row as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
            if (tables) tables[alias] = values;
            else for (const column of columns) row[`${alias}.${column}`] = values[column]!;
          }
          // Keep the original sources visible without expanding the alias twice in SELECT *.
          grouped.schema.push({ tableAlias: alias, columns, hidden: new Set(columns.map(column => column.toLowerCase())) });
        }
        return { alias, columns, rows: grouped.rows, schema: grouped.schema };
      }
      const alias = srcTokens[p]?.value ?? "subquery";
      const res = (yield* this.executeStatementSteps(
        reconstructTokensSql(inner),
        positionalParams,
        cteScope,
        inner
      )) ?? {
        columns: [],
        rows: []
      };
      return yield* this.bindQuerySource(res, alias, res.columns);
    }

    let idx = 0;
    const schemaName = srcTokens[1]?.value === "." ? srcTokens[0]!.value : undefined;
    if (schemaName !== undefined) {
      idx += 2;
    }
    const name = srcTokens[idx]!.value;
    idx += 1;

    // Table-valued function: json_each(...), json_tree(...), generate_series(...)
    if (srcTokens[idx]?.value === "(") {
      idx += 1;
      const argToks: Token[][] = [];
      let cur: Token[] = [];
      let d = 1;
      while (idx < srcTokens.length && d > 0) {
        yield;
        const t = srcTokens[idx++]!;
        if (t.value === "(") {
          d += 1;
          cur.push(t);
        } else if (t.value === ")") {
          d -= 1;
          if (d === 0) {
            if (cur.length > 0) {
              argToks.push(cur);
            }
            break;
          }
          cur.push(t);
        } else if (t.value === "," && d === 1) {
          argToks.push(cur);
          cur = [];
        } else {
          cur.push(t);
        }
      }
      if (srcTokens[idx]?.value.toUpperCase() === "AS") {
        idx += 1;
      }
      const alias = srcTokens[idx]?.value ?? name;
      const outerCtx = outerRows[0] ?? {};
      const isCorrelated = argToks.some((at) => {
        return at.some((t) => {
          return t.type === "word" || t.type === "ident";
        });
      });
      const prepare = this.preparing || (prepareTvf && isCorrelated);
      const args = yield* stepMap(argToks, function* (at) {
        const expression = new ExprParser(at).parseExpression();
        if (prepare) {
          yield* this.validateColumns(expression, outerCtx, positionalParams, cteScope);
          return null;
        }
        return yield* this.evalExprSteps(expression, outerCtx, positionalParams, cteScope);
      }, this);
      const preparing = this.preparing;
      this.preparing = prepare;
      let tvf: StepResult<ReturnType<SqliteDatabase["evaluateTableValuedFunction"]>>;
      try {
        tvf = yield* this.evaluateTableValuedFunction(name, args);
      } finally {
        this.preparing = preparing;
      }
      const rows = yield* stepMap(tvf.rows, function* (r) { yield;
        const obj: Record<string, SqlValue> = {};
        tvf.columns.forEach((c, cIdx) => {
          obj[c] = r[cIdx] ?? null;
          obj[`${alias}.${c}`] = r[cIdx] ?? null;
          obj[`${name}.${c}`] = r[cIdx] ?? null;
        });
        return obj;
      }, this);
      return { alias, qualifiedAlias: `${schemaName ?? "main"}.${alias}`, columns: tvf.columns, rows, isCorrelated };
    }

    if (srcTokens[idx]?.value.toUpperCase() === "AS") {
      idx += 1;
    }
    const alias = srcTokens[idx]?.value ?? name;

    // Schema-qualified names refer to stored objects, never CTE bindings.
    const entry = schemaName === undefined ? cteScope.get(name.toLowerCase()) : undefined;
    if (entry) {
      const cte = typeof entry === "function" ? yield* entry() : entry;
      return yield* this.bindQuerySource(cte, alias, cte.columns);
    }

    // Check sqlite_master / sqlite_schema / sqlite_temp_master
    const lowerName = name.toLowerCase();
    const sequenceSchema = schemaName?.toLowerCase() ?? this.lookupSchema ?? (this.schemaOrder.includes(`table:${schemaKey("sqlite_sequence", true)}`) ? "temp" : "main");
    if (lowerName === "sqlite_sequence" && !this.findTable("sqlite_sequence", sequenceSchema)) {
      const cols = ["name", "seq"];
      const seqResultRows: Record<string, SqlValue>[] = [];
      for (const tbl of this.tables.values()) {
        yield;
        if (!!tbl.temporary !== (sequenceSchema === "temp")) continue;
        if (
          (tbl.columns.some((c) => {
            return c.autoIncrement;
          }) ||
            tbl.maxAutoInc > 0) &&
          tbl.maxAutoInc > 0
        ) {
          const entry: Record<string, SqlValue> = {
            name: tbl.name,
            seq: tbl.maxAutoInc,
            [`${alias}.name`]: tbl.name,
            [`${alias}.seq`]: tbl.maxAutoInc
          };
          seqResultRows.push(entry);
        }
      }
      return { alias, qualifiedAlias: `${schemaName ?? "main"}.${alias}`, columns: cols, rows: seqResultRows };
    }
    if (
      lowerName === "sqlite_master" ||
      lowerName === "sqlite_schema" ||
      lowerName === "sqlite_temp_master" ||
      lowerName === "sqlite_temp_schema"
    ) {
      const temporary = schemaName?.toLowerCase() === "temp" || lowerName.startsWith("sqlite_temp_");
      if (temporary) this.tempSchemaOpened = true;
      const cols = ["type", "name", "tbl_name", "rootpage", "sql"];
      const masterRows: Record<string, SqlValue>[] = [];
      if (this.loadedMaster && !temporary) {
        for (const m of this.loadedMaster) {
          yield;
          const entry: Record<string, SqlValue> = {
            type: m.type,
            name: m.name,
            tbl_name: m.tbl_name,
            rootpage: m.rootpage,
            sql: m.sql || null
          };
          for (const c of cols) {
            yield;
            entry[`${alias}.${c}`] = entry[c]!;
          }
          masterRows.push(entry);
        }
        return { alias, qualifiedAlias: `${schemaName ?? "main"}.${alias}`, columns: cols, rows: masterRows };
      }
      let rp = 2;
      for (const tbl of this.tables.values()) {
        yield;
        if (!!tbl.temporary !== temporary) continue;
        const entry: Record<string, SqlValue> = {
          type: "table",
          name: tbl.name,
          tbl_name: tbl.name,
          rootpage: rp++,
          sql: tbl.sql
        };
        for (const c of cols) {
          yield;
          entry[`${alias}.${c}`] = entry[c]!;
        }
        masterRows.push(entry);
      }
      for (const idxDef of this.indexes.values()) {
        yield;
        if (!!idxDef.temporary !== temporary) continue;
        const entry: Record<string, SqlValue> = {
          type: "index",
          name: idxDef.name,
          tbl_name: idxDef.tableName,
          rootpage: rp++,
          sql: idxDef.sql
        };
        for (const c of cols) {
          yield;
          entry[`${alias}.${c}`] = entry[c]!;
        }
        masterRows.push(entry);
      }
      for (const vDef of this.views.values()) {
        yield;
        if (!!vDef.temporary !== temporary) continue;
        const entry: Record<string, SqlValue> = {
          type: "view",
          name: vDef.name,
          tbl_name: vDef.name,
          rootpage: 0,
          sql: vDef.sql
        };
        for (const c of cols) {
          yield;
          entry[`${alias}.${c}`] = entry[c]!;
        }
        masterRows.push(entry);
      }
      for (const trDef of this.triggers.values()) {
        yield;
        if (!!trDef.temporary !== temporary) continue;
        const entry: Record<string, SqlValue> = {
          type: "trigger",
          name: trDef.name,
          tbl_name: trDef.tableName,
          rootpage: 0,
          sql: trDef.sql
        };
        for (const c of cols) {
          yield;
          entry[`${alias}.${c}`] = entry[c]!;
        }
        masterRows.push(entry);
      }
      if (this.schemaOrder.includes(`table:${schemaKey("sqlite_sequence", temporary)}`) && !this.findTable("sqlite_sequence", temporary ? "temp" : "main")) {
        const row: Record<string, SqlValue> = {type: "table", name: "sqlite_sequence", tbl_name: "sqlite_sequence", rootpage: rp++, sql: "CREATE TABLE sqlite_sequence(name,seq)"};
        for (const column of cols) row[`${alias}.${column}`] = row[column]!;
        masterRows.push(row);
      }
      const schemaOrder = new Map(this.schemaOrder.map((key, index) => [key, index]));
      masterRows.sort((a, b) => (schemaOrder.get(`${a.type}:${schemaKey(String(a.name), temporary)}`) ?? Infinity) - (schemaOrder.get(`${b.type}:${schemaKey(String(b.name), temporary)}`) ?? Infinity));
      return { alias, qualifiedAlias: `${schemaName ?? "main"}.${alias}`, columns: cols, rows: masterRows };
    }

    // Check Views
    const schema = schemaName ?? this.lookupSchema;
    const tbl = this.findTable(name, schema);
    const view = this.findView(name, schema);
    if (view && (view.temporary || !tbl?.temporary)) {
      const viewKey = schemaKey(view.name, view.temporary);
      if (this.preparingViews.has(viewKey)) {
        throw new Error(`view ${view.name} is circularly defined`);
      }
      this.preparingViews.add(viewKey);
      let res: QueryResultSet;
      this.indirectSqlDepth++;
      const lookupSchema = this.lookupSchema;
      this.lookupSchema = view.temporary ? undefined : "main";
      try {
        res = (yield* this.executeStatementSteps(view.selectSql, positionalParams, new Map(), this.columnRename?.views.get(view))) ?? {columns: [], rows: []};
      } finally {
        this.lookupSchema = lookupSchema;
        this.indirectSqlDepth--;
        this.preparingViews.delete(viewKey);
      }
      const cols = view.columns && view.columns.length > 0 ? view.columns : res.columns;
      return { ...(yield* this.bindQuerySource(res, alias, cols)), qualifiedAlias: `${schemaName ?? "main"}.${alias}` };
    }

    // Check Tables
    if (!tbl) {
      throw new Error(`no such table: ${schemaName ? schemaName + "." : ""}${name}`);
    }
    const cols = tbl.columns.map((c) => {
      return c.name;
    });
    const rows = yield* stepMap(this.preparing ? [] : tbl.rows, function* (r) {
      yield;
      this.rowTables.set(r.data, tbl);
      return {
        __rowid: r.rowid,
        __tables: { [alias]: r.data },
        __rowids: { [alias]: r.rowid },
        __sources: [r.data]
      } as unknown as Record<string, SqlValue>;
    }, this);
    return { alias, qualifiedAlias: `${tbl.temporary ? "temp" : "main"}.${alias}`, columns: cols, rows, table: tbl, ftsTable: tbl.fts5 ? tbl : undefined };
  }

  private *evaluateTableValuedFunction(
    fnName: string,
    args: SqlValue[]
  ): SqlSteps<{ columns: string[]; rows: SqlValue[][] }> {
    const lower = fnName.toLowerCase();
    if (lower === "fsdir") {
      if (this.indirectSqlDepth) throw new Error('unsafe use of virtual table "fsdir"');
      const columns = ["name", "mode", "mtime", "data", "level"];
      if (args.length > 2) throw new Error("too many arguments on fsdir() - max 2");
      if (this.preparing) return {columns, rows: []};
      if (!args.length) throw new Error("stepping, table function fsdir requires an argument");
      if (args[0] === null) throw new Error("stepping, table function fsdir requires a non-NULL argument");
      if (!this.fsdir) throw new Error("fsdir requires a command filesystem");
      const path = toSqlString(args[0]!).split("\0")[0]!;
      const base = args[1] == null ? undefined : toSqlString(args[1]).split("\0")[0]!;
      let rows: SqlValue[][] = [];
      yield () => this.fsdir!(path, base).then(value => { rows = value; });
      return {columns, rows};
    }
    if (lower === "generate_series") {
      if (this.preparing) return { columns: ["value"], rows: [] };
      const start = Math.trunc(toSqlNumber(args[0] ?? 1));
      const stop = Math.trunc(toSqlNumber(args[1] ?? start));
      const step = args[2] !== undefined ? Math.trunc(toSqlNumber(args[2])) : 1;
      const rows: SqlValue[][] = [];
      if (step > 0) {
        for (let v = start; v <= stop; v += step) {
          yield;
          this.checkRowCount(rows.length + 1);
          rows.push([v]);
        }
      } else if (step < 0) {
        for (let v = start; v >= stop; v += step) {
          yield;
          this.checkRowCount(rows.length + 1);
          rows.push([v]);
        }
      }
      return { columns: ["value"], rows };
    }

    if (lower === "json_each" || lower === "json_tree") {
      const cols = ["key", "value", "type", "atom", "id", "parent", "fullkey", "path"];
      if (this.preparing || args.length === 0 || args[0] === null) return { columns: cols, rows: [] };
      const rawJson = jsonDocumentText(args[0] ?? "");
      const rootPath = args[1] !== undefined ? toSqlString(args[1]) : "$";
      let parsed: unknown;
      try {
        parsed = parseSqlJson(rawJson);
      } catch {
        throw new Error("stepping, malformed JSON");
      }
      if (args[1] === null) return { columns: cols, rows: [] };
      const target = rootPath === "$" ? parsed : extractByJsonPath(parsed, rootPath);
      const rows: SqlValue[][] = [];
      let idCounter = 1;

      const pathLabel = (key: string): string => {
        if (key.length === 0) return JSON.stringify(key);
        for (let i = 0; i < key.length; i++) {
          const char = key[i]!;
          if ((char >= "a" && char <= "z") || (char >= "A" && char <= "Z")) continue;
          if (i > 0 && char >= "0" && char <= "9") continue;
          return JSON.stringify(key);
        }
        return key;
      };

      const getTypeStr = (v: unknown): string => {
        if (v === null) {
          return "null";
        }
        if (v === true) {
          return "true";
        }
        if (v === false) {
          return "false";
        }
        if (v instanceof JsonNumber) return v.type;
        if (typeof v === "number") {
          return Number.isInteger(v) ? "integer" : "real";
        }
        if (typeof v === "string") {
          return "text";
        }
        if (Array.isArray(v)) {
          return "array";
        }
        return "object";
      };

      const toRow = (
        key: SqlValue,
        val: unknown,
        parentId: SqlValue,
        fullkey: string,
        pathStr: string
      ): number => {
        const myId = idCounter++;
        const tStr = getTypeStr(val);
        const isContainer = tStr === "array" || tStr === "object";
        const sqlVal = jsonValueToSql(val, true);
        const atom: SqlValue = isContainer ? null : sqlVal;
        this.checkRowCount(rows.length + 1);
        rows.push([key, sqlVal, tStr, atom, myId, parentId, fullkey, pathStr]);
        return myId;
      };

      if (lower === "json_each") {
        if (Array.isArray(target)) {
          target.forEach((item, idx) => {
            toRow(idx, item, null, `${rootPath}[${idx}]`, rootPath);
          });
        } else if (target && typeof target === "object" && !(target instanceof JsonNumber)) {
          for (const [k, item] of (target instanceof JsonObject ? target.entries : Object.entries(target))) {
            yield;
            toRow(k, item, null, `${rootPath}.${pathLabel(k)}`, rootPath);
          }
        } else if (target !== undefined) {
          toRow(null, target, null, rootPath, rootPath);
        }
      } else {
        const walk = (
          node: unknown,
          key: SqlValue,
          parentId: SqlValue,
          fullkey: string,
          pathStr: string
        ) => {
          const myId = toRow(key, node, parentId, fullkey, pathStr);
          if (Array.isArray(node)) {
            node.forEach((child, idx) => {
              walk(child, idx, myId, `${fullkey}[${idx}]`, fullkey);
            });
          } else if (node && typeof node === "object" && !(node instanceof JsonNumber)) {
            for (const [k, child] of (node instanceof JsonObject ? node.entries : Object.entries(node))) {
              walk(child, k, myId, `${fullkey}.${pathLabel(k)}`, fullkey);
            }
          }
        };
        if (target !== undefined) {
          const segment = parseJsonPathSegments(rootPath).at(-1);
          let key: SqlValue = null;
          let parentPath = rootPath;
          if (segment !== undefined) {
            let parentEnd = 0;
            for (let index = 1; index < rootPath.length; index++) {
              if (rootPath[index] === "." || rootPath[index] === "[") parentEnd = index;
              if (rootPath[index] === "." && rootPath[index + 1] === '"') {
                index += 2;
                while (index < rootPath.length && rootPath[index] !== '"') {
                  index += rootPath[index] === "\\" ? 2 : 1;
                }
              }
            }
            parentPath = rootPath.slice(0, parentEnd);
            key = resolveJsonPathSegment(extractByJsonPath(parsed, parentPath), segment, rootPath) ?? null;
          }
          walk(target, key, null, rootPath, parentPath);
        }
      }
      return { columns: cols, rows };
    }

    return { columns: ["value"], rows: [] };
  }

  private splitTopLevelComma(tokens: Token[]): Token[][] {
    const items: Token[][] = [];
    let cur: Token[] = [];
    let d = 0;
    for (const t of tokens) {
      if (t.value === "(") {
        d += 1;
        cur.push(t);
      } else if (t.value === ")") {
        d -= 1;
        cur.push(t);
      } else if (t.value === "," && d === 0) {
        if (cur.length > 0) {
          items.push(cur);
        }
        cur = [];
      } else {
        cur.push(t);
      }
    }
    if (cur.length > 0) {
      items.push(cur);
    }
    return items;
  }

  private parseSelectTarget(itemToks: Token[], windows?: Map<string, WindowSpec>): { expr: ExprNode; alias: string; explicitAlias: boolean } {
    const p = new ExprParser(itemToks, windows);
    const expr = p.parseExpression();
    let alias: string | undefined;
    if (p.matchWord("AS")) {
      alias = itemToks[p.pos]?.value;
    } else if (p.pos < itemToks.length) {
      const rem = itemToks[p.pos];
      if (rem && (rem.type === "word" || rem.type === "ident" || rem.type === "string")) {
        alias = rem.value;
      }
    }
    const explicitAlias = alias !== undefined;
    if (alias === undefined) {
      if (expr.kind === "column") {
        alias = expr.name;
      } else {
        alias = reconstructTokensSql(itemToks);
      }
    }
    return { expr, alias, explicitAlias };
  }

  private containsAggregate(expr: ExprNode): boolean {
    if (expr.kind === "func" && expr.over) return false;
    return isAggregateFunction(expr) || expressionChildren(expr).some((child) => this.containsAggregate(child));
  }

  private *collectWindowExprs(
    expr: ExprNode,
    groupedRows: { representative: Record<string, SqlValue>; group: Record<string, SqlValue>[] }[],
    positionalParams: SqlValue[],
    cteScope: CteScope,
    out: Map<ExprNode, SqlValue[]>
  ): SqlSteps<void> {
    if (expr.kind === "func" && expr.over) {
      out.set(expr, yield* this.evaluateWindowFunc(expr, groupedRows, positionalParams, cteScope));
      return;
    }
    for (const child of expressionChildren(expr)) {
      yield;
      yield* this.collectWindowExprs(child, groupedRows, positionalParams, cteScope, out);
    }
  }

  private *evaluateWindowFunc(
    fnExpr: Extract<ExprNode, { kind: "func" }>,
    groupedRows: { representative: Record<string, SqlValue>; group: Record<string, SqlValue>[] }[],
    positionalParams: SqlValue[],
    cteScope: CteScope
  ): SqlSteps<SqlValue[]> {
    const result: SqlValue[] = new Array(groupedRows.length).fill(null);
    const parsedOver = fnExpr.over!;
    const parsedBounds = parsedOver.frameBounds;
    let frameBounds: { type: "ROWS" | "RANGE" | "GROUPS"; start: number; end: number; exclude?: "CURRENT ROW" | "GROUP" | "TIES" | "NO OTHERS" } | undefined;
    if (parsedBounds) {
      const values: number[] = [];
      for (const [index, bound] of [parsedBounds.start, parsedBounds.end].entries()) {
        if (typeof bound === "number") {
          values.push(bound);
          continue;
        }
        const error = `frame ${index === 0 ? "starting" : "ending"} offset must be a non-negative ${parsedBounds.type === "RANGE" ? "number" : "integer"}`;
        const pending = [bound.expr];
        while (pending.length) {
          yield;
          const node = pending.pop()!;
          if (["column", "star", "func", "subquery", "in_subquery"].includes(node.kind)) throw new Error(error);
          pending.push(...expressionChildren(node));
        }
        const value = applyColumnAffinity(
          yield* this.evalExprSteps(bound.expr, {}, positionalParams, cteScope), "NUMERIC", false
        );
        const numeric = typeof value === "number" || typeof value === "bigint" || value instanceof Number;
        const n = numeric ? Number(value) : NaN;
        if (!Number.isFinite(n) || n < 0 || (parsedBounds.type !== "RANGE" && !Number.isInteger(n))) throw new Error(error);
        values.push(bound.direction * n);
      }
      frameBounds = { ...parsedBounds, start: values[0]!, end: values[1]! };
    }
    const over = { ...parsedOver, frameBounds };
    const partitions = new Map<string, number[]>();
    const collationRow = groupedRows[0]?.representative ?? {};
    const partitionCollations = over.partitionBy.map(expr => this.expressionCollation(expr, collationRow).toUpperCase());
    const orderCollations = over.orderBy.map(ob => this.expressionCollation(ob.expr, collationRow).toUpperCase());
    const keyValue = (value: SqlValue, collation: string): SqlValue => {
      if (typeof value !== "string" && !(value instanceof String)) return value;
      const text = String(value);
      if (collation === "NOCASE") return foldAsciiCase(text);
      if (collation === "RTRIM") {
        let end = text.length;
        while (end > 0 && text[end - 1] === " ") end -= 1;
        return text.slice(0, end);
      }
      return value;
    };

    for (let i = 0; i < groupedRows.length; i += 1) {
      yield;
      const g = groupedRows[i]!;
      const pKey = serializeSqlJson(
        yield* stepMap(over.partitionBy, function* (pe, i) {
          const value = yield* this.evalExprSteps(pe, g.representative, positionalParams, cteScope, { group: g.group });
          return keyValue(value, partitionCollations[i]!);
        }, this),
        false
      );
      const arr = partitions.get(pKey);
      if (arr) {
        arr.push(i);
      } else {
        partitions.set(pKey, [i]);
      }
    }

    const fnUpper = fnExpr.name.toUpperCase();

    for (const indices of partitions.values()) {
      yield;
      if (over.orderBy.length > 0) {
        yield* stepSort(indices, function* (iA, iB) {
          const gA = groupedRows[iA]!;
          const gB = groupedRows[iB]!;
          for (let i = 0; i < over.orderBy.length; i += 1) {
            const ob = over.orderBy[i]!;
            yield;
            const vA = yield* this.evalExprSteps(ob.expr, gA.representative, positionalParams, cteScope, { group: gA.group });
            const vB = yield* this.evalExprSteps(ob.expr, gB.representative, positionalParams, cteScope, { group: gB.group });
            if (ob.nulls && (vA === null) !== (vB === null)) {
              return (vA === null) === (ob.nulls === "FIRST") ? -1 : 1;
            }
            const cmp = compareSqlValues(vA, vB, orderCollations[i]);
            if (cmp !== 0) {
              return ob.desc ? -cmp : cmp;
            }
          }
          return iA - iB;
        }, this);
      }

      const orderPeerKeys = yield* stepMap(indices, function* (idx) {
        const g = groupedRows[idx]!;
        return serializeSqlJson(
          yield* stepMap(over.orderBy, function* (ob, i) {
            const value = yield* this.evalExprSteps(ob.expr, g.representative, positionalParams, cteScope, { group: g.group });
            return keyValue(value, orderCollations[i]!);
          }, this),
          false
        );
      }, this);

      const rangeValues = over.frameBounds?.type === "RANGE" && over.orderBy.length === 1
        ? yield* stepMap(indices, function* (idx) {
          const g = groupedRows[idx]!;
          return yield* this.evalExprSteps(over.orderBy[0]!.expr, g.representative, positionalParams, cteScope, { group: g.group });
        }, this)
        : [];

      const groupStarts: number[] = [];
      if (over.frameBounds?.type === "GROUPS") {
        for (let pos = 0; pos < indices.length; pos += 1) {
          yield;
          if (pos === 0 || orderPeerKeys[pos] !== orderPeerKeys[pos - 1]) groupStarts.push(pos);
        }
      }

      let buckets = 0;
      let currentRank = 1;
      let currentDenseRank = 1;
      let currentPeerEnd = -1;

      for (let pPos = 0; pPos < indices.length; pPos += 1) {
        yield;
        const rowIdx = indices[pPos]!;
        const g = groupedRows[rowIdx]!;
        if (pPos > 0 && orderPeerKeys[pPos] !== orderPeerKeys[pPos - 1]) {
          currentRank = pPos + 1;
          currentDenseRank += 1;
        }

        if (pPos > currentPeerEnd) {
          currentPeerEnd = pPos;
          while (currentPeerEnd + 1 < indices.length && orderPeerKeys[currentPeerEnd + 1] === orderPeerKeys[pPos]) {
            yield;
            currentPeerEnd += 1;
          }
        }

        let frameStart = 0;
        let frameEnd = over.orderBy.length > 0 ? pPos : indices.length - 1;
        if (over.frameBounds?.type === "GROUPS") {
          const startGroup = currentDenseRank - 1 + over.frameBounds.start;
          const endGroup = currentDenseRank - 1 + over.frameBounds.end;
          frameStart = startGroup < 0 ? 0 : (groupStarts[startGroup] ?? indices.length);
          frameEnd = endGroup < 0 ? -1 : (groupStarts[endGroup + 1] ?? indices.length) - 1;
        } else if (over.frameBounds?.type === "ROWS") {
          frameStart = Math.max(0, pPos + over.frameBounds.start);
          frameEnd = Math.min(indices.length - 1, pPos + over.frameBounds.end);
        } else {
          // RANGE boundaries use ordering values; CURRENT ROW includes every peer.
          const bounds = over.frameBounds;
          const current = rangeValues[pPos];
          const numeric = typeof current === "number" || typeof current === "bigint" || current instanceof Number;
          const findBound = function* (offset: number, end: boolean): SqlSteps<number> {
            if (offset === -Infinity) return 0;
            if (offset === Infinity) return indices.length - 1;
            if (!numeric || offset === 0) {
              return end ? currentPeerEnd : currentRank - 1;
            }
            const order = over.orderBy[0]!;
            const delta = order.desc ? -offset : offset;
            const target = typeof current === "bigint" && Number.isInteger(delta)
              ? current + BigInt(delta) : Number(current) + delta;
            let low = 0, high = indices.length;
            while (low < high) {
              yield;
              const mid = Math.floor((low + high) / 2);
              const value = rangeValues[mid]!;
              const cmp = value === null && order.nulls
                ? (order.nulls === "FIRST" ? -1 : 1)
                : compareSqlValues(value, target) * (order.desc ? -1 : 1);
              if (cmp < 0 || (end && cmp === 0)) low = mid + 1;
              else high = mid;
            }
            return end ? low - 1 : low;
          };
          frameStart = bounds ? yield* findBound(bounds.start, false) : 0;
          frameEnd = yield* findBound(bounds?.end ?? (over.orderBy.length ? 0 : Infinity), true);
        }

        if (fnUpper === "ROW_NUMBER") {
          result[rowIdx] = pPos + 1;
        } else if (fnUpper === "RANK") {
          result[rowIdx] = currentRank;
        } else if (fnUpper === "DENSE_RANK") {
          result[rowIdx] = currentDenseRank;
        } else if (fnUpper === "NTILE") {
          if (pPos === 0) {
            buckets = Number(integerPrefix(
              yield* this.evalExprSteps(fnExpr.args[0]!, g.representative, positionalParams, cteScope, { group: g.group })
            ));
            if (buckets <= 0) throw new Error("argument of ntile must be a positive integer");
          }
          const bucketSize = Math.floor(indices.length / buckets);
          const largerBuckets = indices.length % buckets;
          const largerRows = largerBuckets * (bucketSize + 1);
          result[rowIdx] = pPos < largerRows
            ? Math.floor(pPos / (bucketSize + 1)) + 1
            : largerBuckets + Math.floor((pPos - largerRows) / bucketSize) + 1;
        } else if (fnUpper === "PERCENT_RANK") {
          result[rowIdx] = indices.length <= 1 ? 0 : (currentRank - 1) / (indices.length - 1);
        } else if (fnUpper === "CUME_DIST") {
          result[rowIdx] = (currentPeerEnd + 1) / indices.length;
        } else if (fnUpper === "LAG" || fnUpper === "LEAD") {
          const offsetValue = fnExpr.args[1]
            ? yield* this.evalExprSteps(fnExpr.args[1], g.representative, positionalParams, cteScope, { group: g.group })
            : 1;
          const offset = toSqlNumber(offsetValue);
          const defVal = fnExpr.args[2]
            ? yield* this.evalExprSteps(fnExpr.args[2], g.representative, positionalParams, cteScope, { group: g.group })
            : null;
          const targetPos = fnUpper === "LAG" ? pPos - offset : pPos + offset;
          if (offsetValue === null || !Number.isInteger(targetPos) || targetPos < 0 || targetPos >= indices.length) {
            result[rowIdx] = defVal;
          } else {
            const targetG = groupedRows[indices[targetPos]!]!;
            result[rowIdx] = yield* this.evalExprSteps(fnExpr.args[0]!, targetG.representative, positionalParams, cteScope, { group: targetG.group });
          }
        } else {
          const frameIndices: number[] = [];
          for (let pos = frameStart; pos <= frameEnd; pos += 1) {
            yield;
            const exclude = over.frameBounds?.exclude;
            const peer = orderPeerKeys[pos] === orderPeerKeys[pPos];
            if (exclude === "CURRENT ROW" && pos === pPos) continue;
            if (exclude === "GROUP" && peer) continue;
            if (exclude === "TIES" && peer && pos !== pPos) continue;
            frameIndices.push(indices[pos]!);
          }
          if (fnUpper === "FIRST_VALUE") {
            if (frameIndices.length > 0) {
              const firstG = groupedRows[frameIndices[0]!]!;
              result[rowIdx] = yield* this.evalExprSteps(fnExpr.args[0]!, firstG.representative, positionalParams, cteScope, { group: firstG.group });
            }
          } else if (fnUpper === "LAST_VALUE") {
            if (frameIndices.length > 0) {
              const lastG = groupedRows[frameIndices[frameIndices.length - 1]!]!;
              result[rowIdx] = yield* this.evalExprSteps(fnExpr.args[0]!, lastG.representative, positionalParams, cteScope, { group: lastG.group });
            }
          } else if (fnUpper === "NTH_VALUE") {
            const position = applyColumnAffinity(
              yield* this.evalExprSteps(fnExpr.args[1]!, g.representative, positionalParams, cteScope, { group: g.group }),
              "INTEGER", false
            );
            if (typeof position === "bigint" ? position < 1n || position > INT64_MAX
              : typeof position !== "number" || !Number.isInteger(position) || position < 1 || position >= 9223372036854775808) {
              throw new Error("second argument to nth_value must be a positive integer");
            }
            const n = Number(position);
            if (n <= frameIndices.length) {
              const nthG = groupedRows[frameIndices[n - 1]!]!;
              result[rowIdx] = yield* this.evalExprSteps(fnExpr.args[0]!, nthG.representative, positionalParams, cteScope, { group: nthG.group });
            } else {
              result[rowIdx] = null;
            }
          } else {
            // Aggregate window function (SUM, COUNT, AVG, MIN, MAX, etc.)
            const frameRows = yield* stepFlatMap(frameIndices, function* (idx) { yield;
              return groupedRows[idx]!.group;
            }, this);
            const strippedFn: Extract<ExprNode, { kind: "func" }> = { ...fnExpr, over: undefined };
            result[rowIdx] = yield* this.evalAggregateFunction(
              strippedFn,
              frameRows,
              positionalParams,
              cteScope
            );
          }
        }
      }
    }

    return result;
  }

  private *evalAggregateFunction(
    expr: Extract<ExprNode, { kind: "func" }>,
    group: Record<string, SqlValue>[],
    positionalParams: SqlValue[],
    cteScope: CteScope,
    representative?: { representative: Record<string, SqlValue> }
  ): SqlSteps<SqlValue> {
    const u = expr.name.toUpperCase();
    let filteredGroup = group;
    if (expr.filterWhere) {
      filteredGroup = yield* stepFilter(group, function* (r) {
        return isTruthy(
          yield* this.evalExprSteps(expr.filterWhere!, r, positionalParams, cteScope)
        );
      }, this);
    }

    if (expr.orderBy?.length) {
      const orderBy = expr.orderBy;
      const collations = orderBy.map(order => this.expressionCollation(order.expr, filteredGroup[0] ?? {}));
      const rows = yield* stepMap(filteredGroup, function* (row) {
        const keys = yield* stepMap(orderBy, function* (order) {
          return yield* this.evalExprSteps(order.expr, row, positionalParams, cteScope);
        }, this);
        return { row, keys };
      }, this);
      yield* stepSort(rows, function* (a, b) {
        for (let i = 0; i < orderBy.length; i += 1) {
          yield;
          const order = orderBy[i]!;
          const left = a.keys[i]!;
          const right = b.keys[i]!;
          if (order.nulls && (left === null) !== (right === null)) {
            return (left === null) === (order.nulls === "FIRST") ? -1 : 1;
          }
          const comparison = compareSqlValues(left, right, collations[i]);
          if (comparison !== 0) return order.desc ? -comparison : comparison;
        }
        return 0;
      }, this);
      filteredGroup = rows.map(({ row }) => row);
    }

    if (u === "COUNT" && (expr.star || expr.args.length === 0)) {
      return filteredGroup.length;
    }

    if (u === "JSON_GROUP_OBJECT") {
      const entries: string[] = [];
      for (const r of filteredGroup) {
        yield;
        const k = yield* this.evalExprSteps(expr.args[0]!, r, positionalParams, cteScope);
        const v = yield* this.evalExprSteps(expr.args[1]!, r, positionalParams, cteScope);
        if (k !== null && k !== undefined) {
          entries.push(`${JSON.stringify(toSqlString(k))}:${serializeSqlJson(v)}`);
        }
      }
      return new JsonText(`{${entries.join(",")}}`);
    }

    if (u === "MIN" || u === "MAX") {
      const collation = this.expressionCollation(expr.args[0]!, filteredGroup[0] ?? {});
      let extreme: SqlValue = null;
      for (const row of filteredGroup) {
        yield;
        const value = yield* this.evalExprSteps(expr.args[0]!, row, positionalParams, cteScope);
        if (value === null || value === undefined) continue;
        const comparison = compareSqlValues(value, extreme, collation);
        if (extreme === null || (u === "MIN" ? comparison < 0 : comparison > 0)) {
          extreme = value;
          if (representative) representative.representative = row;
        }
      }
      return extreme;
    }

    let vals = yield* stepMap(filteredGroup, function* (r) {
      return expr.args[0]
        ? yield* this.evalExprSteps(expr.args[0], r, positionalParams, cteScope)
        : null;
    }, this);

    if (expr.distinct && expr.args[0]) {
      const collation = this.expressionCollation(expr.args[0], filteredGroup[0] ?? {}).toUpperCase();
      const seen = new Set<string>();
      vals = yield* stepFilter(vals, function* (v) { yield;
        let key = v;
        if (typeof v === "string" || v instanceof String) {
          const text = String(v);
          if (collation === "NOCASE") key = foldAsciiCase(text);
          if (collation === "RTRIM") {
            let end = text.length;
            while (end > 0 && text[end - 1] === " ") end -= 1;
            key = text.slice(0, end);
          }
        }
        const k = serializeSqlJson(key, false);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }, this);
    }

    if (u === "JSON_GROUP_ARRAY") {
      return new JsonText(serializeSqlJson(vals));
    }

    const activeVals = vals.filter((v): v is Exclude<SqlValue, null> => v !== null && v !== undefined);
    if (u === "COUNT") return activeVals.length;

    if (u === "SUM") {
      if (activeVals.length === 0) {
        return null;
      }
      let exact = 0n;
      let realSum: number | undefined;
      for (const value of activeVals) {
        yield;
        const numeric = arithmeticNumber(value);
        if (realSum !== undefined) {
          realSum += Number(numeric);
        } else if (numeric instanceof Number || !Number.isInteger(Number(numeric))) {
          realSum = Number(exact) + Number(numeric);
        } else {
          exact += integerPrefix(numeric);
          if (exact < INT64_MIN || exact > INT64_MAX) throw new Error("stepping, integer overflow");
        }
      }
      return realSum === undefined ? integerResult(exact) : new Number(realSum);
    }
    if (u === "TOTAL") {
      return new Number(
        yield* stepReduce(
          activeVals,
          function* (sum, v) { yield;
            return sum + toSqlNumber(v);
          },
          0.0
        , this)
      );
    }
    if (u === "AVG") {
      if (activeVals.length === 0) {
        return null;
      }
      const sum = yield* stepReduce(
        activeVals,
        function* (s, v) { yield;
          return s + toSqlNumber(v);
        },
        0
      , this);
      return new Number(sum / activeVals.length);
    }
    if (u === "GROUP_CONCAT" || u === "STRING_AGG") {
      if (activeVals.length === 0) {
        return null;
      }
      const sep = expr.args[1]
        ? toSqlString(
            yield* this.evalExprSteps(
              expr.args[1],
              filteredGroup[0] ?? {},
              positionalParams,
              cteScope
            )
          )
        : ",";
      return activeVals
        .map((v) => {
          return toSqlString(v);
        })
        .join(sep);
    }

    return null;
  }

  private bindRenamedColumn(column: Extract<ExprNode, {kind: "column"}>, row: Record<string, SqlValue>): void {
    const rename = this.columnRename!;
    const name = column.name.toLowerCase();
    for (const scope of [row, ...this.outerRows.slice().reverse()]) {
      const binding = rename.scopes.get(scope);
      if (!binding) continue;
      const alias = !column.table && binding.aliases?.has(name);
      if (alias && binding.preferAliases) return;
      const sources = binding.sources.filter(source => column.table
        ? source.tableAlias.toLowerCase() === column.table.toLowerCase()
        : !source.hidden?.has(name));
      const matches = sources.filter(source => source.columns.some(col => col.toLowerCase() === name));
      if (matches.length > 1) throw new Error(`ambiguous column name: ${column.table ? column.table + "." : ""}${column.name}`);
      if (matches.length) {
        if (matches[0]!.table === rename.table && name === rename.column && column.token) rename.references.add(column.token);
        return;
      }
      if (alias) return;
      // A local qualifier shadows the same qualifier in outer queries.
      if (column.table && sources.length) break;
    }
    // Freeze SQLite's double-quoted string fallback before the new column name
    // could turn the same token into a column reference.
    if (column.doubleQuoted && !column.table && column.token) rename.literals.add(column.token);
  }

  private *validateColumns(
    node: unknown,
    scope: Record<string, SqlValue>,
    positionalParams: SqlValue[],
    cteScope: CteScope
  ): SqlSteps<void> {
    if (!node || typeof node !== "object") return;
    if ("kind" in node && node.kind === "binary" && (node as Extract<ExprNode, { kind: "binary" }>).op === "MATCH") {
      const match = node as Extract<ExprNode, { kind: "binary" }>;
      this.ftsValues(match.left, scope);
      if (match.right.kind === "literal" || match.right.kind === "param") {
        const query = yield* this.evalExprSteps(match.right, scope, positionalParams, cteScope);
        yield* ftsTokens(toSqlString(query), true);
      }
      yield* this.validateColumns(match.right, scope, positionalParams, cteScope);
      return;
    }
    if ("kind" in node && node.kind === "func" && (node as Extract<ExprNode, { kind: "func" }>).name.toUpperCase() === "RAISE") {
      const fn = node as Extract<ExprNode, { kind: "func" }>;
      for (const arg of fn.args.slice(1)) {
        yield* this.validateColumns(arg, scope, positionalParams, cteScope);
      }
      return;
    }
    if ("kind" in node && node.kind === "column") {
      const column = node as Extract<ExprNode, { kind: "column" }>;
      if (this.columnRename) this.bindRenamedColumn(column, scope);
      this.lookupColInRow(scope, column.table, column.name, column.doubleQuoted);
      return;
    }
    if ("kind" in node && (node.kind === "subquery" || node.kind === "in_subquery")) {
      const subquery = node as Extract<ExprNode, { kind: "subquery" | "in_subquery" }>;
      const preparing = this.preparing;
      this.preparing = true;
      this.outerRows.push(scope);
      try {
        const result = yield* this.executeStatementSteps(
          subquery.kind === "subquery" ? subquery.sql : subquery.subquerySql,
          positionalParams,
          cteScope,
          subquery.tokens
        );
        if (subquery.kind === "subquery" && !subquery.exists && result) {
          this.subqueryTypes.set(subquery, this.resultMetadata.get(result)?.columns[0]?.type ?? "");
        }
        const width = subquery.kind === "in_subquery" && subquery.expr.kind === "row"
          ? subquery.expr.items.length : 1;
        if (
          !(subquery.kind === "subquery" && subquery.exists) &&
          result &&
          result.columns.length !== width
        ) {
          throw new Error(`sub-select returns ${result.columns.length} columns - expected ${width}`);
        }
      } finally {
        this.outerRows.pop();
        this.preparing = preparing;
      }
    }
    for (const child of Object.values(node)) {
      yield;
      yield* this.validateColumns(child, scope, positionalParams, cteScope);
    }
  }

  private ftsValues(expr: ExprNode, row: Record<string, SqlValue>): SqlValue[] {
    if (expr.kind !== "column") throw new Error("MATCH requires an FTS5 table or column");
    const tables = (row as unknown as { __tables?: Record<string, Record<string, SqlValue>> }).__tables ?? {};
    const bindings = (row as unknown as { __fts?: Record<string, TableDef> }).__fts;
    if (bindings) {
      for (const [alias, table] of Object.entries(bindings)) {
        if (!expr.table && table.name.toLowerCase() === expr.name.toLowerCase()) {
          return table.columns.map((column) => this.lookupColInRow(row, alias, column.name));
        }
        if ((!expr.table || expr.table.toLowerCase() === alias.toLowerCase()) &&
            table.columns.some((column) => column.name.toLowerCase() === expr.name.toLowerCase())) {
          return [this.lookupColInRow(row, expr.table, expr.name)];
        }
      }
      throw new Error("MATCH requires an FTS5 table or column");
    }
    const table = this.findTable(expr.name);
    if (!expr.table && table?.fts5) {
      const source = Object.entries(tables).find(([, data]) => this.rowTables.get(data) === table);
      if (source) return table.columns.map((column) => this.lookupColInRow(row, source[0], column.name));
    }
    const value = this.lookupColInRow(row, expr.table, expr.name);
    for (const [name, data] of Object.entries(tables)) {
      const candidate = this.rowTables.get(data);
      if (!candidate?.fts5) continue;
      if (expr.table && name.toLowerCase() !== expr.table.toLowerCase()) continue;
      if (candidate.columns.some((column) => column.name.toLowerCase() === expr.name.toLowerCase())) return [value];
    }
    throw new Error("MATCH requires an FTS5 table or column");
  }

  private lookupColInRow(
    row: Record<string, SqlValue>,
    table: string | undefined,
    name: string,
    doubleQuoted = false
  ): SqlValue {
    const tables = (row as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
    const sources = (row as any).__sources as Record<string, SqlValue>[] | undefined;
    const rowids = (row as any).__rowids as Record<string, SqlValue> | undefined;
    const lowerName = name.toLowerCase();

    if (lowerName === "rowid" || lowerName === "_rowid_" || lowerName === "oid") {
      if (!table && name in row && !name.startsWith("__")) {
        return row[name]!;
      }
      if (table) {
        const exact = `${table}.${name}`;
        if (exact in row) return row[exact]!;
        if (tables) {
          let td = tables[table];
          if (!td) {
            const lt = table.toLowerCase();
            for (const tk in tables) {
              if (tk.toLowerCase() === lt) { td = tables[tk]; break; }
            }
          }
          if (td) {
            if (name in td) return td[name]!;
            for (const k in td) {
              if (k.toLowerCase() === lowerName) return td[k]!;
            }
          }
        }
        if (rowids) {
          if (table in rowids) return rowids[table]!;
          const lt = table.toLowerCase();
          for (const tk in rowids) {
            if (tk.toLowerCase() === lt) return rowids[tk]!;
          }
        }
        const tableRowidKey = table + ".rowid";
        if (tableRowidKey in row) return row[tableRowidKey]!;
      } else {
        if (sources) {
          for (let i = 0; i < sources.length; i++) {
            const s = sources[i]!;
            if (name in s) return s[name]!;
            for (const k in s) {
              if (k.toLowerCase() === lowerName) return s[k]!;
            }
          }
        }
        for (const k in row) {
          if (!k.startsWith("__") && k.toLowerCase() === lowerName) return row[k]!;
        }
        if ("__rowid" in row) return row.__rowid!;
      }
    }

    if (table) {
      if (tables) {
        let td = tables[table];
        if (!td) {
          const lt = table.toLowerCase();
          for (const tk in tables) {
            if (tk.toLowerCase() === lt) {
              td = tables[tk];
              break;
            }
          }
        }
        if (td) {
          if (name in td) return td[name] ?? null;
          for (const k in td) {
            if (k.toLowerCase() === lowerName) return td[k] ?? null;
          }
        }
      }
      const exact = `${table}.${name}`;
      if (exact in row) {
        return row[exact]!;
      }
      const lowerExact = exact.toLowerCase();
      for (const k in row) {
        if (k.startsWith("__")) continue;
        if (k.toLowerCase() === lowerExact) {
          return row[k]!;
        }
      }
    } else {
      if (name in row && !name.startsWith("__")) {
        return row[name]!;
      }
      if (sources) {
        let found: SqlValue | undefined;
        for (let i = 0; i < sources.length; i++) {
          const src = sources[i]!;
          if (name in src) {
            const v = src[name] ?? null;
            if (found === undefined || found === null) found = v;
            if (found !== null && found !== undefined) return found;
          }
        }
        if (found !== undefined) return found;
        for (let i = 0; i < sources.length; i++) {
          const src = sources[i]!;
          for (const k in src) {
            if (k.toLowerCase() === lowerName) {
              const v = src[k] ?? null;
              if (found === undefined || found === null) found = v;
              if (found !== null && found !== undefined) return found;
            }
          }
        }
        if (found !== undefined) return found;
      }
      for (const k in row) {
        if (k.startsWith("__")) continue;
        if (k.toLowerCase() === lowerName || k.toLowerCase().endsWith(`.${lowerName}`)) {
          return row[k]!;
        }
      }
    }

    for (let i = this.outerRows.length - 1; i >= 0; i -= 1) {
      const outer = this.outerRows[i]!;
      const outerTables = (outer as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
      const outerSources = (outer as any).__sources as Record<string, SqlValue>[] | undefined;
      if (table && outerTables) {
        const lt = table.toLowerCase();
        for (const tk in outerTables) {
          if (tk.toLowerCase() === lt) {
            const td = outerTables[tk]!;
            if (name in td) return td[name] ?? null;
            for (const k in td) {
              if (k.toLowerCase() === lowerName) return td[k] ?? null;
            }
          }
        }
      } else if (!table && outerSources) {
        for (let s = 0; s < outerSources.length; s++) {
          const src = outerSources[s]!;
          if (name in src) return src[name] ?? null;
          for (const k in src) {
            if (k.toLowerCase() === lowerName) return src[k] ?? null;
          }
        }
      }
      const key = Object.keys(outer).find((key) =>
        !key.startsWith("__") && (
          table
            ? key.toLowerCase() === `${table}.${name}`.toLowerCase()
            : key.toLowerCase() === lowerName
        )
      );
      if (key !== undefined) return outer[key]!;
    }
    if (doubleQuoted && !table) return name;
    throw new Error(`in prepare, no such column: ${table ? `${table}.` : ""}${name}`);
  }

  private resolveBooleanLiteral(expr: ExprNode, row: Record<string, SqlValue>): ExprNode {
    if (expr.kind !== "literal" || !expr.booleanLiteral) return expr;
    const name = expr.value === 1 ? "true" : "false";
    for (const scope of [row, ...this.outerRows]) {
      const sources = (scope as any).__sources as Record<string, SqlValue>[] | undefined;
      for (const source of [scope, ...sources ?? []]) {
        const table = this.rowTables.get(source);
        if (table && "name" in table && table.columns.some(column => column.name.toLowerCase() === name)) {
          return {kind: "column", name};
        }
      }
    }
    return expr;
  }

  private *evalScalarSql(
    sql: string,
    row: Record<string, SqlValue>,
    positionalParams: SqlValue[]
  ): SqlSteps<SqlValue> {
    return yield* this.evalExprSteps(parseExprSql(sql), row, positionalParams);
  }

  public evalExpr(
    expr: ExprNode,
    row: Record<string, SqlValue>,
    positionalParams: SqlValue[],
    cteScope: CteScope = new Map()
  ): SqlValue {
    return runSynchronously(this.evalExprSteps(expr, row, positionalParams, cteScope));
  }

  private *evalExprSteps(
    expr: ExprNode,
    row: Record<string, SqlValue>,
    positionalParams: SqlValue[],
    cteScope: CteScope = new Map(),
    evaluation?: ExprEvaluation
  ): SqlSteps<SqlValue> {
    if (evaluation?.window?.results.has(expr)) {
      return evaluation.window.results.get(expr)![evaluation.window.rowIdx] ?? null;
    }
    expr = this.resolveBooleanLiteral(expr, row);
    switch (expr.kind) {
      case "literal":
        return expr.value;
      case "column":
        return this.lookupColInRow(row, expr.table, expr.name, expr.doubleQuoted);
      case "star":
        return null;
      case "param": {
        if (expr.index - 1 in positionalParams) return positionalParams[expr.index - 1] ?? null;
        const name = expr.name === "?" ? `?${expr.index}` : expr.name;
        return this.parameters.get(name) ??
          this.parameters.get(name.startsWith("?") ? String(expr.index) : name.slice(1)) ?? null;
      }
      case "collate":
        return yield* this.evalExprSteps(expr.expr, row, positionalParams, cteScope, evaluation);
      case "unary":
        return this.applyUnary(
          expr.op,
          yield* this.evalExprSteps(expr.expr, row, positionalParams, cteScope, evaluation)
        );
      case "row":
        throw new Error("row value misused");
      case "binary": {
        if (expr.left.kind === "row" || expr.right.kind === "row") {
          if (expr.left.kind !== "row" || expr.right.kind !== "row"
            || expr.left.items.length !== expr.right.items.length
            || !["=", "==", "!=", "<>", "<", "<=", ">", ">=", "IS", "IS NOT"].includes(expr.op)) {
            throw new Error("row value misused");
          }
          const equality = ["=", "==", "!=", "<>", "IS", "IS NOT"].includes(expr.op);
          const identity = expr.op === "IS" || expr.op === "IS NOT";
          let unknown = false;
          for (let i = 0; i < expr.left.items.length; i++) {
            yield;
            const left = expr.left.items[i]!;
            const right = expr.right.items[i]!;
            const l = yield* this.evalExprSteps(left, row, positionalParams, cteScope, evaluation);
            const r = yield* this.evalExprSteps(right, row, positionalParams, cteScope, evaluation);
            const collation = this.expressionCollation({ kind: "binary", op: expr.op, left, right }, row,
              this.expressionCollation(left, row, this.expressionCollation(right, row)));
            const equal = this.applyComparison(identity ? "IS" : "=", left, right, l, r, row, collation);
            if (equal === null) {
              if (!equality) return null;
              unknown = true;
            } else if (equal === 0) {
              return this.applyComparison(expr.op, left, right, l, r, row, collation);
            }
          }
          return unknown ? null : this.applyBinary(expr.op, 0, 0);
        }
        if (expr.op === "MATCH") {
          const values = this.ftsValues(expr.left, row);
          const query = yield* this.evalExprSteps(expr.right, row, positionalParams, cteScope, evaluation);
          const terms = yield* ftsTokens(toSqlString(query), true);
          const words = new Set<string>();
          for (const value of values) {
            yield;
            for (const word of yield* ftsTokens(toSqlString(value), false)) words.add(word);
          }
          return terms.every((term) => words.has(term)) ? 1 : 0;
        }
        if (expr.op === "AND") {
          const l = yield* this.evalExprSteps(expr.left, row, positionalParams, cteScope, evaluation);
          if (l !== null && !isTruthy(l)) {
            return 0;
          }
          const r = yield* this.evalExprSteps(expr.right, row, positionalParams, cteScope, evaluation);
          if (r !== null && !isTruthy(r)) {
            return 0;
          }
          if (l === null || r === null) {
            return null;
          }
          return 1;
        }
        if (expr.op === "OR") {
          const l = yield* this.evalExprSteps(expr.left, row, positionalParams, cteScope, evaluation);
          if (l !== null && isTruthy(l)) {
            return 1;
          }
          const r = yield* this.evalExprSteps(expr.right, row, positionalParams, cteScope, evaluation);
          if (r !== null && isTruthy(r)) {
            return 1;
          }
          if (l === null || r === null) {
            return null;
          }
          return 0;
        }
        const collation = this.expressionCollation(expr, row,
          this.expressionCollation(expr.left, row, this.expressionCollation(expr.right, row)));
        const l = yield* this.evalExprSteps(expr.left, row, positionalParams, cteScope, evaluation);
        if (expr.op === "IS" || expr.op === "IS NOT") {
          let right: ExprNode = expr.right;
          while (right.kind === "collate") right = right.expr;
          right = this.resolveBooleanLiteral(right, row);
          if (right.kind === "literal" && right.booleanLiteral) {
            const truth = isTruthy(l instanceof Uint8Array ? toSqlString(l) : l);
            const matches = l !== null && truth === (right.value === 1);
            return matches !== (expr.op === "IS NOT") ? 1 : 0;
          }
        }
        if (
          (expr.op === "LIKE" || expr.op === "GLOB") &&
          expr.right.kind === "func" &&
          expr.right.name === "__like_escape__"
        ) {
          const pat = yield* this.evalExprSteps(
            expr.right.args[0]!,
            row,
            positionalParams,
            cteScope,
            evaluation
          );
          const esc = yield* this.evalExprSteps(
            expr.right.args[1]!,
            row,
            positionalParams,
            cteScope,
            evaluation
          );
          if (esc === null) {
            return null;
          }
          const escapeChar = likeEscape(esc);
          if (l === null || pat === null) return null;
          return matchLike(toSqlString(l), toSqlString(pat), expr.op === "LIKE", escapeChar)
            ? 1
            : 0;
        }
        const r = yield* this.evalExprSteps(expr.right, row, positionalParams, cteScope, evaluation);
        if (["=", "==", "!=", "<>", "<", "<=", ">", ">=", "IS", "IS NOT"].includes(expr.op)) {
          return this.applyComparison(expr.op, expr.left, expr.right, l, r, row, collation);
        }
        return this.applyBinary(expr.op, l, r, collation);
      }
      case "between": {
        const v = yield* this.evalExprSteps(expr.expr, row, positionalParams, cteScope, evaluation);
        const lo = yield* this.evalExprSteps(expr.low, row, positionalParams, cteScope, evaluation);
        const hi = yield* this.evalExprSteps(expr.high, row, positionalParams, cteScope, evaluation);
        // BETWEEN is (v >= lo) AND (v <= hi): false dominates NULL.
        const comparisons = ([[">=", expr.low, lo], ["<=", expr.high, hi]] as const).map(([op, right, value]) => {
          const collation = this.expressionCollation({kind: "binary", op, left: expr.expr, right}, row,
            this.expressionCollation(expr.expr, row, this.expressionCollation(right, row)));
          return this.applyComparison(op, expr.expr, right, v, value, row, collation);
        });
        const inside = comparisons.includes(0) ? false : comparisons.includes(null) ? null : true;
        return inside === null ? null : (expr.not ? !inside : inside) ? 1 : 0;
      }
      case "in_list": {
        const v = yield* this.evalExprSteps(expr.expr, row, positionalParams, cteScope, evaluation);
        const collation = this.expressionCollation(expr.expr, row);
        if (v === null) {
          return expr.list.length === 0 ? (expr.not ? 1 : 0) : null;
        }
        let sawNull = false;
        for (const item of expr.list) {
          yield;
          const iv = yield* this.evalExprSteps(item, row, positionalParams, cteScope, evaluation);
          if (iv === null) {
            sawNull = true;
          } else if (this.applyComparison("=", expr.expr, {kind: "literal", value: iv}, v, iv, row, collation) === 1) {
            return expr.not ? 0 : 1;
          }
        }
        if (sawNull) {
          return null;
        }
        return expr.not ? 1 : 0;
      }
      case "in_subquery": {
        const items = expr.expr.kind === "row" ? expr.expr.items : [expr.expr];
        const values: SqlValue[] = [];
        const collations = items.map((item) => this.expressionCollation(item, row, ""));
        for (const item of items) {
          yield;
          values.push(yield* this.evalExprSteps(item, row, positionalParams, cteScope, evaluation));
        }
        this.outerRows.push(row);
        let res: QueryResultSet;
        try {
          res = (yield* this.executeStatementSteps(
            expr.subquerySql,
            positionalParams,
            cteScope,
            expr.tokens
          )) ?? { columns: [], rows: [] };
        } finally {
          this.outerRows.pop();
        }
        if (res.columns.length !== items.length)
          throw new Error(`sub-select returns ${res.columns.length} columns - expected ${items.length}`);
        let sawNull = false;
        for (const r of res.rows) {
          yield;
          let matched = true;
          let unknown = false;
          for (let i = 0; i < values.length; i++) {
            yield;
            let left: SqlValue = values[i] ?? null, right: SqlValue = r[i] ?? null;
            const leftAffinity = this.expressionAffinity(items[i]!, row);
            const rightAffinity = columnAffinity(this.resultMetadata.get(res)?.columns[i]?.type ?? "");
            const rightNumeric = rightAffinity !== "TEXT" && rightAffinity !== "BLOB";
            if (leftAffinity === "NUMERIC" && !rightNumeric) right = applyColumnAffinity(right, "NUMERIC", false);
            else if (rightNumeric && leftAffinity !== "NUMERIC") left = applyColumnAffinity(left, "NUMERIC", false);
            else if (leftAffinity === "TEXT" && rightAffinity === "BLOB") right = applyColumnAffinity(right, "TEXT", false);
            else if (rightAffinity === "TEXT" && leftAffinity === undefined) left = applyColumnAffinity(left, "TEXT", false);
            const collation = collations[i] || this.resultMetadata.get(res)?.columns[i]?.collate || "BINARY";
            const equal = left === null || right === null ? null : compareSqlValues(left, right, collation) === 0;
            if (equal === false) {
              matched = false;
              break;
            }
            if (equal === null) unknown = true;
          }
          if (matched) {
            if (!unknown) return expr.not ? 0 : 1;
            sawNull = true;
          }
        }
        if (sawNull) {
          return null;
        }
        return expr.not ? 1 : 0;
      }
      case "is_null": {
        const v = yield* this.evalExprSteps(expr.expr, row, positionalParams, cteScope, evaluation);
        return (expr.not ? v !== null : v === null) ? 1 : 0;
      }
      case "case": {
        const baseVal = expr.base
          ? yield* this.evalExprSteps(expr.base, row, positionalParams, cteScope, evaluation)
          : undefined;
        for (const b of expr.branches) {
          yield;
          const wVal = yield* this.evalExprSteps(b.when, row, positionalParams, cteScope, evaluation);
          const matched = expr.base ? sqlEquals(baseVal ?? null, wVal) === true : isTruthy(wVal);
          if (matched) {
            return yield* this.evalExprSteps(b.then, row, positionalParams, cteScope, evaluation);
          }
        }
        return expr.elseExpr
          ? yield* this.evalExprSteps(expr.elseExpr, row, positionalParams, cteScope, evaluation)
          : null;
      }
      case "cast": {
        const v = yield* this.evalExprSteps(expr.expr, row, positionalParams, cteScope, evaluation);
        return this.applyCast(v, expr.targetType);
      }
      case "subquery": {
        this.outerRows.push(row);
        let res: QueryResultSet;
        try {
          res = (yield* this.executeStatementSteps(expr.sql, positionalParams, cteScope, expr.tokens)) ?? {
            columns: [],
            rows: []
          };
        } finally {
          this.outerRows.pop();
        }
        if (expr.exists) {
          const has = res.rows.length > 0;
          return (expr.notExists ? !has : has) ? 1 : 0;
        }
        if (res.columns.length !== 1)
          throw new Error(`sub-select returns ${res.columns.length} columns - expected 1`);
        this.subqueryTypes.set(expr, this.resultMetadata.get(res)?.columns[0]?.type ?? "");
        return res.rows[0]?.[0] ?? null;
      }
      case "func": {
        if (evaluation && isAggregateFunction(expr)) {
          return yield* this.evalAggregateFunction(expr, evaluation.group, positionalParams, cteScope);
        }
        const u = expr.name.toUpperCase();
        if (u === "RAISE") {
          const rawMode = expr.args[0];
          const mode =
            rawMode?.kind === "column"
              ? rawMode.name.toUpperCase()
              : String(
                  yield* this.evalExprSteps(rawMode!, row, positionalParams, cteScope, evaluation)
                ).toUpperCase();
          if (mode === "IGNORE") {
            throw new SqliteRaiseError("RAISE(IGNORE)", mode);
          }
          const msg = expr.args[1]
            ? toSqlString(
                yield* this.evalExprSteps(expr.args[1], row, positionalParams, cteScope, evaluation)
              )
            : mode;
          throw new SqliteRaiseError(msg, mode);
        }
        if (u === "COALESCE" || u === "IFNULL") {
          for (const a of expr.args) {
            yield;
            const v = yield* this.evalExprSteps(a, row, positionalParams, cteScope, evaluation);
            if (v !== null && v !== undefined) {
              return v;
            }
          }
          return null;
        }
        if (u === "IIF" || u === "IF") {
          for (let i = 0; i + 1 < expr.args.length; i += 2) {
            const cond = yield* this.evalExprSteps(
              expr.args[i]!, row, positionalParams, cteScope, evaluation
            );
            if (isTruthy(cond instanceof Uint8Array ? toSqlString(cond) : cond)) {
              return yield* this.evalExprSteps(
                expr.args[i + 1]!, row, positionalParams, cteScope, evaluation
              );
            }
          }
          return expr.args.length % 2 === 1
            ? yield* this.evalExprSteps(expr.args.at(-1)!, row, positionalParams, cteScope, evaluation)
            : null;
        }
        const args = yield* stepMap(expr.args, function* (a) {
          return yield* this.evalExprSteps(a, row, positionalParams, cteScope, evaluation);
        }, this);
        if (u === "NULLIF") {
          // SQLite uses the first argument that defines a collation, left to right.
          const collation = expr.args.map(arg => this.expressionCollation(arg, row, ""))
            .find(Boolean) || "BINARY";
          const first = args[0] ?? null;
          return compareSqlValues(first, args[1] ?? null, collation) === 0 ? null : first;
        }
        return yield* this.evalScalarFunction(expr.name, args);
      }
    }
  }

  private expressionCollation(expr: ExprNode, row: Record<string, SqlValue>, fallback = "BINARY"): string {
    // Explicit COLLATE anywhere in an expression takes precedence over a column.
    const explicit = (node: ExprNode): string | undefined => {
      if (node.kind === "collate") return node.collation;
      for (const child of expressionChildren(node)) {
        const collation = explicit(child);
        if (collation !== undefined) return collation;
      }
      return undefined;
    };
    const collation = explicit(expr);
    if (collation !== undefined) return collation;
    while (expr.kind === "cast" || (expr.kind === "unary" && expr.op === "+")) expr = expr.expr;
    expr = this.resolveBooleanLiteral(expr, row);
    if (expr.kind !== "column") return fallback;
    const columnName = expr.name.toLowerCase();
    const tables = (row as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
    const sources = expr.table
      ? Object.entries(tables ?? {}).filter(([name]) => name.toLowerCase() === expr.table!.toLowerCase()).map(([, data]) => data)
      : ((row as any).__sources as Record<string, SqlValue>[] | undefined) ?? [];
    for (const source of this.rowTables.has(row) || sources.length === 0 ? [row, ...sources] : sources) {
      const column = this.rowTables.get(source)?.columns.find(column => column.name.toLowerCase() === columnName);
      if (column) return column.collate ?? "BINARY";
    }
    return fallback;
  }

  private expressionDeclaredType(expr: ExprNode, row: Record<string, SqlValue>): string | undefined {
    if (expr.kind === "collate") return this.expressionDeclaredType(expr.expr, row);
    if (expr.kind === "subquery" && !expr.exists) return this.subqueryTypes.get(expr);
    expr = this.resolveBooleanLiteral(expr, row);
    let type: string | undefined;
    if (expr.kind === "cast") {
      type = expr.targetType;
    } else if (expr.kind === "column") {
      for (const scope of [row, ...this.outerRows.slice().reverse()]) {
        const tables = (scope as any).__tables as Record<string, Record<string, SqlValue>> | undefined;
        const sources = expr.table
          ? Object.entries(tables ?? {}).filter(([name]) => name.toLowerCase() === expr.table!.toLowerCase()).map(([, data]) => data)
          : ((scope as any).__sources as Record<string, SqlValue>[] | undefined) ?? [];
        for (const source of this.rowTables.has(scope) || sources.length === 0 ? [scope, ...sources] : sources) {
          const key = expr.table && source === scope ? `${expr.table}.${expr.name}` : expr.name;
          if (!Object.keys(source).some(name => name.toLowerCase() === key.toLowerCase())) continue;
          const table = this.rowTables.get(source);
          const column = table?.columns.find(column => column.name.toLowerCase() === expr.name.toLowerCase());
          type = column?.type;
          if (!column && table && ["rowid", "_rowid_", "oid"].includes(expr.name.toLowerCase())) type = "INTEGER";
          break;
        }
        if (type !== undefined) break;
      }
    }
    return type;
  }

  private expressionAffinity(expr: ExprNode, row: Record<string, SqlValue>): "NUMERIC" | "TEXT" | undefined {
    const type = this.expressionDeclaredType(expr, row);
    if (type === undefined) return undefined;
    const affinity = columnAffinity(type);
    return affinity === "BLOB" ? undefined : affinity === "TEXT" ? "TEXT" : "NUMERIC";
  }

  private applyUnary(op: string, v: SqlValue): SqlValue {
    if (op === "NOT") {
      if (v === null) {
        return null;
      }
      return isTruthy(v) ? 0 : 1;
    }
    if (v === null) {
      return null;
    }
    if (op === "-") {
      return typeof v === "bigint" ? integerResult(-v) : v instanceof Number ? new Number(-v.valueOf()) : -toSqlNumber(v);
    }
    if (op === "+") {
      return v;
    }
    if (op === "~") {
      return integerResult(BigInt.asIntN(64, ~integerPrefix(v)));
    }
    return v;
  }

  private applyComparison(
    op: string, left: ExprNode, right: ExprNode, l: SqlValue, r: SqlValue,
    row: Record<string, SqlValue>, collation: string
  ): SqlValue {
    const leftAffinity = this.expressionAffinity(left, row);
    const rightAffinity = this.expressionAffinity(right, row);
    if (leftAffinity === "NUMERIC" && rightAffinity !== "NUMERIC") r = applyColumnAffinity(r, "NUMERIC", false);
    else if (rightAffinity === "NUMERIC" && leftAffinity !== "NUMERIC") l = applyColumnAffinity(l, "NUMERIC", false);
    else if (leftAffinity === "TEXT" && rightAffinity === undefined) r = applyColumnAffinity(r, "TEXT", false);
    else if (rightAffinity === "TEXT" && leftAffinity === undefined) l = applyColumnAffinity(l, "TEXT", false);
    return this.applyBinary(op, l, r, collation);
  }

  private applyBinary(op: string, l: SqlValue, r: SqlValue, collation = "BINARY"): SqlValue {
    if (op === "IS") {
      return compareSqlValues(l, r, collation) === 0 ? 1 : 0;
    }
    if (op === "IS NOT") {
      return compareSqlValues(l, r, collation) !== 0 ? 1 : 0;
    }
    if (op === "->" || op === "->>") {
      if (l === null || r === null) {
        return null;
      }
      const parsed = parseSqlJson(jsonDocumentText(l));
      try {
        let extracted: unknown;
        if (typeof r === "bigint" || (typeof r === "number" && Number.isInteger(r))) {
          extracted = extractByJsonPath(parsed, r < 0 ? `$[#${r}]` : `$[${r}]`);
        } else {
          const label = toSqlString(r);
          extracted = label.startsWith("$")
            ? extractByJsonPath(parsed, label)
            : parsed instanceof JsonObject
              ? parsed.get(label)
              : undefined;
        }
        const value = jsonValueToSql(extracted, op === "->>");
        return op === "->" && typeof value === "string" ? new JsonText(value) : value;
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("stepping, bad JSON path:")) throw error;
        return null;
      }
    }
    if (l === null || r === null) {
      return null;
    }
    switch (op) {
      case "||":
        return `${toSqlString(l)}${toSqlString(r)}`;
      case "+":
      case "-":
      case "*":
      case "/":
      case "%": {
        const left = arithmeticNumber(l);
        const right = arithmeticNumber(r);
        const real =
          left instanceof Number ||
          right instanceof Number ||
          !Number.isInteger(Number(left)) ||
          !Number.isInteger(Number(right));
        if ((op === "/" || op === "%") && Number(right) === 0) return null;
        if (!real || op === "%") {
          const a = integerPrefix(left);
          const b = integerPrefix(right);
          if ((op === "/" || op === "%") && b === 0n) return null;
          const result =
            op === "+"
              ? a + b
              : op === "-"
                ? a - b
                : op === "*"
                  ? a * b
                  : op === "/"
                    ? a / b
                    : a % b;
          return real ? new Number(Number(result)) : integerResult(result);
        }
        const a = Number(left);
        const b = Number(right);
        return new Number(op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : a / b);
      }
      case "<<":
      case ">>": {
        const value = BigInt.asIntN(64, integerPrefix(l));
        let count = integerPrefix(r);
        let left = op === "<<";
        if (count < 0n) {
          left = !left;
          count = -count;
        }
        if (count >= 64n) return !left && value < 0n ? -1 : 0;
        return integerResult(BigInt.asIntN(64, left ? value << count : value >> count));
      }
      case "&":
        return integerResult(BigInt.asIntN(64, integerPrefix(l) & integerPrefix(r)));
      case "|":
        return integerResult(BigInt.asIntN(64, integerPrefix(l) | integerPrefix(r)));
      case "=":
      case "==":
        return compareSqlValues(l, r, collation) === 0 ? 1 : 0;
      case "!=":
      case "<>":
        return compareSqlValues(l, r, collation) !== 0 ? 1 : 0;
      case "<":
        return compareSqlValues(l, r, collation) < 0 ? 1 : 0;
      case "<=":
        return compareSqlValues(l, r, collation) <= 0 ? 1 : 0;
      case ">":
        return compareSqlValues(l, r, collation) > 0 ? 1 : 0;
      case ">=":
        return compareSqlValues(l, r, collation) >= 0 ? 1 : 0;
      case "LIKE":
        return matchLike(toSqlString(l), toSqlString(r), true) ? 1 : 0;
      case "GLOB":
        return matchGlob(toSqlString(l), toSqlString(r)) ? 1 : 0;
      case "REGEXP":
        try {
          return new RegExp(toSqlString(r)).test(toSqlString(l)) ? 1 : 0;
        } catch {
          return 0;
        }
      default:
        return null;
    }
  }

  private applyCast(v: SqlValue, targetType: string): SqlValue {
    if (v === null || v === undefined) {
      return null;
    }
    if (targetType.includes("INT")) {
      const exact = integerPrefix(v);
      return integerResult(exact < INT64_MIN ? INT64_MIN : exact > INT64_MAX ? INT64_MAX : exact);
    }
    if (targetType.includes("CHAR") || targetType.includes("CLOB") || targetType.includes("TEXT")) {
      return toSqlString(v);
    }
    if (targetType.includes("BLOB") || targetType === "NONE") {
      return v instanceof Uint8Array ? v : encodeSqlText(toSqlString(v));
    }
    if (targetType.includes("REAL") || targetType.includes("FLOA") || targetType.includes("DOUB")) {
      return new Number(toSqlNumber(v));
    }
    const n = toSqlNumber(v);
    return Number.isInteger(n) ? n : n;
  }

  private *evalScalarFunction(name: string, args: SqlValue[]): SqlSteps<SqlValue> {
    const value = yield* this.evalScalarFunctionValue(name, args);
    if ((typeof value === "number" || value instanceof Number) && Number.isNaN(Number(value))) return null;
    const u = name.toUpperCase();
    const jsonResult = ["JSON", "JSON_ARRAY", "JSON_OBJECT", "JSON_QUOTE", "JSON_PATCH", "JSON_REMOVE", "JSON_SET", "JSON_INSERT", "JSON_REPLACE"].includes(u);
    return jsonResult && typeof value === "string" ? new JsonText(value) : value;
  }

  private *evalScalarFunctionValue(name: string, args: SqlValue[]): SqlSteps<SqlValue> {
    const u = name.toUpperCase();
    const a0 = args[0] ?? null;
    const a1 = args[1] ?? null;

    switch (u) {
      case "TYPEOF":
        if (a0 === null || a0 === undefined) {
          return "null";
        }
        if (typeof a0 === "bigint") {
          return "integer";
        }
        if (a0 instanceof Number) {
          return "real";
        }
        if (typeof a0 === "number") {
          return Number.isInteger(a0) ? "integer" : "real";
        }
        if (typeof a0 === "string" || a0 instanceof String) {
          return "text";
        }
        return "blob";
      case "LENGTH": {
        if (a0 === null) {
          return null;
        }
        if (a0 instanceof Uint8Array) {
          return a0.byteLength;
        }
        let length = 0;
        const bytes = encodeSqlText(toSqlString(a0));
        for (let offset = 0; offset < bytes.length && bytes[offset] !== 0;) {
          yield;
          offset = nextSqlTextOffset(bytes, offset);
          length++;
        }
        return length;
      }
      case "OCTET_LENGTH":
        if (a0 === null) {
          return null;
        }
        if (a0 instanceof Uint8Array) {
          return a0.byteLength;
        }
        return encodeSqlText(toSqlString(a0)).byteLength;
      case "UPPER":
      case "LOWER": {
        if (a0 === null) return null;
        const first = u === "UPPER" ? 97 : 65;
        const offset = u === "UPPER" ? -32 : 32;
        let result = "";
        for (const char of toSqlString(a0)) {
          const code = char.charCodeAt(0);
          result += code >= first && code <= first + 25 ? String.fromCharCode(code + offset) : char;
        }
        return result;
      }
      case "TRIM":
      case "LTRIM":
      case "RTRIM": {
        if (a0 === null || (args.length > 1 && a1 === null)) {
          return null;
        }
        const s = Array.from(toSqlString(a0));
        const chars = args.length > 1 ? toSqlString(a1).split("\0", 1)[0]! : " ";
        const set = new Set(Array.from(chars));
        let start = 0;
        let end = s.length;
        if (u === "TRIM" || u === "LTRIM") {
          while (start < end && set.has(s[start]!)) {
            yield;
            start += 1;
          }
        }
        if (u === "TRIM" || u === "RTRIM") {
          while (end > start && set.has(s[end - 1]!)) {
            yield;
            end -= 1;
          }
        }
        return s.slice(start, end).join("");
      }
      case "SUBSTR":
      case "SUBSTRING": {
        if (a0 === null || a1 === null || args[2] === null) {
          return null;
        }
        if (a0 instanceof Uint8Array && a0.length === 0) return null;
        const bytes = a0 instanceof Uint8Array ? a0 : encodeSqlText(toSqlString(a0));
        const offsets = [0];
        if (!(a0 instanceof Uint8Array)) {
          for (let offset = 0; offset < bytes.length && bytes[offset] !== 0;) {
            yield;
            offset = nextSqlTextOffset(bytes, offset);
            offsets.push(offset);
          }
        }
        const length = a0 instanceof Uint8Array ? bytes.length : offsets.length - 1;
        const pos = Math.trunc(toSqlNumber(a1));
        let len =
          args[2] !== undefined
            ? Math.trunc(toSqlNumber(args[2]))
            : Infinity;
        let startIdx: number;
        if (pos > 0) {
          startIdx = pos - 1;
        } else if (pos < 0) {
          startIdx = length + pos;
        } else {
          startIdx = 0;
          // Position zero consumes one character or byte before the value begins.
          if (args[2] !== undefined && len > 0) len -= 1;
        }
        let endIdx;
        if (len < 0) {
          endIdx = Math.max(0, startIdx);
          startIdx = Math.max(0, endIdx + len);
        } else {
          endIdx = Math.max(0, startIdx + len);
          startIdx = Math.max(0, startIdx);
        }
        if (a0 instanceof Uint8Array) return bytes.slice(startIdx, endIdx);
        return decodeSqlText(bytes.subarray(
          offsets[Math.min(startIdx, length)]!, offsets[Math.min(endIdx, length)]!
        ));
      }
      case "REPLACE": {
        if (a0 === null || a1 === null) {
          return null;
        }
        const pattern = toSqlString(a1);
        // SQLite returns the input before inspecting the replacement for these patterns.
        if (pattern === "" || pattern.startsWith("\0")) {
          return toSqlString(a0);
        }
        if (args[2] === null || args[2] === undefined) {
          return null;
        }
        return toSqlString(a0).split(pattern).join(toSqlString(args[2]));
      }
      case "INSTR": {
        if (a0 === null || a1 === null) {
          return null;
        }
        const blob = a0 instanceof Uint8Array && a1 instanceof Uint8Array;
        const text = a0 instanceof Uint8Array ? a0 : encodeSqlText(toSqlString(a0));
        const needle = a1 instanceof Uint8Array ? a1 : encodeSqlText(toSqlString(a1));
        let position = 1;
        for (let offset = 0; offset <= text.length - needle.length; position++) {
          yield;
          let j = 0;
          while (j < needle.length && text[offset + j] === needle[j]) {
            yield;
            j++;
          }
          if (j === needle.length) return position;
          offset++;
          // INSTR skips continuation bytes even after ASCII or a lone continuation.
          if (!blob) {
            while (offset < text.length && (text[offset]! & 0xc0) === 0x80) offset++;
          }
        }
        return 0;
      }
      case "PRINTF":
      case "FORMAT":
        if (a0 === null) {
          return null;
        }
        return sqlPrintf(toSqlString(a0), args.slice(1), this.maxOutputBytes);
      case "CONCAT":
        return args
          .map((x) => {
            return x === null || x === undefined ? "" : toSqlString(x);
          })
          .join("");
      case "CONCAT_WS": {
        if (a0 === null) {
          return null;
        }
        const sep = toSqlString(a0);
        return (yield* stepFilter(args.slice(1), function* (x) { yield;
          return x !== null && x !== undefined;
        }, this))
          .map((x) => {
            return toSqlString(x);
          })
          .join(sep);
      }
      case "REVERSE":
        return a0 === null ? null : Array.from(toSqlString(a0)).reverse().join("");
      case "REPEAT":
        return a0 === null || a1 === null
          ? null
          : toSqlString(a0).repeat(Math.max(0, Math.trunc(toSqlNumber(a1))));
      case "LPAD":
        return a0 === null || a1 === null
          ? null
          : toSqlString(a0).padStart(
              Math.trunc(toSqlNumber(a1)),
              args[2] ? toSqlString(args[2]) : " "
            );
      case "RPAD":
        return a0 === null || a1 === null
          ? null
          : toSqlString(a0).padEnd(
              Math.trunc(toSqlNumber(a1)),
              args[2] ? toSqlString(args[2]) : " "
            );
      case "CHAR":
        return args
          .map((x) => {
            const codePoint = Number(integerPrefix(x));
            // SQLite encodes surrogate code points as three raw TEXT bytes.
            if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
              return decodeSqlText(Uint8Array.of(0xe0 | (codePoint >> 12), 0x80 | ((codePoint >> 6) & 0x3f), 0x80 | (codePoint & 0x3f)));
            }
            return String.fromCodePoint(codePoint >= 0 && codePoint <= 0x10ffff ? codePoint : 0xfffd);
          })
          .join("");
      case "UNICODE": {
        if (a0 === null) {
          return null;
        }
        const bytes = a0 instanceof Uint8Array ? a0 : encodeSqlText(toSqlString(a0));
        let code = bytes[0] ?? 0;
        if (code === 0) return null;
        // SQLite consumes all continuation bytes, including malformed sequences.
        if (code >= 0xc0) {
          code &= code < 0xe0 ? 0x1f : code < 0xf0 ? 0x0f
            : code < 0xf8 ? 7 : code < 0xfc ? 3 : code < 0xfe ? 1 : 0;
          for (let i = 1; i < bytes.length && (bytes[i]! & 0xc0) === 0x80; i++) {
            yield;
            code = ((code << 6) + (bytes[i]! & 0x3f)) >>> 0;
          }
          if (code < 0x80 || (code & 0xfffff800) === 0xd800 || (code & 0xfffffffe) === 0xfffe) code = 0xfffd;
        }
        return code | 0;
      }
      case "HEX": {
        if (a0 === null) {
          return "";
        }
        const bytes = a0 instanceof Uint8Array ? a0 : encodeSqlText(toSqlString(a0));
        let out = "";
        for (const b of bytes) {
          yield;
          out += b.toString(16).toUpperCase().padStart(2, "0");
        }
        return out;
      }
      case "UNHEX": {
        if (a0 === null || args[1] === null) {
          return null;
        }
        const bytes = a0 instanceof Uint8Array ? a0 : encodeSqlText(toSqlString(a0));
        const ignored = new Set<number>();
        if (args.length > 1) {
          const value = args[1]!;
          for (const byte of value instanceof Uint8Array ? value : encodeSqlText(toSqlString(value))) {
            yield;
            ignored.add(byte);
          }
        }
        let h = "";
        for (const byte of bytes) {
          yield;
          if (byte === 0) break;
          const character = String.fromCharCode(byte);
          if ("0123456789abcdefABCDEF".includes(character)) {
            h += character;
          } else if (h.length % 2 !== 0 || !ignored.has(byte)) {
            return null;
          }
        }
        if (h.length % 2 !== 0) {
          return null;
        }
        const out = new Uint8Array(h.length / 2);
        for (let i = 0; i < out.length; i += 1) {
          yield;
          out[i] = Number.parseInt(h.slice(i * 2, i * 2 + 2), 16);
        }
        return out;
      }
      case "QUOTE":
        if (a0 instanceof Number || (typeof a0 === "number" && !Number.isInteger(a0))) {
          return quoteReal(Number(a0));
        }
        if (typeof a0 === "string") {
          const nul = a0.indexOf("\0");
          if (nul >= 0) return this.toSqlLiteral(a0.slice(0, nul));
        }
        return this.toSqlLiteral(a0);
      case "ABS":
        if (typeof a0 === "bigint") {
          if (a0 === INT64_MIN) throw new Error("stepping, integer overflow");
          return integerResult(a0 < 0n ? -a0 : a0);
        }
        return a0 === null
          ? null
          : a0 instanceof Number
            ? new Number(Math.abs(a0.valueOf()))
            : Math.abs(toSqlNumber(a0));
      case "ROUND": {
        if (a0 === null) {
          return null;
        }
        const num = toSqlNumber(a0);
        const digits = a1 !== null && a1 !== undefined ? Math.min(30, Math.max(0, Math.trunc(toSqlNumber(a1)))) : 0;
        // Format the binary value directly: scaling can turn 2.675 into the
        // exact tie 267.5 and round it up instead of SQLite's 2.67.
        const rounded = digits === 0
          ? (num < 0 ? -Math.round(-num) : Math.round(num))
          : Number(num.toFixed(digits));
        return new Number(Object.is(rounded, -0) ? 0 : rounded);
      }
      case "CEIL":
      case "CEILING":
        return a0 === null ? null : Math.ceil(toMathNumber(a0));
      case "FLOOR":
        return a0 === null ? null : Math.floor(toMathNumber(a0));
      case "TRUNC":
        return a0 === null ? null : Math.trunc(toMathNumber(a0));
      case "SIGN": {
        if (a0 === null) {
          return null;
        }
        const n = toMathNumber(a0);
        return Number.isNaN(n) ? null : n > 0 ? 1 : n < 0 ? -1 : 0;
      }
      case "SQRT":
        return a0 === null ? null : new Number(Math.sqrt(toMathNumber(a0)));
      case "POW":
      case "POWER": {
        const base = toMathNumber(a0);
        const exponent = toMathNumber(a1);
        return Number.isNaN(base) || Number.isNaN(exponent) ? null : new Number(base ** exponent);
      }
      case "EXP":
        return a0 === null ? null : new Number(Math.exp(toMathNumber(a0)));
      case "LN":
      case "LOG":
      case "LOG10":
      case "LOG2": {
        const n = toMathNumber(a0);
        if (!(n > 0)) return null;
        if (u === "LOG" && args.length === 2) {
          const value = toMathNumber(a1);
          return n === 1 || !(value > 0) ? null : new Number(Math.log(value) / Math.log(n));
        }
        return new Number(u === "LN" ? Math.log(n) : u === "LOG2" ? Math.log2(n) : Math.log10(n));
      }
      case "SIN":
        return a0 === null ? null : new Number(Math.sin(toMathNumber(a0)));
      case "COS":
        return a0 === null ? null : new Number(Math.cos(toMathNumber(a0)));
      case "TAN":
        return a0 === null ? null : new Number(Math.tan(toMathNumber(a0)));
      case "ASIN":
        return a0 === null ? null : new Number(Math.asin(toMathNumber(a0)));
      case "ACOS":
        return a0 === null ? null : new Number(Math.acos(toMathNumber(a0)));
      case "ATAN":
        return a0 === null ? null : new Number(Math.atan(toMathNumber(a0)));
      case "ATAN2":
        return a0 === null || a1 === null ? null : new Number(Math.atan2(toMathNumber(a0), toMathNumber(a1)));
      case "PI":
        return new Number(Math.PI);
      case "DEGREES":
        return a0 === null ? null : new Number((toMathNumber(a0) * 180) / Math.PI);
      case "RADIANS":
        return a0 === null ? null : new Number((toMathNumber(a0) * Math.PI) / 180);
      case "MOD":
        return a0 === null || a1 === null || toMathNumber(a1) === 0
          ? null
          : new Number(toMathNumber(a0) % toMathNumber(a1));
      case "MIN":
        if (
          args.some((x) => {
            return x === null || x === undefined;
          })
        ) {
          return null;
        }
        return yield* stepReduce(
          args,
          function* (m, x) { yield;
            return compareSqlValues(x, m) < 0 ? x : m;
          },
          args[0] ?? null
        , this);
      case "MAX":
        if (
          args.some((x) => {
            return x === null || x === undefined;
          })
        ) {
          return null;
        }
        return yield* stepReduce(
          args,
          function* (m, x) { yield;
            return compareSqlValues(x, m) > 0 ? x : m;
          },
          args[0] ?? null
        , this);
      case "RANDOM":
        return Math.floor((Math.random() - 0.5) * 2 * Number.MAX_SAFE_INTEGER);
      case "RANDOMBLOB": {
        const n = Math.max(0, Math.trunc(toSqlNumber(a0 ?? 0)));
        const b = new Uint8Array(n);
        for (let i = 0; i < n; i += 1) {
          yield;
          b[i] = Math.floor(Math.random() * 256);
        }
        return b;
      }
      case "ZEROBLOB": {
        const n = Math.max(0, Math.trunc(toSqlNumber(a0 ?? 0)));
        return new Uint8Array(n);
      }
      case "CHANGES":
        return this.lastChanges;
      case "TOTAL_CHANGES":
        return this.totalChanges;
      case "LAST_INSERT_ROWID":
        return this.lastInsertRowid;
      case "SQLITE_VERSION":
        return "3.45.0";
      case "SQLITE_SOURCE_ID":
        return "2024-01-15 17:01:13 1066602b2b1976fe58b5150777cced894af17c803e068f5918390d6915b46e1d";
      case "LIKELIHOOD":
      case "LIKELY":
      case "UNLIKELY":
        return a0;
      case "GLOB":
        return a0 === null || a1 === null
          ? null
          : matchGlob(toSqlString(a1), toSqlString(a0))
            ? 1
            : 0;
      case "LIKE": {
        if (args[2] === null) return null;
        const escape = args.length === 3 ? likeEscape(args[2]!) : "";
        if (a0 === null || a1 === null) return null;
        return matchLike(toSqlString(a1), toSqlString(a0), true, escape) ? 1 : 0;
      }
      case "DATE":
      case "DATETIME": {
        const d = parseSqliteDateTime(args.length === 0 ? ["now"] : args);
        if (!d) return null;
        const year = d.calendar[0];
        const date = `${year < 0 ? "-" : ""}${String(Math.abs(year)).padStart(4, "0")}${formatStrftime("-%m-%d", d)}`;
        return u === "DATE" ? date : `${date} ${formatStrftime("%H:%M:%S", d)}${d.subsec ? `.${String(d.date.getUTCMilliseconds()).padStart(3, "0")}` : ""}`;
      }
      case "TIME": {
        const d = parseSqliteDateTime(args.length === 0 ? ["now"] : args);
        return d ? `${pad2(d.hours)}${formatStrftime(":%M:%S", d)}` + (d.subsec ? `.${String(d.date.getUTCMilliseconds()).padStart(3, "0")}` : "") : null;
      }
      case "JULIANDAY": {
        const d = parseSqliteDateTime(args.length === 0 ? ["now"] : args);
        return d ? new Number((d.date.getTime() + 210866760000000) / 86400000) : null;
      }
      case "UNIXEPOCH": {
        const d = parseSqliteDateTime(args.length === 0 ? ["now"] : args);
        return d ? (d.subsec ? new Number(d.date.getTime() / 1000) : Math.floor(d.date.getTime() / 1000)) : null;
      }
      case "STRFTIME": {
        if (a0 === null) {
          return null;
        }
        const d = parseSqliteDateTime(args.length <= 1 ? ["now"] : args.slice(1));
        return d ? formatStrftime(toSqlString(a0), d) : null;
      }
      case "JSON": {
        if (a0 === null) {
          return null;
        }
        return canonicalizeJson(jsonDocumentText(a0));
      }
      case "JSONB": {
        if (a0 === null) return null;
        if (a0 instanceof Uint8Array) {
          if (!isJsonb(a0)) throw new SyntaxError("stepping, malformed JSON");
          if (a0.length > this.maxOutputBytes) throw new RangeError("maxOutputBytes limit exceeded");
          return a0.slice();
        }
        return encodeJsonb(canonicalizeJson(toSqlString(a0)), this.maxOutputBytes);
      }
      case "JSON_VALID": {
        const flags = args.length > 1 ? Math.trunc(toSqlNumber(a1)) : 1;
        if (flags < 1 || flags > 15) {
          throw new Error("stepping, FLAGS parameter to json_valid() must be between 1 and 15");
        }
        if (a0 === null) return null;
        try {
          if (a0 instanceof Uint8Array) {
            if (flags & 4 && isJsonb(a0)) return 1;
            if (!(flags & 8)) return 0;
            decodeJsonb(a0);
            return 1;
          }
          if (flags & 2) parseSqlJson(jsonDocumentText(a0));
          else if (flags & 1) JSON.parse(toSqlString(a0));
          else return 0;
          return 1;
        } catch {
          return 0;
        }
      }
      case "JSON_QUOTE":
        return a0 === null ? "null" : serializeSqlJson(a0);
      case "JSON_ARRAY":
        return serializeSqlJson(args);
      case "JSON_OBJECT": {
        if (args.length % 2 !== 0) {
          throw new Error("stepping, json_object() requires an even number of arguments");
        }
        const entries: string[] = [];
        for (let i = 0; i + 1 < args.length; i += 2) {
          yield;
          const label = args[i];
          if (typeof label !== "string" && !(label instanceof String)) {
            throw new Error("stepping, json_object() labels must be TEXT");
          }
          entries.push(`${JSON.stringify(label)}:${serializeSqlJson(args[i + 1] ?? null)}`);
        }
        return `{${entries.join(",")}}`;
      }
      case "JSON_EXTRACT": {
        if (a0 === null) {
          return null;
        }
        try {
          const parsed = parseSqlJson(jsonDocumentText(a0));
          if (args.length <= 2) {
            if (a1 === null) return null;
            const extracted = extractByJsonPath(parsed, toSqlString(a1));
            const value = jsonValueToSql(extracted, true);
            return extracted !== null && typeof extracted === "object" && typeof value === "string" ? new JsonText(value) : value;
          }
          const arr = args.slice(1).map((p) => {
            if (p === null) return null;
            const v = extractByJsonPath(parsed, toSqlString(p));
            return v === undefined ? null : v;
          });
          return new JsonText(serializeSqlJson(arr));
        } catch (error) {
          if (error instanceof SyntaxError) {
            throw new Error("stepping, malformed JSON");
          }
          throw error;
        }
      }
      case "JSON_TYPE": {
        if (a0 === null) {
          return null;
        }
        try {
          const parsed = parseSqlJson(jsonDocumentText(a0));
          if (args.length > 1 && a1 === null) return null;
          const target =
            a1 !== null && a1 !== undefined ? extractByJsonPath(parsed, toSqlString(a1)) : parsed;
          if (target === undefined) {
            return null;
          }
          if (target === null) {
            return "null";
          }
          if (target === true) {
            return "true";
          }
          if (target === false) {
            return "false";
          }
          if (target instanceof JsonNumber) return target.type;
          if (typeof target === "number") {
            return Number.isInteger(target) ? "integer" : "real";
          }
          if (typeof target === "string") {
            return "text";
          }
          return Array.isArray(target) ? "array" : "object";
        } catch (error) {
          if (error instanceof SyntaxError) {
            throw new Error("stepping, malformed JSON");
          }
          throw error;
        }
      }
      case "JSON_ARRAY_LENGTH": {
        if (a0 === null) {
          return null;
        }
        try {
          const parsed = parseSqlJson(jsonDocumentText(a0));
          if (args.length > 1 && a1 === null) return null;
          const target =
            a1 !== null && a1 !== undefined ? extractByJsonPath(parsed, toSqlString(a1)) : parsed;
          return target === undefined ? null : Array.isArray(target) ? target.length : 0;
        } catch (error) {
          if (error instanceof SyntaxError) {
            throw new Error("stepping, malformed JSON");
          }
          throw error;
        }
      }
      case "JSON_SET":
      case "JSON_INSERT":
      case "JSON_REPLACE": {
        if (args.length > 0 && args.length % 2 === 0) {
          throw new Error(`stepping, ${u.toLowerCase()}() needs an odd number of arguments`);
        }
        if (a0 === null) {
          return null;
        }
        try {
          let cur = parseSqlJson(jsonDocumentText(a0));
          const mode = u === "JSON_SET" ? "set" : u === "JSON_INSERT" ? "insert" : "replace";
          for (let i = 1; i + 1 < args.length; i += 2) {
            yield;
            if (args[i] === null) continue;
            const p = toSqlString(args[i]!);
            const value = args[i + 1] ?? null;
            const number = value instanceof Number ? value.valueOf() : value;
            // Mutations encode SQL infinity differently from the text constructors.
            const v = number === Infinity || number === -Infinity
              ? new JsonNumber(number < 0 ? "-9e999" : "9e999")
              : value instanceof Uint8Array ? parseSqlJson(decodeJsonb(value))
              : value instanceof JsonText ? parseSqlJson(value.valueOf()) : value;
            cur = setByJsonPath(cur, p, v, mode);
          }
          return serializeSqlJson(cur);
        } catch (error) {
          if (error instanceof SyntaxError) {
            throw new Error("stepping, malformed JSON");
          }
          throw error;
        }
      }
      case "JSON_REMOVE": {
        if (a0 === null) {
          return null;
        }
        try {
          let cur = parseSqlJson(jsonDocumentText(a0));
          for (let i = 1; i < args.length; i += 1) {
            yield;
            if (args[i] === null) return null;
            cur = removeByJsonPath(cur, toSqlString(args[i]!));
            if (cur === undefined) return null;
          }
          return serializeSqlJson(cur);
        } catch (error) {
          if (error instanceof SyntaxError) {
            throw new Error("stepping, malformed JSON");
          }
          throw error;
        }
      }
      case "JSON_PATCH": {
        if (a0 === null) {
          return null;
        }
        try {
          const target = parseSqlJson(jsonDocumentText(a0));
          if (a1 === null) {
            return null;
          }
          const patch = parseSqlJson(jsonDocumentText(a1));
          const applyMergePatch = (t: any, p: any): any => {
            if (p === null || typeof p !== "object" || p instanceof JsonNumber || Array.isArray(p)) {
              return p;
            }
            const res = t instanceof JsonObject ? t : new JsonObject();
            // Existing names use the first patch member; new names retain all members.
            const originalNames = new Set(res.entries.map(([key]) => key));
            const patched = new Set<string>();
            for (const [k, v] of p.entries) {
              if (originalNames.has(k)) {
                if (patched.has(k)) continue;
                patched.add(k);
                if (v === null) res.delete(k);
                else res.set(k, applyMergePatch(res.get(k), v));
              } else if (v !== null) {
                res.entries.push([k, applyMergePatch(undefined, v)]);
              }
            }
            return res;
          };
          return serializeSqlJson(applyMergePatch(target, patch));
        } catch (error) {
          if (error instanceof SyntaxError) {
            throw new Error("stepping, malformed JSON");
          }
          throw error;
        }
      }
      default:
        return null;
    }
  }
}
