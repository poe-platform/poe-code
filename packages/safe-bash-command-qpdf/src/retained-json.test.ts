import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli } from "./index.js";

for (const mode of ["plain", "encrypted", "packed", "repaired", "empty", "stdin", "labels", "fields", "outlines", "attachments", "selectors", "pages", "inline", "file", "destination", "keys1", "keys2"]) for (const version of [1, 2]) it(`streams JSON ${version} ${mode} with exact bytes`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([100, 200]); page.drawText("JSON", { x: 10, y: 20 }); doc.addPage([200, 100]);
  const root = doc.cos.resolveDict(doc.cos.rootRef)!;
  if (mode === "labels") dictSet(root, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ S: cosName("r"), P: cosString("π"), St: cosNumber(4) })]) }));
  if (mode === "fields") dictSet(root, "AcroForm", cosDict({ NeedAppearances: cosBool(true), Fields: cosArray([cosDict({ T: cosString("field"), FT: cosName("Tx"), V: cosString("value") })]) }));
  if (mode === "outlines") {
    dictSet(root, "Dests", cosDict({ second: cosArray([doc.getPage(1).ref, cosName("Fit")]) }));
    const child = doc.cos.allocateObject(cosDict({ Title: cosString("nested"), A: cosDict({ D: cosString("second") }) }));
    const first = doc.cos.allocateObject(cosDict({ Title: cosString("first"), Dest: cosArray([page.ref, cosName("Fit")]), First: child }));
    dictSet(doc.cos.resolveDict(child)!, "Next", first); dictSet(root, "Outlines", cosDict({ First: first }));
  }
  if (mode === "attachments") {
    const stream = doc.cos.allocateObject(cosStream(new Uint8Array(8193).fill(241), { compress: false }));
    const spec = cosDict({ F: cosString("file.bin"), EF: cosDict({ F: stream }) });
    dictSet(root, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("9"), spec, cosString("2"), spec, cosString("__proto__"), spec, cosString("a"), spec]) }) }));
  }
  let input = doc.save(mode === "encrypted" ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : mode === "packed" ? { objectStreams: "generate" } : {});
  if (mode === "repaired") input = input.subarray(0, Buffer.from(input).lastIndexOf("startxref"));
  const name = mode === "stdin" ? "-" : "in.pdf";
  const args = [...(mode === "empty" ? ["--empty"] : [name]), `--json=${version}`, ...(mode === "encrypted" ? ["--password=reader"] : []),
    ...(mode === "selectors" ? ["--json-object=trailer", "--json-object=1"] : []), ...(mode === "pages" ? ["--json-key=pages"] : []),
    ...(mode === "inline" ? ["--json-stream-data=inline"] : []), ...(mode === "file" ? ["--json-stream-data=file", "--json-stream-prefix=streams-"] : []),
    ...(mode === "destination" ? ["out.json"] : []), ...(mode === "keys1" ? ["--json-key=qpdf"] : []), ...(mode === "keys2" ? ["--json-key=objects"] : [])];
  const files = new Map([[name, input]]), expected = await runQpdfCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);

  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file JSON I/O forbidden"); };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* () { for (let at = 0; at < input.length; at += 4096) yield input.subarray(at, at + 4096); })(),
    stdout: { async write(bytes: Uint8Array) { assert.ok(bytes.buffer.byteLength <= 65536); stdout.push(bytes.slice()); await Promise.resolve(); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } });
  assert.equal(result.exitCode, expected.exitCode); assert.equal(Buffer.concat(stderr).toString(), expected.stderr); assert.equal(Buffer.concat(stdout).toString(), expected.stdout);
  for (const [name, bytes] of files) if (bytes !== input) assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const mode of ["reverse", "incremental", "repaired-order", "inline-page", "duplicates", "zero-stream", "default-prefix", "replace-input", "missing-prefix", "empty-prefix"]) it(`preserves JSON ${mode} behavior`, async () => {
  const bodies: [number, string][] = [[1, "<< /Type /Catalog /Pages 2 0 R >>"], [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"], [3, "<< /Type /Page /MediaBox [0 0 100 200] >>"], [5, "<< /X 1 /X 2 /A (text) /X 3 >>"], [4, "<< /Length 0 >>\nstream\n\nendstream"]];
  if (mode === "inline-page") bodies[1] = [2, "<< /Type /Pages /Kids [<< /Type /Page /MediaBox [0 0 100 200] >>] /Count 1 >>"];
  let text = "%PDF-1.7\n"; const offsets = new Map<number, number>();
  for (const [number, body] of bodies) { offsets.set(number, text.length); text += `${number} 0 obj\n${body}\nendobj\n`; }
  const start = text.length; text += "xref\n0 1\n0000000000 65535 f \n";
  for (const number of [5, 4, 1, 2, 3]) text += `${number} 1\n${String(offsets.get(number)).padStart(10, "0")} 00000 n \n`;
  text += `trailer << /Root 1 0 R /Size 6 >>\nstartxref\n${start}\n%%EOF\n`;
  if (mode === "incremental") { const offset = text.length; text += "3 0 obj\n<< /Type /Page /MediaBox [0 0 222 333] >>\nendobj\n"; const xref = text.length; text += `xref\n3 1\n${String(offset).padStart(10, "0")} 00000 n \ntrailer << /Root 1 0 R /Size 6 /Prev ${start} >>\nstartxref\n${xref}\n%%EOF\n`; }
  if (mode === "repaired-order") text = text.slice(0, start) + "trailer << /Root 1 0 R /Size 6 >>\n%%EOF\n";
  const input = new TextEncoder().encode(text), args = ["in.pdf", "--json=2", "--json-key=pages", ...(mode === "zero-stream" ? ["--json-stream-data=file", "--json-stream-prefix=stream-"] : []), ...(mode === "default-prefix" ? ["--json-stream-data=file", "out.json"] : []), ...(mode === "replace-input" ? ["in.pdf"] : []), ...(mode === "missing-prefix" ? ["--json-stream-data=file"] : []), ...(mode === "empty-prefix" ? ["--json-stream-data=file", "--json-stream-prefix="] : [])];
  const files = new Map([["in.pdf", input]]), expected = await runQpdfCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);

  const guarded = new Proxy(fs, { get(target, key) { if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole JSON I/O"); }; const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value; } });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
  const actual = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } });
  assert.equal(actual.exitCode, expected.exitCode); assert.equal(Buffer.concat(stdout).toString(), expected.stdout); assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
  for (const [name, bytes] of files) if (bytes !== input) assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const mode of ["input-limit", "output-limit", "read", "write", "cancel", "sink", "late-decode"]) it(`cleans retained JSON after ${mode}`, async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const stream = cosStream(new Uint8Array(131075).fill(199), { compress: false });
  if (mode === "late-decode") dictSet(stream.dict, "Filter", cosName("UnsupportedJsonFilter"));
  doc.cos.allocateObject(stream);
  const input = doc.save(), fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.json", new TextEncoder().encode("original"));
  const controller = new AbortController(), reason = new Error("injected JSON failure"); let reads = 0, writes = 0, published = 0;
  const paths = new Map<unknown,string>(), observed = new Set<unknown>();
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole JSON I/O"); };
    if (key === "lookup") return async (...args: Parameters<FuseFileSystem["lookup"]>) => { const entry=await fs.lookup(...args); paths.set(entry.ino,"/"+new TextDecoder().decode(args[1])); return entry; };
if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle=await fs.open(...args); const path=paths.get(args[0]); if (path === "/in.pdf") { observed.add(handle);  } return handle; };
if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => { if(observed.has(args[1])) { const path=paths.get(args[0]); void path; reads++; if(mode === "read" && reads===2) throw reason; if(mode === "cancel" && reads===2) controller.abort(reason); } return fs.read(...args); };
if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { observed.delete(args[1]); await fs.release(...args); };
    if(key === "write" && mode === "write")return async()=>{ throw reason; };
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => { const result = await fs.publish!(...args); published++; return result; };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const args = ["in.pdf", "--json=2", "--json-stream-data=inline", ...(mode === "sink" ? [] : ["out.json"])], carrier = createCommandArguments(args);
  const stderr: Uint8Array[] = [];
  const execute = async () => createQpdfCommand({ limits: { maxInputBytes: mode === "input-limit" ? 1 : Infinity, maxOutputBytes: mode === "output-limit" ? 1 : Infinity } }).execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() { writes++; if (mode === "sink") throw reason; } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  if (mode === "late-decode") {
    const expected = await runQpdfCli(args, new Map([["in.pdf", input]]));
    assert.equal(expected.exitCode, 2); assert.equal((await execute()).exitCode, 2);
    assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
    assert.equal(expected.stderr, "qpdf: Unsupported PDF filter: UnsupportedJsonFilter\n");
  } else await assert.rejects(execute, error => mode.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason);
  if (mode === "input-limit") assert.equal(reads, 0); assert.equal(published, 0); assert.equal(writes, mode === "sink" ? 1 : 0); assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.json")), "original"); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

it("bounds outstanding JSON writes across inline stream chunks", async () => {
  const content = new Uint8Array(65537).fill(32);
  const doc = PdfDocument.create(); doc.addPage().setRawContentStream(content, false);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", doc.save()); let outstanding = 0, peak = 0, writingOutput = false;
  const stdout: Uint8Array[] = [];

  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole JSON I/O"); };
    if(key === "write")return async(...nativeArgs:Parameters<NonNullable<FuseFileSystem["write"]>>)=>{const bytes=nativeArgs[3]; assert.equal(outstanding, 0); outstanding += bytes.length; peak = Math.max(peak, bytes.buffer.byteLength); assert.ok(peak <= 65536); try { await Promise.resolve(); return await fs.write!(...nativeArgs); } finally { outstanding -= bytes.length; } };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const args = ["in.pdf", "--json=2", "--json-key=pages", "--json-key=qpdf", "--json-stream-data=inline"], carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) {
      assert.ok(bytes.buffer.byteLength <= 65536); assert.equal(writingOutput, false); writingOutput = true;
      try { stdout.push(bytes.slice()); await Promise.resolve(); } finally { writingOutput = false; }
    } }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0); assert.ok(peak > 0); assert.equal(outstanding, 0); assert.equal(writingOutput, false);
  const bytes = Buffer.concat(stdout); assert.ok(bytes.length > 65536); assert.ok(stdout.length > 1);
  const json = JSON.parse(bytes.toString()); assert.equal(json.pages.length, 1); assert.equal(json.pages[0].contents.length, 1);
  assert.deepEqual(Buffer.from(json.qpdf[1][`obj:${json.pages[0].contents[0]}`].stream.data, "base64"), Buffer.from(content));
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); await fs.destroy();
});

