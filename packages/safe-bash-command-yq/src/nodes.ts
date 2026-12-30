import { utf8ByteLength, utf8Encoder, utf8Decoder } from "safe-bash-query-engine/bytes";
import type { Document, Node, Pair, YAMLMap, YAMLSeq } from "yaml";
import { MikeError, type NativeWork } from "./native-work.js";
import { recordComments } from "./comments.js";
import { isTimestamp } from "./timestamp.js";
import { unicodeBreak, unicodeBlockValue, unicodeFlowSource } from "./unicode-breaks.js";

export type YamlModule = typeof import("yaml");
export interface NativeDocument {
  doc: Document<Node>;
  implicit?: boolean;
  filename: string;
  fileIndex: number;
  documentIndex: number;
  format: "yaml" | "json";
}
export interface Candidate {
  node: Node;
  document: NativeDocument;
  outputOrigin?: { fileIndex: number; documentIndex: number };
  isDerived?: boolean;
  missing?: true;
  isDocumentRoot?: true;
  evaluateTogether?: true;
  parent?: YAMLMap | YAMLSeq;
  slot?: number;
  ancestry?: { parent: Candidate; key: Node | number; parsedKey?: boolean };
  // Parsed mapping/index keys have their own string path; generated index keys have none.
  keyNode?: boolean;
  copiedChildren?: true;
}

export async function loadYaml(): Promise<YamlModule> {
  try { return await import("yaml"); }
  catch { throw new MikeError("the optional yaml@2.9.0 peer is required for this yq profile"); }
}

function floatSource(value: number): string {
  if (value === 0) return Object.is(value, -0) ? "-0" : "0";
  const magnitude = Math.abs(value);
  return (magnitude < 0.0001 || magnitude >= 1_000_000 ? value.toExponential() : String(value)).replace(/e([+-])([0-9])$/u, "e$10$2");
}

