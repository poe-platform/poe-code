import { parseScad, type ParseOptions } from "./parser.js";
import { ScadSyntaxError, type Expression, type SourceLocation } from "./ast.js";
import { formatValue, type ScadValue } from "./values.js";

export interface CustomizerParameter {
  name: string;
  type: "number" | "string" | "boolean";
  initial: number | string | boolean | number[];
  group?: string;
  caption?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: { name: string; value: number | string }[];
}
export interface ParameterSchema { title: string; parameters?: CustomizerParameter[] }
export interface ParameterOptions extends ParseOptions {
  title?: string;
  definitions?: string;
  defines?: Readonly<Record<string, ScadValue>>;
  values?: Readonly<Record<string, ScadValue>>;
}

function literal(expression: Expression): CustomizerParameter["initial"] | undefined {
  if (expression.kind === "literal") return typeof expression.value === "number" && !Number.isFinite(expression.value) ? undefined : expression.value;
  if (expression.kind === "unary" && (expression.operator === "+" || expression.operator === "-")) {
    const value = literal(expression.operand);
    if (typeof value === "number") return expression.operator === "-" ? -value : value;
  }
  if (expression.kind === "vector" && expression.elements.length >= 1 && expression.elements.length <= 4) {
    const values = expression.elements.map(literal);
    if (values.every((value): value is number => typeof value === "number")) return values;
  }
  return undefined;
}

function numeric(text: string): number | undefined {
  if (!text || [...text].some(character => !"0123456789.eE+-".includes(character))) return undefined;
  const value = Number(text); return Number.isFinite(value) ? value : undefined;
}

function spaces(text: string): string {
  let start = 0, end = text.length;
  while (text[start] === " ") start++;
  while (text[end - 1] === " ") end--;
  return text.slice(start, end);
}

