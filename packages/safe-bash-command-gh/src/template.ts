import { FormatOutput, formatJson } from "./format-output.js";
import { shellValueByteLength } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { createYqQuerySession } from "safe-bash-query-engine";
import { encodeUtf8 } from "./crypto-ssh.js";
import { templatePrintf, templatePrint } from "./template-printf.js";
import { templateTimeAgo, templateTimeFormat } from "./template-time.js";
import stringWidth from "fast-string-width";
type YqInput = Parameters<ReturnType<typeof createYqQuerySession>["run"]>[0];

export class TemplateExecutionError extends Error {
  constructor(fn: string, message: string, readonly output: string) {
    super(`error calling ${fn}: ${message}`);
  }
}

export function selectJsonFields(
  item: Record<string, unknown>,
  requestedFields: readonly string[],
  availableFields: readonly string[]
): Record<string, unknown> {
  for (const field of requestedFields) {
    if (!availableFields.includes(field)) {
      throw new Error(
        `Unknown JSON field: "${field}"\nAvailable fields:\n  ${availableFields.join("\n  ")}`
      );
    }
  }
  const out: Record<string, unknown> = {};
  for (const field of requestedFields) {
    Object.defineProperty(out, field, { enumerable: true, configurable: true, get: () => item[field] ?? null });
  }
  return out;
}

export async function evaluateJqExpression(
  data: unknown,
  expression: string,
  signal: AbortSignal,
  maxOutputBytes = Infinity
): Promise<string> {
  const session = createYqQuerySession({ signal });
  try {
    session.compileOnce(expression);
    const lines: string[] = [];
    let remainingBytes = maxOutputBytes;
    for await (const value of session.run(data as YqInput)) {
      signal.throwIfAborted();
      // Reserve each result's trailing newline before formatting or retaining it.
      const maxBytes = remainingBytes - 1;
      if (maxBytes < 0) throw new Error("gh output byte limit exceeded");
      const line = value === null ? "" : typeof value === "string" ? value : await session.ownedWork.stringifyJson(value, {
        pretty: false,
        maxBytes,
        limitName: "maxOutputBytes",
      });
      signal.throwIfAborted();
      // Reject oversized strings before allocating their UTF-8 representation.
      if (line.length > maxBytes) throw new Error("gh output byte limit exceeded");
      const bytes = encodeUtf8(line).length;
      if (bytes > maxBytes) throw new Error("gh output byte limit exceeded");
      remainingBytes -= bytes + 1;
      lines.push(line);
    }
    return lines.join("\n") + (lines.length > 0 ? "\n" : "");
  } finally {
    await session.close();
  }
}

function resolvePathValue(ctx: unknown, path: string): unknown {
  const trimmed = path.trim();
  if (trimmed === "." || trimmed === "") return ctx;
  const normalized = trimmed.startsWith(".") ? trimmed.slice(1) : trimmed;
  if (!normalized) return ctx;
  const parts = normalized.split(".");
  let current: unknown = ctx;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number.parseInt(part, 10);
      current = Number.isFinite(idx) ? current[idx] : undefined;
    } else if (typeof current === "object") {
      current = Object.hasOwn(current, part) ? (current as Record<string, unknown>)[part] : undefined;
    } else {
      return undefined;
    }
  }
  return current;
}

function isTruthy(val: unknown): boolean {
  if (val === null || val === undefined || val === false || val === 0 || val === 0n || val === "") return false;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === "object") return Object.keys(val as object).length > 0;
  return true;
}

// Split only outside strings and parenthesized pipelines. Keep quoted tokens intact.
function splitTemplateExpr(expr: string, pipelines: boolean): string[] {
  const tokens: string[] = [];
  let start = 0;
  let quote: string | undefined;
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (quote) {
      if (ch === "\\" && quote !== "`") i++;
      else if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") {
      if (--depth < 0) throw new Error("unexpected closing parenthesis in template");
    } else if (depth === 0 && (pipelines ? ch === "|" : ch.trim() === "")) {
      const token = expr.slice(start, i).trim();
      if (token || pipelines) tokens.push(token);
      start = i + 1;
    }
  }
  if (quote || depth !== 0) throw new Error("unclosed string or parenthesis in template");
  const tail = expr.slice(start).trim();
  if (tail || pipelines) tokens.push(tail);
  return tokens;
}

