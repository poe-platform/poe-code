import type {ParsedSourceModule} from "./module-syntax.js";
import { parse, parseExecutableModule, parseModule, parseSourceModule, type FunctionNode, type Module, type ParseResult } from "./parser.js";
import { SandboxError, type CompileOwner } from "../interp/budget.js";
import { functionSources, type FunctionSource } from "./function-source.js";

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const IGNORED_KEYS = new Set(["nodeId", "raw", "span"]);

// Before syntax is complete, identity includes the exact source and grammar.
export function hashCompilationSource(source: string, sourceType?: "module", importSpecifiers?: readonly string[]): string {
  let hash = FNV_OFFSET_BASIS;
  const text = JSON.stringify([sourceType ?? "function", sourceType === "module" ? undefined : importSpecifiers, source]);
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return `raw:${hash.toString(16).padStart(8, "0")}`;
}

export function hashSource(
  source: string,
  owner?: CompileOwner,
  includeFunctionSource = true,
  sourceType?: "module",
  admittedSource = false
): string {
  if (sourceType === "module") return hashParsedAst(parseSourceModule(source, "<input>", owner, {admittedSource}), includeFunctionSource);
  try {
    return hashParsedAst(parse(source, "<input>", owner, admittedSource), includeFunctionSource);
  } catch (error) {
    if (error instanceof SandboxError) throw error;
    try {
      return hashParsedAst(parseModule(source, "<input>", owner, admittedSource), includeFunctionSource);
    } catch (error) {
      if (error instanceof SandboxError) throw error;
      // Preserve existing hashes, including the single-expression representation,
      // while admitting executable syntax such as a bare return followed by ASI.
      return hashParsedAst(parseExecutableModule(source, "<input>", owner, undefined, undefined, admittedSource), includeFunctionSource);
    }
  }
}

export function hashParsedAst(ast: Module | ParseResult | ParsedSourceModule, includeFunctionSource = true): string {
  let hash = FNV_OFFSET_BASIS;
  type Context = { includeTemplateRaw: boolean; enclosingSource?: FunctionSource };
  type Frame = Context & (
    | { kind: "value"; value: unknown; identifierName?: boolean }
    | { kind: "array"; values: unknown[]; index: number }
    | { kind: "object"; value: Record<string, unknown>; keys: string[]; index: number }
  );
  const pending: Frame[] = [{ kind: "value", value: ast, includeTemplateRaw: false }];
  while (pending.length > 0) {
    const frame = pending.at(-1)!;
    if (frame.kind === "array") {
      if (frame.index > 0) write(",");
      if (frame.index === frame.values.length) {
        write("]");
        pending.pop();
      } else pending.push({ kind: "value", value: frame.values[frame.index++],
        includeTemplateRaw: frame.includeTemplateRaw, enclosingSource: frame.enclosingSource });
      continue;
    }
    if (frame.kind === "object") {
      if (frame.index > 0) write(",");
      if (frame.index === frame.keys.length) {
        write("}");
        pending.pop();
      } else {
        const key = frame.keys[frame.index++];
        const record = frame.value;
        write(JSON.stringify(key));
        write(":");
        pending.push({ kind: "value", value: record[key],
          includeTemplateRaw: shouldIncludeTemplateRaw(record, key, frame.includeTemplateRaw),
          enclosingSource: frame.enclosingSource,
          identifierName: (key === "property" && record.type === "MemberExpression" && !record.computed) ||
            (key === "key" && !record.computed) ||
            ((key === "imported" || key === "local") && record.type === "ImportSpecifier") ||
            (key === "exported" && record.type === "ExportSpecifier") });
      }
      continue;
    }
    pending.pop();
    const { value, includeTemplateRaw, enclosingSource, identifierName } = frame;
    if (value === null) {
      write("null");
      continue;
    }

    if (value === undefined) {
      write("undefined");
      continue;
    }

    if (Array.isArray(value)) {
      write("[");
      pending.push({ kind: "array", values: value, index: 0, includeTemplateRaw, enclosingSource });
      continue;
    }

    switch (typeof value) {
      case "boolean":
        write(value ? "true" : "false");
        break;
      case "number":
        write(Object.is(value, -0) ? "-0" : String(value));
        break;
      case "string":
        write(JSON.stringify(value));
        break;
      case "object": {
        const record = value as Record<string, unknown>;
        // Keep persisted hashes stable across the undefined literal-to-identifier
        // parser repair. Property/import names already used Identifier nodes.
        if (record.type === "Identifier" && record.name === "undefined" && !identifierName) {
          pending.push({ kind: "value", value: { type: "UndefinedLiteral", value: undefined }, includeTemplateRaw: false });
          break;
        }
        const source = includeFunctionSource
          ? functionSources.get(value as FunctionNode)
          : undefined;
        if (
          source !== undefined &&
          !(
            enclosingSource !== undefined &&
            source.text === enclosingSource.text &&
            source.start >= enclosingSource.start &&
            source.end <= enclosingSource.end
          )
        ) {
          write("function-source:");
          write(String(source.end - source.start));
          write(":");
          write(source.text, source.start, source.end);
        }
        const keys = Object.keys(value)
          .filter((key) => shouldHashKey(record, key, includeTemplateRaw))
          .sort();

        write("{");
        pending.push({ kind: "object", value: record, keys, index: 0,
          includeTemplateRaw, enclosingSource: source ?? enclosingSource });
        break;
      }
      default:
        throw new TypeError(`Unsupported AST value type: ${typeof value}`);
    }
  }

  return hash.toString(16).padStart(8, "0");

  function write(chunk: string, start = 0, end = chunk.length): void {
    for (let index = start; index < end; index += 1) {
      hash ^= chunk.charCodeAt(index);
      hash = Math.imul(hash, FNV_PRIME) >>> 0;
    }
  }
}

function shouldHashKey(
  record: Record<string, unknown>,
  key: string,
  includeTemplateRaw: boolean
): boolean {
  if (key !== "raw") {
    return !IGNORED_KEYS.has(key);
  }

  return includeTemplateRaw || record.type === "RegexLiteral";
}

function shouldIncludeTemplateRaw(
  record: Record<string, unknown>,
  key: string,
  includeTemplateRaw: boolean
): boolean {
  if (record.type === "TaggedTemplateExpression" && key === "quasi") {
    return true;
  }

  if (includeTemplateRaw && record.type === "TemplateLiteral" && key === "quasis") {
    return true;
  }

  if (includeTemplateRaw && record.type === "TemplateElement" && key === "value") {
    return true;
  }

  return false;
}
