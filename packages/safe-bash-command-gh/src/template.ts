import { createYqQuerySession } from "safe-bash-query-engine";
import { encodeUtf8 } from "./crypto-ssh.js";
import { templatePrintf, templatePrint } from "./template-printf.js";
import { templateTimeAgo, templateTimeFormat } from "./template-time.js";
type YqInput = Parameters<ReturnType<typeof createYqQuerySession>["run"]>[0];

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
    out[field] = item[field] ?? null;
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
      const line = typeof value === "string" ? value : await session.ownedWork.stringifyJson(value, {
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
  if (val === null || val === undefined || val === false || val === 0 || val === "") return false;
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

function evalArgToken(token: string, ctx: unknown, vars: Readonly<Record<string, unknown>>, tableRows: string[][]): unknown {
  if (token.startsWith("(") && token.endsWith(")")) return evaluatePipeline(token.slice(1, -1), ctx, vars, tableRows);
  if (token.startsWith("`") && token.endsWith("`")) return token.slice(1, -1);
  if (token.startsWith('"') && token.endsWith('"')) {
    return JSON.parse(token);
  }
  if (token === "true") return true;
  if (token === "false") return false;
  if (token === "nil" || token === "null") return null;
  if (/^-?\d+(\.\d+)?$/u.test(token)) return Number(token);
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

function evalSingleCall(
  tokens: readonly string[],
  pipedValue: unknown,
  hasPiped: boolean,
  ctx: unknown,
  vars: Readonly<Record<string, unknown>>,
  tableRows: string[][]
): unknown {
  if (tokens.length === 0) return hasPiped ? pipedValue : "";
  const head = tokens[0]!;
  // Go's and/or return an operand and short-circuit nested calls.
  if (head === "and" || head === "or") {
    let value: unknown;
    for (const token of tokens.slice(1)) {
      value = evalArgToken(token, ctx, vars, tableRows);
      if (isTruthy(value) === (head === "or")) return value;
    }
    return hasPiped ? pipedValue : value;
  }
  const rawArgs = tokens.slice(1).map((t) => evalArgToken(t, ctx, vars, tableRows));
  const args = hasPiped ? [...rawArgs, pipedValue] : rawArgs;

  switch (head) {
    case "tablerow": {
      tableRows.push(args.map((a) => (a === null || a === undefined ? "" : String(a))));
      return "";
    }
    case "tablerender": {
      if (tableRows.length === 0) return "";
      const rendered = tableRows.map((r) => r.join("\t")).join("\n") + "\n";
      tableRows.length = 0;
      return rendered;
    }
    case "pluck": {
      const key = String(args[0] ?? "");
      const arr = Array.isArray(args[1]) ? args[1] : [];
      return arr.map((item) =>
        item && typeof item === "object" ? (item as Record<string, unknown>)[key] : undefined
      );
    }
    case "join": {
      const sep = String(args[0] ?? ", ");
      const arr = Array.isArray(args[1]) ? args[1] : [];
      return arr.map((x) => (x === null || x === undefined ? "" : String(x))).join(sep);
    }
    case "upper":
      return String(args[0] ?? "").toUpperCase();
    case "lower":
      return String(args[0] ?? "").toLowerCase();
    case "truncate": {
      const len = Number(args[0] ?? 80);
      const str = String(args[1] ?? "");
      return str.length > len ? str.slice(0, Math.max(0, len - 3)) + "..." : str;
    }
    case "timeago":
      if (args.length !== 1) throw new Error("timeago expects one argument");
      return templateTimeAgo(args[0]);
    case "timefmt":
      if (args.length !== 2) throw new Error("timefmt expects two arguments");
      return templateTimeFormat(args[0], args[1]);
    case "printf":
      return templatePrintf(args[0], args.slice(1));
    case "print":
      return args.map((value, i) => (i > 0 && typeof value !== "string" && typeof args[i - 1] !== "string" ? " " : "") + templatePrint(value)).join("");
    case "println":
      return args.map(templatePrint).join(" ") + "\n";
    case "contains":
      return String(args[1]).includes(String(args[0]));
    case "hasPrefix":
      return String(args[1]).startsWith(String(args[0]));
    case "hasSuffix":
      return String(args[1]).endsWith(String(args[0]));
    case "index": {
      let value = args[0];
      for (const key of args.slice(1)) {
        if (value === null || value === undefined || (typeof value !== "object" && typeof value !== "string")) throw new Error("cannot index template value");
        value = Object.hasOwn(Object(value), String(key)) ? (value as Record<string, unknown>)[String(key)] : undefined;
      }
      return value;
    }
    case "color":
    case "autocolor":
      return String(args[args.length - 1] ?? "");
    case "hyperlink":
      return String(args[1] ?? args[0] ?? "");
    case "json":
      return JSON.stringify(args[0] ?? ctx);
    case "len":
    case "length": {
      const v = args[0];
      if (Array.isArray(v) || typeof v === "string") return v.length;
      if (v && typeof v === "object") return Object.keys(v as object).length;
      return 0;
    }
    case "eq":
      return args.slice(1).some(value => args[0] === value);
    case "ne":
      return args[0] !== args[1];
    case "not":
      return !isTruthy(args[0]);
    default: {
      if (tokens.length === 1) {
        return evalArgToken(head, ctx, vars, tableRows);
      }
      throw new Error(`function "${head}" not defined`);
    }
  }
}

function evaluatePipeline(
  expr: string,
  ctx: unknown,
  vars: Readonly<Record<string, unknown>>,
  tableRows: string[][]
): unknown {
  const stages = splitTemplateExpr(expr, true);
  let current: unknown = undefined;
  let hasPiped = false;
  for (const stage of stages) {
    if (!stage) throw new Error("empty template pipeline");
    const tokens = splitTemplateExpr(stage, false);
    current = evalSingleCall(tokens, current, hasPiped, ctx, vars, tableRows);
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

function renderTemplateBlock(
  template: string,
  ctx: unknown,
  vars: Record<string, unknown>,
  tableRows: string[][]
): string {
  let output = "";
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf("{{", i);
    if (open === -1) {
      output += template.slice(i).split("\\n").join("\n").split("\\t").join("\t");
      break;
    }
    let prefix = template.slice(i, open).split("\\n").join("\n").split("\\t").join("\t");
    const trimLeft = template.slice(open + 2, open + 3) === "-";
    if (trimLeft) prefix = prefix.replace(/\s+$/u, "");
    output += prefix;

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
      const listVal = evaluatePipeline(targetExpr, ctx, vars, tableRows);
      if (listVal != null && typeof listVal !== "object") throw new Error("range cannot iterate over this value");
      const entries = Array.isArray(listVal) ? listVal.map((item, index) => [index, item] as const) :
        listVal ? Object.keys(listVal).sort().map(key => [key, (listVal as Record<string, unknown>)[key]] as const) : [];
      if (entries.length > 0) {
        for (const [idx, item] of entries) {
          const childVars = { ...vars };
          if (idxVar) childVars[idxVar] = idx;
          if (valVar) childVars[valVar] = item;
          output += renderTemplateBlock(bodySlice, item, childVars, tableRows);
        }
      } else if (elseSlice) {
        output += renderTemplateBlock(elseSlice, ctx, vars, tableRows);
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
      const condVal = evaluatePipeline(condExpr, ctx, vars, tableRows);
      if (isTruthy(condVal)) {
        output += renderTemplateBlock(bodySlice, isWith ? condVal : ctx, vars, tableRows);
      } else if (elseSlice) {
        output += renderTemplateBlock(elseSlice, ctx, vars, tableRows);
      }
      i = matched.endCloseIndex;
      continue;
    }

    const value = evaluatePipeline(rawInner, ctx, vars, tableRows);
    if (value !== undefined && value !== null) {
      output += typeof value === "object" ? JSON.stringify(value) : String(value);
    }
    i = nextIdx;
  }
  return output;
}

export function evaluateGoTemplate(data: unknown, templateSource: string): string {
  const tableRows: string[][] = [];
  let result = renderTemplateBlock(templateSource, data, { "": data }, tableRows);
  if (tableRows.length > 0) {
    result += tableRows.map((r) => r.join("\t")).join("\n") + "\n";
  }
  return result;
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

  let projected: unknown = data;
  if (jsonFlag !== undefined) {
    const fields = jsonFlag
      .split(",")
      .map((f) => f.trim())
      .filter((f) => f.length > 0);
    if (availableFields) {
      if (Array.isArray(data)) {
        projected = data.map((item) =>
          selectJsonFields(item as Record<string, unknown>, fields, availableFields)
        );
      } else if (data && typeof data === "object") {
        projected = selectJsonFields(data as Record<string, unknown>, fields, availableFields);
      }
    }
  }

  if (jqFlag !== undefined) {
    return evaluateJqExpression(projected, jqFlag, signal, maxOutputBytes);
  }
  if (templateFlag !== undefined) {
    const out = evaluateGoTemplate(projected, templateFlag);
    return out.endsWith("\n") ? out : `${out}\n`;
  }
  return `${JSON.stringify(projected, null, 2)}\n`;
}

function evalSimpleJqSync(data: unknown, expr: string): string | undefined {
  const trimmed = expr.trim();
  if (trimmed === ".") {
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
          return typeof val === "string" ? val : JSON.stringify(val ?? null);
        })
        .join("\n") + (data.length > 0 ? "\n" : "")
    );
  }
  const mIdxField = /^\.\[(\d+)\](?:\.([a-zA-Z0-9_]+))?$/u.exec(trimmed);
  if (mIdxField && Array.isArray(data)) {
    const idx = Number.parseInt(mIdxField[1]!, 10);
    const elem = data[idx];
    if (elem === undefined) return "null\n";
    if (!mIdxField[2]) {
      return typeof elem === "string" ? `${elem}\n` : `${JSON.stringify(elem, null, 2)}\n`;
    }
    const val = elem && typeof elem === "object" ? (elem as Record<string, unknown>)[mIdxField[2]] : null;
    return typeof val === "string" ? `${val}\n` : `${JSON.stringify(val ?? null)}\n`;
  }
  const mField = /^\.([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*)$/u.exec(trimmed);
  if (mField && data && typeof data === "object" && !Array.isArray(data)) {
    const val = resolvePathValue(data, trimmed);
    if (val === undefined) return "null\n";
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
