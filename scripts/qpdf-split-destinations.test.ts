import { expect, it, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, serializeCosNodeBytes } from "../packages/pdf-ast/src/index.js";

const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");

function fixture(legacy: boolean) {
  const doc = PdfDocument.create();
  for (let index = 0; index < 4; index++) doc.addPage([100 + index, 200]);
  const destinations = doc.getPages().map(page => cosArray([page.ref, cosName("XYZ"), cosNumber(12), cosNumber(34), cosNumber(2)]));
  for (const [index, page] of doc.getPages().entries()) {
    const name = `page${index ^ 1}`;
    const uri = cosDict({ S: cosName("URI"), URI: cosString("https://example.com/target") });
    const remote = cosDict({ S: cosName("GoToR"), F: cosString("other.pdf"), D: cosString(name) });
    dictSet(page.dict, "Annots", cosArray([
      ...[cosName(name), cosString(name)].flatMap(named => [
        cosDict({ Subtype: cosName("Link"), Dest: named }),
        cosDict({ Subtype: cosName("Link"), A: doc.cos.allocateObject(cosDict({ S: cosName("GoTo"), D: named,
          Next: cosArray([cosDict({ S: cosName("GoTo"), D: destinations[index ^ 1]! }), uri, remote]) })) })
      ]),
      cosDict({ Subtype: cosName("Link"), Dest: cosString(`page${(index + 2) % 4}`) }),
      cosDict({ Subtype: cosName("Link"), A: uri }),
      cosDict({ Subtype: cosName("Link"), A: remote })
    ]));
  }
  const root = doc.cos.resolveDict(doc.cos.rootRef)!;
  const values = destinations.map(destination => doc.cos.allocateObject(cosDict({ D: destination })));
  if (legacy) dictSet(root, "Dests", doc.cos.allocateObject(cosDict(Object.fromEntries(values.map((value, index) => [`page${index}`, value])))));
  else dictSet(root, "Names", doc.cos.allocateObject(cosDict({ Dests: cosDict({ Kids: cosArray(values.map((value, index) =>
    doc.cos.allocateObject(cosDict({ Kids: cosArray([doc.cos.allocateObject(cosDict({ Names: cosArray([cosString(`page${index}`), value]) }))]) })))) }) })));
  return doc.save();
}

