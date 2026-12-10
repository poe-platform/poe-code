import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosStream, cosString, dictDelete, dictGet, dictSet, serializeCosDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli } from "./index.js";

for (const retained of [false, true]) for (const [groups, sources, widths] of [
  ["0", ["a.pdf", "b.pdf"], [101, 102, 103, 201, 202, 203]],
  ["0,0", ["a.pdf", "b.pdf"], [101, 102, 103, 201, 202, 203]],
  ["1,0", ["a.pdf", "b.pdf"], [101, 102, 103]],
  ["0,2", ["a.pdf", "b.pdf"], [201, 202, 203]],
  ["0,2,0", ["a.pdf", "b.pdf", "c.pdf"], [201, 202, 203]],
  ["1", ["a.pdf", "b.pdf"], [101, 201, 102, 202, 103, 203]],
  ["1,1", ["a.pdf", "b.pdf"], [101, 201, 102, 202, 103, 203]],
  ["1,2", ["a.pdf", "b.pdf"], [101, 201, 202, 102, 203, 103]],
  ["2", ["a.pdf", "b.pdf"], [101, 102, 201, 202, 103, 203]],
  ["1,2,1", ["a.pdf", "b.pdf", "c.pdf"], [101, 201, 202, 301, 102, 203, 302, 103, 303]],
] as const) it(`collates ${sources.length} inputs with groups ${groups} (${retained ? "retained" : "memory"})`, async () => {
  const files = new Map<string, Uint8Array>();
  for (const [index, name] of sources.entries()) {
    const document = PdfDocument.create();
    for (let page = 1; page <= 3; page++) document.addPage([(index + 1) * 100 + page, 400]);
    files.set(name, document.save());
  }
  const args = ["--empty", `--collate=${groups}`, "--pages", ...sources, "--", "out.pdf"];
  let output: Uint8Array;
  if (retained) {
    const fs = createMemoryFuseFileSystem();
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    const carrier = createCommandArguments(args);
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() { assert.fail("Unexpected output"); } }, stderr: { async write(bytes: Uint8Array) { assert.fail(Buffer.from(bytes).toString()); } } });
    assert.equal(result.exitCode, 0);
    output = await readFuseFile(fs, "/out.pdf");
  } else {
    const result = await runQpdfCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("out.pdf")!;
  }
  const document = PdfDocument.load(output);
  assert.deepEqual(Array.from({ length: document.getPageCount() }, (_, index) => document.getPage(index).getSize().width), widths);
});

for (const mode of ["plain", "encrypted", "source-password", "stdin", "source-stdin", "empty", "empty-no-pages", "none", "duplicate", "stdout", "replace", "remove", "remove-large", "decrypt", "collate", "collate-two", "collate-large", "collate-single", "collate-empty", "rotate-absolute", "rotate-relative", "rotate-duplicates", "rotate-collated", "rotate-plain", "collate-inherited"]) it(`copies ${mode} page selections through retained storage with exact bytes`, async () => {
  const base = PdfDocument.create(), other = PdfDocument.create();
  for (let i = 0; i < 3; i++) base.addPage([100 + i * 10, 200]).drawText(`Base ${i + 1}`, { x: 10, y: 20 });
  for (let i = 0; i < 2; i++) other.addPage([200 + i * 10, 300]).drawText(`Other ${i + 1}`, { x: 10, y: 20 });
  base.setTitle(mode === "remove-large" ? "x".repeat(200000) : "Base title"); base.setAuthor("Base author"); other.setTitle("Other title");
  dictSet(base.cos.resolveDict(base.cos.infoRef)!, "Subject", cosString("Not copied by qpdf"));
  dictSet(base.cos.resolveDict(base.cos.infoRef)!, "Producer", cosString("Source producer"));
  base.cos.allocateObject(cosStream(new Uint8Array(131072).fill(65), { compress: false }));
  if (mode === "collate-inherited") {
    const page = base.getPage(0).dict, parent = base.cos.resolveDict(dictGet(page, "Parent"))!;
    for (const key of ["Resources", "MediaBox"]) { dictSet(parent, key, dictGet(page, key)!); dictDelete(page, key); }
  }
  const encrypted = mode === "encrypted" || mode === "decrypt";
  const input = mode === "collate-inherited" ? serializeCosDocument({ objects: [...base.cos.objects.values()], rootRef: base.cos.rootRef, infoRef: base.cos.infoRef }) : base.save(encrypted ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {});
  const extra = other.save(mode === "source-password" ? { encrypt: { userPassword: "other", ownerPassword: "owner" } } : {});
  const mainName = mode === "stdin" ? "-" : "in.pdf", otherName = mode === "source-stdin" ? "-" : "other.pdf";
  const target = mode === "stdout" ? "-" : mode === "replace" ? mainName : "out.pdf";
  const args = [...(mode.startsWith("rotate") ? [mode === "rotate-absolute" ? "--rotate=270:1-z" : mode === "rotate-duplicates" ? "--rotate=+90:1-z,1" : "--rotate=+90:1-z", "--rotate=-180:2-z"] : []), ...(mode.startsWith("collate") || mode === "rotate-collated" ? [`--collate=${mode === "collate-two" ? 2 : mode === "collate-large" ? 100000000 : 1}`] : []), ...(encrypted ? ["--password=reader"] : []), ...(mode.startsWith("empty") ? ["--empty"] : [mainName]),
    ...(mode === "replace" ? ["--replace-input"] : []), ...(mode.startsWith("remove") ? ["--remove-info", "--remove-metadata"] : []), ...(mode === "decrypt" ? ["--decrypt"] : []),
    ...(mode === "empty-no-pages" || mode === "rotate-plain" ? [] : ["--pages", ...(mode === "empty" ? [] : [".", mode === "none" || mode === "collate-empty" ? "1-z,x1-z" : mode === "collate-inherited" ? "1,1,1" : mode.startsWith("collate") ? "3-1,1" : "3-1,x2"]),
      ...(mode === "none" || mode === "collate-single" ? [] : [otherName, ...(mode === "source-password" ? ["--password=other"] : []), "1-z"]), ...(mode === "duplicate" ? [".", "2,2"] : []), "--"]),
    ...(mode === "replace" ? [] : [target])];
  const files = new Map([[mainName, input], [otherName, extra]]), expected = await runQpdfCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/other.pdf", extra);

  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args), stdin = mode === "source-stdin" ? extra : input;
  const result = await createQpdfCommand({ limits: { maxInputBytes: input.length + extra.length, ...(mode === "remove-large" ? { maxOutputBytes: files.get(target)!.length } : {}) } }).execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* () { for (let offset = 0; offset < stdin.length; offset += 4096) yield stdin.subarray(offset, offset + 4096); })(),
    stdout: { async write(bytes: Uint8Array) { assert.ok(bytes.buffer.byteLength <= 65536); stdout.push(bytes.slice()); await Promise.resolve(); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } } });
  assert.equal(result.exitCode, expected.exitCode); assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
  const actualBytes = target === "-" ? new Uint8Array(Buffer.concat(stdout)) : await readFuseFile(fs, `/${target}`);
  if (mode === "encrypted") assert.deepEqual(PdfDocument.load(actualBytes, { password: "reader" }).save(), PdfDocument.load(files.get(target)!, { password: "reader" }).save());
  else assert.deepEqual(actualBytes, files.get(target));
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); assert.equal((await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name).startsWith(".pdf-")), false);
});

