import { PdfMemoryArena } from "../memory-budget.js";
import { resolveRetainedFont } from "../fonts/retained.js";
import { formResolvedFont } from "./form-resolved-font.js";
import { validateFormWidgetLinksSteps } from "./form-widget-links.js";
import { radioSelectionSteps } from "./radio-selection.js";
import { PdfNameIndex } from "../cos/name-index.js";
import { formAppearanceFontSteps, type FormAppearanceFont } from "./form-appearance-font.js";
import { listAppearanceSteps } from "./list-appearance.js";
import { formAppearanceFrameSteps } from "./form-appearance-frame.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosBool, cosDict, cosName, cosNumber, cosString, decodePdfString, dictDelete, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { appendStoredRecord, readStoredRecord } from "../content/stored-record.js";
import type { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfError } from "../errors.js";
import type { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { defaultAppearanceSteps, inherited as inheritedFieldSteps } from "./default-appearance.js";
import { serializeFormAppearanceChunks } from "./form-appearance-chunks.js";

type Location = { reference: PdfCosRef; path: (string | number)[] };
type Frame = { location: Location; named: string; ft: string; ff: number; q: number; maxLen?: number; depth: number } | { exit: number };

export interface RetainedFormUpdate { readonly name: string; readonly value: string | boolean | string[]; readonly richValue?: string }

/** Field traversal and generated streams live on caller storage. Locations keep
 * direct fields attached to their indirect owner without retaining the tree. */
export async function generateRetainedFormAppearances(document: PdfRetainedDocument, store: PdfMutableObjectStore, storage: PdfIndexStorage, signal: AbortSignal, updates?: Iterable<RetainedFormUpdate> | AsyncIterable<RetainedFormUpdate>, replacementFont?: string): Promise<void> {
  if (!document.crossReference.rootRef) return;
  const backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal }), active = new IntegerTable(backing);
  let head = -1, failed = false, work = 0;
  let update: RetainedFormUpdate | undefined;
  const names = new PdfNameIndex(storage, Infinity, signal), matches = new IntegerTable(backing);
  async function indexField(name: string, frame: Frame) {
    const { index } = await names.intern(name), previous = Number(await matches.get(BigInt(index)) ?? -1n);
    const position = await appendStoredRecord(backing, { frame, previous }, -1, signal);
    await matches.set(BigInt(index), BigInt(position));
  }
  async function checkpoint(depth = 0) {
    signal.throwIfAborted(); if (depth > document.depthLimit) throw new PdfError("E_LIMIT", "PDF form field depth limit exceeded");
    if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted();
  }
  async function push(frame: Frame) { head = await appendStoredRecord(backing, { frame, previous: head }, -1, signal); }
  async function locate(location: Location) {
    let owner = await store.get(location.reference.objectNumber); if (!owner || owner.generationNumber !== location.reference.generationNumber || owner.stream) return;
    let value: PdfCosNode | undefined = owner.value, path: (string | number)[] = [], reference = location.reference, refs = 0;
    for (let i = 0; i <= location.path.length; i++) {
      while (value?.kind === "ref") {
        await checkpoint(++refs); reference = value; owner = await store.get(value.objectNumber);
        if (!owner || owner.generationNumber !== reference.generationNumber || owner.stream) return;
        value = owner.value; path = [];
      }
      if (!value) return;
      if (i === location.path.length) return { value, owner, location: { reference, path } };
      const key = location.path[i]!; path.push(key);
      value = typeof key === "number" ? value.kind === "array" ? value.items[key] : undefined : value.kind === "dict" ? dictGet(value, key) : undefined;
    }
  }
  const child = (location: Location, key: string | number): Location => ({ reference: location.reference, path: [...location.path, key] });
  const itemLocation = (location: Location, index: number, node: PdfCosNode): Location => node.kind === "ref" ? { reference: node, path: [] } : child(location, index);
  async function resolve(node: PdfCosNode | undefined) { const found = await document.lookup(node); return found?.stream ? undefined : found?.value; }
  async function number(node: PdfCosNode | undefined, fallback: number) { const found = await resolve(node); return found?.kind === "number" ? found.value : fallback; }
  async function stream(dict: PdfCosNode, chunks: Iterable<Uint8Array>) {
    const source = await PdfFileSource.fromDecodedStream(storage.fs, storage.directory, chunks, { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal }); let failed = false;
    try {
      if (update && dict.kind === "dict") dictSet(dict, "Length", cosNumber(source.size));
      const ref = await store.allocate(); await store.set({ objectNumber: ref.objectNumber, generationNumber: 0, value: dict, stream: { length: source.size, chunks: source.stream(0, source.size, signal), decoded: true } }); return ref;
    } catch (error) { failed = true; throw error; }
    finally { await source.close().catch(error => { if (!failed) throw error; }); }
  }
  const root: Location = { reference: document.crossReference.rootRef!, path: [] };
  const formLocation = child(root, "AcroForm");
  let formDefaults: PdfCosDict | undefined;
  async function synthesize(location: Location, text: string, frame: Exclude<Frame, { exit: number }>, listField?: PdfCosDict) {
    const target = await locate(location); if (target?.value.kind !== "dict") return;
    const rect = await resolve(dictGet(target.value, "Rect")); let width = 120, height = 20;
    if (rect?.kind === "array" && rect.items.length >= 4) {
      const values = await Promise.all(rect.items.slice(0, 4).map(item => resolve(item)));
      if (values.every(value => value?.kind === "number")) {
        width = Math.max(10, Math.abs((values[2] as { value: number }).value - (values[0] as { value: number }).value));
        height = Math.max(10, Math.abs((values[3] as { value: number }).value - (values[1] as { value: number }).value));
      }
    }
    const decoration = formAppearanceFrameSteps(target.value, width, height, !!(frame.ff & (1 << 12)));
    let step = decoration.next();
    while (!step.done) step = decoration.next((await document.lookup(step.value))?.value);
    ({ width, height } = step.value);
    const appearance = defaultAppearanceSteps(target.value, listField ?? target.value, formDefaults ?? cosDict({}), height, replacementFont);
    let nextAppearance = appearance.next();
    while (!nextAppearance.done) { await checkpoint(); nextAppearance = appearance.next(await resolve(nextAppearance.value)); }
    const da = nextAppearance.value;
    const fontMemory = new PdfMemoryArena(storage.memoryBudget);
    try {
      let fontMetrics: FormAppearanceFont | undefined;
      const encoding = formAppearanceFontSteps(da.font);
      let nextEncoding = encoding.next();
      while (!nextEncoding.done) { await checkpoint(); nextEncoding = encoding.next(await resolve(nextEncoding.value)); }
      fontMetrics = nextEncoding.value;
      if (!fontMetrics) {
        const admit = (bytes: number) => { signal.throwIfAborted(); fontMemory.retain(bytes); };
        fontMetrics = formResolvedFont(await resolveRetainedFont(document, storage, cosDict({ Font: cosDict({ F1: da.font }) }), "F1", { signal, onAllocation: admit }), admit);
      }
      let list: { font: PdfCosNode; chunks: Iterable<Uint8Array> } | undefined;
      if (listField && formDefaults) {
        const layout = listAppearanceSteps(target.value, listField, formDefaults, width, height, step.value.content, fontMetrics, replacementFont);
        let next = layout.next();
        while (!next.done) { await checkpoint(); next = layout.next(await resolve(next.value)); }
        list = next.value;
      }
      const font = list?.font ?? (da.font.kind === "ref" ? da.font : await store.allocate(da.font));
      const ap = await stream(cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), FormType: cosNumber(1), BBox: cosArray(step.value.bbox.map(v => cosNumber(v))), Matrix: cosArray(step.value.matrix.map(v => cosNumber(v))), Resources: cosDict({ Font: cosDict({ F1: font }) }) }),
        list?.chunks ?? serializeFormAppearanceChunks(text, { width, height, frame: step.value.content, ...(step.value.combBorder ? { combBorder: step.value.combBorder } : {}), borderInset: step.value.borderInset, fontSize: da.automatic ? 0 : da.fontSize, ...fontMetrics, ...(da.colorOp ? { colorOp: da.colorOp } : {}), alignment: frame.q, ...(frame.maxLen === undefined ? {} : { maxLength: frame.maxLen }), comb: frame.ft === "Tx" && (frame.ff & ((1 << 24) | (1 << 20))) === (1 << 24), password: !!(frame.ff & (1 << 13)), multiline: !!(frame.ff & (1 << 12)), signal }));
      dictSet(target.value, "AP", cosDict({ N: ap })); await store.set(target.owner);
    } finally { fontMemory.close(); }
  }
  async function onValue(location: Location): Promise<string> {
    const direct = await locate(child(child(location, "AP"), "N"));
    if (direct?.value.kind === "dict") for (const entry of direct.value.entries) if (entry.key.decoded !== "Off") return entry.key.decoded;
    const kids = await locate(child(location, "Kids"));
    if (kids?.value.kind === "array") for (let i = 0; i < kids.value.items.length; i++) {
      await checkpoint(); const normal = await locate(child(child(itemLocation(kids.location, i, kids.value.items[i]!), "AP"), "N"));
      if (normal?.value.kind === "dict") for (const entry of normal.value.entries) if (entry.key.decoded !== "Off") return entry.key.decoded;
    }
    return "Yes";
  }
  let force = false;
  async function prepare() {
    let form = await locate(formLocation);
    if (update && form?.value.kind !== "dict") {
      const catalog = await locate(root); if (catalog?.value.kind !== "dict") return;
      if (dictGet(catalog.value, "AcroForm")) throw new PdfError("E_CAPABILITY", "invalid PDF form");
      dictSet(catalog.value, "AcroForm", await store.allocate(cosDict({ Fields: cosArray([]), NeedAppearances: cosBool(true) })));
      await store.set(catalog.owner); form = await locate(formLocation);
    }
    if (form?.value.kind !== "dict") return;
    // Updates change field values and appearances, never these form defaults.
    // Keep only the already-admitted DA/DR nodes, not the complete Fields tree.
    formDefaults = { kind: "dict", entries: form.value.entries.filter(entry => entry.key.decoded === "DA" || entry.key.decoded === "DR") };
    if (update) {
      dictSet(form.value, "NeedAppearances", cosBool(true)); await store.set(form.owner);
      const fields = await locate(child(form.location, "Fields"));
      if (fields?.value.kind !== "array") {
        if (dictGet(form.value, "Fields")) throw new PdfError("E_CAPABILITY", "invalid PDF form");
        dictSet(form.value, "Fields", cosArray([])); await store.set(form.owner);
      }
    }
    const q = await number(dictGet(form.value, "Q"), 0);
    const need = await resolve(dictGet(form.value, "NeedAppearances")); force = need?.kind === "boolean" && need.value;
    const fields = await locate(child(form.location, "Fields"));
    if (fields?.value.kind === "array") for (let i = fields.value.items.length - 1; i >= 0; i--) { await checkpoint(); await push({ location: itemLocation(fields.location, i, fields.value.items[i]!), named: "", ft: "", ff: 0, q, depth: 0 }); }
  }
  async function walk(indexing = false) {
    while (head !== -1) {
      const record = await readStoredRecord<{ frame: Frame; previous: number }>(backing, head, signal); head = record.value.previous; const frame = record.value.frame;
      if ("exit" in frame) { await active.set(BigInt(frame.exit), 0n); continue; }
      await checkpoint(frame.depth);
      const field = await locate(frame.location);
      if (field?.value.kind !== "dict") {
        if (indexing) throw new PdfError("E_CAPABILITY", "invalid PDF form");
        continue;
      }
      if (!field.location.path.length) {
        const id = field.location.reference.objectNumber; if (await active.get(BigInt(id)) === 1n) continue;
        await active.set(BigInt(id), 1n); await push({ exit: id });
      }
      const name = await resolve(dictGet(field.value, "T")), ft = await resolve(dictGet(field.value, "FT"));
      const partial = name?.kind === "name" ? name.decoded : name?.kind === "string" ? decodePdfString(name) : "";
      const named = updates ? (frame.named && partial ? `${frame.named}.${partial}` : partial || frame.named) : (frame.named || partial ? "1" : "");
      const inherited = { ...frame, named, ft: ft?.kind === "name" ? ft.decoded : frame.ft, ff: await number(dictGet(field.value, "Ff"), frame.ff), q: await number(dictGet(field.value, "Q"), frame.q) };
      const isList = inherited.ft === "Ch" && !(inherited.ff & (1 << 17));
      const maxLen = await resolve(dictGet(field.value, "MaxLen")); if (maxLen?.kind === "number") inherited.maxLen = maxLen.value;
      const kids = await locate(child(field.location, "Kids"));
      if (indexing && dictGet(field.value, "Kids") && kids?.value.kind !== "array") throw new PdfError("E_CAPABILITY", "invalid PDF form");
      if (kids?.value.kind === "array" && kids.value.items.length) {
        let namedKids = false;
        for (let i = 0; i < kids.value.items.length; i++) {
          await checkpoint(); const kid = await locate(itemLocation(kids.location, i, kids.value.items[i]!));
          if (indexing && kid?.value.kind !== "dict") throw new PdfError("E_CAPABILITY", "invalid PDF form");
          if (kid?.value.kind === "dict" && dictGet(kid.value, "T")) { namedKids = true; break; }
        }
        if (namedKids || !inherited.ft || !named) {
          for (let i = kids.value.items.length - 1; i >= 0; i--) { await checkpoint(); await push({ ...inherited, location: itemLocation(kids.location, i, kids.value.items[i]!), depth: frame.depth + 1 }); }
          continue;
        }
      }
      if (!named) continue;
      if (indexing) { await indexField(named, frame); continue; }
      if (update) {
        const value = Array.isArray(update.value) ? update.value[0] ?? "" : update.value;
        if (inherited.ft === "Btn" && (inherited.ff & 65536) && value === "") continue;
        if (typeof value === "boolean" || inherited.ft === "Btn") {
          let chosen = typeof value === "string" ? value : value ? await onValue(field.location) : "Off";
          let selection;
          if (inherited.ff & (1 << 15)) {
            const steps = radioSelectionSteps(field.value, chosen, true);
            let next = steps.next();
            while (!next.done) { await checkpoint(); next = steps.next(await resolve(next.value)); }
            selection = next.value;
            chosen = selection?.state ?? chosen;
          }
          const state = cosName(chosen);
          const normal = await locate(child(child(field.location, "AP"), "N"));
          dictSet(field.value, "FT", cosName("Btn")); dictSet(field.value, "V", state);
          dictSet(field.value, "AS", normal?.value.kind === "dict" && dictGet(normal.value, chosen) === undefined ? cosName("Off") : state); await store.set(field.owner);
          if (kids?.value.kind === "array") for (let i = 0; i < kids.value.items.length; i++) {
            await checkpoint(); const kid = await locate(itemLocation(kids.location, i, kids.value.items[i]!)); if (kid?.value.kind !== "dict") continue;
            const normal = await locate(child(child(kid.location, "AP"), "N"));
            const selected = normal?.value.kind === "dict" && normal.value.entries.length ? cosName(chosen !== "Off" && dictGet(normal.value, chosen) !== undefined && (!selection || !!(inherited.ff & (1 << 25)) || i === selection.index) ? chosen : "Off") : state;
            dictSet(kid.value, "AS", selected); await store.set(kid.owner);
          }
          continue;
        }
        if (!inherited.ft) dictSet(field.value, "FT", cosName("Tx"));
        // Plain fills discard stale markup; FDF rich fills preserve their alternate value.
        if (!inherited.ft || inherited.ft === "Tx") {
          if (update.richValue === undefined) dictDelete(field.value, "RV");
          else dictSet(field.value, "RV", cosString(update.richValue));
        }
        let strVal = String(value);
        if ((!inherited.ft || inherited.ft === "Tx") && inherited.maxLen !== undefined && inherited.maxLen > 0) {
          strVal = strVal.slice(0, inherited.maxLen);
        }
        let text = strVal;
        const multi = inherited.ft === "Ch" && !!(inherited.ff & (1 << 21));
        const selected = multi ? (Array.isArray(update.value) ? update.value : text.split(",").map(value => value.trim()).filter(Boolean)) : [text];
        const exports = [...selected];
        if (inherited.ft === "Ch") {
          const steps = inheritedFieldSteps(field.value, "Opt");
          let next = steps.next();
          while (!next.done) { await checkpoint(); next = steps.next(await resolve(next.value)); }
          const choices = next.value, indices: number[] = [];
          // A label is a fallback only when no option exports the requested value.
          const exact = new Set<string>();
          if (choices?.kind === "array") for (const choice of choices.items) {
            await checkpoint(); const option = await resolve(choice);
            const exported = option?.kind === "array" && option.items.length >= 2 ? await resolve(option.items[0]) : option;
            if (exported?.kind === "string") {
              const value = decodePdfString(exported);
              if (selected.includes(value)) exact.add(value);
            }
          }
          if (choices?.kind === "array") for (let i = 0; i < choices.items.length; i++) {
            await checkpoint(); const option = await resolve(choices.items[i]);
            let exported = "", label = "", valid = false;
            if (option?.kind === "string") { exported = decodePdfString(option); label = exported; valid = true; }
            else if (option?.kind === "array" && option.items.length >= 2) {
              const first = await resolve(option.items[0]), second = await resolve(option.items[1]);
              exported = first?.kind === "string" ? decodePdfString(first) : ""; label = second?.kind === "string" ? decodePdfString(second) : ""; valid = true;
            }
            if (valid && (selected.includes(exported) || (!exact.has(label) && selected.includes(label)))) { indices.push(i); if (multi) for (let j = 0; j < selected.length; j++) { if (selected[j] === label && !exact.has(label)) exports[j] = exported; } if (!multi) { if (label) text = label; break; } }
          }
          dictSet(field.value, "I", cosArray(indices.map(value => cosNumber(value))));
        }
        dictSet(field.value, "V", multi ? cosArray(exports.map(value => cosString(value))) : cosString(strVal));
        await store.set(field.owner);
        await synthesize(field.location, text, inherited, isList ? field.value : undefined);
        if (kids?.value.kind === "array") for (let i = 0; i < kids.value.items.length; i++) {
          await checkpoint(); const kid = await locate(itemLocation(kids.location, i, kids.value.items[i]!));
          if (kid?.value.kind === "dict" && !dictGet(kid.value, "T")) await synthesize(kid.location, text, inherited, isList ? field.value : undefined);
        }
        continue;
      }
      const value = await resolve(dictGet(field.value, "V")); if (!value && !isList) continue;
      const appearance = await resolve(dictGet(field.value, "AP")), hasNormal = appearance?.kind === "dict" && dictGet(appearance, "N") !== undefined;
      if (!force && hasNormal) continue;
      if (inherited.ft === "Btn") {
        const state = value?.kind === "name" ? value.decoded : value?.kind === "string" ? decodePdfString(value) : "Off";
        let selection;
        if ((inherited.ff & (1 << 15)) && !(inherited.ff & (1 << 25))) {
          const steps = radioSelectionSteps(field.value, state, false);
          let next = steps.next();
          while (!next.done) {
            await checkpoint();
            const node = next.value;
            next = steps.next(node?.kind === "ref" ? (await locate({ reference: node, path: [] }))?.value : node);
          }
          selection = next.value;
        }
        if (kids?.value.kind === "array") for (let i = 0; i < kids.value.items.length; i++) {
          await checkpoint(); const kid = await locate(itemLocation(kids.location, i, kids.value.items[i]!));
          if (kid?.value.kind !== "dict") continue;
          const normal = await locate(child(child(kid.location, "AP"), "N"));
          if (!force && normal?.value.kind === "dict") continue;
          const saved = await resolve(dictGet(kid.value, "AS"));
          const selected = state !== "Off" && (!selection || selection.index === i) && (normal?.value.kind === "dict"
            ? dictGet(normal.value, state) !== undefined
            : saved?.kind === "name" && saved.decoded === state);
          dictSet(kid.value, "AS", cosName(selected ? state : "Off")); await store.set(kid.owner);
        }
        const normal = await locate(child(child(field.location, "AP"), "N"));
        dictSet(field.value, "AS", cosName(normal?.value.kind === "dict" && dictGet(normal.value, state) === undefined ? "Off" : state));
        if (!hasNormal) {
          const name = await onValue(field.location), dict = cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 12, 12].map(v => cosNumber(v))) });
          const on = await stream(dict, [new TextEncoder().encode("q 0 0 0 rg 2 2 8 8 re f Q\n")]);
          const off = await stream(dict, [new TextEncoder().encode("q Q\n")]);
          dictSet(field.value, "AP", cosDict({ N: cosDict({ [name]: on, Off: off }) }));
        }
        await store.set(field.owner); continue;
      }
      let text = value?.kind === "string" ? decodePdfString(value) : value?.kind === "name" ? value.decoded : "";
      if (inherited.ft === "Ch" && !isList) {
        const steps = inheritedFieldSteps(field.value, "Opt");
        let next = steps.next();
        while (!next.done) { await checkpoint(); next = steps.next(await resolve(next.value)); }
        const choices = next.value;
        if (choices?.kind === "array") for (const choice of choices.items) {
          await checkpoint(); const pair = await resolve(choice); if (pair?.kind !== "array" || pair.items.length < 2) continue;
          const exportValue = await resolve(pair.items[0]), display = await resolve(pair.items[1]);
          const exported = exportValue?.kind === "string" ? decodePdfString(exportValue) : "", label = display?.kind === "string" ? decodePdfString(display) : "";
          if (exported === text && label) { text = label; break; }
        }
      }
      await synthesize(field.location, text, inherited, isList ? field.value : undefined);
      if (kids?.value.kind === "array") for (let i = 0; i < kids.value.items.length; i++) {
        await checkpoint(); const kid = await locate(itemLocation(kids.location, i, kids.value.items[i]!));
        if (kid?.value.kind === "dict" && !dictGet(kid.value, "T")) await synthesize(kid.location, text, inherited, isList ? field.value : undefined);
      }
    }
  }
  try {
    if (!updates) { await prepare(); await walk(); }
    else {
      let indexed = false;
      for await (update of updates) {
        await checkpoint();
        if (!indexed) {
          for await (const page of document.pages()) {
            const steps = validateFormWidgetLinksSteps(page.dict);
            let next = steps.next();
            while (!next.done) { await checkpoint(); next = steps.next(await resolve(next.value)); }
          }
          await prepare(); await walk(true); indexed = true;
        }
        const { index } = await names.intern(update.name);
        let position = Number(await matches.get(BigInt(index)) ?? -1n);
        const matched = position !== -1;
        // Records are linked in reverse traversal order; the stack restores it.
        while (position !== -1) {
          await checkpoint();
          const record = await readStoredRecord<{ frame: Frame; previous: number }>(backing, position, signal);
          await push(record.value.frame); position = record.value.previous;
        }
        await walk();
        if (!matched) {
          const fields = await locate(child(formLocation, "Fields"));
          if (fields?.value.kind === "array") {
            const value = Array.isArray(update.value) ? update.value[0] ?? "" : update.value;
            const field = typeof value === "boolean" ? cosDict({ FT: cosName("Btn"), T: cosString(update.name), V: cosName(value ? "Yes" : "Off"), AS: cosName(value ? "Yes" : "Off") }) : cosDict({ FT: cosName("Tx"), T: cosString(update.name), V: cosString(value) });
            if (typeof value !== "boolean" && update.richValue !== undefined) dictSet(field, "RV", cosString(update.richValue));
            const reference = await store.allocate(field);
            fields.value.items.push(reference); await store.set(fields.owner);
            if (update.name) await indexField(update.name, { location: { reference, path: [] }, named: "", ft: "", ff: 0, q: 0, depth: 0 });
          }
        }
      }
      if (!indexed) return;
    }
    const latest = await locate(formLocation);
    if (latest?.value.kind === "dict") { dictSet(latest.value, "NeedAppearances", cosBool(!!update)); await store.set(latest.owner); }
  } catch (error) { failed = true; throw error; }
  finally {
    await Promise.allSettled([names.close(), backing.close()]).then(results => {
      if (!failed) for (const result of results) if (result.status === "rejected") throw result.reason;
    });
  }
}