function* evalArgToken(token: string, ctx: unknown, vars: Readonly<Record<string, unknown>>, tableRows: FormatOutput, output: FormatOutput): Generator<void, unknown> {
  if (token.startsWith("(") && token.endsWith(")")) return yield* evaluatePipeline(token.slice(1, -1), ctx, vars, tableRows, output);
  if (token.startsWith("`") && token.endsWith("`")) return token.slice(1, -1);
  if (token.startsWith('"') && token.endsWith('"')) {
    return JSON.parse(token);
  }
  if (token === "true") return true;
  if (token === "false") return false;
  if (token === "nil" || token === "null") return null;
  // JSON numbers are Go float64 values; template integer constants retain their kind.
  if (/^-?\d+$/u.test(token)) return BigInt(token);
  if (/^-?\d+\.\d+$/u.test(token)) return Number(token);
  if (token.startsWith("$")) {
    const varPath = token.slice(1);
    const dotIdx = varPath.indexOf(".");
    if (dotIdx === -1) return vars[varPath];
    const base = vars[varPath.slice(0, dotIdx)];
    return resolvePathValue(base, varPath.slice(dotIdx));
  }
  if (token === "." || token.startsWith(".")) {
    return resolvePathValue(ctx, token);
  }
  throw new Error(`function "${token}" not defined`);
}

