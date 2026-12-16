import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { decodePdfString } from "../ast.js";
import { appendStoredRecord, readStoredRecord } from "../content/stored-record.js";
import { CosRangeLexer, type CosToken } from "../cos/lexer.js";
import { PdfNameIndex } from "../cos/name-index.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfFileSource } from "../source.js";
import { PdfError } from "../errors.js";

type Value = string | boolean | string[];
type Frame = { index: number; end: number; prefix: string };

/** Follow the selected FDF graph with caller-backed token, object, nesting,
 * visited and continuation tables. No document-sized resident arrays or recursion. */
export async function parseRetainedFdf(source: PdfFileSource, storage: PdfIndexStorage, set: (name: string, value: Value, richValue?: string) => Promise<void>, signal: AbortSignal): Promise<void> {
  const backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const tokens = new IntegerTable(backing), objects = new IntegerTable(backing), ends = new IntegerTable(backing), nesting = new IntegerTable(backing), visited = new IntegerTable(backing);
  const names = new PdfNameIndex(storage, Infinity, signal), cache = new Map<number, CosToken>();
  let count = 0, depth = 0, head = -1, work = 0, failed = false;
  async function checkpoint() {
    signal.throwIfAborted();
    if (++work % 128 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted(); }
  }
  async function token(index: number): Promise<CosToken | undefined> {
    if (index < 0 || index >= count) return;
    const cached = cache.get(index);
    if (cached) return cached;
    const at = Number(await tokens.get(BigInt(index))) - 1, result = (await readStoredRecord<CosToken>(backing, at, signal)).value;
    if (cache.size >= 8) cache.delete(cache.keys().next().value!);
    cache.set(index, result);
    return result;
  }
  async function reference(index: number): Promise<string | undefined> {
    const a = await token(index), b = await token(index + 1), c = await token(index + 2);
    return a?.kind === "number" && b?.kind === "number" && c?.kind === "keyword" && c.value === "R" ? `${a.value}:${b.value}` : undefined;
  }
  async function skip(index: number): Promise<number> {
    const next = await token(index);
    return next?.kind === "dict-start" || next?.kind === "array-start" ? Number(await ends.get(BigInt(index))) || count : index + (await reference(index) === undefined ? 1 : 3);
  }
  async function resolve(index: number): Promise<number> {
    const ref = await reference(index);
    return ref === undefined ? index : Number(await objects.get(BigInt((await names.intern(ref)).index)) ?? 0n) - 1;
  }
  async function entry(index: number, key: string): Promise<number> {
    index = await resolve(index);
    if ((await token(index))?.kind !== "dict-start") return -1;
    let found = -1;
    for (let i = index + 1, end = await skip(index) - 1; i < end;) {
      await checkpoint();
      const next = await token(i++);
      if (next?.kind !== "name") { i = await skip(i - 1); continue; }
      if (next.decoded === key) found = i;
      i = await skip(i);
    }
    return found;
  }
  async function push(frame: Frame) { head = await appendStoredRecord(backing, { frame, previous: head }, -1, signal); }
  function text(next: CosToken): string {
    return next.kind === "name" ? next.decoded : next.kind === "string" || next.kind === "hex-string" ? decodePdfString({ kind: "string", bytes: next.bytes, encoding: next.kind === "string" ? "literal" : "hex" }) : "";
  }
  const lexer = new CosRangeLexer(source, { signal, compactNumbers: true });
  try {
    for (let next = await lexer.nextToken(); next; next = await lexer.nextToken()) {
      await checkpoint();
      if ((next.kind === "string" || next.kind === "hex-string") && next.truncated) throw new PdfError("E_PARSE", "Failed to open form data file: unterminated FDF string. No output created.");
      const at = await appendStoredRecord(backing, next, -1, signal);
      await tokens.set(BigInt(count), BigInt(at + 1));
      if (next.kind === "dict-start" || next.kind === "array-start") await nesting.set(BigInt(depth++), BigInt(count));
      else if (next.kind === "dict-end" || next.kind === "array-end") {
        const start = depth > 0 ? Number(await nesting.get(BigInt(--depth))) : -1;
        if ((await token(start))?.kind !== (next.kind === "dict-end" ? "dict-start" : "array-start")) throw new PdfError("E_PARSE", "Failed to open form data file: mismatched FDF container. No output created.");
        await ends.set(BigInt(start), BigInt(count + 1));
      }
      count++;
    }
    if (depth) throw new PdfError("E_PARSE", "Failed to open form data file: unterminated FDF container. No output created.");
    for (let i = 0; i < count; i++) {
      await checkpoint();
      const a = await token(i), b = await token(i + 1), c = await token(i + 2);
      if (a?.kind === "number" && b?.kind === "number" && c?.kind === "keyword" && c.value === "obj") await objects.set(BigInt((await names.intern(`${a.value}:${b.value}`)).index), BigInt(i + 4));
      if (a?.kind === "dict-start") {
        for (let j = i + 1, end = await skip(i) - 1; j < end; j = await skip(j + 1)) {
          await checkpoint();
          if ((await token(j))?.kind !== "name" || j + 1 >= end) throw new PdfError("E_PARSE", "Failed to open form data file: incomplete FDF dictionary entry. No output created.");
        }
      }
    }
    // A selected trailer is authoritative, including missing or empty Fields.
    let root = -1, fields = -1;
    for (let i = 0; i < count; i = await skip(i)) {
      await checkpoint();
      const next = await token(i);
      if (next?.kind === "keyword" && next.value === "trailer") {
        const candidate = await entry(i + 1, "Root");
        if (candidate >= 0) root = candidate;
      }
    }
    if (root >= 0) fields = await entry(await entry(root, "FDF"), "Fields");
    else {
      // Accept existing abbreviated FDF catalogs without a trailer.
      for (let i = 0; i < count && fields < 0; i = await skip(i)) {
        await checkpoint();
        if ((await token(i))?.kind !== "dict-start") continue;
        fields = await entry(await entry(i, "FDF"), "Fields");
        if (fields < 0) fields = await entry(i, "Fields");
      }
    }
    const structured = root >= 0 || fields >= 0;
    if (structured) {
      const array = await resolve(fields);
      if ((await token(array))?.kind === "array-start") await push({ index: array + 1, end: await skip(array) - 1, prefix: "" });
    } else await push({ index: 0, end: count, prefix: "" });
    while (head !== -1) {
      await checkpoint();
      const row = (await readStoredRecord<{ frame: Frame; previous: number }>(backing, head, signal)).value;
      head = row.previous;
      const frame = row.frame;
      if (frame.index >= frame.end) continue;
      const index = await resolve(frame.index), next = await token(index);
      await push({ ...frame, index: await skip(frame.index) });
      if (next?.kind !== "dict-start" || await visited.get(BigInt(index))) continue;
      await visited.set(BigInt(index), 1n);
      const nameToken = await token(await resolve(await entry(index, "T"))), partial = nameToken ? text(nameToken) : "";
      const name = frame.prefix && partial ? `${frame.prefix}.${partial}` : frame.prefix || partial;
      const valueIndex = await resolve(await entry(index, "V")), value = await token(valueIndex);
      const richToken = await token(await resolve(await entry(index, "RV")));
      const richValue = richToken?.kind === "string" || richToken?.kind === "hex-string" ? text(richToken) : undefined;
      if (name && value) {
        if (value.kind === "string" || value.kind === "hex-string") await set(name, [text(value)], richValue);
        else if (value.kind === "name") await set(name, value.decoded === "Off" ? false : value.decoded === "Yes" || value.decoded === "On" ? true : value.decoded);
        else if (value.kind === "boolean" || value.kind === "number") await set(name, value.kind === "number" ? String(value.value) : value.value);
        else if (value.kind === "array-start") {
          const values: string[] = [];
          for (let i = valueIndex + 1, end = await skip(valueIndex) - 1; i < end; i = await skip(i)) {
            await checkpoint();
            const item = await token(await resolve(i));
            if (item?.kind === "string" || item?.kind === "hex-string" || item?.kind === "name") values.push(text(item));
          }
          await set(name, values);
        }
      }
      const kids = await resolve(await entry(index, "Kids"));
      if ((await token(kids))?.kind === "array-start") await push({ index: kids + 1, end: await skip(kids) - 1, prefix: name });
      if (!structured) {
        // Retain permissive standalone dictionaries, including nested dictionaries.
        for (let i = index + 1, end = await skip(index) - 1; i < end; i = await skip(i)) {
          await checkpoint();
          if ((await token(i))?.kind === "dict-start") await push({ index: i, end: await skip(i), prefix: name });
        }
      }
    }
  } catch (error) { failed = true; throw error; }
  finally {
    lexer.close();
    const results = await Promise.allSettled([backing.close(), names.close()]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
}
