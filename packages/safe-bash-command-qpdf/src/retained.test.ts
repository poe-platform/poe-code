import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli } from "./index.js";

for (const mode of ["ordinary", "replace", "stdout", "stdin", "encrypted", "decrypt", "decrypt-plain", "repaired", "object-streams", "linearized", "linearized-stdout", "linearized-rotate", "generate-objects", "generate-linearized"]) it(`rewrites ${mode} through retained input and atomic streamed output`, async () => {
  const doc = PdfDocument.create(); doc.setTitle("Retained rewrite"); for (let i = 0; i < 4; i++) doc.addPage().drawText(`Page ${i}`, { x: 20, y: 30 });
  if (mode.startsWith("decrypt")) doc.setVersion("1.4");
  let input = doc.save(mode === "encrypted" || mode === "decrypt" ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : mode === "object-streams" ? { objectStreams: "generate" } : mode.startsWith("linearized") ? { linearize: true } : {});
  if (mode === "repaired") { const end = Buffer.from(input).lastIndexOf("startxref"); input = new Uint8Array(Buffer.concat([input.subarray(0, end), Buffer.from("startxref\n0\n%%EOF\n")])); }
  const inputName = mode === "stdin" ? "-" : "in.pdf", outputName = mode === "replace" ? "in.pdf" : mode.endsWith("stdout") ? "-" : "out.pdf";
  const args = mode === "replace" ? ["--replace-input", inputName] : [inputName, outputName]; if (mode === "encrypted" || mode === "decrypt") args.unshift("--password=reader"); if (mode.startsWith("decrypt")) args.unshift("--decrypt"); if (mode === "linearized-rotate") args.unshift("--rotate=+90:1-z"); if (mode === "generate-objects") args.unshift("--object-streams=generate");
  if (mode === "generate-linearized") args.unshift("--linearize", "--object-streams=generate");
  const files = new Map([[inputName, input]]), expected = await runQpdfCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  let published = 0; const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole file I/O forbidden"); };
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => { const result = await fs.publish!(...args); published++; return result; };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* () { for (let i = 0; i < input.length; i += 71) yield input.subarray(i, i + 71); })(),
    stdout: { async write(bytes: Uint8Array) { assert.ok(bytes.length <= 65536); stdout.push(bytes.slice()); await Promise.resolve(); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } });
  assert.equal(result.exitCode, expected.exitCode); assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
  const actualBytes = outputName === "-" ? new Uint8Array(Buffer.concat(stdout)) : await readFuseFile(fs, "/" + outputName);
  if (mode === "encrypted") assert.deepEqual(PdfDocument.load(actualBytes, { password: "reader" }).save(), PdfDocument.load(files.get(outputName)!, { password: "reader" }).save());
  else assert.deepEqual(actualBytes, files.get(outputName));
  assert.equal(published, outputName === "-" ? 0 : 1); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const mode of ["input", "output", "cancel", "write"]) for (const linearize of [false, true, "request"]) it(`preserves output and releases storage after ${mode} failure (linearize=${linearize})`, async () => {
  const doc = PdfDocument.create(); for (let i = 0; i < 128; i++) doc.addPage(); const input = doc.save({ linearize: linearize === true });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("original"));
  const controller = new AbortController(), reason = new Error("injected failure"); let sourceReads = 0, published = 0;
  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole file I/O forbidden"); };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => { sourceReads++; if(mode === "cancel") controller.abort(reason); return fs.read(...args); };
    if(key === "write" && mode === "write")return async()=>{ throw reason; };
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => { const result = await fs.publish!(...args); published++; return result; };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(["in.pdf", "out.pdf", ...(linearize === "request" ? ["--linearize"] : [])]);
  const context = { command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() {} }, stderr: { async write() {} } };
  const command = createQpdfCommand({ limits: mode === "input" ? { maxInputBytes: 1 } : mode === "output" ? { maxOutputBytes: 1 } : {} });
  await assert.rejects(async () => command.execute(context), error => mode === "cancel" || mode === "write" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  if (mode === "input") assert.equal(sourceReads, 0);
  assert.equal(published, 0); assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf")), "original"); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const mode of ["missing-input", "missing-output", "same-output", "damaged", "password", "arguments-budget"]) it(`preserves ${mode} diagnostics and input admission`, async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const input = mode === "damaged" ? new TextEncoder().encode("broken") : doc.save(mode === "password" ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {});
  const args = mode === "missing-input" ? ["missing.pdf", "out.pdf"] : mode === "missing-output" ? ["in.pdf"] : mode === "same-output" ? ["in.pdf", "in.pdf"] : mode === "arguments-budget" ? ["@args.txt"] : ["in.pdf", "out.pdf"];
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); const argumentBytes = new TextEncoder().encode("in.pdf\nout.pdf\n"); await writeFuseFile(fs, "/args.txt", argumentBytes);
  const expected = await runQpdfCli(mode === "arguments-budget" ? ["in.pdf", "out.pdf"] : args, new Map([["in.pdf", input]]));
  const stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
  const context = { command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } } };
  if (mode === "arguments-budget") await assert.rejects(async () => createQpdfCommand({ limits: { maxInputBytes: input.length + argumentBytes.length - 1 } }).execute(context), /limit/i);
  else { const result = await createQpdfCommand().execute(context); assert.equal(result.exitCode, expected.exitCode); assert.equal(Buffer.concat(stderr).toString(), expected.stderr); }
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const linearize of [false, true]) it(`awaits backing and publication writes across a chunk boundary (linearize=${linearize})`, async () => {
  const content = new TextEncoder().encode("q\n" + " ".repeat(65536) + "Q\n");
  const doc = PdfDocument.create(); doc.addPage().setRawContentStream(content, false);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", doc.save());
  let outstanding = 0, peak = 0, writes = 0;
  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole file I/O forbidden"); };
    if(key === "write")return async(...nativeArgs:Parameters<NonNullable<FuseFileSystem["write"]>>)=>{const bytes=nativeArgs[3];
        assert.equal(outstanding, 0); outstanding += bytes.length; peak = Math.max(peak, outstanding); writes++; assert.ok(bytes.buffer.byteLength <= 65536);
        try { await Promise.resolve(); return await fs.write!(...nativeArgs); } finally { outstanding -= bytes.length; }
      };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(["in.pdf", "out.pdf", "--stream-data=preserve", ...(linearize ? ["--linearize"] : [])]);
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0); assert.ok(writes > 1); assert.ok(peak <= 65536);
  const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
  assert.equal(output.pageCount, 1); assert.deepEqual(output.getPage(0).getRawContentStream(), content);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); await fs.destroy();
});