/** Read customizer controls without evaluating the model or loading its assets. */
export async function extractParameters(source: string, options: ParameterOptions = {}): Promise<ParameterSchema> {
  const sourceLength = source.length, override: SourceLocation = { file: options.filename ?? "<input>", offset: source.length + 1, line: source.split("\n").length + 1, column: 1 };
  source += "\n" + (options.definitions ?? "");
  const statements = parseScad(source, options), assignments = new Map(statements.filter(statement => statement.kind === "assignment").map(statement => [statement.name, statement]));
  const counts = new Map<number, number>();
  for (const statement of statements) counts.set(statement.location.line, (counts.get(statement.location.line) ?? 0) + 1);
  const comments = new Map<number, string>(), captions = new Map<number, string>(), groups: { offset: number; name: string | undefined }[] = [{ offset: 0, name: "Parameters" }];
  let line = 1, quoted = false, code = false, cutoff = Infinity, nextYield = 0;
  for (let i = 0; i < source.length; i++) {
    if (i >= nextYield) { nextYield = i + 65536; options.signal?.throwIfAborted(); await new Promise<void>(resolve => setTimeout(resolve, 0)); }
    const character = source[i];
    // Native customizer stops at the first non-comment brace, including one in a string.
    if (character === "{") { cutoff = line; break; }
    if (character === "\n") { line++; code = false; }
    if (quoted) {
      if (character === "\\") i++;
      else if (character === '"') quoted = false;
    } else if (character === '"') { quoted = true; code = true; }
    else if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i), next = end < 0 ? source.length : end, text = source.slice(i + 2, source[next - 1] === "\r" ? next - 1 : next);
      if (code) comments.set(line, spaces(text).trimStart());
      else if (i === 0 || source[i - 1] === "\n") captions.set(line + 1, text.trimStart().replaceAll("//", " "));
      i = next - 1;
    } else if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2), next = end < 0 ? source.length : end + 2, text = source.slice(i + 2, end < 0 ? next : end).trim();
      const close = text.indexOf("]");
      if (!source.slice(i, next).includes("\n")) groups.push({ offset: next, name: text.startsWith("[") && close >= 0 ? text.slice(1, close).trim() : undefined });
      for (; i < next; i++) if (source[i] === "\n") { line++; code = false; }
      i--;
    } else if (character?.trim()) code = true;
  }
  let optionCount = 0;
  const value = (text: string): string | number => {
    if (text.startsWith('"')) {
      try {
        const parsed = parseScad(`value=${text};`, options);
        if (parsed.length === 1 && parsed[0]?.kind === "assignment" && parsed[0].value.kind === "literal" && typeof parsed[0].value.value === "string") return parsed[0].value.value;
      } catch (error) { if (!(error instanceof ScadSyntaxError)) throw error; }
    }
    const words = text.replaceAll("(", " ").replaceAll(")", " ").split(" ").filter(Boolean).map(word => { const n = numeric(word); return n === undefined ? word : formatValue(n); });
    return numeric(text) ?? words.join(" ");
  };
  const parameters: CustomizerParameter[] = [];
  const names = new Set(assignments.keys()); let declarations = 0;
  for (const name in options.defines) if (Object.hasOwn(options.defines, name)) {
    options.signal?.throwIfAborted();
    names.add(name);
    if (names.size > (options.maxNodes ?? 1_000_000)) throw new RangeError("customizer parameter limit exceeded");
    if (++declarations % 4096 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  for (const name of names) {
    options.signal?.throwIfAborted();
    const assignment = assignments.get(name), sdk = Object.hasOwn(options.defines ?? {}, name) && (!assignment || assignment.location.offset < sourceLength);
    const location = sdk ? override : assignment!.location;
    if (location.line >= cutoff) continue;
    const declared = sdk ? options.defines![name] : literal(assignment!.value);
    const initial = typeof declared === "string" || typeof declared === "boolean" || typeof declared === "number" && Number.isFinite(declared) ? declared
      : Array.isArray(declared) && declared.length >= 1 && declared.length <= 4 && declared.every((n): n is number => typeof n === "number" && Number.isFinite(n)) ? declared : undefined;
    if (initial === undefined) continue;
    let low = 0, high = groups.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (groups[middle]!.offset <= location.offset) low = middle; else high = middle;
    }
    const group = groups[low]!.name;
    if (group === "Hidden") continue;
    const parameter: CustomizerParameter = { name, type: typeof initial === "string" ? "string" : typeof initial === "boolean" ? "boolean" : "number", initial };
    if (group) parameter.group = group;
    const caption = sdk ? undefined : captions.get(location.line);
    if (caption) parameter.caption = caption;
    const comment = !sdk && counts.get(location.line) === 1 ? comments.get(location.line) : undefined;
    let entries: string[][] | undefined;
    if (comment?.startsWith("[")) {
      const parts: string[][] = [[]]; let quoted = false, start = 1;
      for (let i = 1; i < comment.length; i++) {
        const character = comment[i];
        if (quoted && character === "\\") { i++; continue; }
        if (character === '"') quoted = !quoted;
        if (!quoted && (character === "," || character === ":" || character === "]")) {
          options.signal?.throwIfAborted();
          if (++optionCount > (options.maxNodes ?? 1_000_000)) throw new RangeError("customizer option limit exceeded");
          parts.at(-1)!.push(spaces(comment.slice(start, i))); start = i + 1;
          if (character === ",") parts.push([]);
          if (character === "]") {
            const tail = spaces(comment.slice(i + 1));
            if ((tail === "" || tail === "\t") && parts.every(part => part.every(text => text !== "" && !text.includes("[")))) entries = parts;
            break;
          }
        }
      }
    }
    const bounds = entries?.length === 1 ? entries[0]!.map(numeric) : undefined;
    if (entries?.some(entry => entry.length > 2) && !(bounds?.length === 3 && bounds.every(n => n !== undefined))) entries = undefined;
    if (parameter.type === "number" && bounds && bounds.length <= 3 && bounds.every((n): n is number => n !== undefined)) {
      let minimum = bounds.length === 1 ? 0 : bounds[0]!, maximum = bounds.at(-1)!;
      for (const n of Array.isArray(initial) ? initial : [initial as number]) {
        if (bounds.length > 1 && n < minimum) { options.onDiagnostic?.({ severity: "warning", message: `Parameter "${name}": value ${n} is below the declared minimum ${minimum}, adjusting minimum value`, location }); minimum = n; }
        if (n > maximum) { options.onDiagnostic?.({ severity: "warning", message: `Parameter "${name}": value ${n} is above the declared maximum ${maximum}, adjusting maximum value`, location }); maximum = n; }
      }
      parameter.min = minimum; parameter.max = maximum; parameter.step = bounds.length === 3 ? bounds[1]! : 1;
    } else if (entries && (typeof initial === "number" || typeof initial === "string") && !(typeof initial === "string" && bounds?.length === 1 && bounds[0] !== undefined)) {
      parameter.options = entries.map(entry => { const choice = value(entry[0]!); return { value: choice, name: entry[1] !== undefined ? String(value(entry[1])) : String(choice) }; });
      if (!parameter.options.some(option => option.value === initial)) parameter.options.unshift({ value: initial, name: String(initial) });
    } else if (typeof initial === "number") parameter.step = numeric(comment ?? "") ?? 1;
    const saved = options.values?.[name];
    // An upper-only annotation exposes min: 0 as metadata, not a preset lower bound.
    const minimum = bounds?.length === 1 ? -Infinity : parameter.min ?? -Infinity;
    if (parameter.options) {
      if (parameter.options.some(option => option.value === saved)) parameter.initial = saved as number | string;
    } else if (typeof initial === "number" && typeof saved === "number" && Number.isFinite(saved)) parameter.initial = Math.max(minimum, Math.min(parameter.max ?? Infinity, saved));
    else if (typeof initial === "string" && typeof saved === "string" || typeof initial === "boolean" && typeof saved === "boolean") parameter.initial = saved;
    else if (Array.isArray(initial) && Array.isArray(saved) && saved.length === initial.length && saved.every((n): n is number => typeof n === "number" && Number.isFinite(n))) parameter.initial = saved.map(n => Math.max(minimum, Math.min(parameter.max ?? Infinity, n)));
    if (bounds && bounds.length > 1 && parameter.min !== undefined && parameter.max !== undefined) {
      // Accept presets against the original adjusted bounds, then export bounds for the accepted value.
      const current = Array.isArray(parameter.initial) ? parameter.initial : [parameter.initial as number];
      parameter.min = Math.min(bounds[0]!, ...current);
      parameter.max = Math.max(bounds.at(-1)!, ...current);
    }
    parameters.push(parameter);
  }
  const filename = options.filename?.replaceAll("\\", "/").split("/").at(-1), dot = filename?.lastIndexOf(".") ?? -1;
  options.signal?.throwIfAborted();
  return { title: options.title ?? (filename ? dot > 0 ? filename.slice(0, dot) : filename : "Untitled"), ...(parameters.length ? { parameters } : {}) };
}