export function scalar(yaml: YamlModule, work: NativeWork, value: unknown, float = false): Node {
  work.node();
  if (typeof value === "string" && utf8ByteLength(value) > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
  const node = new yaml.Scalar(value);
  if (float) node.minFractionDigits = 0;
  if (float && typeof value === "number" && Number.isFinite(value)) node.source = floatSource(value);
  if (typeof value === "number" && !Number.isFinite(value)) node.source = value === Infinity ? "+Inf" : value === -Infinity ? "-Inf" : "NaN";
  return node;
}

export function root(document: NativeDocument): Candidate { return { node: document.doc.contents!, document, isDocumentRoot: true }; }

export function nodeTag(node: Node, yaml: YamlModule): string {
  if (node.tag !== undefined) return node.tag.replace("tag:yaml.org,2002:", "!!");
  if (yaml.isMap(node)) return "!!map";
  if (yaml.isSeq(node)) return "!!seq";
  if (yaml.isAlias(node)) return "";
  const value = node.value;
  if (value === null || value === undefined) return "!!null";
  if (typeof value === "boolean") return "!!bool";
  if (typeof value === "number" && (Object.is(value, -0) || node.minFractionDigits !== undefined || node.format === "EXP" || node.source?.includes("."))) return "!!float";
  if (typeof value === "bigint" || typeof value === "number" && Number.isInteger(value)) return "!!int";
  if (typeof value === "number") return "!!float";
  return "!!str";
}

export function truth(node: Node, yaml: YamlModule): boolean {
  if (node.tag && !node.tag.startsWith("tag:yaml.org,2002:")) return true;
  if (node.tag === "tag:yaml.org,2002:null") return false;
  if (node.tag === "tag:yaml.org,2002:bool" && yaml.isScalar(node)) {
    return ["y", "yes", "on", "true"].includes(String(node.source ?? node.value).toLowerCase());
  }
  return !yaml.isScalar(node) || node.value !== null && node.value !== undefined && node.value !== false;
}

export function hexIntegerError(node: Node, yaml: YamlModule): string | undefined {
  if (!yaml.isScalar(node) || typeof node.value !== "bigint" || node.value === BigInt.asIntN(64, node.value)) return;
  const source = node.source ?? "";
  const unsigned = source.startsWith("-") || source.startsWith("+") ? source.slice(1) : source;
  if (unsigned.startsWith("0x") || unsigned.startsWith("0X")) {
    const digits = source.replace("0x", "").replace("0X", "").replaceAll("_", "");
    return `strconv.ParseInt: parsing ${JSON.stringify(digits)}: value out of range`;
  }
}

export function dereference(candidate: Candidate, yaml: YamlModule, work: NativeWork): Candidate {
  let node = candidate.node;
  const seen = new Set<Node>();
  while (yaml.isAlias(node)) {
    work.alias();
    if (seen.has(node)) throw new MikeError("cyclic YAML alias");
    seen.add(node);
    let resolved = work.aliasTargets.get(node) ?? node.resolve(candidate.document.doc);
    const edge = resolved && work.sourceParents.get(resolved);
    if (edge) resolved = (yaml.isMap(edge.parent) ? edge.parent.items[edge.slot]!.value : edge.parent.items[edge.slot]) as Node;
    if (!resolved) throw new MikeError(`unknown anchor '${node.source}' referenced`);
    node = resolved;
  }
  if (node === candidate.node) return candidate;
  const lineage: { node: Node; edge: NonNullable<ReturnType<typeof work.sourceParents.get>> }[] = [];
  let current = node;
  for (let edge = work.sourceParents.get(current); edge; edge = work.sourceParents.get(current)) {
    work.depth(lineage.length + 1);
    work.node();
    lineage.push({ node: current, edge });
    current = edge.parent;
  }
  let resolved: Candidate = { node: current, document: candidate.document };
  for (const { node, edge } of lineage.reverse()) resolved = {
    node, document: candidate.document, parent: edge.parent, slot: edge.slot,
    ancestry: { parent: resolved, key: edge.key, parsedKey: true },
  };
  return resolved;
}

export async function inspectNode(node: Node, yaml: YamlModule, work: NativeWork, allocate = false): Promise<void> {
  const pending: { node: Node; depth: number }[] = [{ node, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const current = pending.pop()!;
    work.depth(current.depth);
    if (++count > work.limits.maxParserNodes) throw new MikeError("yq limit exceeded: maxParserNodes");
    { const t = work.tick(); if (t) await t; }
    if (allocate) work.node();
    if (yaml.isScalar(current.node)) {
      if (typeof current.node.value === "string" && utf8ByteLength(current.node.value) > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
    } else if (yaml.isMap(current.node)) {
      for (const pair of current.node.items) {
        if (yaml.isNode(pair.key)) pending.push({ node: pair.key, depth: current.depth + 1 });
        if (yaml.isNode(pair.value)) pending.push({ node: pair.value, depth: current.depth + 1 });
      }
    } else if (yaml.isSeq(current.node)) {
      for (const child of current.node.items) if (yaml.isNode(child)) pending.push({ node: child, depth: current.depth + 1 });
    }
  }
}

function copyMetadata(original: Node, cloned: Node, work: NativeWork): void {
  if (work.implicitTags.has(original)) work.implicitTags.add(cloned);
  if (work.emptyMapLiterals.has(original)) work.emptyMapLiterals.add(cloned);
  const aliasTarget = work.aliasTargets.get(original);
  if (aliasTarget) work.aliasTargets.set(cloned, aliasTarget);
  const position = work.positions.get(original);
  if (position) work.positions.set(cloned, position);
  const edits = work.commentEdits.get(original);
  if (edits) work.commentEdits.set(cloned, { ...edits });
  const head = work.headComments.get(original);
  if (head !== undefined) work.headComments.set(cloned, head);
}

export async function cloneNode(node: Node, yaml: YamlModule, work: NativeWork, emptyCollection = false): Promise<Node> {
  await inspectNode(node, yaml, work, true);
  work.assertOpen();
  if (emptyCollection && yaml.isCollection(node)) {
    // Preserve the YAML library's collection descriptors, schema and range, but
    // do not allocate children that the caller immediately discards.
    const cloned = Object.create(Object.getPrototypeOf(node), Object.getOwnPropertyDescriptors(node)) as YAMLMap | YAMLSeq;
    cloned.items = [];
    if (node.range) cloned.range = node.range.slice() as typeof node.range;
    // Keep the existing traversal charges and cooperative cancellation points.
    await inspectNode(node, yaml, work);
    copyMetadata(node, cloned, work);
    return cloned;
  }
  const cloned = node.clone() as Node;
  await copyTreeMetadata(node, cloned, yaml, work);
  return cloned;
}

export async function cloneForExpansion(node: Node, yaml: YamlModule, work: NativeWork): Promise<Node> {
  if (!yaml.isCollection(node)) return cloneNode(node, yaml, work);
  await inspectNode(node, yaml, work, true);
  work.assertOpen();
  const cloned = Object.create(Object.getPrototypeOf(node), Object.getOwnPropertyDescriptors(node)) as YAMLMap | YAMLSeq;
  // Expansion replaces Node children recursively. Sequence pairs are not visited
  // by expansion, so retain the library's deep clone for those items.
  cloned.items = yaml.isMap(node) ? node.items.map(pair => new yaml.Pair(pair.key, pair.value))
    : node.items.map(child => yaml.isPair(child) ? child.clone() : child);
  if (node.range) cloned.range = node.range.slice() as typeof node.range;
  await copyTreeMetadata(node, cloned, yaml, work);
  return cloned;
}

async function copyTreeMetadata(node: Node, cloned: Node, yaml: YamlModule, work: NativeWork): Promise<void> {
  const pending = [{ original: node, cloned }];
  while (pending.length) {
    const current = pending.pop()!;
    { const t = work.tick(); if (t) await t; }
    if (current.original !== current.cloned) copyMetadata(current.original, current.cloned, work);
    if (yaml.isMap(current.original) && yaml.isMap(current.cloned)) for (let index = 0; index < current.original.items.length; index++) {
      const original = current.original.items[index]!;
      const copy = current.cloned.items[index]!;
      if (yaml.isNode(original.key) && yaml.isNode(copy.key)) pending.push({ original: original.key, cloned: copy.key });
      if (yaml.isNode(original.value) && yaml.isNode(copy.value)) pending.push({ original: original.value, cloned: copy.value });
    }
    else if (yaml.isSeq(current.original) && yaml.isSeq(current.cloned)) for (let index = 0; index < current.original.items.length; index++) {
      const original = current.original.items[index];
      const copy = current.cloned.items[index];
      if (yaml.isNode(original) && yaml.isNode(copy)) pending.push({ original, cloned: copy });
    }
  }
}

export async function replace(candidate: Candidate, incoming: Node, yaml: YamlModule, work: NativeWork, clobber = false): Promise<void> {
  const node = await cloneNode(incoming, yaml, work);
  const previous = candidate.node;
  const edits = work.commentEdits.get(previous);
  if (edits) work.commentEdits.set(node, { ...edits, ...work.commentEdits.get(node) });
  const head = work.headComments.get(previous);
  if (head !== undefined && !work.headComments.has(node)) work.headComments.set(node, head);
  if (previous.comment !== undefined) node.comment = previous.comment;
  if (previous.commentBefore !== undefined) node.commentBefore = previous.commentBefore;
  if (previous.spaceBefore !== undefined) node.spaceBefore = previous.spaceBefore;
  if (!yaml.isAlias(node)) {
    if (!yaml.isAlias(previous) && previous.anchor !== undefined) node.anchor = previous.anchor;
    else delete node.anchor;
  }
  if (!clobber && previous.tag && (!previous.tag.startsWith("tag:yaml.org,2002:") || nodeTag(node, yaml) === nodeTag(previous, yaml))) {
    node.tag = previous.tag;
    if (work.implicitTags.has(previous)) work.implicitTags.add(node);
  }
  if (yaml.isScalar(node) && yaml.isScalar(previous) && previous.type !== undefined && previous.type !== "PLAIN"
    && nodeTag(node, yaml) === nodeTag(previous, yaml)) node.type = previous.type;
  if (yaml.isCollection(node) && yaml.isCollection(previous) && previous.flow
    && nodeTag(node, yaml) === nodeTag(previous, yaml)) node.flow = true;
  if (candidate.parent) {
    if (yaml.isMap(candidate.parent)) (candidate.parent.items[candidate.slot!] as Pair)[candidate.keyNode ? "key" : "value"] = node;
    else candidate.parent.items[candidate.slot!] = node;
  } else if (candidate.isDocumentRoot || previous === candidate.document.doc.contents) candidate.document.doc.contents = node;
  candidate.node = node;
}

async function admitCst(token: unknown, work: NativeWork): Promise<void> {
  const pending: { value: unknown; depth: number }[] = [{ value: token, depth: 0 }];
  let nodes = 0;
  let composed = 0;
  let bytes = 0;
  const maxParserNodes = work.limits.maxParserNodes;
  const maxNodes8 = maxParserNodes * 8;
  const maxDocBytes = work.limits.maxDocumentBytes;
  const maxScalarBytes = work.limits.maxScalarBytes;
  const checkDocBytes = maxDocBytes !== Infinity;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (!value || typeof value !== "object") continue;
    { const t = work.tick(); if (t) await t; }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const child = value[i];
        if (child && typeof child === "object") pending.push({ value: child, depth });
      }
      continue;
    }
    const item = value as Record<string, unknown>;
    const itemType = item.type;
    const collection = itemType === "block-map" || itemType === "block-seq" || itemType === "flow-collection";
    if (
      collection ||
      itemType === "alias" ||
      itemType === "scalar" ||
      itemType === "single-quoted-scalar" ||
      itemType === "double-quoted-scalar" ||
      itemType === "block-scalar"
    ) {
      if (++composed > maxParserNodes) throw new MikeError("yq limit exceeded: maxParserNodes");
      work.node();
    }
    work.depth(depth);
    if (itemType && ++nodes > maxNodes8) throw new MikeError("yq limit exceeded: maxParserNodes");
    if (typeof item.source === "string") {
      if (item.source.length > maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
      if (checkDocBytes) {
        bytes += utf8ByteLength(item.source);
        if (bytes > maxDocBytes) throw new MikeError("yq limit exceeded: maxDocumentBytes");
      }
    }
    const nextDepth = depth + (collection ? 1 : 0);
    for (const key in item) {
      const child = item[key];
      if (child && typeof child === "object") pending.push({ value: child, depth: nextDepth });
    }
  }
}

async function decodeJsonDocument(source: string, filename: string, yaml: YamlModule, work: NativeWork): Promise<Document<Node>> {
  let offset = 0;
  let nodes = 0;
  const admit = () => {
    if (++nodes > work.limits.maxParserNodes) throw new MikeError("yq limit exceeded: maxParserNodes");
    work.node();
  };
  const fail = (context?: string): never => { throw new MikeError(`bad file '${filename}': ${context ? `json: ${context} unexpected end of JSON input` : "invalid JSON input"}`); };
  const skip = async () => { while (offset < source.length && " \t\r\n".includes(source[offset]!)) { offset++; { const t = work.tick(); if (t) await t; } } };
  const string = async (): Promise<string> => {
    const start = offset++;
    let escaped = false;
    while (offset < source.length) {
      { const t = work.tick(); if (t) await t; }
      const character = source[offset++]!;
      if (!escaped && character === '"') {
        let value: string;
        try { value = JSON.parse(source.slice(start, offset)) as string; } catch { return fail(); }
        const bytes = utf8ByteLength(value);
        if (bytes > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
        // ASCII needs no UTF-8 round trip; other strings still replace lone surrogates.
        return bytes === value.length ? value : utf8Decoder.decode(utf8Encoder.encode(value));
      }
      if (!escaped && character === "\\") escaped = true;
      else escaped = false;
    }
    return fail();
  };
  const parse = async (depth: number, context = "null"): Promise<Node> => {
    await skip(); { const t = work.tick(); if (t) await t; } work.depth(depth);
    const character = source[offset];
    if (character === undefined) return fail(context === "value of object" ? "object of object" : context);
    admit();
    if (character === "{") {
      offset++;
      const node = new yaml.YAMLMap();
      await skip();
      if (source[offset] === "}") { offset++; return node; }
      for (;;) {
        if (source[offset] !== '"') return fail();
        admit();
        const key = new yaml.Scalar(await string());
        await skip();
        if (source[offset++] !== ":") return fail();
        const value = await parse(depth + 1, "value of object");
        node.items.push(new yaml.Pair(key, value));
        await skip();
        if (source[offset] === "}") { offset++; return node; }
        if (source[offset] === '"') continue;
        if (source[offset++] !== ",") return fail("object of object");
        await skip();
      }
    }
    if (character === "[") {
      offset++;
      const node = new yaml.YAMLSeq();
      await skip();
      if (source[offset] === "]") { offset++; return node; }
      for (;;) {
        node.items.push(await parse(depth + 1));
        await skip();
        if (source[offset] === "]") { offset++; return node; }
        if (source[offset++] !== ",") return fail();
        await skip();
      }
    }
    if (character === '"') return new yaml.Scalar(await string());
    if (character === "}" || character === "]" || character === ",") return fail(context);
    const start = offset;
    while (offset < source.length && !' \t\r\n,]}"'.includes(source[offset]!)) { offset++; { const t = work.tick(); if (t) await t; } }
    let value: unknown;
    try { value = JSON.parse(source.slice(start, offset)); } catch { return fail(); }
    if (value !== null && typeof value !== "number" && typeof value !== "boolean") return fail();
    if (typeof value === "number" && Number.isFinite(value)) {
      if (Number.isInteger(value)) {
        const integer = BigInt(value);
        const clamped = integer < -(1n << 63n) ? -(1n << 63n) : integer >= 1n << 63n ? (1n << 63n) - 1n : integer;
        if (Number(clamped) === value) return new yaml.Scalar(clamped);
      }
      const node = new yaml.Scalar(value);
      node.source = floatSource(value);
      node.tag = "tag:yaml.org,2002:float";
      work.implicitTags.add(node);
      return node;
    }
    return new yaml.Scalar(value);
  };
  const contents = await parse(0);
  await skip();
  if (offset !== source.length) fail();
  const doc = new yaml.Document<Node>();
  doc.contents = contents;
  return doc;
}

async function adaptQuotedIndent(text: string, filename: string, yaml: YamlModule, work: NativeWork): Promise<{ text: string; insertions: { offset: number; length: number }[]; failures: Map<number, string> }> {
  const additions: { offset: number; length: number }[] = [];
  const failures = new Map<number, string>();
  if (!text.includes('"') && !text.includes("'")) return { text, insertions: [], failures };
  let size = utf8ByteLength(text);
  let sourceOffset = 0;
  let quotedUntil = 0;
  const lexer = new yaml.Lexer();
  const closeQuote = async (start: number, limit: number): Promise<number> => {
    const quote = text[start];
    let escaped = false;
    for (let index = start + 1; index < limit; index++) {
      { const t = work.tick(); if (t) await t; }
      if (index - start > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
      const character = text[index];
      if (character === "\n") {
        const marker = text.slice(index + 1, index + 4);
        const after = text[index + 4];
        if ((marker === "---" || marker === "...") && (after === undefined || " \t\r\n".includes(after))) {
          const line = text.slice(0, start).split("\n").length;
          const column = start - text.lastIndexOf("\n", start);
          const markerLine = text.slice(0, index + 1).split("\n").length;
          if (!failures.has(start)) work.node();
          failures.set(start, `bad file '${filename}': yaml: while scanning a quoted scalar at line ${line}, column ${column}: line ${markerLine}: found unexpected document indicator`);
          return -1;
        }
      }
      if (quote === '"') {
        if (!escaped && character === '"') return index + 1;
        if (!escaped && character === "\\") escaped = true;
        else escaped = false;
      } else if (character === "'") {
        if (text[index + 1] === "'") index++;
        else return index + 1;
      }
    }
    return -1;
  };
  scan: for (let offset = 0; offset <= text.length; offset += 4096) {
    const incomplete = offset + 4096 < text.length;
    await work.tick(Math.min(4096, text.length - offset) + 1);
    for (const lexeme of lexer.lex(text.slice(offset, offset + 4096), incomplete)) {
      { const t = work.tick(); if (t) await t; }
      if (lexeme === yaml.CST.DOCUMENT || lexeme === yaml.CST.FLOW_END || lexeme === yaml.CST.SCALAR) continue;
      const start = sourceOffset;
      sourceOffset += lexeme.length;
      if (start < quotedUntil || lexeme[0] !== '"' && lexeme[0] !== "'") continue;
      const closed = await closeQuote(start, sourceOffset);
      if (failures.size) break scan;
      if (closed >= 0) continue;
      const end = await closeQuote(start, text.length);
      if (failures.size) break scan;
      if (end < 0) continue;
      quotedUntil = end;
      const lineStart = text.lastIndexOf("\n", start) + 1;
      let indentation = 0;
      while (text[lineStart + indentation] === " ") { indentation++; { const t = work.tick(); if (t) await t; } }
      for (let index = start; index < end; index++) {
        { const t = work.tick(); if (t) await t; }
        if (text[index] !== "\n") continue;
        let spaces = 0;
        while (text[index + 1 + spaces] === " ") { spaces++; { const t = work.tick(); if (t) await t; } }
        if (spaces > indentation) continue;
        const length = indentation + 1 - spaces;
        if (length > work.limits.maxInputBytes - size) throw new MikeError("yq limit exceeded: maxInputBytes");
        work.node(3);
        additions.push({ offset: index + 1, length });
        size += length;
      }
    }
    if (!incomplete) break;
  }
  if (!additions.length) return { text, insertions: [], failures };
  const chunks: string[] = [];
  const insertions: { offset: number; length: number }[] = [];
  let copied = 0;
  let inserted = 0;
  for (const addition of additions) {
    { const t = work.tick(addition.length + 1); if (t) await t; }
    chunks.push(text.slice(copied, addition.offset), " ".repeat(addition.length));
    insertions.push({ offset: addition.offset + inserted, length: addition.length });
    copied = addition.offset;
    inserted += addition.length;
  }
  chunks.push(text.slice(copied));
  return { text: chunks.join(""), insertions, failures };
}

export async function decodeDocuments(input: string | AsyncIterable<string>, filename: string, fileIndex: number, format: "yaml" | "json", yaml: YamlModule, work: NativeWork, onDocument?: (document: NativeDocument) => Promise<void>, firstOnly = false): Promise<NativeDocument[]> {
  if (format !== "json" && typeof input !== "string") throw new TypeError("YAML input must be text");
  let text = typeof input === "string" ? input : "";
  const documents: NativeDocument[] = [];
  let documentCount = 0;
  let finalLineStart = 0;
  let indentedEof = false;
  const sources: { token: import("yaml").CST.Document; prefix: import("yaml").CST.Token[] }[] = [];
  const originalText = text;
  let insertions: { offset: number; length: number }[] = [];
  let quotedFailures = new Map<number, string>();
  const originalOffset = (offset: number) => {
    let added = 0;
    for (const insertion of insertions) { if (insertion.offset >= offset) break; added += Math.min(insertion.length, offset - insertion.offset); }
    return offset - added;
  };
  const position = (offset: number) => {
    const index = originalOffset(offset);
    const prefix = originalText.slice(0, index);
    let line = 1, start = 0;
    for (let cursor = 0; cursor < prefix.length; cursor++) {
      if (prefix[cursor] === "\n" || unicodeBreak(prefix[cursor]!)) { line++; start = cursor + 1; }
    }
    return { line, column: index - start + 1 };
  };
  const accept = async (doc: Document<Node>, implicit = false) => {
    work.assertOpen();
    const startOffset = originalOffset(doc.range?.[0] ?? 0);
    const endOffset = originalOffset(doc.range?.[2] ?? text.length);
    for (const [offset, failure] of quotedFailures) if (offset >= startOffset && offset < endOffset) throw new MikeError(failure);
    const error = doc.errors.find(error => !(error.code === "MISSING_CHAR" && error.message === "Comments must be separated from other tokens by white space characters"));
    if (error) {
      let message = error.message;
      const start = position(doc.contents?.range?.[0] ?? doc.range?.[0] ?? 0);
      if (message.startsWith("Flow sequence") && message.includes("end with a ]")) message = `while parsing a flow node at line ${start.line}: did not find expected node content`;
      else if (message.startsWith("Missing closing") && message.includes("quote")) {
        const end = position(error.pos[0]);
        message = `while scanning a quoted scalar at line ${start.line}: line ${end.line}, column ${end.column}: found unexpected end of stream`;
      } else if (message === "Missing , or : between flow sequence items") message = `while parsing a flow sequence at <unknown position>: line ${start.line}: did not find expected ',' or ']'`;
      else if (error.code === "MULTILINE_IMPLICIT_KEY") {
        let colon = error.pos[1];
        while (text[colon] === " " || text[colon] === "\t") { colon++; { const t = work.tick(); if (t) await t; } }
        const location = position(colon);
        message = `line ${location.line}, column ${location.column}: mapping values are not allowed in this context`;
      }
      throw new MikeError(`bad file '${filename}': yaml: ${message}`);
    }
    work.document();
    if (firstOnly && !doc.contents && !text.trim()) doc.comment = ` ${text}`;
    if (!doc.contents) { const empty = new yaml.Scalar(null); empty.source = ""; work.node(); doc.contents = empty; }
    // env() headers belong to the document, not to an embedded flow value.
    if (firstOnly && yaml.isCollection(doc.contents) && doc.contents.flow && doc.contents.commentBefore) {
      doc.commentBefore = (doc.commentBefore ?? "") + doc.contents.commentBefore;
      delete doc.contents.commentBefore;
    }
    await inspectNode(doc.contents, yaml, work, true);
    const source = sources.shift();
    // A blank line or a final block collection keeps the footer on the root.
    // An immediate footer otherwise belongs to the last mapping key/seq item.
    if (yaml.isCollection(doc.contents) && !doc.contents.flow && source?.token.end?.find(token => token.type !== "space")?.type === "comment") {
      const child = yaml.isMap(doc.contents) ? doc.contents.items.at(-1)?.key : doc.contents.items.at(-1);
      if (yaml.isNode(child) && !(yaml.isCollection(child) && !child.flow && child.items.length)) work.documentFootCommentNodes.set(doc, child);
    }
    if (format === "yaml") await recordComments(doc.contents, source ? [...source.prefix, ...source.token.start] : [], documentCount === 0 ? text : undefined, yaml, work);
    if (firstOnly) {
      // Env headers belong to the document. The YAML library may put them on
      // the root, the first mapping key, or the first sequence item.
      let leading: unknown = doc.contents;
      let header = doc.contents.commentBefore;
      if (header == null && doc.commentBefore == null && yaml.isCollection(doc.contents) && !doc.contents.flow) {
        leading = yaml.isMap(doc.contents) ? doc.contents.items[0]?.key : doc.contents.items[0];
        const comments = source?.prefix.flatMap(token => token.type === "comment" ? [token.source.slice(1)] : []);
        header = comments?.length ? comments.join("\n") : undefined;
      }
      if (header != null && yaml.isNode(leading) && leading.commentBefore?.startsWith(header)) {
        work.documentContentComments.set(doc, header);
        const rest = leading.commentBefore.slice(header.length);
        leading.commentBefore = rest.startsWith("\n") ? rest.slice(1) : null;
      }
    }
    const anchors = new Map<string, Node>();
    const pending: Node[] = [doc.contents];
    const emptyEntryComments: string[] = [];
    while (pending.length) {
      { const t = work.tick(); if (t) await t; }
      const node = pending.pop()!;
      if (yaml.isScalar(node) && node.value instanceof Date && node.source !== undefined) {
        // Timestamp values retain their YAML spelling, not a timezone-converted Date.
        node.value = node.source;
        if (utf8ByteLength(node.source) > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
      }
      // Native YAML defers comments on absent sequence values until the next
      // concrete node, even across a collection boundary.
      const emptyEntry = format === "yaml" && yaml.isScalar(node) && node.value === null
        && node.source === "" && !node.anchor && !node.tag
        && yaml.isSeq(work.sourceParents.get(node)?.parent);
      if (emptyEntry) {
        if (node.comment) emptyEntryComments.push(node.comment.trimEnd());
        delete node.comment;
      } else if (yaml.isSeq(node) && node !== doc.contents && node.commentBefore
        && yaml.isScalar(node.items[0]) && node.items[0].value === null
        && node.items[0].source === "" && !node.items[0].anchor && !node.items[0].tag) {
        emptyEntryComments.push(node.commentBefore.trimEnd());
        delete node.commentBefore;
      } else if (emptyEntryComments.length) {
        if (node.commentBefore) emptyEntryComments.push(node.commentBefore);
        node.commentBefore = emptyEntryComments.join("\n");
        emptyEntryComments.length = 0;
      }
      let explicitBlankBlock = false;
      if (format === "yaml" && yaml.isScalar(node) && typeof node.value === "string"
        && node.srcToken?.type === "block-scalar") {
        const token = node.srcToken;
        const headerToken = token.props.find(token => token.type === "block-scalar-header");
        const header = headerToken && "source" in headerToken ? headerToken.source : "";
        const indent = [...header].find(char => char >= "1" && char <= "9");
        if (indent) {
          const body = token.source + (node.range?.[1] === finalLineStart && indentedEof ? text.slice(finalLineStart) : "");
          { const t = work.tick(body.length); if (t) await t; }
          explicitBlankBlock = true;
          for (const char of body) if (char !== " " && char !== "\r" && char !== "\n") { explicitBlankBlock = false; break; }
          if (explicitBlankBlock) {
            // The composer drops spaces beyond an explicit indent when every
            // source line is blank, even though those spaces are scalar content.
            const lines = body.split("\n");
            if (lines.at(-1) === "") lines.pop();
            const trimIndent = token.indent + Number(indent);
            let value = lines.map(line => (line.endsWith("\r") ? line.slice(0, -1) : line).slice(trimIndent)).join("\n");
            if (lines.length) value += "\n";
            if (!header.includes("+")) {
              while (value.endsWith("\n")) value = value.slice(0, -1);
              if (!header.includes("-") && value) value += "\n";
            }
            node.value = value;
            node.source = value;
          }
        }
      }
      if (format === "yaml" && yaml.isScalar(node) && typeof node.value === "string"
        && !explicitBlankBlock
        && node.srcToken?.type === "block-scalar" && node.range?.[1] === finalLineStart && indentedEof
        && node.srcToken.props.some(token => token.type === "block-scalar-header" && "source" in token && token.source.includes("+"))) {
        // The CST excludes a final blank line shorter than the block's indent.
        const value = node.value + "\n";
        node.value = value;
        node.source = value;
      }
      if (format === "yaml" && yaml.isScalar(node) && typeof node.value === "string"
        && !explicitBlankBlock
        && node.srcToken?.type === "block-scalar" && node.srcToken.source.length
        && !node.srcToken.source.endsWith("\n")) {
        const source = node.srcToken.source;
        const headerToken = node.srcToken.props.find(token => token.type === "block-scalar-header");
        const header = headerToken && "source" in headerToken ? headerToken.source : "";
        { const t = work.tick(source.length); if (t) await t; }
        const lastLine = source.slice(source.lastIndexOf("\n") + 1);
        let blank = true;
        for (const char of lastLine) if (char !== " " && char !== "\t" && char !== "\r") { blank = false; break; }
        let value = node.value;
        // Go omits the composer's synthetic break after content at EOF, but
        // retains a final indentation-only line under keep chomping.
        if (!header.includes("-") && !blank) value = value.endsWith("\n") ? value.slice(0, -1) : value;
        else if (blank && source.includes("\n") && header.includes("+")
          && !value.slice(0, -1).endsWith(" ") && !value.slice(0, -1).endsWith("\t")) value += "\n";
        node.value = value;
        node.source = value;
      }
      if (format === "yaml" && yaml.isScalar(node) && typeof node.value === "string" && node.srcToken) {
        const token = node.srcToken;
        if (!("source" in token)) continue;
        const start = token.type === "block-scalar" ? token.offset + token.props.reduce((sum, prop) => sum + ("source" in prop ? prop.source.length : 0), 0) : token.offset;
        const end = token.type === "block-scalar" && node.range?.[1] === finalLineStart && indentedEof ? text.length : start + token.source.length;
        const source = originalText.slice(originalOffset(start), originalOffset(end));
        if (source.includes("\u0085") || source.includes("\u2028") || source.includes("\u2029")) {
          { const t = work.tick(source.length); if (t) await t; }
          let value = node.value;
          if (token.type === "block-scalar") value = unicodeBlockValue(token, source);
          else if (token.type === "double-quoted-scalar") value = yaml.CST.resolveAsScalar({ ...token, source: unicodeFlowSource(source, true) }).value;
          else if (token.type === "single-quoted-scalar") value = unicodeFlowSource(source.slice(1, -1), false).replaceAll("''", "'");
          else if (token.type === "scalar") value = unicodeFlowSource(source, false);
          node.value = value;
          node.source = value;
          if (utf8ByteLength(value) > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
        }
      }
      if (format === "yaml" && yaml.isScalar(node) && node.type === "PLAIN" && !node.tag && node.source) {
        if (typeof node.value === "string" && isTimestamp(node.value)) {
          node.tag = "tag:yaml.org,2002:timestamp";
          work.implicitTags.add(node);
        }
        if (node.source === "-0") node.value = -0;
        const unsigned = node.source.startsWith("-") || node.source.startsWith("+") ? node.source.slice(1) : node.source;
        if (unsigned.startsWith("0x") || unsigned.startsWith("0X") || unsigned.startsWith("0o")) {
          const octal = unsigned.startsWith("0o");
          { const t = work.tick(unsigned.length); if (t) await t; }
          const digits = unsigned.slice(2).replaceAll("_", "");
          if (digits.length && [...digits].every(character => (octal ? "01234567" : "0123456789abcdefABCDEF").includes(character))) {
            const value = BigInt(`${octal ? "0o" : "0x"}${digits}`) * (node.source.startsWith("-") ? -1n : 1n);
            if (value >= -(1n << 63n) && value < (1n << 64n)) {
              node.value = value;
              node.format = octal ? "OCT" : "HEX";
            } else {
              node.value = node.source;
              delete node.format;
            }
          }
        }
      }
      if (work.capturePositions && node.range && format === "yaml") {
        { const t = work.tick(node.range[0] + 1); if (t) await t; }
        let offset = node.range[0];
        if ("anchor" in node && node.anchor) {
          const anchorOffset = text.lastIndexOf(`&${node.anchor}`, offset);
          if (anchorOffset >= startOffset) offset = anchorOffset;
        }
        work.positions.set(node, position(offset));
      }
      if ("anchor" in node && node.anchor) anchors.set(node.anchor, node);
      if (yaml.isAlias(node)) {
        work.alias();
        const target = anchors.get(node.source);
        if (target) work.aliasTargets.set(node, target);
        else {
          const location = position((node.range?.[0] ?? 0) + 1);
          throw new MikeError(`bad file '${filename}': yaml: line ${location.line}, column ${location.column}: unknown anchor '${node.source}' referenced`);
        }
      } else if (yaml.isMap(node)) {
        for (let index = node.items.length - 1; index >= 0; index--) {
          const pair = node.items[index]!;
          if (yaml.isNode(pair.value)) {
            work.sourceParents.set(pair.value, {parent: node, key: pair.key as Node, slot: index});
            pending.push(pair.value);
          }
          if (yaml.isScalar(pair.key) && pair.key.tag === undefined && pair.key.value === "<<" && pair.key.type === "PLAIN") {
            pair.key.tag = "tag:yaml.org,2002:merge";
            work.implicitTags.add(pair.key);
          }
          if (yaml.isNode(pair.key)) pending.push(pair.key);
        }
      } else if (yaml.isSeq(node)) for (let index = node.items.length - 1; index >= 0; index--) if (yaml.isNode(node.items[index])) {
        work.sourceParents.set(node.items[index] as Node, {parent: node, key: index, slot: index});
        pending.push(node.items[index] as Node);
      }
    }
    if (emptyEntryComments.length) {
      if (doc.contents.comment) emptyEntryComments.push(doc.contents.comment);
      if (doc.comment) emptyEntryComments.push(doc.comment);
      doc.contents.comment = emptyEntryComments.join("\n");
      doc.comment = null;
    }
    const document = { doc, implicit, filename: implicit && originalText.length === 0 ? "" : filename, fileIndex, documentIndex: documentCount++, format };
    if (onDocument) await onDocument(document);
    else documents.push(document);
  };
  if (format === "json") {
    await decodeJsonChunks(typeof input === "string" ? [input] : input, filename, yaml, work, accept);
    return documents;
  }
  const admitText = async (input: string) => {
    let documentBytes = 0;
    for (let offset = 0; offset < input.length;) {
      let newline = offset;
      while (newline < input.length && input[newline] !== "\n" && !unicodeBreak(input[newline]!)) newline++;
      if (newline === input.length) newline = -1;
      const end = newline < 0 ? input.length : newline + 1;
      if (end - offset > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
      const line = input.slice(offset, end);
      if ((line.startsWith("---") || line.startsWith("..."))
        && (line.length === 3 || " \t\r\n".includes(line[3]!) || unicodeBreak(line[3]!))) documentBytes = 0;
      documentBytes += utf8ByteLength(line);
      if (documentBytes > work.limits.maxDocumentBytes) throw new MikeError("yq limit exceeded: maxDocumentBytes");
      let tailSteps = 0;
      if (end === input.length) {
        finalLineStart = newline < 0 ? offset : end;
        indentedEof = newline < 0;
        for (let index = finalLineStart; indentedEof && index < end; index++) {
          tailSteps++;
          indentedEof = input[index] === " ";
        }
      }
      { const t = work.tick(line.length + 1 + tailSteps); if (t) await t; }
      offset = end;
    }
  };
  await admitText(text);
  const chunks: string[] = [];
  let copied = 0;
  const hasUnicodeBreaks = text.includes("\u0085") || text.includes("\u2028") || text.includes("\u2029");
  for (let index = 0; hasUnicodeBreaks && index < text.length; index++) {
    if ((index & 255) === 0) { const t = work.tick(Math.min(256, text.length - index)); if (t) await t; }
    if (unicodeBreak(text[index]!)) { chunks.push(text.slice(copied, index), "\n"); copied = index + 1; }
  }
  if (copied) { chunks.push(text.slice(copied)); text = chunks.join(""); await admitText(text); }
  const adapted = await adaptQuotedIndent(text, filename, yaml, work);
  quotedFailures = adapted.failures;
  if (adapted.text !== text) { await admitText(adapted.text); text = adapted.text; insertions = adapted.insertions; }
  const lexer = new yaml.Lexer();
  const parser = new yaml.Parser();
  const composer = new yaml.Composer({
    keepSourceTokens: true, intAsBigInt: true, uniqueKeys: false, merge: false, prettyErrors: false, logLevel: "silent",
    customTags: [
      // yq keeps binary data as its YAML text and sets as ordinary mappings.
      { tag: "tag:yaml.org,2002:binary", resolve: (value: string) => value },
      { tag: "tag:yaml.org,2002:merge", resolve: (value: string) => value },
      {
        tag: "tag:yaml.org,2002:set", collection: "map",
        resolve(map) {
          if (!yaml.isMap(map)) return map;
          const mapping: YAMLMap = map;
          for (const pair of mapping.items) {
            if (pair.value === null || yaml.isScalar(pair.value) && pair.value.value === null) {
              const value = new yaml.Scalar("");
              value.type = "QUOTE_SINGLE";
              pair.value = value;
            }
          }
          return map;
        },
      },
    ],
  });
  let hasDocument = false;
  let prefix: import("yaml").CST.Token[] = [];
  const token = async (item: import("yaml").CST.Token) => {
    await admitCst(item, work);
    if (item.type === "document") { hasDocument = true; sources.push({ token: item, prefix }); prefix = []; }
    else if (item.type === "comment" || item.type === "newline") prefix.push(item);
    for (const doc of composer.next(item)) await accept(doc as Document<Node>);
    if (firstOnly && item.type === "document") {
      for (const doc of composer.end(false, item.offset)) await accept(doc as Document<Node>);
    }
  };
  for (let offset = 0; offset <= text.length; offset += 4096) {
    await work.tick(Math.min(4096, text.length - offset) + 1);
    const incomplete = offset + 4096 < text.length;
    for (const lexeme of lexer.lex(text.slice(offset, offset + 4096), incomplete)) {
      if (utf8ByteLength(lexeme) > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
      { const t = work.tick(); if (t) await t; }
      work.depth(parser.stack.length);
      for (const item of parser.next(lexeme)) { await token(item); if (firstOnly && documents.length) return documents; }
    }
    if (!incomplete) break;
  }
  for (const item of parser.end()) { await token(item); if (firstOnly && documents.length) return documents; }
  for (const doc of composer.end(documentCount === 0, text.length)) await accept(doc as Document<Node>, !hasDocument);
  return documents;
}

// The framing state spans chunks, but completed documents are released before
// another chunk is requested. Individual values still use the native node model.
async function decodeJsonChunks(chunks: AsyncIterable<string> | Iterable<string>, filename: string, yaml: YamlModule, work: NativeWork, accept: (doc: Document<Node>) => Promise<void>): Promise<void> {
  let fragments: string[] = [];
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let tokens = 0;
  let scanned = 0;
  const finish = async () => {
    const source = fragments.join("").trim();
    fragments = [];
    if (utf8ByteLength(source) > work.limits.maxDocumentBytes) throw new MikeError("yq limit exceeded: maxDocumentBytes");
    if (source) await accept(await decodeJsonDocument(source, filename, yaml, work));
  };
  for await (const text of chunks) {
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      if ((scanned++ & 255) === 0) { const t = work.tick(256); if (t) await t; }
      const character = text[index]!;
      let complete = false;
      if (quoted) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') { quoted = false; complete = depth === 0; }
      } else if (character === '"') quoted = true;
      else if (character === "{" || character === "[") { depth++; work.depth(depth); }
      else if (character === "}" || character === "]") { depth--; complete = depth === 0; }
      else if (character.trim().length === 0 && depth === 0) complete = true;
      if (complete) { fragments.push(text.slice(start, index + 1)); start = index + 1; await finish(); }
      if (complete && (character === "}" || character === "]")) tokens = 0;
      if (!quoted && ",:{}[]".includes(character) && ++tokens > work.limits.maxParserNodes) throw new MikeError("yq limit exceeded: maxParserNodes");
    }
    if (start < text.length) fragments.push(text.slice(start));
  }
  await finish();
}
