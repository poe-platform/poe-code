import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createEngine, defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import * as office from "@poe-code/office-package";
import * as xmlSupport from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { createOdfWriter } from "./odf.js";
import { odsFormat } from "./index.js";

vi.mock("@poe-code/office-package", async importOriginal => ({ ...await importOriginal<typeof office>() }));
vi.mock("@poe-code/spreadsheet-engine/codecs/odf-write-support", async importOriginal => ({ ...await importOriginal<typeof xmlSupport>() }));

it.each(["strict", "extended"] as const)("streams %s ODF archives through caller storage", async profile => {
  const fs = createMemoryFuseFileSystem(), write = fs.write!.bind(fs);
  let written = 0, largest = 0, pending = 0;
  expect(fs).not.toHaveProperty("readFile");
  expect(fs).not.toHaveProperty("writeFile");
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    const bytes = args[3];
    pending += bytes.length; expect(pending).toBeLessThanOrEqual(16384);
    written += bytes.length; largest = Math.max(largest, bytes.length);
    try { await Promise.resolve(); return await write(...args); }
    finally { pending -= bytes.length; }
  });
  const signal = new AbortController().signal;
  let seed = 7;
  const text = () => Array.from({ length: 128 }, () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return String.fromCharCode(32 + ((seed >>> 24) % 95)); }).join("");
  const raw = { sheets: [{ id: "s", name: "Data", cells: Array.from({ length: 500 }, (_, row) => ({ row, column: 0,
    value: { kind: "string" as const, value: `cell é🦀${row} ${text()}` } })) }] };
  const expected = await createOdfWriter(profile)(raw, [], { signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} });
  const array = vi.fn(() => { throw new Error("buffered writer"); });
  const createZipCodec = office.createZipCodec;
  const zipSpy = vi.spyOn(office, "createZipCodec").mockImplementation(() => ({ ...createZipCodec(),
    async writeZipArchive() { throw new Error("whole archive write"); },
    async makeZipEntry() { throw new Error("whole member compression"); }
  }));
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 },
    formats: [{ ...odsFormat, services: odsFormat.services.map(codec => codec.direction === "write" ? { ...codec, write: array } : codec) }] });
  try {
    const book = await engine.adoptWorkbook(raw, { signal }), chunks: Uint8Array[] = [];
    const createXml = xmlSupport.createOdfXml;
    const containers = vi.spyOn(xmlSupport, "createOdfXml").mockImplementation((...args) => {
      const xml = createXml(...args);
      return { ...xml, element(name, ...args) {
        if (["table:table-row", "table:table", "office:spreadsheet", "office:body"].includes(name)) throw new Error("buffered ODF container " + name);
        return xml.element(name, ...args);
      }, document(name, ...args) {
        if (name === "office:document-content") throw new Error("buffered ODF document");
        return xml.document(name, ...args);
      } };
    });
    const encode = TextEncoder.prototype.encode;
    const encoding = vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(function(this: TextEncoder, text) {
      expect(text?.length ?? 0).toBeLessThanOrEqual(16384); return encode.call(this, text);
    });
    try {
      await engine.writeWorkbook(book, { kind: "stream", sink: { async write(bytes) {
        expect(bytes.length).toBeLessThanOrEqual(16384); await Promise.resolve(); chunks.push(bytes.slice());
      } } }, { exportType: profile === "strict" ? "Gnumeric_OpenCalc:openoffice" : "Gnumeric_OpenCalc:odf" }, { signal });
    } finally { encoding.mockRestore(); containers.mockRestore(); }
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected)); expect(chunks.length).toBeGreaterThan(1);
    expect(array).not.toHaveBeenCalled(); expect(written).toBeGreaterThan(16384);
    expect(largest).toBeLessThanOrEqual(16384); expect(pending).toBe(0);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { zipSpy.mockRestore(); await engine.dispose(); }
});

// Only the expensive KDF arena is mocked; ciphers, manifests and ZIP paths remain real.
vi.mock("@noble/hashes/argon2.js", () => ({ argon2idAsync: async () => new Uint8Array(32).fill(71) }));
it.each(["odf12-aes128-cbc", "odf12-blowfish-cfb8", "libreoffice-aes256-gcm"])("preserves encrypted %s archive bytes", async encryption => {
  const fs = createMemoryFuseFileSystem();
  const capabilities = { password: { async read() { return "test password"; } },
    entropy: { async read({ length }: { length: number }) { return new Uint8Array(length).fill(42); } } };
  const signal = new AbortController().signal;
  const raw = { sheets: [{ id: "s", name: "Data", cells: [{ row: 0, column: 0, value: { kind: "string" as const, value: "é🦀" } }] }] };
  const options = [`encryption=${encryption}`];
  const expected = await createOdfWriter("extended")(raw, options, { ...capabilities, signal,
    limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} });
  const engine = createEngine({ ...capabilities, workingFiles: { fs, directory: "/", cacheBytes: 16384 }, formats: [odsFormat] });
  try {
    const book = await engine.adoptWorkbook(raw, { signal }), output: Uint8Array[] = [];
    await engine.writeWorkbook(book, { kind: "stream", sink: { async write(bytes) { output.push(bytes.slice()); } } },
      { exportType: "Gnumeric_OpenCalc:odf", exportOptions: options }, { signal });
    expect(Buffer.concat(output)).toEqual(Buffer.from(expected));
    expect(output.length).toBeGreaterThan(1); expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await engine.dispose(); }
});

