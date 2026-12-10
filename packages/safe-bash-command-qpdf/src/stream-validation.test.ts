import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import corruptFlate from "./fixtures/invalid-flate-distance.json" with { type: "json" };
import { deflateSync, inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, PdfRetainedDocument, cosName, cosStream, cosDict, dictSet, dictGet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const payload = new Uint8Array(deflateSync(Buffer.from("BT /F1 24 Tf 72 720 Td (Potato) Tj ET")));
function fixture(valid: boolean): Uint8Array {
  const doc = PdfDocument.create(); doc.addPage();
  const content = doc.cos.allocateObject(cosStream(payload, { dict: cosDict({ Filter: cosName(valid ? "FlateDecode" : "LZWDecode") }) }));
  dictSet(doc.getPages()[0]!.pageDict, "Contents", content);
  return doc.save();
}
for (const api of ["command", "async", "sync"] as const) {
  for (const valid of [false, true]) for (const check of [false, true, "count"]) for (const warningExit0 of [false, true]) {
    it(`${api} ${check === "count" ? "counts and checks" : check ? "checks" : "preserves"} ${valid ? "valid" : "invalid"} encoded streams, warning-exit-0=${warningExit0}`, async () => {
      const input = fixture(valid), original = input.slice();
      const args = [...(warningExit0 ? ["--warning-exit-0"] : []), ...(check ? [...(check === "count" ? ["--show-npages"] : []), "--check", "in.pdf"] : ["in.pdf", "out.pdf"])];
      const files = new Map([["in.pdf", input]]);
      let result;
      if (api === "command") {
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        result = { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), original);
        if (!check) files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else result = await (api === "async" ? runQpdfCli(args, files) : runQpdfCliSync(args, files));
      assert.equal(result.exitCode, valid ? 0 : check ? 2 : warningExit0 ? 0 : 3, result.stderr);
      assert.deepEqual(input, original);
      if (valid) assert.equal(result.stderr, "");
      else { assert.match(result.stderr, /LZW/i); assert.ok(!result.stdout.includes("No syntax or stream encoding errors")); }
      if (!check) {
        const doc = PdfDocument.load(files.get("out.pdf")!);
        const stream = doc.cos.resolve(dictGet(doc.getPages()[0]!.pageDict, "Contents"));
        assert.equal(stream?.kind, "stream");
        if (stream?.kind === "stream") { assert.deepEqual(stream.rawBytes, payload); const filter = dictGet(stream.dict, "Filter"); assert.equal(filter?.kind === "name" && filter.decoded, valid ? "FlateDecode" : "LZWDecode"); }
      }
    });
  }
}

for (const check of [false, true, "count"]) {
  it(`does not turn async cancellation into a ${check === "count" ? "combined check error" : check ? "check error" : "rewrite warning"}`, async () => {
    const controller = new AbortController(), reason = new Error("cancel validation");
    const input = fixture(true), files = new Map([["in.pdf", input]]);
    const pending = runQpdfCli(check ? [...(check === "count" ? ["--show-npages"] : []), "--check", "in.pdf"] : ["in.pdf", "out.pdf"], files, undefined, controller.signal);
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
    assert.equal(files.has("out.pdf"), false);
  });
}

for (const api of ["command", "async", "sync"] as const) for (const check of [false, true]) {
  it(`${api} propagates decoder resource limits during ${check ? "check" : "rewrite"}`, async t => {
    const input = fixture(true), files = new Map([["in.pdf", input]]);
    const args = check ? ["--check", "in.pdf"] : ["in.pdf", "out.pdf"];
    if (api === "command") {
      const open = PdfRetainedDocument.open;
      t.mock.method(PdfRetainedDocument, "open", (...[source, storage, options]: Parameters<typeof open>) => open.call(PdfRetainedDocument, source, storage, { ...options, maxDecodedBytes: 8 }));
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      await assert.rejects(async () => createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() { assert.fail("resource limit reported as a diagnostic"); } } }), { code: "E_LIMIT" });
      await assert.rejects(statFusePath(fs, "/out.pdf"), { code: "ENOENT" });
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const load = PdfDocument.loadSteps;
      t.mock.method(PdfDocument, "loadSteps", (...[bytes, options]: Parameters<typeof load>) => load.call(PdfDocument, bytes, { ...options, maxDecompressedBytes: 8 }));
      if (api === "async") await assert.rejects(runQpdfCli(args, files), { code: "E_LIMIT" });
      else assert.throws(() => runQpdfCliSync(args, files), { code: "E_LIMIT" });
      assert.equal(files.has("out.pdf"), false);
    }
  });
}