function* evalSingleCall(
  tokens: readonly string[],
  pipedValue: unknown,
  hasPiped: boolean,
  ctx: unknown,
  vars: Readonly<Record<string, unknown>>,
  tableRows: FormatOutput,
  output: FormatOutput
): Generator<void, unknown> {
  if (tokens.length === 0) return hasPiped ? pipedValue : "";
  const head = tokens[0]!;
  // Go's and/or return an operand and short-circuit nested calls.
  if (head === "and" || head === "or") {
    let value: unknown;
    for (const token of tokens.slice(1)) {
      value = yield* evalArgToken(token, ctx, vars, tableRows, output);
      if (isTruthy(value) === (head === "or")) return value;
    }
    return hasPiped ? pipedValue : value;
  }
  const rawArgs: unknown[] = [];
  for (const token of tokens.slice(1)) rawArgs.push(yield* evalArgToken(token, ctx, vars, tableRows, output));
  const args = hasPiped ? [...rawArgs, pipedValue] : rawArgs;

  switch (head) {
    case "tablerow": {
      for (let i = 0; i < args.length; i++) {
        if (i) tableRows.append("\t");
        tableRows.append(String(args[i] ?? ""));
      }
      tableRows.append("\n");
      return "";
    }
    case "tablerender": {
      const rendered = tableRows.text;
      tableRows.text = "";
      tableRows.bytes = 0;
      return rendered;
    }
    case "pluck": {
      const key = String(args[0] ?? "");
      const arr = Array.isArray(args[1]) ? args[1] : [];
      return new Proxy(arr, { get(target, property, receiver) {
        const item = Reflect.get(target, property, receiver);
        return typeof property === "string" && String(Number(property)) === property
          ? item && typeof item === "object" ? item[key] : undefined : item;
      } });
    }
    case "join": {
      const sep = String(args[0] ?? ", ");
      const arr = Array.isArray(args[1]) ? args[1] : [];
      const joined = new FormatOutput(output.remaining, output.signal);
      for (let i = 0; i < arr.length; i++) {
        yield;
        if (i) joined.append(sep);
        joined.append(String(arr[i] ?? ""));
      }
      return joined.text;
    }
    case "upper":
    case "lower": {
      const text = String(args[0] ?? "");
      const converted = new FormatOutput(output.remaining, output.signal);
      for (const char of text) {
        yield;
        converted.append(head === "upper" ? char.toUpperCase() : char.toLowerCase());
      }
      // Lowercase sigma depends on context, but has the same byte size.
      return head === "lower" ? text.toLowerCase() : converted.text;
    }
    case "truncate": {
      const len = Number(args[0] ?? 80);
      const str = String(args[1] ?? "");
      // go-gh reserves an ellipsis only at widths of five columns or more.
      const tail = len >= 5 ? "..." : "";
      let width = 0, end = 0, prefixEnd = 0, prefixWidth = 0;
      for (const char of str) {
        yield;
        width += stringWidth(char, { tabWidth: 0 });
        if (width > len) {
          const truncated = new FormatOutput(output.remaining, output.signal);
          truncated.check(prefixEnd);
          truncated.append(str.slice(0, prefixEnd));
          truncated.append(tail);
          // A wide character can leave one unused column before the cutoff.
          if (prefixWidth + tail.length < len) truncated.append(" ");
          return truncated.text;
        }
        end += char.length;
        if (width <= len - tail.length) {
          prefixEnd = end;
          prefixWidth = width;
        }
      }
      return str;
    }
    case "timeago":
      if (args.length !== 1) throw new Error("timeago expects one argument");
      return templateTimeAgo(args[0]);
    case "timefmt":
      if (args.length !== 2) throw new Error("timefmt expects two arguments");
      return yield* templateTimeFormat(args[0], args[1], output.remaining, output.signal);
    case "printf":
      return yield* templatePrintf(args[0], args.slice(1).map(value => typeof value === "bigint" ? Number(value) : value), output.remaining, output.signal);
    case "print":
    case "println": {
      const printed = new FormatOutput(output.remaining, output.signal);
      for (let i = 0; i < args.length; i++) {
        if (i > 0 && (head === "println" || (typeof args[i] !== "string" && typeof args[i - 1] !== "string"))) printed.append(" ");
        yield* templatePrint(args[i], printed);
      }
      if (head === "println") printed.append("\n");
      return printed.text;
    }
    case "contains":
      return String(args[1]).includes(String(args[0]));
    case "hasPrefix":
      return String(args[1]).startsWith(String(args[0]));
    case "hasSuffix":
      return String(args[1]).endsWith(String(args[0]));
    case "index": {
      let value = args[0];
      for (const key of args.slice(1)) {
        if (typeof value === "string" || Array.isArray(value)) {
          if (typeof key !== "bigint") {
            throw new TemplateExecutionError("index", `cannot index slice/array with type ${typeof key}`, output.text);
          }
          const indexed = typeof value === "string" ? encodeUtf8(value) : value;
          if (key < 0n || key > BigInt(indexed.length)) throw new TemplateExecutionError("index", `index out of range: ${key}`, output.text);
          if (key === BigInt(indexed.length)) throw new TemplateExecutionError("index", `reflect: ${typeof value === "string" ? "string" : "slice"} index out of range`, output.text);
          value = typeof value === "string" ? BigInt(indexed[Number(key)] as number) : indexed[Number(key)];
        } else {
          if (value === null || typeof value !== "object") throw new TemplateExecutionError("index", "cannot index template value", output.text);
          value = Object.hasOwn(value, String(key)) ? (value as Record<string, unknown>)[String(key)] : undefined;
        }
      }
      return value;
    }
    case "color":
    case "autocolor":
      return String(args[args.length - 1] ?? "");
    case "hyperlink":
      return String(args[1] ?? args[0] ?? "");
    case "json": {
      const json = new FormatOutput(output.remaining, output.signal);
      const value = args[0] ?? ctx;
      if (typeof value === "bigint") json.append(String(value));
      else yield* formatJson(value, json);
      return json.text;
    }
    case "len":
    case "length": {
      const v = args[0];
      if (typeof v === "string") return BigInt(shellValueByteLength(v));
      if (Array.isArray(v)) return BigInt(v.length);
      if (v && typeof v === "object") return BigInt(Object.keys(v as object).length);
      return 0n;
    }
    case "eq":
    case "ne": {
      const fail = (message: string): never => {
        throw new TemplateExecutionError(head, message, output.text);
      };
      if (args.length < 2 || (head === "ne" && args.length !== 2)) fail("wrong number of arguments");
      const first = args[0];
      const equal = args.slice(1).some(value => {
        if (first == null || value == null) return first == null && value == null;
        if (typeof first !== typeof value) fail("incompatible types for comparison");
        if (typeof first === "object") fail("non-comparable type in comparison");
        return first === value;
      });
      return head === "eq" ? equal : !equal;
    }
    case "not":
      return !isTruthy(args[0]);
    default: {
      if (tokens.length === 1) {
        return yield* evalArgToken(head, ctx, vars, tableRows, output);
      }
      throw new Error(`function "${head}" not defined`);
    }
  }
}

