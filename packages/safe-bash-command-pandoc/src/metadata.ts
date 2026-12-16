import type { MetaValue } from "./ast-types.js";
import type { AdapterContext, MetadataObject, MetadataValue } from "./types.js";
import { PandocError } from "./errors.js";
import { visit } from "jsonc-parser";
import {parseDocument} from "yaml";

export async function parseMetadataFile(text: string, context: AdapterContext, source?: string): Promise<MetadataObject> {
  if (!source || source.endsWith(".json")) return parseMetadataJson(text, context, source);
  const document = parseDocument(text, {uniqueKeys: true});
  if (document.errors.length) throw new PandocError("E_PARSE", context.operation ?? "convert", "Invalid YAML metadata", "yaml", source);
  let value: unknown;
  try {value = document.toJS({maxAliasCount: context.limits.yamlAliases === Infinity ? -1 : context.limits.yamlAliases});}
  catch (error) {
    if (error instanceof ReferenceError) throw new PandocError("E_LIMIT", context.operation ?? "convert", "YAML metadata alias expansion limit exceeded", "yaml", source);
    throw new PandocError("E_PARSE", context.operation ?? "convert", "Invalid YAML metadata", "yaml", source);
  }
  const active = new Set<object>();
  const pending: {value: unknown; depth: number; leave?: boolean}[] = [{value, depth: 0}];
  while (pending.length) {
    const item = pending.pop()!;
    if (item.leave) {active.delete(item.value as object); continue;}
    await context.cooperate(); context.bound("depth", item.depth); context.charge("nodes", 1);
    if (!item.value || typeof item.value !== "object") continue;
    if (active.has(item.value)) throw new PandocError("E_OPTION", context.operation ?? "convert", "Cyclic YAML metadata", "yaml", source);
    active.add(item.value); pending.push({...item, leave: true});
    for (const [key, child] of Object.entries(item.value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw new PandocError("E_OPTION", context.operation ?? "convert", "Unsafe metadata key", "yaml", source);
      context.charge("references", 1);
      pending.push({value: child, depth: item.depth + 1});
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PandocError("E_OPTION", context.operation ?? "convert", "YAML metadata must be a map", "yaml", source);
  return value as MetadataObject;
}

/** Match the Rust/Pandoc title block selection before acquiring resources. */
export async function renderedDocumentMetadata(metadata: Readonly<Record<string, MetaValue>>, context: AdapterContext): Promise<Record<string, MetaValue>> {
  const selected: Record<string, MetaValue> = {};
  const inline = (value: MetaValue, blocks: boolean) => value.t === "MetaString" || value.t === "MetaInlines"
    || blocks && value.t === "MetaBlocks" && value.c.length === 1 && (value.c[0]!.t === "Para" || value.c[0]!.t === "Plain");
  for (const key of ["title", "subtitle", "author", "date"]) {
    await context.cooperate();
    const value = metadata[key];
    if (!value) continue;
    if (key === "author" && value.t === "MetaList") {
      const authors: MetaValue[] = [];
      for (const author of value.c) {
        await context.cooperate();
        if (inline(author, true)) authors.push(author);
      }
      selected[key] = {t: "MetaList", c: authors};
    } else if (inline(value, key !== "author")) selected[key] = value;
  }
  return selected;
}

/** Admit strict JSON token/depth budgets before materializing parsed objects. */
export async function parseMetadataJson(text: string, context: AdapterContext, source?: string): Promise<MetadataObject> {
  for (let offset = 0; offset < text.length; offset += 256) await context.cooperate(256);
  let depth = 0;
  const token = (): void => {context.checkpoint(); context.charge("nodes", 1);};
  const begin = (): void => {token(); context.bound("depth", ++depth);};
  visit(text, {
    onObjectBegin: begin, onArrayBegin: begin,
    onObjectEnd: () => {depth--;}, onArrayEnd: () => {depth--;},
    onObjectProperty: token, onLiteralValue: token,
    onError: (_error, _offset, _length, line, column) => {
      throw new PandocError("E_PARSE", context.operation ?? "convert", "Invalid JSON metadata", "json", `${source ? source + ":" : ""}${line + 1}:${column + 1}`);
    }
  }, {disallowComments: true, allowTrailingComma: false, allowEmptyContent: false});
  return JSON.parse(text) as MetadataObject;
}

/** MetaMaps merge recursively; every other typed node is replaced in its entirety. */
export async function mergeMetadata(left: Readonly<Record<string, MetaValue>>, right: Readonly<Record<string, MetaValue>>, context: AdapterContext): Promise<Record<string, MetaValue>> {
  const result = Object.assign(Object.create(null) as Record<string, MetaValue>, left);
  for (const [key, value] of Object.entries(right)) {
    await context.cooperate();
    const previous = result[key];
    result[key] = previous?.t === "MetaMap" && value.t === "MetaMap"
      ? {t: "MetaMap", c: await mergeMetadata(previous.c, value.c, context)} : value;
  }
  return result;
}

/** JSON numbers have no Pandoc metadata constructor, so preserve their string form. */
export async function mergeJsonMetadata(left: Readonly<Record<string, MetaValue>>, right: MetadataObject, context: AdapterContext, depth = 0): Promise<Record<string, MetaValue>> {
  context.bound("depth", depth);
  if (right === null || typeof right !== "object" || Array.isArray(right)) throw new PandocError("E_OPTION", context.operation ?? "convert", "JSON metadata must be an object");
  const result = Object.assign(Object.create(null) as Record<string, MetaValue>, left);
  const node = async (value: MetadataValue, level: number): Promise<MetaValue> => {
    context.bound("depth", level);
    context.charge("nodes", 1);
    await context.cooperate();
    if (typeof value === "string" || typeof value === "number" && Number.isFinite(value)) return {t: "MetaString", c: String(value)};
    if (typeof value === "boolean") return {t: "MetaBool", c: value};
    if (Array.isArray(value)) {
      const list: MetaValue[] = [];
      for (const child of value) {
        if (child === null) throw new PandocError("E_OPTION", context.operation ?? "convert", "Null metadata list elements are unsupported");
        list.push(await node(child, level + 1));
      }
      return {t: "MetaList", c: list};
    }
    if (value !== null && typeof value === "object") return {t: "MetaMap", c: await mergeJsonMetadata({}, value as MetadataObject, context, level + 1)};
    throw new PandocError("E_OPTION", context.operation ?? "convert", "Invalid JSON metadata value");
  };
  for (const [key, value] of Object.entries(right)) {
    await context.cooperate();
    context.charge("references", 1);
    if (["__proto__", "constructor", "prototype"].includes(key)) throw new PandocError("E_OPTION", context.operation ?? "convert", "Unsafe metadata key");
    if (value === null) {delete result[key]; continue;}
    const old = result[key];
    result[key] = old?.t === "MetaMap" && typeof value === "object" && !Array.isArray(value)
      ? {t: "MetaMap", c: await mergeJsonMetadata(old.c, value as MetadataObject, context, depth + 1)} : await node(value, depth + 1);
  }
  return result;
}