for (const title of ["chapter", "", "decode-first"]) it(`matches buffered JSON for non-page outline destinations for ${JSON.stringify(title)}`, async () => {
  const doc = PdfDocument.create(); doc.addPage(); doc.addPage();
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Outlines", cosDict({ First: cosDict({ Title: cosString(title), Dest: cosArray([cosNumber(1.9), cosName("Fit")]) }) }));
  if (title === "decode-first") { const stream = cosStream(new Uint8Array(10), { compress: false }); dictSet(stream.dict, "Filter", cosName("UnsupportedFirstFilter")); doc.cos.allocateObject(stream); }
  const input = doc.save(), args = ["in.pdf", "--json=2", "--json-stream-data=inline"], expected = await runQpdfCli(args, new Map([["in.pdf", input]]));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); const carrier = createCommandArguments(args); let writes = 0;
  const chunks: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const execute = async () => createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes) { writes++; chunks.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  if (title === "decode-first") {
    assert.equal(expected.exitCode, 2); assert.equal((await execute()).exitCode, 2);
    assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
    assert.equal(expected.stderr, "qpdf: Unsupported PDF filter: UnsupportedFirstFilter\n");
    assert.equal(writes, 0);
  } else {
    assert.equal((await execute()).exitCode, 0);
    const actual = JSON.parse(Buffer.concat(chunks).toString());
    assert.deepEqual(actual, JSON.parse(expected.stdout));
    assert.equal(actual.outlines[0].destpageposfrom1, null);
  }
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
