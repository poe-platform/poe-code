import { beforeEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage, IntegerTable } from "@poe-code/safe-fs/storage";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";
import { retainedRotations } from "./retained-rotate.js";

const observed = vi.hoisted(() => ({
  pages: undefined as number | undefined,
  entries: undefined as number | undefined,
  stores: [] as PagedStorage[],
  tables: [] as IntegerTable[],
  capacities: [] as (number | undefined)[]
}));
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...actual, PagedStorage: class extends actual.PagedStorage {
    constructor(context: ConstructorParameters<typeof actual.PagedStorage>[0], capacity?: number) {
      super(context, capacity ?? observed.pages);
      observed.capacities.push(capacity); observed.stores.push(this);
    }
  }, IntegerTable: class extends actual.IntegerTable {
    constructor(storage: ConstructorParameters<typeof actual.IntegerTable>[0], capacity?: number) {
      super(storage, capacity ?? observed.entries);
      observed.capacities.push(capacity); observed.tables.push(this);
    }
  } };
});
beforeEach(() => {
  observed.pages = undefined; observed.entries = undefined;
  observed.stores.length = 0; observed.tables.length = 0; observed.capacities.length = 0;
});

it.each(["cat", "shuffle", "dump_data", "dump_data_annots", "unpack_files"])("inherits storage and table defaults without changing %s bytes", async operation => {
  const doc = PdfDocument.create();
  for (let index = 0; index < 4; index++) doc.addPage();
  const root = doc.cos.resolveDict(doc.cos.rootRef)!;
  const bookmark = doc.cos.allocateObject(cosDict({ Title: cosString("Bookmark"), Dest: cosArray([doc.getPage(0).ref, cosName("Fit")]) }));
  dictSet(root, "Outlines", cosDict({ First: bookmark }));
  const stream = doc.cos.allocateObject(cosStream(cosDict({}), Uint8Array.of(7, 42)));
  const spec = doc.cos.allocateObject(cosDict({ F: cosString("payload.bin"), EF: cosDict({ F: stream }) }));
  const tree = doc.cos.allocateObject(cosDict({ Names: cosArray([cosString("payload.bin"), spec]) }));
  dictSet(root, "Names", cosDict({ EmbeddedFiles: tree }));
  const action = doc.cos.allocateObject(cosDict({ S: cosName("URI"), URI: cosString("https://example.com") }));
  dictSet(doc.getPage(0).pageDict, "Annots", cosArray([cosDict({ Subtype: cosName("Link"), A: action })]));
  const input = doc.save(), args = ["in.pdf", operation, ...(operation === "cat" || operation === "shuffle" ? ["1-end", "output", "out.pdf"] : [])];
  const files = new Map([["in.pdf", input]]), expected = await runPdftkCli(args, files);
  for (const entries of [2, 7, undefined]) {
    observed.pages = entries === undefined ? undefined : 1; observed.entries = entries;
    observed.stores.length = 0; observed.tables.length = 0; observed.capacities.length = 0;
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const reference = new PagedStorage({ fs, cwd: "/", env: {}, signal }), table = new IntegerTable(reference);
    observed.stores.length = 0; observed.tables.length = 0;
    const carrier = createCommandArguments(args); let stdout = "", stderr = "";
    try {
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect(result.exitCode, stderr).toBe(0); expect(stdout).toBe(expected.stdout); expect(stderr).toBe(expected.stderr);
      for (const [name, bytes] of files) expect(await readFuseFile(fs, `/${name}`)).toEqual(bytes);
      expect(observed.stores.length).toBeGreaterThan(0); expect(observed.tables.length).toBeGreaterThan(0);
      expect(observed.capacities.every(capacity => capacity === undefined)).toBe(true);
      expect(observed.stores.every(store => Reflect.get(store, "maxPages") === Reflect.get(reference, "maxPages"))).toBe(true);
      expect(observed.tables.every(value => Reflect.get(value, "maxEntries") === Reflect.get(table, "maxEntries"))).toBe(true);
      expect(observed.tables.every(value => observed.stores.includes(Reflect.get(value, "storage")))).toBe(true);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await reference.close(); }
  }
});

it.each([1, 2, undefined])("inherits rotation storage capacity %s and spills only beyond it", async pages => {
  observed.pages = pages;
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const reference = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  const pageBytes = Reflect.get(reference, "pageBytes") as number;
  const capacity = (Reflect.get(reference, "maxPages") as number) * pageBytes;
  const opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
  // Reserve the storage sentinel and keep the workload small at the real default.
  const pageCount = Math.min(8192, Math.floor((capacity - 8) / 16));
  try {
    for (const count of [pageCount, pageCount + 1]) {
      let seen = 0;
      for await (const rotation of retainedRotations(["1-endright", "1-endevenwest"], new Map([["", { pageCount: count }]]), "", count, { fs, directory: "/" }, signal)) {
        if (seen === 0) {
          const store = observed.stores.at(-1)!;
          const residentPages = Reflect.get(store, "pages") as Map<number, unknown>;
          expect(residentPages.size * pageBytes).toBe(Math.min(capacity, Math.ceil((count * 16 + 8) / pageBytes) * pageBytes));
        }
        expect(rotation).toEqual({ pageIndex: seen, degrees: seen % 2 ? 270 : 90, relative: seen % 2 === 0 }); seen++;
      }
      expect(seen).toBe(count);
      expect(opened).toHaveBeenCalledTimes(count * 16 + 8 > capacity ? 1 : 0);
    }
    expect(observed.capacities.every(capacity => capacity === undefined)).toBe(true);
    expect(observed.stores.every(store => Reflect.get(store, "maxPages") === Reflect.get(reference, "maxPages"))).toBe(true);
    expect(observed.stores.every(store => (Reflect.get(store, "pages") as Map<number, unknown>).size === 0)).toBe(true);
    expect(released).toHaveBeenCalledTimes(opened.mock.calls.length);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await reference.close(); }
});

it.each(["cancel", "write", "return"])("releases spilled rotation storage after %s", async outcome => {
  observed.pages = 1;
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(outcome);
  const opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release"), write = fs.write!.bind(fs);
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    if (outcome === "write") throw failure;
    const count = await write(...args);
    if (outcome === "cancel") controller.abort(failure);
    return count;
  });
  const rotations = retainedRotations(["1-endright"], new Map([["", { pageCount: 2048 }]]), "", 2048, { fs, directory: "/" }, controller.signal);
  try {
    if (outcome === "return") expect((await rotations.next()).done).toBe(false);
    else await expect(rotations.next()).rejects.toBe(failure);
  } finally { await rotations.return(); }
  expect(opened).toHaveBeenCalledTimes(1); expect(released).toHaveBeenCalledTimes(1);
  expect(observed.stores.every(store => (Reflect.get(store, "pages") as Map<number, unknown>).size === 0)).toBe(true);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