for (const mode of ["sync", "retained"]) for (const legacy of [false, true]) for (const group of [1, 2, 4, "duplicate"] as const) {
  it(`resolves split destinations (${mode}, legacy=${legacy}, group=${group})`, async () => {
    const input = fixture(legacy), files = new Map([["in.pdf", input]]), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
    const guarded = new Proxy(fs, { get(owner, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file split I/O forbidden"); };
      const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
    } });
    async function run(args: string[]) {
      const result = mode === "sync" ? runQpdfCliSync(args, files) : await createQpdfCommand().execute({
        command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, memoryBudget,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() { throw new Error("Unexpected stdout"); } }, stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } }
      });
      expect(result.exitCode).toBe(0);
      expect(memoryBudget.liveBytes).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
    try {
      if (group === "duplicate") await run(["in.pdf", "--pages", ".", "1,2,1,2", "--", "duplicated.pdf"]);
      const size = group === "duplicate" ? 2 : group;
      await run([group === "duplicate" ? "duplicated.pdf" : "in.pdf", `--split-pages=${size}`, "out.pdf"]);
      // Only the first duplicate group is in scope: later occurrences keep their original destination identity.
      for (let start = 0; start < (group === "duplicate" ? 2 : 4); start += size) {
        const path = `out-${start + 1}${size === 1 ? "" : `-${start + size}`}.pdf`;
        const doc = PdfDocument.load(mode === "sync" ? files.get(path)! : await readFuseFile(fs, `/${path}`));
        expect(doc.getPageCount()).toBe(size);
        const target = (source: number) => source >= start && source < start + size ? { kind: "ref", objectNumber: doc.getPage(source - start).ref.objectNumber, generationNumber: 0 } : { kind: "null" };
        for (let index = 0; index < size; index++) {
          const source = start + index, name = `page${source ^ 1}`;
          expect(doc.getPage(index).getSize().width).toBe(100 + source);
          const annotations = doc.cos.resolveArray(dictGet(doc.getPage(index).dict, "Annots"))!;
          const annot = (position: number) => doc.cos.resolveDict(annotations.items[position])!;
          const action = (position: number) => doc.cos.resolveDict(dictGet(annot(position), "A"))!;
          for (const position of [0, 1, 2, 3, 4]) {
            const destination = doc.cos.resolveArray(position === 1 || position === 3 ? dictGet(action(position), "D") : dictGet(annot(position), "Dest"));
            expect(destination, `link ${position} on source page ${source + 1}`).toBeDefined();
            expect(destination!.items[0]).toMatchObject(target(position === 4 ? (source + 2) % 4 : source ^ 1));
            expect(destination!.items.slice(1)).toMatchObject([{ kind: "name", decoded: "XYZ" }, { kind: "number", value: 12 }, { kind: "number", value: 34 }, { kind: "number", value: 2 }]);
          }
          const uri = cosDict({ S: cosName("URI"), URI: cosString("https://example.com/target") });
          const remote = cosDict({ S: cosName("GoToR"), F: cosString("other.pdf"), D: cosString(name) });
          expect(serializeCosNodeBytes(action(5))).toEqual(serializeCosNodeBytes(uri)); expect(serializeCosNodeBytes(action(6))).toEqual(serializeCosNodeBytes(remote));
          for (const position of [1, 3]) {
            const next = doc.cos.resolveArray(dictGet(action(position), "Next"))!;
            expect(next.items).toHaveLength(3);
            const local = doc.cos.resolveDict(next.items[0])!;
            expect(dictGet(local, "S")).toMatchObject({ kind: "name", decoded: "GoTo" });
            expect(doc.cos.resolveArray(dictGet(local, "D"))!.items[0]).toMatchObject(target(source ^ 1));
            expect(serializeCosNodeBytes(doc.cos.resolveDict(next.items[1])!)).toEqual(serializeCosNodeBytes(uri));
            expect(serializeCosNodeBytes(doc.cos.resolveDict(next.items[2])!)).toEqual(serializeCosNodeBytes(remote));
          }
        }
      }
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(files.get("in.pdf")).toEqual(input);
    } finally { await fs.destroy(); }
  });
}

for (const failure of ["memory", "output", "cancel"]) it(`preserves split inputs, destinations and scratch during ${failure} failure`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(false), previous = new TextEncoder().encode("KEEP");
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  for (const path of ["/out-1-2.pdf", "/out-3-4.pdf"]) await writeFuseFile(fs, path, previous);
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), controller = new AbortController(), reason = new Error("cancel split");
  try {
    await expect(createQpdfCommand({ limits: failure === "memory" ? { maxMemoryBytes: 2048 } : failure === "output" ? { maxOutputBytes: 1 } : {} }).execute({
      command: "qpdf", args: [failure === "cancel" ? "-" : "in.pdf", "--split-pages=2", "out.pdf"], cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
      signal: controller.signal, stdin: (async function* () { yield input.subarray(0, 128); controller.abort(reason); yield input.subarray(128); })(),
      stdout: { async write() { throw new Error("Unexpected stdout"); } }, stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } }
    })).rejects.toThrow(failure === "cancel" ? reason : failure === "memory" ? /working-memory/ : /Output byte limit/);
    expect(memoryBudget.liveBytes).toBe(0);
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
    for (const path of ["/out-1-2.pdf", "/out-3-4.pdf"]) expect(await readFuseFile(fs, path)).toEqual(previous);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "out-1-2.pdf", "out-3-4.pdf", "scratch"]);
  } finally { await fs.destroy(); }
});
