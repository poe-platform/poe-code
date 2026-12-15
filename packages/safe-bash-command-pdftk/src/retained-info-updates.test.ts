import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { retainedInfoUpdates } from "./retained-info-updates.js";

it("preserves UTF-8 literals across input and scratch chunk boundaries", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const value = "  " + "Łódź 中文 😀 &#65; &amp; &#x1F600; &#1114112; ".repeat(200) + " \t  ";
  const bytes = new TextEncoder().encode(`InfoBegin\nInfoKey: Title\nInfoValue: ${value}\n`);
  async function* chunks() { for (let at = 0; at < bytes.length; at += 7) yield bytes.subarray(at, at + 7); }
  let found = 0;
  for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs, directory: "/scratch" }, true)) {
    expect(update.kind).toBe("info");
    if (update.kind !== "info" || typeof update.value !== "function") throw new Error("expected streamed info value");
    for (let repeat = 0; repeat < 2; repeat++) {
      let actual = "";
      for await (const part of update.value()) { expect(part.length).toBeLessThanOrEqual(4096); actual += part; }
      expect(actual).toBe(value);
    }
    found++;
  }
  expect(found).toBe(1); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["bookmark", "label", "info", "key"])("spills a %s line before its producer reaches the delimiter", async kind => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); let writes = 0;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "write") return async (...nativeArgs: Parameters<NonNullable<FuseFileSystem["write"]>>) => { writes++; return owner.write!(...nativeArgs); };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  async function* chunks() {
    yield new TextEncoder().encode(kind === "bookmark" ? "BookmarkBegin\nBookmarkTitle: " : kind === "label" ? "PageLabelBegin\nPageLabelNewIndex: 1\nPageLabelStart: 1\nPageLabelNumStyle: DecimalArabicNumerals\nPageLabelPrefix: " : kind === "info" ? "InfoBegin\nInfoKey: Title\nInfoValue: " : "InfoBegin\nInfoKey: ");
    const bytes = new Uint8Array(4096).fill(65);
    for (let i = 0; i < 128; i++) { if (i === 96) expect(writes).toBeGreaterThan(0); yield bytes; }
    yield new TextEncoder().encode(kind === "key" ? " &#x1F600;\nInfoValue: value\n" : " &#x1F600;\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n");
  }
  let found = 0;
  for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs: guarded, directory: "/scratch" })) {
    if (update.kind !== "bookmark" && update.kind !== "label" && update.kind !== "info") continue;
    const text = update.kind === "bookmark" ? update.title : update.kind === "label" ? update.prefix : kind === "key" ? update.key : update.value;
    expect(typeof text).toBe("function"); if (typeof text !== "function") throw new Error("text was collected");
    let length = 0, tail = "";
    for await (const part of text()) { expect(part.length).toBeLessThanOrEqual(4096); length += part.length; tail = (tail + part).slice(-3); }
    expect(length).toBe(524291); expect(tail).toBe(" 😀"); found++;
  }
  expect(found).toBe(1); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("retains decoded page label prefixes as repeatable streams", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* chunks() { yield new TextEncoder().encode("PageLabelBegin\nPageLabelPrefix: A&#x1F600; \nPageLabelNewIndex: 2\nPageLabelStart: 1\nPageLabelNumStyle: DecimalArabicNumerals\n"); }
  for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs:fs, directory: "/scratch" })) {
    expect(update.kind).toBe("label"); if (update.kind !== "label") throw new Error("expected label");
    if (update.index === 0) {
      expect(update).toEqual({ kind: "label", index: 0, start: 1, prefix: "", style: "D" });
      continue;
    }
    expect(typeof update.prefix).toBe("function");
    if (typeof update.prefix !== "function") throw new Error("prefix was collected");
    for (let repeat = 0; repeat < 2; repeat++) { let value = ""; for await (const part of update.prefix()) value += part; expect(value).toBe("A😀"); }
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("rejects invalid entities even in overwritten prefixes and cleans backing", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* chunks() { yield new TextEncoder().encode("PageLabelBegin\nPageLabelPrefix: &#1114112;\nPageLabelPrefix: valid\n"); }
  await expect((async () => { for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs:fs, directory: "/scratch" })) void update; })()).rejects.toThrow(RangeError);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("preserves integer defaults, clamping and decimal suffix rules with retained lines", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* chunks() {
    yield new TextEncoder().encode("BookmarkBegin\nBookmarkTitle: chapter\nBookmarkLevel: ");
    for (let i = 0; i < 32; i++) yield new Uint8Array(4096).fill(48);
    yield new TextEncoder().encode("2suffix\nBookmarkPageNumber: +99999999999999999999999999\nPageLabelBegin\nPageLabelStart: -3\nPageLabelNewIndex: 0x12\nPageMediaBegin\nPageMediaNumber: 1suffix\nPageMediaRotation: -090tail\n");
  }
  const records: unknown[] = [];
  for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs:fs, directory: "/scratch" })) {
    if (update.kind === "bookmark") records.push({ ...update, title: "chapter" });
    else if (update.kind === "label" && typeof update.prefix === "function") {
      let prefix = ""; for await (const part of update.prefix()) prefix += part;
      records.push({ ...update, prefix });
    } else records.push(update);
  }
  expect(records).toEqual([
    { kind: "bookmark", title: "chapter", level: 2, pageNumber: Number.MAX_SAFE_INTEGER },
    { kind: "page", pageNumber: 1, property: "rotation", values: [-90] },
  ]);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("retains large geometry spellings and preserves rectangle versus dimension validation", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* chunks() {
    yield new TextEncoder().encode("PageMediaBegin\nPageMediaNumber: 1\nPageMediaDimensions: 1");
    for (let i = 0; i < 32; i++) yield new Uint8Array(4096).fill(48);
    yield new TextEncoder().encode("e-131072 2 invalid\nPageMediaRect: 0 0 3 4\nPageMediaRect: 0 0 5 6 invalid\nPageMediaCropBox: 0 0 0x10 0b10\n");
  }
  const records = []; for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs:fs, directory: "/scratch" })) records.push(update);
  expect(records).toEqual([
    { kind: "page", pageNumber: 1, property: "media", values: [0, 0, 3, 4] },
    { kind: "page", pageNumber: 1, property: "dimensions", values: [1, 2] },
    { kind: "page", pageNumber: 1, property: "crop", values: [0, 0, 16, 2] },
  ]);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("streams decoded info values and consumes only the first value in a stanza", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* chunks() { yield new TextEncoder().encode("InfoBegin\nInfoKey: Title\nInfoValue: value&#x1F600;\nInfoValue: &#1114112;\n"); }
  let count = 0;
  for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs:fs, directory: "/scratch" })) {
    if (update.kind !== "info") throw new Error("expected info");
    expect(typeof update.value).toBe("function"); if (typeof update.value !== "function") throw new Error("value was collected");
    let value = ""; for await (const part of update.value()) value += part; expect(value).toBe("value😀"); count++;
  }
  expect(count).toBe(1); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("retains decoded metadata keys as streams", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* chunks() { yield new TextEncoder().encode("InfoBegin\nInfoKey: Custom&#x1F600;\nInfoValue: value\n"); }
  for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs:fs, directory: "/scratch" })) {
    if (update.kind !== "info") throw new Error("expected info");
    expect(typeof update.key).toBe("function"); if (typeof update.key !== "function") throw new Error("key was collected");
    let key = ""; for await (const part of update.key()) key += part; expect(key).toBe("Custom😀");
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("rejects invalid entities in overwritten keys but ignores an empty key value", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* invalid() { yield new TextEncoder().encode("InfoBegin\nInfoKey: &#1114112;\nInfoKey: Title\nInfoValue: value\n"); }
  await expect((async () => { for await (const update of retainedInfoUpdates(invalid(), new AbortController().signal, { fs:fs, directory: "/scratch" })) void update; })()).rejects.toThrow(RangeError);
  async function* empty() { yield new TextEncoder().encode("InfoBegin\nInfoKey: \nInfoValue: &#1114112;\n"); }
  const updates = []; for await (const update of retainedInfoUpdates(empty(), new AbortController().signal, { fs:fs, directory: "/scratch" })) updates.push(update);
  expect(updates).toEqual([]); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("preserves exact style matching, whitespace and overwritten oversized styles", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* chunks() {
    yield new TextEncoder().encode("PageLabelBegin\nPageLabelNewIndex: 1\nPageLabelStart: 1\nPageLabelNumStyle: DecimalArabicNumerals\nPageLabelBegin\nPageLabelNewIndex: 1\nPageLabelStart: 1\nPageLabelNumStyle: UppercaseLetters");
    for (let i = 0; i < 32; i++) yield new Uint8Array(4096).fill(120);
    yield new TextEncoder().encode("\nPageLabelBegin\nPageLabelNewIndex: 2\nPageLabelStart: 1\nPageLabelNumStyle: \tLowercaseRomanNumerals \r\nPageLabelBegin\nPageLabelNewIndex: 3\nPageLabelStart: 1\nPageLabelNumStyle: invalid\nPageLabelNumStyle: DecimalArabicNumerals\n");
  }
  const styles = [];
  for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs:fs, directory: "/scratch" })) {
    if (update.kind === "label") styles.push(update.style);
  }
  expect(styles).toEqual(["D", "r", "D"]);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