function* evaluatePipeline(
  expr: string,
  ctx: unknown,
  vars: Readonly<Record<string, unknown>>,
  tableRows: FormatOutput,
  output: FormatOutput
): Generator<void, unknown> {
  const stages = splitTemplateExpr(expr, true);
  let current: unknown = undefined;
  let hasPiped = false;
  for (const stage of stages) {
    if (!stage) throw new Error("empty template pipeline");
    const tokens = splitTemplateExpr(stage, false);
    current = yield* evalSingleCall(tokens, current, hasPiped, ctx, vars, tableRows, output);
    hasPiped = true;
  }
  return current;
}

function findTagClose(template: string, start: number): number {
  let quote: string | undefined;
  for (let i = start; i < template.length; i++) {
    const ch = template[i];
    if (quote) {
      if (ch === "\\" && quote !== "`") i++;
      else if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "}" && template[i + 1] === "}") return i;
  }
  throw new Error("unclosed template action");
}

function findMatchingEnd(template: string, startIndex: number): {
  readonly elseIndex: number;
  readonly endIndex: number;
  readonly endCloseIndex: number;
} {
  let depth = 1;
  let elseIndex = -1;
  let cursor = startIndex;
  while (cursor < template.length) {
    const open = template.indexOf("{{", cursor);
    if (open === -1) break;
    const close = findTagClose(template, open + 2);
    const rawTag = template
      .slice(open + 2, close)
      .replace(/^-|-$/gu, "")
      .trim();
    if (rawTag.startsWith("range ") || rawTag.startsWith("if ") || rawTag.startsWith("with ")) {
      depth++;
    } else if (rawTag === "else" && depth === 1 && elseIndex === -1) {
      elseIndex = open;
    } else if (rawTag === "end") {
      depth--;
      if (depth === 0) {
        return { elseIndex, endIndex: open, endCloseIndex: close + 2 };
      }
    }
    cursor = close + 2;
  }
  return { elseIndex: -1, endIndex: template.length, endCloseIndex: template.length };
}

