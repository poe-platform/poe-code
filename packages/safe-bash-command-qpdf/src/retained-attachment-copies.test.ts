import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosStream, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli } from "./index.js";

for (const mode of ["new", "existing", "nested", "indirect-array", "duplicate", "remove", "add", "encrypted", "empty", "source-nested", "odd", "missing", "repeat", "stdin", "unsupported", "bad-password", "failure-write", "failure-cancel"]) it(`copies ${mode} attachments through caller storage`, async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const other = PdfDocument.create(); other.addPage();
  const root = doc.cos.resolveDict(doc.cos.rootRef)!, sourceRoot = other.cos.resolveDict(other.cos.rootRef)!;
  const payload = new Uint8Array(65539).fill(199), embedded = other.cos.allocateObject(cosStream(payload, { compress: true }));
  const stream = other.cos.resolve(embedded)!;
  assert.equal(stream.kind, "stream");
  if (stream.kind === "stream") {
    dictSet(stream.dict, "Subtype", other.cos.allocateObject(cosName("text/plain")));
    dictSet(stream.dict, "Params", other.cos.allocateObject(cosDict({
      Size: cosNumber(payload.length), CreationDate: other.cos.allocateObject(cosString("D:20200101000000Z")),
      ModDate: cosString("D:20210203040506Z"), CheckSum: cosString("retained-checksum")
    })));
  }
  if (mode === "unsupported") { const stream = other.cos.resolve(embedded); if (stream?.kind === "stream") dictSet(stream.dict, "Filter", cosName("Unsupported")); }
  const spec = other.cos.allocateObject(cosDict({ Type: cosName("Filespec"), UF: cosString("payload.bin"), EF: cosDict({ F: embedded }) }));
  const sourceTree = mode === "source-nested" ? cosDict({ Names: cosArray([cosString("source")]), Kids: cosArray([other.cos.allocateObject(cosDict({ Names: cosArray([spec]) }))]) }) : cosDict({ Names: cosArray([cosString("source"), spec]) });
  if (mode !== "empty") dictSet(sourceRoot, "Names", cosDict({ EmbeddedFiles: sourceTree }));
  if (mode !== "new") {
    const pairs = cosArray([cosString(mode === "duplicate" ? "copied-source" : "old"), doc.cos.allocateObject(cosDict({ F: cosString("old") }))]);
    if (mode === "odd") pairs.items.push(cosString("tail"));
    const tree = cosDict({ Names: mode === "indirect-array" ? doc.cos.allocateObject(pairs) : pairs });
    if (mode === "nested") dictSet(tree, "Kids", cosArray([doc.cos.allocateObject(cosDict({ Names: cosArray([cosString("copied-source"), cosDict({ F: cosString("child") })]) }))]));
    dictSet(root, "Names", cosDict({ EmbeddedFiles: tree }));
  }
  const input = doc.save(), copied = other.save((mode === "encrypted" || mode === "bad-password") ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {});
  const args = ["in.pdf", "out.pdf", "--copy-attachments-from", mode === "missing" ? "missing.pdf" : mode === "stdin" ? "-" : "source.pdf", "--prefix=copied-", ...(mode === "encrypted" ? ["--password=reader"] : []), "--",
    ...(mode === "repeat" ? ["--copy-attachments-from", "source.pdf", "--prefix=copied-", "--"] : []),
    ...(mode === "remove" ? ["--remove-attachment=copied-source"] : []), ...(mode === "add" ? ["--add-attachment", "payload.bin", "--key=added", "--"] : [])];
  let expectedError: Error | undefined, actualError: Error | undefined;
  const files = new Map([["in.pdf", input], [mode === "stdin" ? "-" : "source.pdf", copied], ["payload.bin", payload]]);
  let expected = await runQpdfCli(args, files).catch((error: Error) => { expectedError = error; return { exitCode: 2, stdout: "", stderr: "" }; });
  if (expected.exitCode === 0 && mode !== "empty" && mode !== "remove") {
    const output = PdfDocument.load(files.get("out.pdf")!);
    const names = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Names"))!;
    const tree = output.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = output.cos.resolve(dictGet(tree, "Names"))!;
    assert.equal(pairs.kind, "array");
    if (pairs.kind === "array") {
      const at = pairs.items.findIndex(node => node.kind === "string" && decodePdfString(node) === "copied-source");
      const spec = output.cos.resolveDict(pairs.items[at + 1])!;
      const ef = output.cos.resolveDict(dictGet(spec, "EF"))!;
      const stream = output.cos.resolve(dictGet(ef, "F"))!;
      assert.equal(stream.kind, "stream");
      if (stream.kind === "stream") {
        const subtype = output.cos.resolve(dictGet(stream.dict, "Subtype"));
        assert.equal(subtype?.kind === "name" ? subtype.decoded : undefined, "text/plain");
        const params = output.cos.resolveDict(dictGet(stream.dict, "Params"))!;
        for (const [key, value] of Object.entries({ CreationDate: "D:20200101000000Z", ModDate: "D:20210203040506Z", CheckSum: "retained-checksum" })) {
          const field = output.cos.resolve(dictGet(params, key));
          assert.equal(field?.kind === "string" ? decodePdfString(field) : undefined, value);
        }
      }
    }
  }
  const controller = new AbortController(), failure = new Error("Attachment copy staging failed");
  if (mode.startsWith("failure-")) { expectedError = failure; expected = { ...expected, exitCode: 2 }; }
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/payload.bin", payload); await writeFuseFile(fs, "/source.pdf", copied);
  const previousOutput = new TextEncoder().encode("Existing output must survive a failed copy");
  if (expected.exitCode !== 0) await writeFuseFile(fs, "/out.pdf", previousOutput);
  let outstanding = 0, peak = 0, largestWrite = 0, opened = 0, closed = 0, injected = false;
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "write") return async (...nativeArgs: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
          const size = nativeArgs[3].byteLength; outstanding += size; peak = Math.max(peak, outstanding); largestWrite = Math.max(largestWrite, size);
          try {
            if (mode.startsWith("failure-") && size > 100 && nativeArgs[3].every(byte => byte === 199)) {
              injected = true;
              if (mode === "failure-cancel") controller.abort(failure);
              throw failure;
            }
            await Promise.resolve(); return await fs.write!(...nativeArgs);
          }
          finally { outstanding -= size; }
        };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle = await fs.open(...args); opened++; return handle; };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const entry = await fs.createAnonymous!(...args); opened++; return entry; };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { closed++; await fs.release(...args); };
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole attachment-edit I/O"); }; const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value; } });
  const carrier = createCommandArguments(args), stderr: Uint8Array[] = [];
  const actual = await Promise.resolve(createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* () { const bytes = mode === "stdin" ? copied : input; for (let at = 0; at < bytes.length; at += 4096) yield bytes.subarray(at, at + 4096); })(), stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } })).catch((error: Error) => { actualError = error; return { exitCode: 2 }; });
  assert.equal(actualError?.message, expectedError?.message);
  assert.equal(actual.exitCode, expected.exitCode); assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
  if (expected.exitCode === 0) for (const [name, bytes] of files) if (bytes !== input && bytes !== payload && bytes !== copied) assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
  if (expected.exitCode !== 0) assert.deepEqual(await readFuseFile(fs, "/out.pdf"), previousOutput);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  assert.equal(opened, closed); if (mode.startsWith("failure-")) assert.ok(injected);
  assert.equal(outstanding, 0); assert.ok(largestWrite <= 65536); assert.ok(peak <= 131072);
});