for (const api of ["command", "async", "sync"] as const) for (const valid of [false, true]) for (const operation of ["check", "uncompress", "split", "preserve", "qdf", "normalize", "qdf-preserve", "qdf-compress", "preserve-qdf", "compress-qdf", "uncompress-preserve-qdf", "preserve-uncompress-qdf", "check-preserve-qdf", "normalize-preserve-qdf"] as const) for (const warningExit0 of [false, true]) {
  it(`${api} rejects invalid Flate distances without overwriting output: valid=${valid} operation=${operation} warningExit0=${warningExit0}`, async () => {
    const compressed = valid ? deflateSync(Buffer.from("q\nQ\n")) : Buffer.from(corruptFlate.payload, "base64");
    if (!valid) assert.throws(() => inflateSync(compressed), /invalid distance too far back/);
    const doc = PdfDocument.create(); doc.addPage();
    const content = doc.cos.allocateObject(cosStream(compressed, { dict: cosDict({ Filter: cosName("FlateDecode") }) }));
    dictSet(doc.getPages()[0]!.pageDict, "Contents", content);
    const input = doc.save(), original = input.slice(), existing = new TextEncoder().encode("existing output");
    const files = new Map([["in.pdf", input], ["out.pdf", existing]]);
    const preserves = operation === "preserve" || operation === "qdf-preserve" || operation === "qdf-compress" || operation === "preserve-qdf" || operation === "compress-qdf" || operation === "uncompress-preserve-qdf";
    const check = operation === "check" || operation === "check-preserve-qdf", reject = !valid && !preserves;
    const flags = {
      check: ["--check"], uncompress: ["--stream-data=uncompress"], split: ["--stream-data=uncompress", "--split-pages"], preserve: [],
      qdf: ["--qdf"], normalize: ["--normalize-content=y"],
      "qdf-preserve": ["--qdf", "--stream-data=preserve", "--normalize-content=n"],
      "qdf-compress": ["--qdf", "--compress-streams=y", "--normalize-content=n"],
      "preserve-qdf": ["--stream-data=preserve", "--normalize-content=n", "--qdf"],
      "compress-qdf": ["--compress-streams=y", "--normalize-content=n", "--qdf"],
      "uncompress-preserve-qdf": ["--stream-data=uncompress", "--stream-data=preserve", "--normalize-content=n", "--qdf"],
      "preserve-uncompress-qdf": ["--stream-data=preserve", "--stream-data=uncompress", "--normalize-content=n", "--qdf"],
      "check-preserve-qdf": ["--check", "--stream-data=preserve", "--normalize-content=n", "--qdf"],
      "normalize-preserve-qdf": ["--stream-data=preserve", "--normalize-content=y", "--qdf"]
    }[operation];
    const args = [...(warningExit0 ? ["--warning-exit-0"] : []), ...flags, "in.pdf", ...(check ? [] : ["out.pdf"])];
    let result;
    if (api === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", existing);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      result = { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), original);
      files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      if (reject) assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in.pdf", "out.pdf", "scratch"]);
    } else result = await (api === "async" ? runQpdfCli(args, files) : runQpdfCliSync(args, files));
    assert.equal(result.exitCode, reject ? 2 : 0, result.stderr);
    assert.deepEqual(input, original);
    if (reject) {
      assert.match(result.stderr, /object \d+.*FlateDecode.*invalid distance too far back/);
      assert.ok(!result.stdout.includes("No syntax or stream encoding errors"));
      assert.deepEqual(files.get("out.pdf"), existing);
      assert.deepEqual([...files.keys()], ["in.pdf", "out.pdf"]);
    } else assert.equal(result.stderr, "");
    if (preserves) {
      const saved = PdfDocument.load(files.get("out.pdf")!);
      const stream = saved.cos.resolve(dictGet(saved.getPages()[0]!.pageDict, "Contents"));
      assert.equal(stream?.kind, "stream");
      if (stream?.kind === "stream") assert.deepEqual(stream.rawBytes, new Uint8Array(compressed));
    }
  });
}