function* renderTemplateBlock(
  template: string,
  ctx: unknown,
  vars: Record<string, unknown>,
  tableRows: FormatOutput,
  output: FormatOutput
): Generator<void> {
  let i = 0;
  while (i < template.length) {
    yield;
    const open = template.indexOf("{{", i);
    const trimLeft = open !== -1 && template[open + 2] === "-";
    let end = open === -1 ? template.length : open;
    if (trimLeft) {
      while (end > i) {
        if (end - 2 >= i && template[end - 2] === "\\" && (template[end - 1] === "n" || template[end - 1] === "t")) end -= 2;
        else if (template[end - 1]!.trim() === "") end--;
        else break;
      }
    }
    while (i < end) {
      yield;
      const char = template[i++]!;
      if (char === "\\" && (template[i] === "n" || template[i] === "t")) output.append(template[i++] === "n" ? "\n" : "\t");
      else output.append(char);
    }
    if (open === -1) break;

    const close = findTagClose(template, open + 2);
    const trimRight = template.slice(close - 1, close) === "-";
    const rawInner = template
      .slice(open + 2 + (trimLeft ? 1 : 0), close - (trimRight ? 1 : 0))
      .trim();

    let nextIdx = close + 2;
    if (trimRight) {
      while (nextIdx < template.length && /\s/u.test(template[nextIdx]!)) nextIdx++;
    }

    if (rawInner.startsWith("range ")) {
      const matched = findMatchingEnd(template, nextIdx);
      const bodySlice =
        matched.elseIndex !== -1
          ? template.slice(nextIdx, matched.elseIndex)
          : template.slice(nextIdx, matched.endIndex);
      const elseSlice =
        matched.elseIndex !== -1
          ? template.slice(findTagClose(template, matched.elseIndex + 2) + 2, matched.endIndex)
          : "";

      const rangeExpr = rawInner.slice("range ".length).trim();
      let valVar: string | undefined;
      let idxVar: string | undefined;
      let targetExpr = rangeExpr;
      const assignIdx = rangeExpr.indexOf(":=");
      if (assignIdx !== -1) {
        const lhs = rangeExpr
          .slice(0, assignIdx)
          .split(",")
          .map((s) => s.trim().replace(/^\$/u, ""));
        if (lhs.length === 2) {
          idxVar = lhs[0];
          valVar = lhs[1];
        } else if (lhs.length === 1) {
          valVar = lhs[0];
        }
        targetExpr = rangeExpr.slice(assignIdx + 2).trim();
      }
      const listVal = yield* evaluatePipeline(targetExpr, ctx, vars, tableRows, output);
      if (listVal != null && typeof listVal !== "object") throw new Error("range cannot iterate over this value");
      const keys = listVal && !Array.isArray(listVal) ? Object.keys(listVal).sort() : undefined;
      const length = Array.isArray(listVal) ? listVal.length : keys?.length ?? 0;
      if (length > 0) {
        for (let index = 0; index < length; index++) {
          yield;
          const idx = keys ? keys[index]! : index;
          const item = (listVal as Record<string | number, unknown>)[idx];
          const childVars = { ...vars };
          if (idxVar) childVars[idxVar] = typeof idx === "number" ? BigInt(idx) : idx;
          if (valVar) childVars[valVar] = item;
          yield* renderTemplateBlock(bodySlice, item, childVars, tableRows, output);
        }
      } else if (elseSlice) {
        yield* renderTemplateBlock(elseSlice, ctx, vars, tableRows, output);
      }
      i = matched.endCloseIndex;
      continue;
    }

    if (rawInner.startsWith("if ") || rawInner.startsWith("with ")) {
      const isWith = rawInner.startsWith("with ");
      const condExpr = rawInner.slice(isWith ? 5 : 3).trim();
      const matched = findMatchingEnd(template, nextIdx);
      const bodySlice =
        matched.elseIndex !== -1
          ? template.slice(nextIdx, matched.elseIndex)
          : template.slice(nextIdx, matched.endIndex);
      const elseSlice =
        matched.elseIndex !== -1
          ? template.slice(findTagClose(template, matched.elseIndex + 2) + 2, matched.endIndex)
          : "";
      const condVal = yield* evaluatePipeline(condExpr, ctx, vars, tableRows, output);
      if (isTruthy(condVal)) {
        yield* renderTemplateBlock(bodySlice, isWith ? condVal : ctx, vars, tableRows, output);
      } else if (elseSlice) {
        yield* renderTemplateBlock(elseSlice, ctx, vars, tableRows, output);
      }
      i = matched.endCloseIndex;
      continue;
    }

    const value = yield* evaluatePipeline(rawInner, ctx, vars, tableRows, output);
    if (value !== undefined && value !== null) {
      if (typeof value === "object") yield* formatJson(value, output);
      else output.append(String(value));
    }
    i = nextIdx;
  }
}

export function evaluateGoTemplate(data: unknown, templateSource: string): string {
  const output = new FormatOutput();
  const tableRows = new FormatOutput();
  for (const ignored of renderTemplateBlock(templateSource, data, { "": data }, tableRows, output)) { /* synchronous caller */ }
  output.append(tableRows.text);
  return output.text;
}

export async function formatCommandOutput(options: {
  readonly data: unknown;
  readonly availableFields?: readonly string[] | undefined;
  readonly jsonFlag?: string | undefined;
  readonly jqFlag?: string | undefined;
  readonly templateFlag?: string | undefined;
  readonly signal: AbortSignal;
  readonly maxOutputBytes?: number | undefined;
}): Promise<string | undefined> {
  const { data, availableFields, jsonFlag, jqFlag, templateFlag, signal, maxOutputBytes } = options;
  if (jsonFlag === undefined && jqFlag === undefined && templateFlag === undefined) {
    return undefined;
  }

  signal.throwIfAborted();
  let projected: unknown = data;
  if (jsonFlag !== undefined) {
    const fields = jsonFlag
      .split(",")
      .map((f) => f.trim())
      .filter((f) => f.length > 0);
    if (availableFields) {
      if (Array.isArray(data)) {
        projected = new Proxy(data, { get(target, key, receiver) {
          const item = Reflect.get(target, key, receiver);
          return typeof key === "string" && String(Number(key)) === key && Object.hasOwn(target, key)
            ? selectJsonFields(item, fields, availableFields) : item;
        } });
      } else if (data && typeof data === "object") {
        projected = selectJsonFields(data as Record<string, unknown>, fields, availableFields);
      }
    }
  }

  if (jqFlag !== undefined) {
    return evaluateJqExpression(projected, jqFlag, signal, maxOutputBytes);
  }
  const output = new FormatOutput(maxOutputBytes, signal);
  const tableRows = new FormatOutput(maxOutputBytes, signal);
  const work = templateFlag !== undefined
    ? renderTemplateBlock(templateFlag, projected, { "": projected }, tableRows, output)
    : formatJson(projected, output, true);
  let steps = 0;
  for (const ignored of work) {
    signal.throwIfAborted();
    if (++steps % 128 === 0) await yieldTurn(signal);
  }
  output.append(tableRows.text);
  if (templateFlag === undefined || !output.text.endsWith("\n")) output.append("\n");
  return output.text;
}

