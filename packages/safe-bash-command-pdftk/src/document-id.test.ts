import { afterEach, expect, it, vi } from "vitest";
import { PdfDocument, PdfMemoryBudget, cosArray, cosHexString, serializeCosDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

function input(name: string, id?: number) {
  const doc = PdfDocument.create();
  for (let i = 1; i <= 2; i++) {
    const page = doc.addPage([100, 100]);
    page.drawText(`${name}${i}`, { x: 10, y: 20 });
    page.setRotation(i === 2 ? 90 : 0);
  }
  return serializeCosDocument({ objects: [...doc.cos.objects.values()], rootRef: doc.cos.rootRef,
    ...(id === undefined ? {} : { idArray: cosArray([id, id + 1].map(n => cosHexString(new Uint8Array(16).fill(n)))) }) });
}

function ids(bytes: Uint8Array) {
  const doc = PdfDocument.load(bytes);
  return doc.cos.idArray?.items.map(item => {
    const value = doc.cos.resolve(item);
    expect(value?.kind).toBe("string");
    if (value?.kind !== "string") throw new Error("invalid document ID");
    return value.bytes;
  });
}

async function execute(retained: boolean, args: string[], files: Map<string, Uint8Array>) {
  if (!retained) return runPdftkCli(args, files);
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch");
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  const carrier = createCommandArguments(args);
  let stderr = "";
  try {
    const result = await createPdftkCommand({ limits: { maxMemoryBytes: memoryBudget.maxMemoryBytes } }).execute({
      command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stderr };
  } finally {
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (name !== "scratch") files.set(`/${name}`, await readFuseFile(fs, `/${name}`));
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
    await fs.destroy();
  }
}

afterEach(() => vi.restoreAllMocks());

for (const retained of [false, true]) {
  for (const operation of ["dump_data", "dump_data_utf8"]) {
    it(`reports only authored IDs in ${operation} (retained=${retained})`, async () => {
      for (const id of [undefined, 0, 17]) {
        const source = input("A", id), files = new Map([["/in", source.slice()]]);
        if (id === undefined) expect(ids(source)).toBeUndefined();
        else expect(ids(source)).toHaveLength(2);
        expect(await execute(retained, ["/in", operation, "output", "/report"], files)).toMatchObject({ exitCode: 0, stderr: "Warning: no info dictionary found\n" });
        const report = new TextDecoder().decode(files.get("/report")!);
        const prefix = id === undefined ? "" : `PdfID0: ${id.toString(16).padStart(2, "0").repeat(16)}\nPdfID1: ${(id + 1).toString(16).padStart(2, "0").repeat(16)}\n`;
        expect(report).toBe(prefix + "NumberOfPages: 2\n" + [0, 90].map((rotation, index) =>
          `PageMediaBegin\nPageMediaNumber: ${index + 1}\nPageMediaRotation: ${rotation}\nPageMediaRect: 0 0 100 100\nPageMediaDimensions: 100 100\n`
        ).join(""));
        expect(files.get("/in")).toEqual(source);
      }
    });
  }
  for (const flag of ["", "keep_first_id", "keep_final_id"]) {
    it(`assigns fresh IDs to each burst page ${flag} (retained=${retained})`, async () => {
      // Recorded with pdftk-java 3.3.3: burst ignores source-ID keep flags.
      const source = input("A", 1), files = new Map([["/in", source.slice()]]);
      expect(await execute(retained, ["/in", "burst", "output", "/page_%d.pdf", ...(flag ? [flag] : [])], files)).toMatchObject({ exitCode: 0 });
      const previous = [ids(source)];
      for (let page = 1; page <= 2; page++) {
        const bytes = files.get(`/page_${page}.pdf`)!, pair = ids(bytes);
        expect(pair).toHaveLength(2);
        for (const id of pair!) expect(id).toHaveLength(16);
        for (const source of previous) expect(pair).not.toEqual(source);
        previous.push(pair);
        const doc = PdfDocument.load(bytes);
        expect(doc.pageCount).toBe(1);
        expect(doc.extractText().trim()).toBe(`A${page}`);
      }
      expect(files.get("/in")).toEqual(source);
    });
  }
  for (const operation of ["cat", "shuffle"]) for (const authored of [false, true]) {
    it(`assigns fresh ${operation} IDs (retained=${retained}, authored=${authored})`, async () => {
      const a = input("A", authored ? 1 : undefined), b = input("B", authored ? 3 : undefined);
      const files = new Map([["/a", a.slice()], ["/b", b.slice()]]), previous: Uint8Array[][] = [];
      for (let run = 0; run < 2; run++) {
        expect(await execute(retained, ["A=/a", "B=/b", operation, "B2", "A1", "output", "/out"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!, pair = ids(output);
        expect(pair).toHaveLength(2);
        for (const id of pair!) expect(id).toHaveLength(16);
        for (const source of [ids(a), ids(b), ...previous]) expect(pair).not.toEqual(source);
        previous.push(pair!);
        const doc = PdfDocument.load(output);
        expect(doc.getPages().map(page => page.extractText().trim())).toEqual(["B2", "A1"]);
        expect(doc.getPages().map(page => page.getRotation())).toEqual([90, 0]);
      }
      expect(files.get("/a")).toEqual(a); expect(files.get("/b")).toEqual(b);
    });
  }
  for (const [operation, flag, selected] of [
    ["cat B2 A1", "keep_first_id", "/a"], ["shuffle B2 A1", "keep_final_id", "/b"],
    ["cat A1", "keep_final_id", "/b"], ["", "", "/a"], ["", "keep_final_id", "/a"],
  ]) {
    it(`preserves the selected ID for ${operation || "rewrite"} ${flag} (retained=${retained})`, async () => {
      const files = new Map([["/a", input("A", 1)], ["/b", input("B", 3)]]);
      const args = operation ? ["A=/a", "B=/b", ...operation.split(" ")] : ["/a"];
      expect(await execute(retained, [...args, "output", "/out", ...(flag ? [flag] : [])], files)).toMatchObject({ exitCode: 0 });
      expect(ids(files.get("/out")!)).toEqual(ids(files.get(selected!)!));
    });
  }
  it(`preserves output and inputs on ID generation failure (retained=${retained})`, async () => {
    const a = input("A", 1), b = input("B", 3), sentinel = new TextEncoder().encode("KEEP");
    const files = new Map([["/a", a.slice()], ["/b", b.slice()], ["/out", sentinel]]);
    vi.spyOn(crypto, "getRandomValues").mockImplementation(() => { throw new Error("Entropy unavailable"); });
    await expect(execute(retained, ["/a", "/b", "cat", "output", "/out"], files)).rejects.toThrow("Entropy unavailable");
    expect(files.get("/out")).toEqual(sentinel);
    expect(files.get("/a")).toEqual(a); expect(files.get("/b")).toEqual(b);
  });
}
