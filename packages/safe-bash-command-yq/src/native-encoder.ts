import { formatCommentEdits } from "./comments.js";
import { utf8ByteLength } from "safe-bash-query-engine/bytes";
import type { Node } from "yaml";
import { cloneNode, decodeDocuments, dereference, hexIntegerError, inspectNode, nodeTag, type Candidate, type YamlModule } from "./nodes.js";
import { mikeLimits, MikeError, type NativeWork } from "./native-work.js";
import { isTimestamp } from "./timestamp.js";

export interface EncodeOptions { format: "yaml" | "json"; indent: number; unwrap: boolean; compactSequence: boolean; preserveDocumentStart?: boolean }

export function parseInteger(source: string): bigint {
  const text = source.replaceAll("_", "");
  const sign = text.startsWith("-") || text.startsWith("+") ? text[0]! : "";
  let digits = sign ? text.slice(1) : text;
  const base = digits.startsWith("0x") || digits.startsWith("0X") ? 16 : digits.startsWith("0o") ? 8 : 10;
  if (base !== 10) digits = digits.slice(2);
  const parsed = sign + digits;
  const negative = parsed.startsWith("-");
  digits = parsed.startsWith("+") || negative ? parsed.slice(1) : parsed;
  let valid = digits.length > 0;
  for (const char of digits.toLowerCase()) if (!"0123456789abcdef".slice(0, base).includes(char)) { valid = false; break; }
  const value = valid ? BigInt(`${base === 16 ? "0x" : base === 8 ? "0o" : ""}${digits}`) * (negative ? -1n : 1n) : 0n;
  if (!valid || value < -(1n << 63n) || value >= (1n << 63n)) {
    throw new MikeError(`strconv.ParseInt: parsing ${JSON.stringify(parsed)}: ${valid ? "value out of range" : "invalid syntax"}`);
  }
  return value;
}

