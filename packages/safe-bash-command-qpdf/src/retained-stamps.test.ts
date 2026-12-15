import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { renderPdfPageToBitmap, PdfDocument, cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, dictDelete, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli } from "./index.js";

for (const mode of ["overlay", "underlay", "repeat", "empty-from", "empty-repeat", "duplicates", "duplicate-underlays", "multiple", "scale", "rotate90", "rotate180", "rotate270", "inherited", "indirect", "generation", "xobject", "xobject-qdf", "cycle", "shared", "large", "qdf", "normalize", "split", "selection", "linearize", "flatten", "prune", "stdin", "missing", "encrypted", "encrypted-qdf"]) it(`streams ${mode} stamps with exact buffered output`, async () => {
  const base = PdfDocument.create(), stamp = PdfDocument.create();
  for (let i = 0; i < 3; i++) {
    const page = base.addPage([300, 400]); page.drawText(`Base ${i}`, { x: 20, y: 30, size: 12 });
    const other = stamp.addPage(mode === "scale" ? [200, 200] : [300, 400]); other.drawText(`Stamp ${i}`, { x: 30, y: 60, size: 18 });
    if (mode.startsWith("rotate")) page.setRotation(Number(mode.slice(6)) as 90 | 180 | 270);
    if (mode === "flatten") page.setRotation(90);
    if (mode === "large") other.setRawContentStream(Buffer.concat([Buffer.from("%"), Buffer.alloc(140000, 65), Buffer.from("\n/F1 12 Tf")]));
  }
  if (mode === "shared") dictSet(base.getPage(1).dict, "Contents", dictGet(base.getPage(0).dict, "Contents")!);
  if (mode === "indirect") for (const document of [base, stamp]) {
    const page = document.getPage(0), resource = page.getResourcesDict();
    dictSet(resource, "Font", document.cos.allocateObject(document.cos.resolve(dictGet(resource, "Font"))!));
    dictSet(page.dict, "Resources", document.cos.allocateObject(resource));
  }
  if (mode === "inherited") for (const document of [base, stamp]) {
    const tree = document.cos.resolveDict(dictGet(document.cos.resolveDict(document.cos.rootRef)!, "Pages"))!;
    dictSet(tree, "Resources", document.getPage(0).getResourcesDict()); dictDelete(document.getPage(0).dict, "Resources");
  }
  if (mode.startsWith("xobject")) {
    const form = stamp.cos.allocateObject(cosStream(Buffer.from("0 0 30 40 re f"), { compress: true,
      dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 30, 40].map(value => cosNumber(value))) }) }));
    dictSet(stamp.getPage(0).getResourcesDict(), "XObject", cosDict({ Fm: form }));
    stamp.getPage(0).setRawContentStream(Buffer.from("q /Fm Do Q"));
  }
  if (mode === "generation") {
    const fonts = stamp.cos.resolveDict(dictGet(stamp.getPage(0).getResourcesDict(), "Font"))!;
    const font = dictGet(fonts, "F1")!; assert.equal(font.kind, "ref");
    if (font.kind === "ref") dictSet(fonts, "F1", cosRef(font.objectNumber, 5));
  }
  if (mode === "cycle") {
    const ref = stamp.cos.allocateObject(cosDict({ Type: cosName("Example") }));
    dictSet(stamp.cos.resolveDict(ref)!, "Self", ref);
    dictSet(stamp.getPage(0).getResourcesDict(), "Properties", cosDict({ Cycle: ref }));
  }
  const input = base.save(), stampBytes = stamp.save(mode.startsWith("encrypted") ? { encrypt: { userPassword: "secret", ownerPassword: "owner" } } : {});
  const stampFile = mode === "stdin" ? "-" : mode === "missing" ? "missing.pdf" : "stamp.pdf";
  const args = ["in.pdf", "out.pdf", (mode === "underlay" || mode === "duplicate-underlays") ? "--underlay" : "--overlay", stampFile,
    ...(mode === "repeat" ? ["--from=2", "--repeat=3,1"] : []), ...(mode === "empty-from" ? ["--from=1,x1"] : []),
    ...(mode === "empty-repeat" ? ["--from=1", "--repeat=1,x1"] : []), ...((mode === "duplicates" || mode === "duplicate-underlays") ? ["--to=1,1,2", "--from=3,2,1"] : []),
    ...(mode.startsWith("encrypted") ? ["--password=secret"] : []), "--",
    ...(mode === "multiple" ? ["--underlay", "stamp.pdf", "--"] : []), ...((mode === "qdf" || mode.endsWith("-qdf")) ? ["--qdf"] : []),
    ...(mode === "normalize" ? ["--normalize-content=y"] : []), ...(mode === "split" ? ["--split-pages"] : []),
    ...(mode === "selection" ? ["--pages", ".", "3,1,1", "--"] : []), ...(mode === "linearize" ? ["--linearize"] : []),
    ...(mode === "flatten" ? ["--flatten-rotation"] : []), ...(mode === "prune" ? ["--remove-unreferenced-resources=yes"] : [])];
  const files = new Map([["in.pdf", input], [mode === "stdin" ? "-" : "stamp.pdf", stampBytes]]), expected = await runQpdfCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/stamp.pdf", stampBytes);
  let pending = 0, peak = 0;

  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file stamp I/O forbidden"); };
    if(key === "write")return async(...nativeArgs:Parameters<NonNullable<FuseFileSystem["write"]>>)=>{const bytes=nativeArgs[3];
        pending += bytes.length; peak = Math.max(peak, pending); assert.ok(bytes.buffer.byteLength <= 65536);
        try { await Promise.resolve(); return await fs.write!(...nativeArgs); } finally { pending -= bytes.length; }
      };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
  const actual = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
    signal: new AbortController().signal, stdin: (async function* () { if (mode === "stdin") yield stampBytes; })(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
  assert.equal(actual.exitCode, expected.exitCode); assert.equal(Buffer.concat(errors).toString(), expected.stderr);
  for (const [name, bytes] of files) if (name !== "in.pdf" && name !== "stamp.pdf" && name !== "-") assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
  assert.equal(pending, 0); assert.ok(peak <= 65536); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const mode of ["write", "cancel"]) it(`cleans stamp staging and preserves the destination after ${mode}`, async () => {
  const base = PdfDocument.create(), stamp = PdfDocument.create(); base.addPage();
  stamp.addPage().setRawContentStream(Buffer.concat([Buffer.from("%"), Buffer.alloc(140000, 65), Buffer.from("\n")]));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", base.save()); await writeFuseFile(fs, "/stamp.pdf", stamp.save());
  const original = Uint8Array.of(1, 2, 3); await writeFuseFile(fs, "/out.pdf", original);
  const controller = new AbortController(), reason = new Error("stamp staging failed"); let injected = false, opens = 0, closes = 0;

  const guarded = new Proxy(fs, { get(owner, key) {
    if(key === "write")return async(...nativeArgs:Parameters<NonNullable<FuseFileSystem["write"]>>)=>{const bytes=nativeArgs[3];
        if (!injected && bytes.length > 32 && bytes.every(byte => byte === 65)) { injected = true; if (mode === "cancel") controller.abort(reason); else throw reason; }
        return fs.write!(...nativeArgs);
      };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle = await fs.open(...args); opens++; return handle; };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const entry = await fs.createAnonymous!(...args); opens++; return entry; };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { closes++; await fs.release(...args); };
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file stamp I/O forbidden"); };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const carrier = createCommandArguments(["in.pdf", "out.pdf", "--overlay", "stamp.pdf", "--"]);
  await assert.rejects(async () => createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
    signal: controller.signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } }), error => error === reason);
  assert.equal(injected, true); assert.equal(opens, closes); assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const flags of [["--from=1,x1", "--to=99"], ["--from=", "--to=99", "--repeat=1"], ["--from=", "--repeat=99"], ["--from=", "--to=", "--repeat=99"], ["--repeat=99"], ["--from=99"], ["--password=wrong"]]) it(`preserves eager stamp validation: ${flags.join(" ")}`, async () => {
  const base = PdfDocument.create(), stamp = PdfDocument.create(); base.addPage(); stamp.addPage();
  const encrypted = flags[0] === "--password=wrong";
  const diagnostic = encrypted ? "qpdf: stamp.pdf: invalid password\n" : `qpdf: parsing numeric range for overlay ${flags.includes("--to=99") ? '"to" pages' : "file stamp.pdf"}: error at * in numeric range *99: number 99 out of range\n`;
  const input = base.save(), other = stamp.save(encrypted ? { encrypt: { userPassword: "secret", ownerPassword: "owner" } } : {});
  const args = ["in.pdf", "out.pdf", "--overlay", "stamp.pdf", ...flags, "--"];
  const expected = await runQpdfCli(args, new Map([["in.pdf", input], ["stamp.pdf", other]]));
  assert.deepEqual(expected, { exitCode: 2, stdout: "", stderr: diagnostic });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/stamp.pdf", other);
  const original = Uint8Array.of(1); await writeFuseFile(fs, "/out.pdf", original);
  const carrier = createCommandArguments(args);
  const errors: Uint8Array[] = [];
  const execute = async () => createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
  assert.equal((await execute()).exitCode, 2);
  assert.equal(Buffer.concat(errors).toString(), diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

it("evicts inactive stamp input ranges before reusing the retained identity", async () => {
  const base = PdfDocument.create(), stamp = PdfDocument.create(); base.addPage(); stamp.addPage().drawText("Stamp", { x: 30, y: 30, size: 12 });
  async function readsFor(repetitions: number) {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", base.save()); await writeFuseFile(fs, "/stamp.pdf", stamp.save());
    let reads = 0, acquisitions = 0;
    const paths = new Map<unknown,string>(), observed = new Set<unknown>();
  const guarded = new Proxy(fs, { get(owner, key) {
      if (key === "lookup") return async (...args: Parameters<FuseFileSystem["lookup"]>) => { const entry=await fs.lookup(...args); paths.set(entry.ino,"/"+new TextDecoder().decode(args[1])); return entry; };
if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle=await fs.open(...args); const path=paths.get(args[0]); if (path === "/stamp.pdf") { observed.add(handle); acquisitions++; } return handle; };
if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => { if(observed.has(args[1])) { const path=paths.get(args[0]); void path; reads++; } return fs.read(...args); };
if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { observed.delete(args[1]); await fs.release(...args); };
      const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
    } });
    const args = ["in.pdf", "out.pdf", ...Array.from({ length: repetitions }, () => ["--overlay", "stamp.pdf", "--"]).flat()], carrier = createCommandArguments(args);
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 0); assert.equal(acquisitions, 1); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    return reads;
  }
  assert.ok(await readsFor(2) > await readsFor(1));
});

// Matrices checked against native qpdf's placement and Form XObject matrices.
for (const mode of ["overlay", "underlay"]) for (const [width, height, rotation, matrix] of [
  [100, 50, 0, "1 0 0 1 30 5"],
  [100, 50, 90, "0 -1 1 0 45 150"],
  [100, 50, 180, "-1 0 0 -1 190 135"],
  [100, 50, 270, "0 1 -1 0 175 -10"],
  [400, 200, 0, "0.5 0 0 0.5 -5 0"],
  [199.8, 99.8, 0, "1 0 0 1 -19.9 -19.9"],
] as const) it(`centers ${mode} stamps with nonzero origins, size ${width}x${height}, and rotation ${rotation}`, async () => {
  const base = PdfDocument.create(), stamp = PdfDocument.create();
  const page = base.addPage([200, 100]), other = stamp.addPage([width, height]);
  dictSet(page.dict, "MediaBox", cosArray([10, 20, 210, 120].map(n => cosNumber(n))));
  dictSet(other.dict, "MediaBox", cosArray([30, 40, 30 + width, 40 + height].map(n => cosNumber(n))));
  other.setRotation(rotation);
  other.setRawContentStream(Buffer.from("0 0 1 rg 40 50 30 20 re f"));
  const input = base.save(), source = stamp.save();
  const args = ["in.pdf", "out.pdf", `--${mode}`, "stamp.pdf", "--"];
  const files = new Map([["in.pdf", input], ["stamp.pdf", source]]);
  assert.equal((await runQpdfCli(args, files)).exitCode, 0);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/stamp.pdf", source);
  const carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
    cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0);
  for (const bytes of [files.get("out.pdf")!, await readFuseFile(fs, "/out.pdf")]) {
    const content = Buffer.from(PdfDocument.load(bytes).getPage(0).getRawContentStream()).toString();
    assert.ok(content.includes(`${matrix} cm`), content);
  }
});

