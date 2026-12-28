import { utf8ByteLength } from "safe-bash-query-engine/bytes";
import { MikeError } from "./native-work.js";

export type Expression =
  | { kind: "identity" | "iterate" }
  | { kind: "recursive"; includeKeys?: boolean }
  | { kind: "literal"; value: string | boolean | bigint | number | null; source?: string }
  | { kind: "interpolate"; parts: (string | Expression)[] }
  | { kind: "variable"; name: string }
  | { kind: "bind"; name: string; source: Expression; body: Expression }
  | { kind: "reduce"; name: string; source: Expression; initial: Expression; body: Expression }
  | { kind: "group"; body: Expression }
  | { kind: "field"; base: Expression; key: Expression; optional?: boolean }
  | { kind: "slice"; base: Expression; start: Expression; end: Expression }
  | { kind: "pipe" | "binary"; operator: string; left: Expression; right: Expression }
  | { kind: "call"; name: string; args: Expression[] }
  | { kind: "array"; body?: Expression }
  | { kind: "object"; fields: { key: Expression; value?: Expression }[] };

interface Token { text: string; offset: number; kind: "symbol" | "string" | "number" | "name" | "end" }

const stringEscapes: Readonly<Record<string, string>> = { "\\": "\\", '"': '"', n: "\n", t: "\t", r: "\r", f: "\f", v: "\v", b: "\b", a: "\x07" };

function lexerError(source: string, offset: number): MikeError {
  let sample = '"';
  let count = 0;
  for (const character of source.slice(offset)) {
    if (count++ === 16) { sample += "..."; break; }
    switch (character) {
      case '"': sample += '\\"'; break;
      case "\\": sample += "\\\\"; break;
      case "\x07": sample += "\\a"; break;
      case "\b": sample += "\\b"; break;
      case "\f": sample += "\\f"; break;
      case "\n": sample += "\\n"; break;
      case "\r": sample += "\\r"; break;
      case "\t": sample += "\\t"; break;
      case "\v": sample += "\\v"; break;
      default: {
        const point = character.codePointAt(0)!;
        if (character === " " || /[\p{L}\p{M}\p{N}\p{P}\p{S}]/u.test(character)) sample += character;
        else if (point < 0x80) sample += `\\x${point.toString(16).padStart(2, "0")}`;
        else if (point <= 0xffff) sample += `\\u${point.toString(16).padStart(4, "0")}`;
        else sample += `\\U${point.toString(16).padStart(8, "0")}`;
      }
    }
  }
  const lines = source.slice(0, offset).split("\n");
  return new MikeError(`${lines.length}:${Array.from(lines.at(-1)!).length + 1}: lexer: invalid input text ${sample}"`);
}

const priorities: Readonly<Record<string, number>> = { ",": 1, "|": 2, "=": 3, "=c": 3, "|=": 3, "+=": 3, "-=": 3, "*=": 3, "//": 4, or: 5, and: 6, "==": 7, "!=": 7, ">": 7, "<": 7, ">=": 7, "<=": 7, "+": 8, "-": 8, "*": 8, "/": 8, "%": 8 };
const codecFormats = ["yaml", "json", "xml", "props", "csv", "tsv"];
const aliases: Readonly<Record<string, string>> = Object.fromEntries([
  ...codecFormats.flatMap(format => [[`to${format}`, `to_${format}`], [`from${format}`, `from_${format}`], [`@${format}d`, `from_${format}`]]),
  ["to_string", "tostring"], ["iskey", "is_key"],
  ["headComment", "head_comment"], ["headcomment", "head_comment"],
  ["lineComment", "line_comment"], ["linecomment", "line_comment"],
  ["footComment", "foot_comment"], ["footcomment", "foot_comment"],
  ["splitDoc", "split_doc"], ["splitdoc", "split_doc"], ["fromunix", "from_unix"], ["tounix", "to_unix"],
  ["loadstr", "load_str"], ["strload", "load_str"], ["str_load", "load_str"],
  ["loadxml", "load_xml"], ["xmlload", "load_xml"], ["xml_load", "load_xml"], ["loadprops", "load_props"], ["loadbase64", "load_base64"],
]);
const functions = new Set([...codecFormats.flatMap(format => [`to_${format}`, `from_${format}`, `@${format}`]),
  "@base64", "@base64d", "@uri", "@urid", "@sh", "load", "load_str", "load_xml", "load_props", "load_base64",
  "envsubst", "with", "pivot", "split_doc", "now", "to_unix", "from_unix", "tz", "format_datetime", "with_dtf", "to_number", "tostring", "error", "any", "all", "path", "parent", "key", "is_key", "select", "map", "map_values", "any_c", "all_c", "contains", "has", "length", "keys", "tag", "type", "kind", "style", "head_comment", "line_comment", "foot_comment", "comments", "anchor", "alias", "documentIndex", "document_index", "di", "fileIndex", "file_index", "fi", "filename", "env", "strenv", "del", "explode", "sort_keys", "not", "sort", "sort_by", "unique", "unique_by", "group_by", "flatten", "min", "max", "reverse", "to_entries", "from_entries", "with_entries", "pick", "omit", "upcase", "downcase", "trim", "test", "split", "join"]);