for (const collate of [false, true]) for (const mode of ["read", "cancel", "budget", "identity"]) it(`preserves retained ${collate ? "collated " : ""}merge inputs and publication during ${mode}`, async () => {
  const first = PdfDocument.create(), second = PdfDocument.create(), replacement = PdfDocument.create();
  first.addPage([100, 200]); second.addPage([300, 400]); replacement.addPage([500, 600]);
  const input = first.save(), extra = second.save(), previous = new Uint8Array([9]);
  const args = [...(collate ? ["--collate=1"] : []), "in.pdf", "--pages", ".", "1", "other.pdf", "1", ".", "1", "--", "out.pdf"], files = new Map([["in.pdf", input], ["other.pdf", extra]]);
  if (mode === "identity") await runQpdfCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/other.pdf", extra); await writeFuseFile(fs, "/replacement.pdf", replacement.save()); await writeFuseFile(fs, "/out.pdf", previous);
  const controller = new AbortController(), reason = new Error("injected merge read failure"); let opened = 0, closed = 0, reads = 0, replaced = false;
  const paths = new Map<unknown,string>(), observed = new Set<unknown>();
  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
    if (key === "lookup") return async (...args: Parameters<FuseFileSystem["lookup"]>) => { const entry=await fs.lookup(...args); paths.set(entry.ino,"/"+new TextDecoder().decode(args[1])); return entry; };
if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle=await fs.open(...args); const path=paths.get(args[0]); if (path === "/in.pdf" || path === "/other.pdf") { observed.add(handle); opened++; } return handle; };
if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => { if(observed.has(args[1])) { const path=paths.get(args[0]); void path; reads++; assert.ok(args[3] <= 65536); if(mode === "identity" && !replaced) { replaced=true; assert.equal(opened,2); await renameFusePath(fs, "/replacement.pdf","/other.pdf"); } if(path === "/other.pdf" && mode === "read") throw reason; if(path === "/other.pdf" && mode === "cancel") controller.abort(reason); } return fs.read(...args); };
if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { if(observed.delete(args[1])) { closed++; } await fs.release(...args); };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(args);
  const run = async () => createQpdfCommand({ limits: { maxInputBytes: input.length + extra.length - (mode === "budget" ? 1 : 0) } }).execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() { assert.fail("Unexpected output"); } }, stderr: { async write() { assert.fail("Unexpected diagnostic"); } } });
  if (mode === "identity") { assert.equal((await run()).exitCode, 0); assert.deepEqual(await readFuseFile(fs, "/out.pdf"), files.get("out.pdf")); }
  else { await assert.rejects(run, error => mode === "budget" ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason); assert.deepEqual(await readFuseFile(fs, "/out.pdf"), previous); }
  assert.equal(opened, 2); assert.equal(closed, 2); if (mode === "budget") assert.equal(reads, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