for (const retained of [false, true]) for (const mode of ["underlay", "overlay"]) for (const combined of [false, true]) {
  it(`preserves opaque stamp paint order (${retained ? "retained" : "buffered"}, ${mode}, combined=${combined})`, async () => {
    const base = PdfDocument.create(), stamp = PdfDocument.create();
    for (let i = 0; i < 5; i++) base.addPage([100, 100]).setRawContentStream(Buffer.from("0 0 0 rg 80 80 10 10 re f"));
    for (const color of ["1 0 0", "0 1 0", "0 0 1"]) stamp.addPage([100, 100]).setRawContentStream(Buffer.from(`${color} rg 10 10 40 40 re f`));
    const input = base.save(), source = stamp.save();
    const args = ["in.pdf", `--${mode}`, "stamp.pdf", "--from=2,2,1", "--to=5,2,5", "--",
      ...(combined ? ["--overlay", "stamp.pdf", "--from=3", "--to=5", "--"] : []), "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/stamp.pdf", source);
        await writeFuseFile(fs, "/out.pdf", Buffer.from("KEEP"));
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write() { assert.fail("Unexpected stdout"); } },
          stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
        assert.equal(result.exitCode, 0); output = await readFuseFile(fs, "/out.pdf");
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        assert.deepEqual(await readFuseFile(fs, "/stamp.pdf"), source);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["in.pdf", input], ["stamp.pdf", source], ["out.pdf", new Uint8Array(Buffer.from("KEEP"))]]);
      assert.deepEqual(await runQpdfCli(args, files), { exitCode: 0, stdout: "", stderr: "" });
      output = files.get("out.pdf")!;
    }
    assert.equal(PdfDocument.load(output).pageCount, 5);
    for (const [page, color] of [[1, [0, 255, 0]], [4, combined ? [0, 0, 255] : [255, 0, 0]]] as const) {
      const bitmap = renderPdfPageToBitmap(output, page, { dpi: 72 });
      const offset = (70 * bitmap.width + 30) * 4;
      assert.deepEqual(Array.from(bitmap.data.slice(offset, offset + 3)), color);
    }
  });
}