it.each(["sink", "cancel"])("removes ODF staging after %s failure", async mode => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(mode);
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, formats: [odsFormat] });
  try {
    const book = await engine.adoptWorkbook({ sheets: [{ id: "s", name: "Data", cells: [] }] }, { signal: controller.signal });
    await expect(engine.writeWorkbook(book, { kind: "stream", sink: { async write() {
      if (mode === "cancel") controller.abort(reason); else throw reason;
    } } }, { exportType: "Gnumeric_OpenCalc:odf" }, { signal: controller.signal })).rejects.toBe(reason);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await engine.dispose(); }
});

it("clears temporary owned archive copies while preserving returned bytes", async () => {
  const createZipCodec = office.createZipCodec, owned: Uint8Array[] = [];
  const spy = vi.spyOn(office, "createZipCodec").mockImplementation(() => {
    const codec = createZipCodec();
    return { ...codec, async writeZipArchive(...args: Parameters<typeof codec.writeZipArchive>) {
      const bytes = await codec.writeZipArchive(...args), slice = bytes.slice.bind(bytes);
      bytes.slice = (...args) => { const copy = slice(...args); owned.push(copy); return copy; };
      return bytes;
    } };
  });
  try {
    const output = await createOdfWriter("strict")({ sheets: [{ id: "s", name: "Data", cells: [] }] }, [], {
      signal: new AbortController().signal, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" }, own() {}
    });
    expect(Array.from(output.subarray(0, 2))).toEqual([80, 75]);
    expect(owned.length).toBeGreaterThan(0);
    expect(owned.every(copy => copy.every(byte => byte === 0))).toBe(true);
  } finally { spy.mockRestore(); }
});

it("bounds aggregate table staging before the final document is serialized", async () => {
  const fs = createMemoryFuseFileSystem(), budget = 35000;
  const engine = createEngine({ formats: [odsFormat], limits: { outputBytes: budget }, workingFiles: { fs, directory: "/", cacheBytes: 16384 } });
  const append = office.ZipWriteChain.prototype.append; let staged = 0;
  const spy = vi.spyOn(office.ZipWriteChain.prototype, "append").mockImplementation(async function(this: office.ZipWriteChain, chunks, length) {
    staged += length;
    return append.call(this, chunks, length);
  });
  const signal = new AbortController().signal;
  try {
    const book = await engine.adoptWorkbook({ sheets: ["a", "b"].map(id => ({ id, name: id,
      cells: [{ row: 0, column: 0, value: { kind: "string" as const, value: "é".repeat(10000) } }] })) }, { signal });
    await expect(engine.writeWorkbook(book, { kind: "stream", sink: { async write() { throw new Error("unexpected publication"); } } },
      { exportType: "Gnumeric_OpenCalc:odf" }, { signal })).rejects.toMatchObject({ code: "resource-limit" });
    expect(staged).toBeGreaterThan(0); expect(staged).toBeLessThanOrEqual(budget);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { spy.mockRestore(); await engine.dispose(); }
});

it.each(["strict", "extended"] as const)("stages sparse %s row boundaries instead of retaining a sheet-wide event set", async profile => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const firstRow = 10000000;
  const raw = { sheets: [{ id: "s", name: "Sparse", size: { rows: 16777216, columns: 256 },
    cells: Array.from({ length: 300 }, (_, i) => ({ row: firstRow + i * 3, column: i % 2,
      value: { kind: "number" as const, value: i } })),
    rows: [{ index: firstRow - 4, hidden: true }, { index: firstRow + 902, sizePoints: 24 }],
    merges: [{ startRow: firstRow + 904, endRow: firstRow + 907, startColumn: 0, endColumn: 1 }]
  }] };
  const expected = await createOdfWriter(profile)(raw, [], { signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} });
  const engine = createEngine({ formats: [odsFormat], workingFiles: { fs, directory: "/", cacheBytes: 16384 } });
  try {
    const book = await engine.adoptWorkbook(raw, { signal }), output: Uint8Array[] = [];
    const set = Map.prototype.set;
    const maps = vi.spyOn(Map.prototype, "set").mockImplementation(function(this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if ((typeof key === "string" || typeof key === "bigint") && typeof value === "object" && value !== null && "row" in value && "column" in value) throw new Error("resident cell address map");
      if (typeof key === "number" && value instanceof Map) throw new Error("resident row map");
      return set.call(this, key, value);
    });
    const add = Set.prototype.add;
    const spy = vi.spyOn(Set.prototype, "add").mockImplementation(function(this: Set<unknown>, value: unknown) {
      if (typeof value === "number" && value >= firstRow - 4) throw new Error("resident row boundary");
      return add.call(this, value);
    });
    try {
      await engine.writeWorkbook(book, { kind: "stream", sink: { async write(bytes) { output.push(bytes.slice()); } } },
        { exportType: profile === "strict" ? "Gnumeric_OpenCalc:openoffice" : "Gnumeric_OpenCalc:odf" }, { signal });
    } finally { spy.mockRestore(); maps.mockRestore(); }
    expect(Buffer.concat(output)).toEqual(Buffer.from(expected));
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await engine.dispose(); }
});
