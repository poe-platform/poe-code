import { parseScad, ScadSyntaxError, type EvaluateOptions, type Expression, type ParseOptions, type ScadValue } from "openscad-engine";

function literal(expression: Expression): number | string | boolean | number[] | undefined {
  if (expression.kind === "literal") return expression.value;
  if (expression.kind === "unary" && ["+", "-"].includes(expression.operator)) {
    const value = literal(expression.operand);
    if (typeof value === "number") return expression.operator === "-" ? -value : value;
  }
  if (expression.kind === "vector" && expression.elements.length >= 2 && expression.elements.length <= 4) {
    const values = expression.elements.map(literal);
    if (values.every((value): value is number => typeof value === "number" && Number.isFinite(value))) return values;
  }
  return undefined;
}

function number(text: string): number | undefined {
  text = text.trim();
  if (!text) return undefined;
  for (const character of text) if (!"0123456789.eE+-".includes(character)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

function annotationParts(comment: string | undefined, allocate: () => void): string[][] | undefined {
  if (!comment?.startsWith("[")) return undefined;
  const entries: string[][] = [[]]; let quoted = false, start = 1;
  for (let i = 1; i < comment.length; i++) {
    const character = comment[i];
    if (quoted && character === "\\") { i++; continue; }
    if (character === '"') quoted = !quoted;
    if (!quoted && (character === "," || character === ":" || character === "]")) {
      allocate();
      entries.at(-1)!.push(comment.slice(start, i).trim()); start = i + 1;
      if (character === ",") entries.push([]);
      if (character === "]") return entries;
    }
  }
  return undefined;
}

/** Saved customizer values are data, never arbitrary SCAD expressions. */
export async function customizerDefinitions(source: string, values: Record<string, unknown>, options: ParseOptions & Pick<EvaluateOptions, "defines" | "definitions">): Promise<{ definitions: string; warnings: string[]; values: Record<string, ScadValue> }> {
  const sourceLength = source.length, overrideLine = source.split("\n").length + 1;
  source += "\n" + (options.definitions ?? "");
  const statements = parseScad(source, options), comments = new Map<number, string>();
  const assignments = new Map(statements.filter(statement => statement.kind === "assignment").map(statement => [statement.name, statement]));
  const assignmentLines = new Set([...assignments.values()].map(statement => statement.location.line));
  let line = 1, quoted = false, cutoff = Infinity, nextYield = 0;
  for (let i = 0; i < source.length; i++) {
    if (i >= nextYield) { nextYield = i + 65536; options.signal?.throwIfAborted(); await new Promise<void>(resolve => setTimeout(resolve, 0)); }
    const character = source[i];
    if (character === "{") { cutoff = line; break; }
    if (character === "\n") line++;
    if (quoted) {
      if (character === "\\") i++;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i), next = end < 0 ? source.length : end;
      if (assignmentLines.has(line)) comments.set(line, source.slice(i + 2, next));
      i = next - 1;
    } else if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      for (; i < (end < 0 ? source.length : end + 2); i++) if (source[i] === "\n") line++;
      i--;
    }
  }
  const lineCounts = new Map<number, number>();
  for (const statement of statements) lineCounts.set(statement.location.line, (lineCounts.get(statement.location.line) ?? 0) + 1);
  const parameters = new Map<string, { initial: ScadValue; line: number; comment?: string | undefined }>();
  for (const [name, statement] of assignments) {
    parameters.set(name, { initial: literal(statement.value), line: statement.location.line,
      comment: lineCounts.get(statement.location.line) === 1 ? comments.get(statement.location.line)?.trim() : undefined });
  }
  // SDK defines replace source declarations without inheriting their annotations.
  // A final CLI declaration still takes precedence and is evaluated in model scope.
  for (const [name, initial] of Object.entries(options.defines ?? {})) {
    const statement = assignments.get(name);
    if (!statement || statement.location.offset < sourceLength) parameters.set(name, { initial, line: overrideLine });
  }
  const definitions: string[] = [], warnings: string[] = [];
  const applied: Record<string, ScadValue> = Object.create(null);
  let optionCount = 0;
  for (const [name, parameter] of parameters) {
    options.signal?.throwIfAborted();
    if (parameter.line >= cutoff) continue;
    const { initial, comment } = parameter, raw = values[name];
    if (typeof initial !== "number" && typeof initial !== "string" && typeof initial !== "boolean"
      && !(Array.isArray(initial) && initial.length >= 2 && initial.length <= 4
        && initial.every((value): value is number => typeof value === "number" && Number.isFinite(value)))) continue;
    const entries = annotationParts(comment, () => {
      if (++optionCount > (options.maxNodes ?? 1_000_000)) throw new RangeError("customizer option limit exceeded");
    }), bounds = entries?.length === 1 ? entries[0]!.map(number) : undefined;
    let minimum: number | undefined, maximum: number | undefined;
    if ((typeof initial === "number" || Array.isArray(initial)) && bounds && bounds.length <= 3 && bounds.every((n): n is number => n !== undefined)) {
      minimum = bounds.length === 1 ? -Infinity : bounds[0]!; maximum = bounds.at(-1)!;
      for (const value of Array.isArray(initial) ? initial : [initial]) {
        if (value < minimum) { warnings.push(`Parameter "${name}": value ${value} is below the declared minimum ${minimum}, adjusting minimum value`); minimum = value; }
        if (value > maximum) { warnings.push(`Parameter "${name}": value ${value} is above the declared maximum ${maximum}, adjusting maximum value`); maximum = value; }
      }
    }
    if (!Object.hasOwn(values, name)) continue;
    const text = raw === null ? "null" : typeof raw === "object" || raw === undefined ? "" : String(raw);
    let value: typeof initial | undefined;
    if (entries && (typeof initial === "number" || typeof initial === "string") && minimum === undefined && !(typeof initial === "string" && bounds?.length === 1 && bounds[0] !== undefined)) {
      const numeric = number(text);
      const choices = entries.map(entry => {
        const choice = entry[0]!;
        if (choice.startsWith('"')) {
          try {
            const parsed = parseScad(`choice=${choice};`, options);
            if (parsed.length === 1 && parsed[0]?.kind === "assignment" && parsed[0].value.kind === "literal" && typeof parsed[0].value.value === "string") return parsed[0].value.value;
          } catch (error) { if (!(error instanceof ScadSyntaxError)) throw error; }
        }
        return number(choice) ?? choice;
      });
      value = choices.find(choice => typeof choice === "number" ? choice === numeric : choice === text);
    } else if (typeof initial === "number") value = number(text);
    else if (typeof initial === "string") value = text;
    else if (typeof initial === "boolean") {
      // Native accepts ASCII whitespace, but not Unicode whitespace such as NBSP.
      const boolean = /^[ \t\n\r\v\f]*(true|false|1|0)[ \t\n\r\v\f]*$/.exec(text);
      if (boolean) value = boolean[1] === "true" || boolean[1] === "1";
    }
    else {
      const vector = text.trim();
      if (vector.startsWith("[") && vector.endsWith("]")) {
        const components = vector.slice(1, -1).split(",", initial.length + 1).map(number);
        if (components.length === initial.length && components.every((n): n is number => n !== undefined)) value = components;
      }
    }
    if (value === undefined) continue;
    if ((typeof value === "number" || Array.isArray(value)) && minimum !== undefined && maximum !== undefined) {
      const clamp = (n: number): number => Math.max(minimum!, Math.min(maximum!, n));
      value = Array.isArray(value) ? value.map(clamp) : clamp(value);
    }
    const encoded = typeof value === "string" ? '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t") + '"' : JSON.stringify(value);
    definitions.push(`${name}=${encoded};`);
    applied[name] = value;
  }
  return { definitions: definitions.join("\n"), warnings, values: applied };
}