function evalSimpleJqSync(data: unknown, expr: string): string | undefined {
  const trimmed = expr.trim();
  if (trimmed === ".") {
    if (data == null) return "\n";
    return typeof data === "string" ? `${data}\n` : `${JSON.stringify(data, null, 2)}\n`;
  }
  if (trimmed === "length") {
    if (Array.isArray(data) || typeof data === "string") return `${data.length}\n`;
    if (data && typeof data === "object") return `${Object.keys(data).length}\n`;
    return undefined;
  }
  const mIterField = /^\.\[\]\.([a-zA-Z0-9_]+)$/u.exec(trimmed);
  if (mIterField && Array.isArray(data)) {
    const key = mIterField[1]!;
    return (
      data
        .map((item) => {
          const val = item && typeof item === "object" ? (item as Record<string, unknown>)[key] : null;
          return val == null ? "" : typeof val === "string" ? val : JSON.stringify(val);
        })
        .join("\n") + (data.length > 0 ? "\n" : "")
    );
  }
  const mIdxField = /^\.\[(\d+)\](?:\.([a-zA-Z0-9_]+))?$/u.exec(trimmed);
  if (mIdxField && Array.isArray(data)) {
    const idx = Number.parseInt(mIdxField[1]!, 10);
    const elem = data[idx];
    if (elem == null) return "\n";
    if (!mIdxField[2]) {
      return typeof elem === "string" ? `${elem}\n` : `${JSON.stringify(elem, null, 2)}\n`;
    }
    const val = elem && typeof elem === "object" ? (elem as Record<string, unknown>)[mIdxField[2]] : null;
    if (val == null) return "\n";
    return typeof val === "string" ? `${val}\n` : `${JSON.stringify(val)}\n`;
  }
  const mField = /^\.([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*)$/u.exec(trimmed);
  if (mField && data && typeof data === "object" && !Array.isArray(data)) {
    const val = resolvePathValue(data, trimmed);
    if (val == null) return "\n";
    return typeof val === "string" ? `${val}\n` : `${JSON.stringify(val)}\n`;
  }
  return undefined;
}

export function formatCommandOutputSync(options: {
  readonly data: unknown;
  readonly availableFields?: readonly string[] | undefined;
  readonly jsonFlag?: string | undefined;
  readonly jqFlag?: string | undefined;
  readonly templateFlag?: string | undefined;
}): { readonly handled: true; readonly output: string } | { readonly handled: false } | undefined {
  const { data, availableFields, jsonFlag, jqFlag, templateFlag } = options;
  if (jsonFlag === undefined && jqFlag === undefined && templateFlag === undefined) {
    return undefined;
  }

  let projected: unknown = data;
  if (jsonFlag !== undefined) {
    const fields = jsonFlag
      .split(",")
      .map((f) => f.trim())
      .filter((f) => f.length > 0);
    if (availableFields) {
      try {
        if (Array.isArray(data)) {
          projected = data.map((item) =>
            selectJsonFields(item as Record<string, unknown>, fields, availableFields)
          );
        } else if (data && typeof data === "object") {
          projected = selectJsonFields(data as Record<string, unknown>, fields, availableFields);
        }
      } catch {
        return { handled: false };
      }
    }
  }

  if (jqFlag !== undefined) {
    const jqOut = evalSimpleJqSync(projected, jqFlag);
    if (jqOut === undefined) return { handled: false };
    return { handled: true, output: jqOut };
  }
  if (templateFlag !== undefined) {
    const out = evaluateGoTemplate(projected, templateFlag);
    return { handled: true, output: out.endsWith("\n") ? out : `${out}\n` };
  }
  return { handled: true, output: `${JSON.stringify(projected, null, 2)}\n` };
}