function quoteJsonString(value: string): string {
  return JSON.stringify(value).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

export function customNumericTag(source: string): string | undefined {
  if (source === "-0" || [".inf", ".Inf", ".INF", "+.inf", "+.Inf", "+.INF", "-.inf", "-.Inf", "-.INF", ".nan", ".NaN", ".NAN"].includes(source)) return "!!float";
  if (!source || !"0123456789+-.".includes(source[0]!)) return undefined;
  const clean = source.replaceAll("_", "");
  const negative = clean.startsWith("-");
  let digits = clean.startsWith("+") || negative ? clean.slice(1) : clean;
  const radix = digits.startsWith("0x") || digits.startsWith("0X") ? 16
    : digits.startsWith("0b") || digits.startsWith("0B") ? 2
    : digits.startsWith("0o") || digits.startsWith("0O") || digits.length > 1 && digits.startsWith("0") ? 8 : 10;
  if (["0x", "0X", "0b", "0B", "0o", "0O"].includes(digits.slice(0, 2))) digits = digits.slice(2);
  let integer = digits.length > 0;
  for (const char of digits.toLowerCase()) if (!"0123456789abcdef".slice(0, radix).includes(char)) { integer = false; break; }
  if (integer) {
    const value = BigInt(`${radix === 16 ? "0x" : radix === 8 ? "0o" : radix === 2 ? "0b" : ""}${digits}`) * (negative ? -1n : 1n);
    if (value >= -(1n << 63n) && value < (1n << 64n)) return "!!int";
  }
  for (const char of clean) if (!"0123456789+-.eE".includes(char)) return "!!str";
  if (source.startsWith(".")) for (let i = 0; i < source.length; i++) {
    if (source[i] === "_" && (!"0123456789".includes(source[i - 1] ?? " ") || !"0123456789".includes(source[i + 1] ?? " "))) return "!!str";
  }
  return Number.isFinite(Number(clean)) ? "!!float" : "!!str";
}

function hexFloat(source: string): number | undefined {
  const parts = /^([+-]?)0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?[pP]([+-]?[0-9]+)$/u.exec(source);
  if (!parts || !parts[2] && !parts[3]) return undefined;
  const negative = parts[1] === "-";
  const integer = BigInt(`0x${parts[2]}${parts[3] ?? ""}`);
  if (!integer) return negative ? -0 : 0;
  const exponent = Number(parts[4]) - 4 * (parts[3]?.length ?? 0);
  const bits = integer.toString(2).length;
  const highest = exponent + bits - 1;
  if (highest > 1023) return negative ? -Infinity : Infinity;
  if (highest < -1075) return negative ? -0 : 0;
  const shift = Math.max(0, bits - 53, -1074 - exponent);
  let rounded = integer >> BigInt(shift);
  if (shift) {
    const remainder = integer - (rounded << BigInt(shift));
    const half = 1n << BigInt(shift - 1);
    if (remainder > half || remainder === half && rounded % 2n !== 0n) rounded++;
  }
  const result = Number(rounded) * 2 ** (exponent + shift);
  return negative ? -result : result;
}

export function parseScalarFloat(source: string): number {
  const special = source.toLowerCase();
  if (special === "nan") return NaN;
  if (["inf", "+inf", "infinity", "+infinity"].includes(special)) return Infinity;
  if (["-inf", "-infinity"].includes(special)) return -Infinity;
  const clean = source.replaceAll("_", "");
  const hex = hexFloat(clean);
  let valid = hex !== undefined || /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/u.test(clean);
  const exponentAt = Math.max(source.indexOf("p"), source.indexOf("P"));
  for (let i = 0; valid && i < source.length; i++) if (source[i] === "_") {
    const digits = hex !== undefined && i < exponentAt ? "0123456789abcdefABCDEF" : "0123456789";
    const prefix = hex !== undefined && (source.slice(0, i) === "0x" || source.slice(0, i) === "0X" || source.slice(1, i) === "0x" || source.slice(1, i) === "0X");
    if ((!prefix && !digits.includes(source[i - 1] ?? " ")) || !digits.includes(source[i + 1] ?? " ")) valid = false;
  }
  const value = hex ?? Number(clean);
  if (!valid || !Number.isFinite(value)) throw new MikeError(`strconv.ParseFloat: parsing ${JSON.stringify(source)}: ${valid ? "value out of range" : "invalid syntax"}`);
  return value;
}

function quoteYamlString(value: string): string {
  let result = '"';
  for (const char of value) {
    switch (char) {
      case "\0": result += "\\0"; break;
      case "\x07": result += "\\a"; break;
      case "\b": result += "\\b"; break;
      case "\t": result += "\\t"; break;
      case "\n": result += "\\n"; break;
      case "\v": result += "\\v"; break;
      case "\f": result += "\\f"; break;
      case "\r": result += "\\r"; break;
      case "\x1b": result += "\\e"; break;
      case '"': result += '\\"'; break;
      case "\\": result += "\\\\"; break;
      case "\x85": result += "\\N"; break;
      case "\u2028": result += "\\L"; break;
      case "\u2029": result += "\\P"; break;
      default: {
        const code = char.codePointAt(0)!;
        const hex = code.toString(16).toUpperCase();
        if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) result += `\\x${hex.padStart(2, "0")}`;
        else if (code === 0xfeff || code === 0xfffe || code === 0xffff) result += `\\u${hex}`;
        else if (code > 0xffff) result += `\\U${hex.padStart(8, "0")}`;
        else result += char;
      }
    }
  }
  return `${result}"`;
}