export function compileExpression(source: string, security: { readonly disableEnvOps?: boolean; readonly disableFileOps?: boolean; readonly maxExpressionBytes?: number; readonly maxExpressionDepth?: number } = {}): Expression {
  if (utf8ByteLength(source) > (security.maxExpressionBytes ?? Infinity)) throw new MikeError("yq limit exceeded: expression bytes");
  const tokens: Token[] = [];
  let offset = 0;
  while (offset < source.length) {
    const character = source[offset]!;
    if (/\s/u.test(character)) { offset++; continue; }
    const start = offset;
    if (source.startsWith("...", offset)) {
      tokens.push({ text: "...", offset, kind: "symbol" }); offset += 3; continue;
    }
    if (character === "@") {
      let end = offset + 1;
      while (end < source.length && (source[end]! >= "a" && source[end]! <= "z" || source[end]! >= "0" && source[end]! <= "9")) end++;
      const name = source.slice(offset, end);
      if (!functions.has(name) && !Object.hasOwn(aliases, name)) throw lexerError(source, offset);
      tokens.push({ text: name, offset, kind: "name" }); offset = end; continue;
    }
    if (character === "#") { while (offset < source.length && source[offset] !== "\n") offset++; continue; }
    if (character === '"') {
      offset++;
      let escaped = false;
      while (offset < source.length) { const next = source[offset++]!; if (!escaped && next === '"') break; if (!escaped && next === "\\") escaped = true; else escaped = false; }
      const text = source.slice(start, offset);
      tokens.push({ text, offset: start, kind: "string" });
      continue;
    }
    if (character === "$" || character === ";" || character === "?") {
      tokens.push({ text: character, offset, kind: "symbol" }); offset++; continue;
    }
    if (character === "." && source[offset + 1] !== '"') {
      let end = offset + 1;
      while (end < source.length && !" ;}{:[],|.()=\n!".includes(source[end]!)) end++;
      if (end > offset + 1) {
        const optional = source[end - 1] === "?";
        const keyEnd = end - (optional ? 1 : 0);
        tokens.push({ text: ".", offset, kind: "symbol" }, { text: source.slice(offset + 1, keyEnd), offset: offset + 1, kind: "name" });
        if (optional) tokens.push({ text: "?", offset: keyEnd, kind: "symbol" });
        offset = end; continue;
      }
    }
    if (character === "0" && (source[offset + 1] === "x" || source[offset + 1] === "X")) {
      let end = offset + 2;
      while (end < source.length && "0123456789abcdefABCDEF".includes(source[end]!)) end++;
      if (end === offset + 2 || source[offset - 1] === "-") throw lexerError(source, offset + 1);
      const text = source.slice(offset, end);
      if (BigInt(text) > 9223372036854775807n) throw new MikeError(`strconv.ParseInt: parsing ${JSON.stringify(text.slice(2))}: value out of range`);
      const tail = /^[A-Za-z_][A-Za-z_0-9-]*/u.exec(source.slice(end))?.[0];
      if (tail && !functions.has(tail) && !["true", "false", "null", "or", "and", "as", "ireduce"].includes(tail)) throw lexerError(source, end);
      tokens.push({text, offset, kind: "number"}); offset = end; continue;
    }
    if (source.startsWith("-0x", offset) || source.startsWith("-0X", offset)) throw lexerError(source, offset + 2);
    const number = /^-?(?:[0-9]+(?:\.[0-9]+)?)(?:[eE][+-]?[0-9]+)?/u.exec(source.slice(offset));
    if (number) {
      const exponent = number[0].search(/[eE]/u);
      const whole = number[0].split(/[.eE]/u)[0]!.replace("-", "");
      const coefficient = exponent < 0 ? number[0] : number[0].slice(0, exponent);
      if (!coefficient.includes(".")) {
        const integer = BigInt(coefficient);
        if (integer !== BigInt.asIntN(64, integer)) throw new MikeError(`strconv.ParseInt: parsing ${JSON.stringify(coefficient)}: value out of range`);
      }
      if (exponent >= 0 && (whole.length !== 1 || whole === "0")) {
        throw lexerError(source, offset + exponent);
      }
      tokens.push({ text: number[0], offset, kind: "number" }); offset += number[0].length; continue;
    }
    const name = /^[A-Za-z_][A-Za-z_0-9-]*/u.exec(source.slice(offset));
    if (name) {
      const previous = tokens.at(-1)?.text;
      const rawName = previous === "$" || previous === "." || (previous === "(" && ["env", "strenv"].includes(tokens.at(-2)?.text ?? ""));
      if (!rawName && !functions.has(name[0]) && !Object.hasOwn(aliases, name[0]) && !["nu", "ne", "ff", "true", "false", "null", "or", "and", "as", "ireduce", "match", "capture", "sub", "envsubst", "load", "load_str", "load_xml", "load_props", "load_base64"].includes(name[0])) throw lexerError(source, offset);
      tokens.push({ text: name[0], offset, kind: "name" }); offset += name[0].length; continue;
    }
    if (character === "*") {
      offset++;
      if (source[offset] === "=") offset++;
      while (offset < source.length && "+d?nc".includes(source[offset]!)) offset++;
      tokens.push({ text: source.slice(start, offset), offset: start, kind: "symbol" });
      continue;
    }
    const symbol = /^(?:\|=|=c|\+=|-=|==|!=|>=|<=|\/\/|\.\.|[.[\]{}(),:|+*/%<>=-])/u.exec(source.slice(offset));
    if (!symbol) throw lexerError(source, offset);
    tokens.push({ text: symbol[0], offset, kind: "symbol" }); offset += symbol[0].length;
  }
  tokens.push({ text: "", offset, kind: "end" });
  let position = 0;
  let nesting = 0;
  const peek = () => tokens[position]!;
  const take = () => tokens[position++]!;
  const expect = (text: string) => { if (take().text !== text) throw new MikeError("bad expression, please check expression syntax"); };
  const literal = (value: string | boolean | bigint | number | null): Expression => ({ kind: "literal", value });
  const string = (text: string, dotKey = false): Expression => {
    if (!text.endsWith('"') || text.length < 2) throw new MikeError("bad expression, please check expression syntax");
    if (dotKey) return literal(text.slice(1, -1));
    let decoded = "";
    for (let index = 1; index < text.length - 1; index++) {
      const character = text[index]!;
      if (character === "\\" && index + 1 < text.length - 1) {
        const next = text[index + 1]!;
        if (next === "\\" && text[index + 2] === "(") { decoded += "\\\\"; index++; continue; }
        const escape = stringEscapes[next];
        if (escape !== undefined) { decoded += escape; index++; continue; }
      }
      decoded += character;
    }
    const parts: (string | Expression)[] = [];
    let body = "";
    for (let index = 0; index < decoded.length; index++) {
      const character = decoded[index]!;
      if (character === "\\" && decoded[index + 1] === "(") {
        parts.push(body); body = "";
        index += 2;
        let expression = "", brackets = 0;
        for (; index < decoded.length; index++) {
          const next = decoded[index]!;
          if (next === ")") { if (brackets === 0) break; brackets--; }
          else if (next === "(") brackets++;
          else if (next === "\\" && [")", "\\"].includes(decoded[index + 1]!)) { expression += decoded[++index]; continue; }
          expression += next;
        }
        if (index === decoded.length) throw new MikeError("bad expression, please check expression syntax");
        parts.push(compileExpression(expression, {
          ...security, maxExpressionDepth: (security.maxExpressionDepth ?? Infinity) - nesting,
        }));
      } else {
        if (character === "\\" && decoded[index + 1] === "\\") index++;
        body += character;
      }
    }
    parts.push(body);
    return parts.length === 1 ? literal(body) : { kind: "interpolate", parts };
  };
  const parse = (minimum = 0, parameters = false): Expression => {
    if (++nesting > (security.maxExpressionDepth ?? Infinity)) throw new MikeError("yq limit exceeded: expression depth");
    const original = take();
    const spellingName = original.text;
    const token = original.kind === "name" && Object.hasOwn(aliases, original.text) ? { ...original, text: aliases[original.text]! } : original;
    let result: Expression;
    if (token.text === ".") {
      result = { kind: "identity" };
      if (peek().offset === token.offset + 1 && (peek().kind === "name" || peek().kind === "string")) { const key = take(); result = { kind: "field", base: result, key: key.kind === "string" ? string(key.text, true) : literal(key.text) }; }
    } else if (token.text === "$") {
      const name = take();
      if (name.kind !== "name" || name.offset !== token.offset + 1) throw new MikeError("bad expression, please check expression syntax");
      result = { kind: "variable", name: name.text };
    } else if (token.text === ".." || token.text === "...") result = { kind: "recursive", includeKeys: token.text === "..." };
    else if (token.text === "(") { result = { kind: "group", body: parse(0, parameters) }; expect(")"); }
    else if (token.text === "[") { result = peek().text === "]" ? { kind: "array" } : { kind: "array", body: parse() }; expect("]"); }
    else if (token.text === "{") {
      const fields: { key: Expression; value?: Expression }[] = [];
      while (peek().text !== "}") {
        const key = parse(3);
        if (peek().text === ":") {
          take(); fields.push({ key, value: parse(2) });
        } else fields.push({ key });
        if (peek().text !== ",") break;
        take();
      }
      expect("}"); result = { kind: "object", fields };
    } else if (token.text === "-") {
      throw new MikeError("'-' expects 2 args but there is 1");
    } else if (token.kind === "number") result = { kind: "literal", value: token.text.slice(0, 2).toLowerCase() !== "0x" && /[.eE]/u.test(token.text) ? Number(token.text) : BigInt(token.text), source: token.text };
    else if (token.kind === "string") result = string(token.text);
    else if (["true", "false", "null"].includes(token.text)) result = literal(JSON.parse(token.text) as boolean | null);
    else if (security.disableEnvOps && ["env", "strenv", "envsubst"].includes(token.text)) throw new MikeError("env operations have been disabled");
    else if (security.disableFileOps && ["load", "load_str", "load_xml", "load_props", "load_base64"].includes(token.text)) throw new MikeError("file operations have been disabled");
    else if (token.text === "match" || token.text === "capture" || token.text === "test") {
      expect("(");
      let body = parse(0, true);
      while (body.kind === "group") body = body.body;
      const args = body.kind === "binary" && body.operator === ";" ? [body.left, body.right] : [body];
      expect(")");
      result = { kind: "call", name: token.text, args };
    }
    else if (token.text === "sub" || token.text === "with" || token.text === "with_dtf") {
      expect("(");
      const pattern = parse(token.text === "sub" ? 3 : 0);
      if (peek().text === ";") take(); else expect(",");
      const replacement = parse(token.text === "sub" ? 3 : 0);
      expect(")");
      result = { kind: "call", name: token.text, args: [pattern, replacement] };
    }
    else if (functions.has(token.text)) {
      const args: Expression[] = [];
      if (peek().text === "(") {
        take();
        if (token.text === "env" || token.text === "strenv") args.push(literal(take().text));
        else if (token.text === "envsubst") {
          while (peek().text !== ")") {
            const option = take().text;
            if (!["nu", "ne", "ff"].includes(option)) throw new MikeError("invalid envsubst option");
            args.push(literal(option));
            if (peek().text !== ",") break;
            take();
          }
        } else if (peek().text !== ")") args.push(parse());
        expect(")");
      }
      if (["to_json", "to_yaml", "to_xml"].includes(token.text)) {
        const spelling = source.slice(token.offset + spellingName.length, tokens[position - 1]!.offset + tokens[position - 1]!.text.length);
        const width = spelling.slice(1, -1);
        if (spelling && (spelling[0] !== "(" || spelling.at(-1) !== ")" || [...width].some(char => !"0123456789".includes(char)))) {
          throw new MikeError("bad expression, please check expression syntax");
        }
      }
      const needsArgument = ["load", "load_str", "load_xml", "load_props", "load_base64", "tz", "format_datetime", "error", "select", "map", "map_values", "any_c", "all_c", "contains", "has", "env", "strenv", "del", "explode", "sort_keys", "sort_by", "unique_by", "group_by", "with_entries", "pick", "omit", "test", "split", "join"].includes(token.text);
      if (needsArgument && args.length === 0) throw new MikeError(`'${token.text}' expects 1 arg but received none`);
      if ((token.text === "parent" || token.text === "flatten") && args.length) {
        const level = args[0]!;
        if (level.kind !== "literal" || typeof level.value !== "bigint" || level.value < 0n) throw new MikeError(`${token.text} expects a non-negative integer level`);
      }
      if (!needsArgument && !["parent", "to_json", "to_yaml", "to_xml", "flatten", "envsubst"].includes(token.text) && args.length) throw new MikeError("bad expression, please check expression syntax");
      result = { kind: "call", name: token.text, args };
    } else if (token.kind === "end" && tokens.some(item => item.text === "[")) throw new MikeError("bad expression, could not find matching `]`");
    else throw lexerError(source, token.offset);
    while (true) {
      if (peek().text === "?" && result.kind === "field" && peek().offset === tokens[position - 1]!.offset + tokens[position - 1]!.text.length) {
        take(); result.optional = true; continue;
      }
      if (peek().text === ".") {
        if (result.kind === "literal" && (typeof result.value === "number" || typeof result.value === "bigint")) throw new MikeError("bad expression, please check expression syntax");
        take();
        if (peek().text === "[") continue;
        const key = take();
        if (key.kind !== "name" && key.kind !== "string") throw new MikeError("bad expression, please check expression syntax");
        result = { kind: "field", base: result, key: key.kind === "string" ? string(key.text, true) : literal(key.text) }; continue;
      }
      if (peek().text === "[") {
        take();
        if (peek().text === "]") result = { kind: "pipe", operator: "|", left: result, right: { kind: "iterate" } };
        else {
          const start = peek().text === ":" ? literal(0n) : parse();
          if (peek().text === ":") {
            take();
            const end: Expression = peek().text === "]" ? { kind: "call", name: "length", args: [] } : parse();
            result = { kind: "slice", base: result, start, end };
          } else result = { kind: "field", base: result, key: start };
        }
        expect("]");
        if (peek().text === "?" && peek().offset === tokens[position - 1]!.offset + 1) {
          take();
          if (result.kind === "field") result.optional = true;
        }
        continue;
      }
      const metadataName = Object.hasOwn(aliases, peek().text) ? aliases[peek().text]! : peek().text;
      if ((["tag", "style", "anchor"].includes(metadataName) || ["alias", "head_comment", "line_comment", "foot_comment", "comments"].includes(metadataName) && ["=", "|="].includes(tokens[position + 1]?.text ?? "")) && minimum <= 3) {
        take();
        result = { kind: "pipe", operator: "|", left: result, right: { kind: "call", name: metadataName, args: [] } }; continue;
      }
      if (peek().text === "as" && minimum <= 3) {
        take(); expect("$");
        const name = take();
        if (name.kind !== "name" || name.offset !== tokens[position - 2]!.offset + 1) throw new MikeError("bad expression, please check expression syntax");
        if (peek().text === "ireduce") {
          take(); expect("(");
          const initial = parse();
          expect(";");
          const body = parse();
          expect(")");
          result = { kind: "reduce", name: name.text, source: result, initial, body };
        } else {
          expect("|");
          result = { kind: "bind", name: name.text, source: result, body: parse(2) };
        }
        continue;
      }
      const operator = peek().text;
      const priority = parameters && operator === ";" ? 1 : priorities[operator] ?? (operator.startsWith("*=") ? priorities["*="] : operator.startsWith("*") ? priorities["*"] : undefined);
      if (priority === undefined || priority < minimum) break;
      take();
      if ((operator === "/" || operator === "//") && peek().text === "=") throw new MikeError(`'${operator}' expects 2 args but there is 1`);
      result = { kind: operator === "|" ? "pipe" : "binary", operator, left: result, right: parse(priority + (priority === 3 || priority >= 8 || parameters && priority === 1 ? 0 : 1), parameters) };
    }
    nesting--;
    return result;
  };
  if (!source.trim()) return { kind: "identity" };
  const result = parse();
  if (peek().kind !== "end") throw new MikeError("bad expression, please check expression syntax");
  return result;
}
