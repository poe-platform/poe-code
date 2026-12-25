import { PdfStringDecoder } from "../pdf-string-decoder.js";
import { decodePdfString, dictGet, type PdfCosDict, type PdfCosNode } from "../ast.js";
import { PdfNameIndex } from "../cos/name-index.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfError } from "../errors.js";
import type { PdfRetainedDocument } from "../retained-document.js";

export interface PdfRetainedJavaScript {
  /** Source label, such as `Name Dictionary "init"` or `Page Open`. */
  readonly name: string;
  /** UTF-8 chunks; discovery never reads the script payload. Keep the document open. */
  contents(): AsyncGenerator<Uint8Array, void, void>;
}

export interface PdfJavaScriptSelection {
  /** One-based inclusive bounds for page and annotation actions; document and field actions remain global. */
  readonly firstPage?: number;
  readonly lastPage?: number;
}

export async function* walkRetainedJavaScripts(document: PdfRetainedDocument, storage: PdfIndexStorage, options: PdfJavaScriptSelection & {
  maxDepth: number; maxStagingBytes?: number; chunkBytes?: number; signal?: AbortSignal;
}): AsyncGenerator<PdfRetainedJavaScript, void, void> {
  const first = options.firstPage ?? 1, last = options.lastPage ?? Infinity;
  if (!Number.isSafeInteger(first) || first < 1 || (last !== Infinity && (!Number.isSafeInteger(last) || last < first))) throw new RangeError("Invalid PDF JavaScript page range");
  const seen = new PdfNameIndex(storage, options.maxStagingBytes, options.signal);
  const direct = { tree: new WeakSet<PdfCosDict>(), field: new WeakSet<PdfCosDict>() };
  const chunkBytes = Math.max(8, options.chunkBytes ?? 4096);
  let failed = false, work = 0;
  async function checkpoint() {
    options.signal?.throwIfAborted();
    if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    options.signal?.throwIfAborted();
  }
  async function resolve(node: PdfCosNode | undefined) { return (await document.lookup(node))?.value; }
  async function dictionary(node: PdfCosNode | undefined, category?: keyof typeof direct) {
    await checkpoint();
    const found = await document.lookup(node);
    if (found?.value.kind !== "dict" || found.stream) return undefined;
    if (category) {
      if (found.reference) {
        if (!(await seen.intern(`${category}:${found.reference.objectNumber}:${found.reference.generationNumber}`)).added) return undefined;
      } else {
        if (direct[category].has(found.value)) return undefined;
        direct[category].add(found.value);
      }
    }
    return found.value;
  }
  async function* action(node: PdfCosNode | undefined, label: string, depth = 0, ancestors = new Set<string | PdfCosDict>()): AsyncGenerator<PdfRetainedJavaScript> {
    await checkpoint();
    // Match the existing action-chain recovery depth independently of tree depth.
    if (!node || depth > 8) return;
    const resolved = await resolve(node);
    if (resolved?.kind === "array") {
      for (const item of resolved.items) yield* action(item, label, depth + 1, ancestors);
      return;
    }
    const dict = await dictionary(node); if (!dict) return;
    const key = node.kind === "ref" ? `${node.objectNumber}:${node.generationNumber}` : dict;
    if (ancestors.has(key)) return;
    ancestors.add(key);
    const subtype = await resolve(dictGet(dict, "S"));
    if (subtype?.kind === "name" && subtype.decoded === "JavaScript") {
      const script = await document.lookup(dictGet(dict, "JS"));
      if (script?.value.kind === "string" || (script?.stream && script.reference)) {
        yield { name: label, async *contents() {
          options.signal?.throwIfAborted();
          const texts = async function* () {
            if (script.stream && script.reference) {
              const decoder = new PdfStringDecoder();
              for await (const bytes of document.objects.decodeStream(script.reference.objectNumber, script.reference.generationNumber)) {
                await checkpoint();
                yield* decoder.push(bytes);
              }
              yield* decoder.finish();
            } else if (script.value.kind === "string") yield decodePdfString(script.value);
          };
          const encoder = new TextEncoder();
          for await (const text of texts()) {
            for (let at = 0; at < text.length;) {
              await checkpoint();
              let end = Math.min(text.length, at + Math.floor(chunkBytes / 3));
              const last = text.charCodeAt(end - 1);
              if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
              yield encoder.encode(text.slice(at, end)); at = end;
            }
          }
        } };
      }
    }
    yield* action(dictGet(dict, "Next"), label, depth + 1, ancestors);
    ancestors.delete(key);
  }
  async function* additional(node: PdfCosNode | undefined, labels: Record<string, string>, prefix = ""): AsyncGenerator<PdfRetainedJavaScript> {
    const dict = await dictionary(node); if (!dict) return;
    for (const [key, label] of Object.entries(labels)) yield* action(dictGet(dict, key), `${prefix}${label}`);
  }
  async function* tree(node: PdfCosNode | undefined, depth: number): AsyncGenerator<PdfRetainedJavaScript> {
    if (depth > options.maxDepth) throw new PdfError("E_LIMIT", "PDF JavaScript name-tree depth limit exceeded");
    const dict = await dictionary(node, "tree"); if (!dict) return;
    const names = await resolve(dictGet(dict, "Names"));
    if (names?.kind === "array") for (let i = 0; i + 1 < names.items.length; i += 2) {
      const key = await resolve(names.items[i]);
      const name = key?.kind === "string" ? decodePdfString(key) : key?.kind === "name" ? key.decoded : `Script${i / 2}`;
      yield* action(names.items[i + 1], `Name Dictionary "${name}"`);
    }
    const kids = await resolve(dictGet(dict, "Kids"));
    if (kids?.kind === "array") for (const kid of kids.items) yield* tree(kid, depth + 1);
  }
  async function* field(node: PdfCosNode | undefined, depth = 0): AsyncGenerator<PdfRetainedJavaScript> {
    if (depth > options.maxDepth) throw new PdfError("E_LIMIT", "PDF JavaScript field depth limit exceeded");
    const dict = await dictionary(node, "field"); if (!dict) return;
    yield* action(dictGet(dict, "A"), "Field Activated");
    yield* additional(dictGet(dict, "AA"), {
      K: "Field Modified", F: "Format Field", V: "Validate Field", C: "Calculate Field",
    });
    const kids = await resolve(dictGet(dict, "Kids"));
    if (kids?.kind === "array") for (const kid of kids.items) yield* field(kid, depth + 1);
  }
  try {
    const root = await dictionary(document.crossReference.rootRef); if (!root) return;
    const names = await dictionary(dictGet(root, "Names"));
    if (names) yield* tree(dictGet(names, "JavaScript"), 0);
    yield* action(dictGet(root, "OpenAction"), "Open Document Action");
    yield* additional(dictGet(root, "AA"), {
      WC: "Before Close Document", WS: "Before Save Document", DS: "After Save Document",
      WP: "Before Print Document", DP: "After Print Document",
    });
    const form = await dictionary(dictGet(root, "AcroForm"));
    const fields = form ? await resolve(dictGet(form, "Fields")) : undefined;
    if (fields?.kind === "array") for (const item of fields.items) yield* field(item);
    for await (const page of document.pages()) {
      if (page.index + 1 < first) continue;
      if (page.index + 1 > last) break;
      yield* additional(dictGet(page.dict, "AA"), { O: "Page Open", C: "Page Close" });
      const annots = await resolve(dictGet(page.dict, "Annots"));
      if (annots?.kind === "array") for (const node of annots.items) {
        const annot = await dictionary(node); if (!annot) continue;
        const subtype = await resolve(dictGet(annot, "Subtype"));
        if (subtype?.kind !== "name" || !["Link", "Screen", "Widget"].includes(subtype.decoded)) continue;
        const prefix = `${subtype.decoded} Annotation `;
        yield* action(dictGet(annot, "A"), `${prefix}Activated`);
        if (subtype.decoded !== "Link") yield* additional(dictGet(annot, "AA"), {
          E: "Cursor Enter", X: "Cursor Leave", D: "Mouse Pressed", U: "Mouse Released",
          Fo: "Focus In", Bl: "Focus Out", PO: "Page Open", PC: "Page Close",
          PV: "Page Visible", PI: "Page Invisible",
        }, prefix);
      }
    }
  } catch (error) { failed = true; throw error; }
  finally { await seen.close().catch(error => { if (!failed) throw error; }); }
}