export async function encodeNative(candidate: Candidate, options: EncodeOptions, yaml: YamlModule, work: NativeWork): Promise<string> {
  await inspectNode(candidate.node, yaml, work);
  if (options.indent > work.limits.maxOutputBytes) throw new MikeError("yq limit exceeded: maxOutputBytes");
  const spacing = Math.max(0, options.indent);
  const chunks: string[] = [];
  let bytes = 0;
  const append = (text: string) => {
    const incoming = utf8ByteLength(text);
    if (incoming > work.limits.maxOutputBytes - bytes) throw new MikeError("yq limit exceeded: maxOutputBytes");
    bytes += incoming; chunks.push(text);
  };
  const indent = (depth: number) => {
    const count = spacing * depth;
    if (count > work.limits.maxOutputBytes - bytes) throw new MikeError("yq limit exceeded: maxOutputBytes");
    append(" ".repeat(count));
  };
  const primitive = (node: Node): string => {
    if (!yaml.isScalar(node) || node.value == null) return "null";
    if (typeof node.value === "bigint") return node.value.toString();
    if (typeof node.value === "number" && !Number.isFinite(node.value)) return node.value === Infinity ? ".inf" : node.value === -Infinity ? "-.inf" : ".nan";
    return Object.is(node.value, -0) ? "-0" : String(node.value);
  };
  const root = candidate.node === candidate.document.doc.contents;
  const document = candidate.document.doc;
  const contentCommentBefore = work.documentContentComments.get(document);
  const header = options.format === "yaml" && root
    ? (document.commentBefore?.split("\n").map(line => `#${line}\n`).join("") ?? "")
      + (options.preserveDocumentStart && document.directives?.docStart ? "---\n" : "")
      + (contentCommentBefore?.split("\n").map(line => `#${line}\n`).join("") ?? "")
    : "";
  if (options.format === "yaml" && yaml.isScalar(candidate.node) && candidate.node.value === null && candidate.node.source === ""
    && (options.unwrap || !candidate.node.anchor && !candidate.node.tag)) {
    return header + (root && document.comment ? document.comment.split("\n").map(line => `#${line}\n`).join("") : header ? "" : "\n");
  }
  if (options.unwrap && yaml.isScalar(candidate.node)) return `${header}${candidate.node.source ?? primitive(candidate.node)}\n`;
  if (options.format === "json") {
    const write = async (current: Candidate, depth: number): Promise<void> => {
      { const t = work.tick(); if (t) await t; } work.depth(depth);
      const base = dereference(current, yaml, work);
      const node = base.node;
      if (yaml.isScalar(node)) {
        const integerError = hexIntegerError(node, yaml);
        if (integerError) throw new MikeError(`${"json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(depth + 1)}${integerError}`);
        const custom = node.tag && !node.tag.startsWith("tag:yaml.org,2002:");
        const scalarSource = node.source ?? primitive(node);
        let tag = nodeTag(node, yaml);
        if (custom && scalarSource) {
          { const t = work.tick(scalarSource.length); if (t) await t; }
          let blank = true;
          for (const char of scalarSource) if (char === "\ufeff" || char !== "\u0085" && char.trim()) { blank = false; break; }
          if (blank) tag = "!!null";
          else {
            const first = Symbol();
            const source = scalarSource;
            try {
              await decodeDocuments(source, "-", 0, "yaml", yaml, work, async document => {
                const inferred = document.doc.contents!;
                if (!document.implicit || !source.startsWith("\ufeff")) tag = nodeTag(inferred, yaml);
                if (yaml.isScalar(inferred) && inferred.type === "PLAIN" && !inferred.tag) tag = customNumericTag(inferred.source ?? "") ?? tag;
                throw first;
              });
            } catch (error) {
              if (error !== first && !(error instanceof MikeError && error.message.startsWith("bad file '"))) throw error;
            }
          }
        }
        const typed = node.tag === "tag:yaml.org,2002:int" || node.tag === "tag:yaml.org,2002:float" || node.tag === "tag:yaml.org,2002:bool" || node.tag === "tag:yaml.org,2002:null";
        if (custom || typed) {
          if (tag === "!!null" || tag === "!!bool") { append(tag === "!!null" ? "null" : custom || ["y", "yes", "on", "true"].includes(scalarSource.toLowerCase()) ? "true" : "false"); return; }
          if (tag === "!!int") {
            try { append(parseInteger(scalarSource).toString()); }
            catch (error) { throw new MikeError(`${"json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(depth + 1)}${(error as Error).message}`); }
            return;
          }
          if (tag === "!!float") {
            const source = scalarSource;
            const special = source.toLowerCase();
            if (special === "nan" || ["inf", "+inf", "-inf", "infinity", "+infinity", "-infinity"].includes(special)) {
              throw new MikeError(`${"json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(depth + 1)}json: unsupported value: ${special === "nan" ? "NaN" : source.startsWith("-") ? "-Inf" : "+Inf"}`);
            }
            let value: number;
            try { value = parseScalarFloat(source); }
            catch (error) {
              if (!(error instanceof MikeError)) throw error;
              throw new MikeError(`${"json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(depth + 1)}${error.message}`);
            }
            if (/[.eE]/u.test(source) && /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/u.test(source)) { append(source); return; }
            let text = Object.is(value, -0) ? "-0" : String(value);
            if (text.includes("e")) {
              const [coefficient, exponent] = text.split("e");
              const negative = coefficient!.startsWith("-");
              const unsigned = negative ? coefficient!.slice(1) : coefficient!;
              const digits = unsigned.replace(".", "");
              const point = (unsigned.includes(".") ? unsigned.indexOf(".") : unsigned.length) + Number(exponent);
              text = (negative ? "-" : "") + (point <= 0 ? `0.${"0".repeat(-point)}${digits}` : point >= digits.length ? digits + "0".repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`);
            }
            append(text.includes(".") ? text : `${text}.0`); return;
          }
        }
        if (typeof node.value === "number" && !Number.isFinite(node.value)) {
          const source = node.source ?? primitive(node);
          const detail = ["+Inf", "-Inf", "NaN"].includes(source)
            ? `json: unsupported value: ${source}`
            : `strconv.ParseFloat: parsing ${JSON.stringify(source)}: invalid syntax`;
          throw new MikeError(`${"json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(depth + 1)}${detail}`);
        }
        if (tag === "!!float") {
          const source = node.source ?? primitive(node);
          const number = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/u;
          const normalized = typeof node.value === "string" && /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/u.test(node.value) ? Number(node.value) : node.value;
          const text = number.test(source) ? source : Object.is(normalized, -0) ? "-0" : String(normalized);
          if (!number.test(text)) throw new MikeError(custom
            ? `${"json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(depth + 1)}strconv.ParseFloat: parsing ${JSON.stringify(source)}: invalid syntax`
            : `cannot encode ${node.tag} value as JSON`);
          append(/[.eE]/u.test(text) ? text : `${text}.0`);
        }
        else append(typeof node.value === "string" ? quoteJsonString(node.value) : primitive(node));
        return;
      }
      if (yaml.isAlias(node)) throw new MikeError("cyclic YAML alias");
      const map = yaml.isMap(node);
      append(map ? "{" : "[");
      const items = node.items;
      for (let index = 0; index < items.length; index++) {
        if (index) append(",");
        if (spacing) { append("\n"); indent(depth + 1); }
        let child: Node;
        if (map) {
          const pair = node.items[index]!;
          if (!yaml.isScalar(pair.key)) throw new MikeError("cannot encode complex YAML key as JSON");
          append(quoteJsonString(pair.key.source ?? String(pair.key.value))); append(spacing ? ": " : ":"); child = pair.value as Node;
        } else child = items[index] as Node;
        await write({ node: child, document: current.document }, depth + 1);
      }
      if (items.length && spacing) { append("\n"); indent(depth); }
      append(map ? "}" : "]");
    };
    await write(candidate, 0); append("\n"); return chunks.join("");
  }
  if (options.indent < 0) throw new MikeError("indent must not be negative");
  const pending: { node: Node; depth: number }[] = [{ node: candidate.node, depth: 0 }];
  let projected = 0;
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    { const t = work.tick(); if (t) await t; }
    if (!yaml.isAlias(node) && node.anchor) for (const char of node.anchor) {
      if (char < "!" || char > "~" || ",[]{}".includes(char)) throw new MikeError("yaml: anchor value must contain valid characters only");
    }
    const edits = work.commentEdits.get(node);
    if (edits) for (const text of Object.values(edits)) projected += 6 * utf8ByteLength(text);
    projected += 32 + depth * Math.max(options.indent, 2) + 6 * utf8ByteLength(node.comment ?? "") + 6 * utf8ByteLength(node.commentBefore ?? "");
    if (yaml.isScalar(node)) projected += 6 * utf8ByteLength(String(node.value));
    else if (yaml.isMap(node)) for (const pair of node.items) {
      pending.push({ node: pair.key as Node, depth: depth + 1 }, { node: pair.value as Node, depth: depth + 1 });
    }
    else if (yaml.isSeq(node)) for (const child of node.items) pending.push({ node: child as Node, depth: depth + 1 });
    if (projected > mikeLimits.maxOutputBytes) throw new MikeError("yq limit exceeded: maxOutputBytes");
  }
  work.assertOpen();
  const doc = new yaml.Document<Node>();
  const emptyTaggedStrings = new WeakMap<Node, string>();
  doc.schema.tags = doc.schema.tags.map(tag => {
    if (!tag.stringify) return tag;
    const original = tag.stringify;
    const stringify: NonNullable<import("yaml").ScalarTag["stringify"]> = (item, context, onComment, onChompKeep) => {
      const node: Node = item;
      const emptyTag = emptyTaggedStrings.get(node);
      if (emptyTag) return context.inFlow || context.implicitKey ? `${emptyTag} ''` : emptyTag;
      if (yaml.isScalar(node) && (node.tag === "tag:yaml.org,2002:float" || node.tag === "tag:yaml.org,2002:null")) {
        const text = node.source ?? primitive(node);
        return node.type === "QUOTE_SINGLE" ? `'${text.replaceAll("'", "''")}'`
          : node.type === "QUOTE_DOUBLE" ? quoteYamlString(text) : text;
      }
      if (yaml.isScalar(node) && typeof node.value !== "string" && node.source) return node.source;
      if (yaml.isScalar(node) && Object.is(node.value, -0)) return "-0";
      if (yaml.isScalar(node) && typeof node.value === "string") {
        if ((!node.type || node.type === "PLAIN") && node.value.includes("\n") && !context.inFlow && !context.implicitKey) node.type = "BLOCK_LITERAL";
        if (node.type?.startsWith("BLOCK_") && !node.value) return '""';
        // Keep control characters escaped. The YAML 1.2 emitter cannot indent
        // LS/PS as YAML 1.1 breaks, so quote them to preserve round trips.
        let forceQuotes = false;
        let blankBlock = node.type?.startsWith("BLOCK_") === true;
        for (const char of node.value) {
          if (char !== " " && char !== "\n") blankBlock = false;
          const code = char.codePointAt(0)!;
          if (code < 0x20 && code !== 0x0a && (code !== 0x09 || !node.type?.startsWith("BLOCK_"))
            || code >= 0x7f && code <= 0x9f || code === 0x2028 || code === 0x2029 || code === 0xfeff || code >= 0xfffe) {
            forceQuotes = true;
            break;
          }
        }
        if (node.type === "QUOTE_DOUBLE" || forceQuotes) return quoteYamlString(node.value);
        // Native yq uses double quotes for typed-looking strings and single
        // quotes when YAML punctuation alone prevents plain style.
        if (!node.type || node.type === "PLAIN") {
          const value = node.value;
          const resolvingTag = context.doc.schema.tags.find(tag =>
            tag.default && tag.tag !== "tag:yaml.org,2002:str" && "test" in tag && tag.test?.test(value));
          if (resolvingTag?.format === "HEX" && BigInt(value) >= (1n << 64n)) return value;
          if (resolvingTag && node.tag && (node.tag === "tag:yaml.org,2002:str" || !node.tag.startsWith("tag:yaml.org,2002:"))) return value;
          if (value === "" || resolvingTag) return quoteYamlString(value);
          const whitespace = (char: string | undefined) => char === undefined || char === " " || char === "\t" || char === "\n" || char === "\r";
          let punctuation = ",[]{}#&*!|>'\"%@`".includes(value[0]!)
            || "-?:".includes(value[0]!) && whitespace(value[1])
            || whitespace(value[0]) || whitespace(value.at(-1));
          for (let index = 0; !punctuation && index < value.length; index++) {
            const char = value[index]!;
            punctuation = char === ":" && ((context.inFlow === true) || whitespace(value[index + 1]))
              || char === "#" && index > 0 && whitespace(value[index - 1])
              || (context.inFlow === true) && ",[]{}".includes(char);
          }
          if (punctuation && !value.includes("\n")) return `'${value.replaceAll("'", "''")}'`;
        }
        if ((!node.type || node.type === "PLAIN") && node.value.includes("\n") && !context.inFlow && !context.implicitKey) node.type = "BLOCK_LITERAL";
        const rootBlock = !context.indent && !context.inFlow && node.type?.startsWith("BLOCK_");
        const width = Math.max(2, options.indent);
        const blockIndent = rootBlock ? width : context.indent.length % width || context.indentStep.length;
        if (blankBlock && node.value.includes(" ") && !context.inFlow && !context.implicitKey) {
          const chomp = !node.value.endsWith("\n") ? "-" : node.value.endsWith("\n\n") ? "+" : "";
          let header = `${node.type === "BLOCK_FOLDED" ? ">" : "|"}${blockIndent}${chomp}`;
          if (chomp === "+") onChompKeep?.();
          if (node.comment) {
            header += ` ${context.options.commentString(node.comment.split("\n").join(" "))}`;
            onComment?.();
          }
          const pad = rootBlock ? " ".repeat(width) : context.indent;
          const body = node.value.endsWith("\n") ? node.value.slice(0, -1) : node.value;
          return `${header}\n${body.split("\n").map(line => line ? pad + line : "").join("\n")}`;
        }
        let text = original(item, rootBlock ? {...context, indent: " ".repeat(width)} : context, onComment, onChompKeep);
        if (blockIndent !== 2 && (text.startsWith("|2") || text.startsWith(">2"))) text = `${text[0]}${blockIndent}${text.slice(2)}`;
        if (!node.value.replaceAll("\n", "")) text = text.split("\n").map(line => line.trim() ? line : "").join("\n");
        return text.startsWith('"') ? quoteYamlString(node.value) : text;
      }
      return yaml.isCollection(node) ? node.toString(context, onComment, onChompKeep) : original(item, context, onComment, onChompKeep);
    };
    return { ...tag, stringify };
  });
  doc.contents = await cloneNode(candidate.node, yaml, work);
  await formatCommentEdits(doc, yaml, work);
  const formatting: Node[] = [doc.contents];
  const compactProperties = new WeakSet<Node>();
  const parents = new WeakMap<Node, Node>();
  const multilineFlow = new WeakSet<Node>();
  const flowComments = new WeakSet<Node>();
  const compactFlow = (node: import("yaml").YAMLMap | import("yaml").YAMLSeq, context: import("yaml/util").StringifyContext): string => {
    const indent = context.inFlow ? context.indent : context.indent.slice(0, -context.indentStep.length);
    const itemContext = {...context, indent: indent + context.indentStep, inFlow: true, allNullValues: false};
    if (yaml.isMap(node)) return `{${node.items.map(pair => pair.toString(itemContext)).join(", ")}}`;
    const valueContext = {...itemContext, indent};
    const prefix = `? null\n${indent}: `;
    return `[${node.items.map(item => new yaml.Pair(null, item).toString(valueContext).slice(prefix.length)).join(", ")}]`;
  };
  while (formatting.length) {
    const node = formatting.pop()!;
    { const t = work.tick(); if (t) await t; }
    if (node.comment || node.commentBefore) for (let parent = parents.get(node); parent; parent = parents.get(parent)) flowComments.add(parent);
    // Core YAML does not recognize dates as ambiguous strings. Check before
    // removing implicit tags so timestamp values keep their plain presentation.
    if (yaml.isScalar(node) && typeof node.value === "string" && !node.tag
      && (!node.type || node.type === "PLAIN") && isTimestamp(node.value)) node.type = "QUOTE_DOUBLE";
    if (work.implicitTags.has(node) && node.tag?.startsWith("tag:yaml.org,2002:")
      && !(yaml.isSeq(node) && node.tag === "tag:yaml.org,2002:map")
      && !(yaml.isMap(node) && node.tag === "tag:yaml.org,2002:seq")) {
      if (yaml.isScalar(node) && node.tag === "tag:yaml.org,2002:float" && typeof node.value === "string") {
        node.value = Number(node.value);
        node.minFractionDigits = 0;
      }
      delete node.tag;
    }
    if (yaml.isScalar(node) && node.value === "" && node.tag
      && (node.tag === "tag:yaml.org,2002:str" || !node.tag.startsWith("tag:yaml.org,2002:"))
      && (!node.type || node.type === "PLAIN")) {
      // The library always puts a space after node properties, even without a
      // scalar value. Emit this empty scalar's tag as its complete representation.
      emptyTaggedStrings.set(node, doc.directives!.tagString(node.tag));
      delete node.tag;
    }
    if (yaml.isScalar(node) && (node.type === "QUOTE_DOUBLE" || node.type === "QUOTE_SINGLE")) node.value = node.source ?? String(node.value);
    else if (yaml.isMap(node)) {
      const stringify = node.toString.bind(node);
      node.toString = (context, onComment, onChompKeep) => {
        if (context && (context.inFlow ?? node.flow) && multilineFlow.has(node) && !flowComments.has(node)) return compactFlow(node, context);
        if (context && !(context.inFlow ?? node.flow)) {
          const width = Math.max(2, options.indent);
          context = {...context, indentStep: " ".repeat(width - context.indent.length % width)};
        }
        return stringify(context, onComment, onChompKeep);
      };
      for (const pair of node.items) {
        if (yaml.isScalar(pair.key) && typeof pair.key.value === "string"
          && [...pair.key.value].some(char => "\n\r\x85\u2028\u2029".includes(char))) {
          if (pair.key.type === "QUOTE_SINGLE" && pair.key.value.includes("\n")) {
            for (let parent: Node | undefined = node; parent; parent = parents.get(parent)) multilineFlow.add(parent);
          }
          if (pair.key.type === "PLAIN") pair.key.type = "BLOCK_LITERAL";
          pair.toString = (context, onComment, onChompKeep) => {
            if (!context) return JSON.stringify(pair);
            // Render the two halves as explicit pairs. This lets yaml retain its
            // scalar styles, comments and value indentation without changing keys.
            const key = new yaml.Pair(pair.key, null).toString(
              {...context, allNullValues: true, implicitKey: false}, onComment, onChompKeep);
            const value = new yaml.Pair(null, pair.value).toString(context, onComment, onChompKeep);
            const tail = value.slice(`? null\n${context.indent}:`.length);
            return context.inFlow ? `? ${key} :${tail}` : `${key}\n${context.indent}:${tail}`;
          };
        }
        else if (yaml.isCollection(pair.value)) {
          const stringifyPair = pair.toString.bind(pair);
          pair.toString = (context, onComment, onChompKeep) => {
            if (!context || !yaml.isCollection(pair.value) || !multilineFlow.has(pair.value)
              || flowComments.has(node) || !(context.inFlow ?? pair.value.flow)) return stringifyPair(context, onComment, onChompKeep);
            const key = new yaml.Pair(pair.key, null).toString(context);
            const value = new yaml.Pair(null, pair.value).toString(context);
            const tail = value.slice(`? null\n${context.indent}:`.length);
            return `${context.inFlow ? key : key.slice(0, -": null".length)}:${tail}`;
          };
        }
        if (yaml.isNode(pair.key)) { parents.set(pair.key, node); formatting.push(pair.key); }
        if (yaml.isNode(pair.value)) {
          parents.set(pair.value, node);
          formatting.push(pair.value);
          if (options.compactSequence && yaml.isSeq(pair.value)
            && (pair.value.anchor || pair.value.tag && !work.implicitTags.has(pair.value))) compactProperties.add(pair.value);
        }
      }
    }
    else if (yaml.isSeq(node)) {
      const stringify = node.toString.bind(node);
      node.toString = (context, onComment, onChompKeep) => {
        if (context && (context.inFlow ?? node.flow) && multilineFlow.has(node) && !flowComments.has(node)) return compactFlow(node, context);
        // The YAML library excludes anchored and tagged sequences from indentSeq.
        // Adjust its shared context so the properties line uses the same indent.
        if (context && compactProperties.has(node) && !(context.inFlow ?? node.flow)) context.indent = context.indent.slice(2);
        const text = stringify(context, onComment, onChompKeep);
        if (!context || (context.inFlow ?? node.flow)) return text;
        // Only the dash at this sequence's indentation can be an empty entry.
        // Block scalar content has deeper indentation and retains its spaces.
        return text.split("\n").map((line, index) =>
          line === `${index === 0 ? "" : context.indent}- ` ? line.slice(0, -1) : line).join("\n");
      };
      for (const child of node.items) if (yaml.isNode(child)) { parents.set(child, node); formatting.push(child); }
    }
  }
  if (candidate.node === candidate.document.doc.contents) {
    if (contentCommentBefore !== undefined) doc.contents.commentBefore = contentCommentBefore;
    if (options.preserveDocumentStart && doc.directives) doc.directives.docStart = candidate.document.doc.directives?.docStart ?? null;
    if (candidate.document.doc.commentBefore != null
      && (candidate.document.doc.directives?.docStart ? !options.preserveDocumentStart : yaml.isCollection(doc.contents) && doc.contents.flow)) {
      doc.contents.commentBefore = candidate.document.doc.commentBefore + (doc.contents.commentBefore ? `\n${doc.contents.commentBefore}` : "");
    } else doc.commentBefore = candidate.document.doc.commentBefore;
    doc.comment = candidate.document.doc.comment;
    if (doc.comment && yaml.isCollection(doc.contents) && !doc.contents.flow
      && work.documentFootCommentNodes.has(candidate.document.doc)) {
      // Document comments add a blank separator, which makes an attached child
      // footer become a root footer on reparse. Move it only on the output clone.
      doc.contents.comment = doc.comment + (doc.contents.comment ? `\n${doc.contents.comment}` : "");
      doc.comment = null;
    }
  }
  let text = doc.toString({ indent: Math.max(2, options.indent), indentSeq: !options.compactSequence, flowCollectionPadding: false, lineWidth: 0, verifyAliasOrder: false });
  if (yaml.isScalar(doc.contents) && doc.contents.value === null && doc.contents.source === "" && text.endsWith(" \n")) {
    text = `${text.slice(0, -2)}\n`;
  }
  append(text);
  return chunks.join("");
}