// Exercise spill ownership without depending on the production cache capacity.
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const storage = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...storage, PagedStorage: class extends storage.PagedStorage {
    constructor(...args: ConstructorParameters<typeof storage.PagedStorage>) { super(args[0], args[1] ?? 1, args[2]); }
  } };
});

it("orders sparse label indices and replaces entire stanzas using caller backing", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  let writes = 0;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      writes++; expect(args[3].length).toBeLessThanOrEqual(65536); return owner.write!(...args);
    };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  async function* chunks() {
    for (let page = 64; page > 0; page--) {
      yield new TextEncoder().encode(`PageLabelBegin\nPageLabelNewIndex: ${page * 1000}\nPageLabelPrefix: old\nPageLabelStart: 9\nPageLabelNumStyle: UppercaseRomanNumerals\n`);
      yield new TextEncoder().encode(`PageLabelBegin\nPageLabelNewIndex: ${page * 1000}\nPageLabelStart: 1\nPageLabelNumStyle: DecimalArabicNumerals\n`);
    }
  }
  let count = 0;
  for await (const update of retainedInfoUpdates(chunks(), new AbortController().signal, { fs: guarded, directory: "/scratch" })) {
    expect(update.kind).toBe("label"); if (update.kind !== "label") throw new Error("expected label");
    if (count === 0) expect(update.index).toBe(0);
    else expect(update.index).toBe(count * 1000 - 1);
    count++; expect(update.start).toBe(1); expect(update.style).toBe("D");
    let prefix = "";
    if (typeof update.prefix === "function") for await (const part of update.prefix()) prefix += part;
    else prefix = update.prefix ?? "";
    expect(prefix).toBe("");
  }
  expect(count).toBe(65); expect(writes).toBeGreaterThan(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
