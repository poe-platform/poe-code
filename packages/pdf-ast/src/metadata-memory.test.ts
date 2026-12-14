import { expect, it, vi } from "vitest";
import { PdfDocument } from "./document.js";
import { PdfMemoryBudget } from "./memory-budget.js";

const setters = ["setTitle", "setAuthor", "setSubject", "setKeywords", "setCreator", "setProducer"] as const;
const original = PdfDocument.create();
original.addPage();
original.setMetadata({ title: "original", author: "author", subject: "subject", keywords: "keywords", creator: "creator", producer: "producer" });
const input = original.save();

it.each(setters)("admits %s payloads before changing existing metadata", setter => {
  const memoryBudget = new PdfMemoryBudget(262144);
  try {
    const document = PdfDocument.load(input, { memoryBudget });
    const before = document.getMetadata(), retained = memoryBudget.liveBytes;
    expect(() => document[setter]("A".repeat(262144))).toThrow(expect.objectContaining({ code: "E_LIMIT" }));
    expect(document.getMetadata()).toEqual(before);
    expect(memoryBudget.liveBytes).toBe(retained);
    document[setter]("small replacement");
    expect(PdfDocument.load(document.save()).getMetadata()).toEqual(document.getMetadata());
  } finally { memoryBudget.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("admits UTF-16 expansion and the byte-order mark", () => {
  const memoryBudget = new PdfMemoryBudget(262144);
  try {
    const document = PdfDocument.load(input, { memoryBudget });
    expect(() => document.setTitle("日".repeat(131072))).toThrow(expect.objectContaining({ code: "E_LIMIT" }));
    expect(document.getMetadata()).toEqual(original.getMetadata());
  } finally { memoryBudget.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("admits keyword array scratch before joining and releases it on encoding rejection", () => {
  const memoryBudget = new PdfMemoryBudget(262144);
  try {
    const document = PdfDocument.load(input, { memoryBudget });
    const keywords = ["A".repeat(131072), "B".repeat(131072)];
    const join = vi.spyOn(keywords, "join"), retained = memoryBudget.liveBytes;
    expect(() => document.setKeywords(keywords)).toThrow(expect.objectContaining({ code: "E_LIMIT" }));
    expect(join).not.toHaveBeenCalled();
    expect(memoryBudget.liveBytes).toBe(retained);
    // The joined string fits, but scratch and the encoded result together do not.
    expect(() => document.setKeywords(["日".repeat(65536)])).toThrow(expect.objectContaining({ code: "E_LIMIT" }));
    expect(memoryBudget.liveBytes).toBe(retained);
    expect(document.getMetadata()).toEqual(original.getMetadata());
  } finally { memoryBudget.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("does not partially apply a metadata batch when a later value is refused", () => {
  const memoryBudget = new PdfMemoryBudget(262144);
  try {
    const document = PdfDocument.load(input, { memoryBudget });
    expect(() => document.setMetadata({ title: "replacement", author: "A".repeat(262144) }))
      .toThrow(expect.objectContaining({ code: "E_LIMIT" }));
    expect(document.getMetadata()).toEqual(original.getMetadata());
    document.setMetadata({ title: "", author: undefined });
    expect(document.getMetadata()).toEqual({ ...original.getMetadata(), title: "" });
  } finally { memoryBudget.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("retains replacement payloads in the shared parent allowance until close", () => {
  const parent = new PdfMemoryBudget(262144), memoryBudget = new PdfMemoryBudget(Infinity, parent);
  try {
    const document = PdfDocument.load(input, { memoryBudget });
    for (let i = 0; i < 2; i++) {
      const before = memoryBudget.liveBytes;
      document.setTitle("A".repeat(98304));
      expect(memoryBudget.liveBytes - before).toBeGreaterThanOrEqual(98304 - 4096);
      expect(parent.liveBytes).toBe(memoryBudget.liveBytes);
    }
    expect(() => document.setTitle("B".repeat(98304))).toThrow(expect.objectContaining({ code: "E_LIMIT" }));
    expect(document.getMetadata().title).toBe("A".repeat(98304));
  } finally { memoryBudget.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(parent.liveBytes).toBe(0);
});

it("roundtrips admitted large and Unicode metadata through buffered and streamed saves", async () => {
  const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
  try {
    const document = PdfDocument.load(input, { memoryBudget });
    const title = "A".repeat(262144), keywords = ["é€—", "日本😀"];
    const before = memoryBudget.liveBytes;
    document.setMetadata({ title, author: "日本😀", subject: "é€—", keywords, creator: "", producer: "producer" });
    expect(memoryBudget.liveBytes - before).toBeGreaterThanOrEqual(title.length);
    const expected = { title, author: "日本😀", subject: "é€—", keywords: keywords.join(", "), creator: "", producer: "producer" };
    expect(PdfDocument.load(document.save()).getMetadata()).toEqual(expected);
    const chunks: Uint8Array[] = [];
    for await (const chunk of document.saveStream()) chunks.push(chunk);
    expect(PdfDocument.load(Buffer.concat(chunks)).getMetadata()).toEqual(expected);
    const iterator = document.saveStream();
    expect((await iterator.next()).done).toBe(false);
    await iterator.return();
    const controller = new AbortController(), failure = new Error("cancel save");
    controller.abort(failure);
    await expect(document.saveStream({ signal: controller.signal }).next()).rejects.toBe(failure);
    expect(document.getMetadata()).toEqual(expected);
  } finally { memoryBudget.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(input).toEqual(original.save());
});

it("charges freshly created documents and leaves absent Info absent on rejection", () => {
  const memoryBudget = new PdfMemoryBudget(262144);
  try {
    const document = PdfDocument.create({ memoryBudget });
    document.cos.infoRef = undefined;
    const objectCount = document.cos.objects.size;
    expect(() => document.setTitle("A".repeat(262144))).toThrow(expect.objectContaining({ code: "E_LIMIT" }));
    expect(document.cos.infoRef).toBeUndefined();
    expect(document.cos.objects.size).toBe(objectCount);
    document.setKeywords([]);
    expect(document.getMetadata().keywords).toBe("");
  } finally { memoryBudget.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
});
