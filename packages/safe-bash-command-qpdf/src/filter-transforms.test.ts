import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, dictGet, dictSet, encodeAscii85, encodeAsciiHex, encodeJpeg } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const plain = Uint8Array.of(113, 10, 81, 10);
// Literal nine-bit LZW codes: clear, q, LF, Q, LF, EOD.
const lzw = Uint8Array.of(128, 28, 65, 69, 16, 84, 4);
const jpeg = encodeJpeg({ width: 2, height: 1, data: new Uint8Array(8).fill(255) }, 100, "gray");
const cases = [
  ["LZWDecode", lzw, plain, "generalized"],
  ["ASCIIHexDecode", encodeAsciiHex(plain), plain, "generalized"],
  ["ASCII85Decode", encodeAscii85(plain), plain, "generalized"],
  ["RunLengthDecode", Uint8Array.of(3, ...plain, 128), plain, "specialized"],
  ["DCTDecode", jpeg, Uint8Array.of(255, 255), "all"],
  ["FlateDecode", cosStream(plain, { compress: true }).rawBytes, plain, "generalized"]
] as const;

async function rewrite(route: string, input: Uint8Array, flags: string[], exitCode = 0) {
  const args = ["in.pdf", ...flags, "out.pdf"], files = new Map([["in.pdf", input]]);
  const outputName = flags.includes("--split-pages") ? "out-1.pdf" : "out.pdf";
  if (route === "retained") {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
      assert.equal(result.exitCode, exitCode, Buffer.concat(errors).toString());
      if (exitCode === 0) assert.equal(Buffer.concat(errors).toString(), "");
      else assert.ok(Buffer.concat(errors).toString().includes("LZW"));
      files.set(outputName, await readFuseFile(fs, "/" + outputName));
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } finally { await fs.destroy(); }
  } else {
    const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, "");
    if (exitCode === 0) assert.equal(result.stderr, "");
    else assert.ok(result.stderr.includes("LZW"));
    assert.deepEqual(files.get("in.pdf"), input);
  }
  const output = PdfDocument.load(files.get(outputName)!);
  return output.getPages().map(page => {
    const stream = output.cos.resolve(dictGet(page.pageDict, "Contents"));
    assert.equal(stream?.kind, "stream");
    if (stream?.kind !== "stream") throw Error("Missing content stream");
    const filter = output.cos.resolve(dictGet(stream.dict, "Filter"));
    return { filter: filter?.kind === "name" ? filter.decoded : filter?.kind, raw: stream.rawBytes, decoded: exitCode === 0 ? output.cos.decodeStream(stream) : undefined };
  });
}

// qpdf 11.9.1 --decode-level contract: generalized -> Flate, specialized adds
// RunLength, all adds DCT. Existing Flate payloads are retained unless requested.
for (const route of ["async", "retained"]) for (const level of ["none", "generalized", "specialized", "all"]) for (const mode of ["compress", "uncompress"]) {
  it(`${route}: ${mode} honors ${level} filter policy`, async () => {
    const doc = PdfDocument.create();
    for (const [filter, bytes] of cases) dictSet(doc.addPage().pageDict, "Contents", doc.cos.allocateObject(cosStream(bytes, { dict: cosDict({ Filter: cosName(filter) }) })));
    const results = await rewrite(route, doc.save(), ["--stream-data=" + mode, "--decode-level=" + level]);
    for (let index = 0; index < cases.length; index++) {
      const [filter, bytes, decoded, minimum] = cases[index]!;
      const eligible = ["none", "generalized", "specialized", "all"].indexOf(level) >= ["none", "generalized", "specialized", "all"].indexOf(minimum);
      const result = results[index]!;
      const transformed = eligible && (mode === "uncompress" || filter !== "FlateDecode");
      assert.deepEqual(result.filter, transformed ? mode === "compress" ? "FlateDecode" : undefined : filter, filter);
      if (transformed) assert.deepEqual(result.decoded, decoded, filter);
      else assert.deepEqual(result.raw, bytes, filter);
    }
  });
}

for (const route of ["sync", "retained"]) for (const terminal of ["ASCII85Decode", "FlateDecode"]) it(`${route}: default compression decodes indirect ASCII/${terminal} filter chains`, async () => {
  const doc = PdfDocument.create();
  const filter = doc.cos.allocateObject(cosArray([doc.cos.allocateObject(cosName("ASCIIHexDecode")), cosName(terminal)]));
  dictSet(doc.addPage().pageDict, "Contents", doc.cos.allocateObject(cosStream(encodeAsciiHex(terminal === "ASCII85Decode" ? encodeAscii85(plain) : cosStream(plain, { compress: true }).rawBytes), { dict: cosDict({ Filter: filter }) })));
  const [result] = await rewrite(route, doc.save(), []);
  assert.equal(result!.filter, "FlateDecode"); assert.deepEqual(result!.decoded, plain);
});

for (const route of ["sync", "retained"]) it(`${route}: split outputs decode JPEG samples at level all`, async () => {
  const doc = PdfDocument.create();
  dictSet(doc.addPage().pageDict, "Contents", doc.cos.allocateObject(cosStream(jpeg, { dict: cosDict({ Filter: cosName("DCTDecode") }) })));
  const [result] = await rewrite(route, doc.save(), ["--stream-data=uncompress", "--decode-level=all", "--split-pages"]);
  assert.equal(result!.filter, undefined); assert.deepEqual(result!.raw, Uint8Array.of(255, 255));
});

it("retained: split compression preserves invalid LZW bytes with a warning", async () => {
  const doc = PdfDocument.create(), bytes = cosStream(plain, { compress: true }).rawBytes;
  dictSet(doc.addPage().pageDict, "Contents", doc.cos.allocateObject(cosStream(bytes, { dict: cosDict({ Filter: cosName("LZWDecode") }) })));
  const [result] = await rewrite("retained", doc.save(), ["--split-pages"], 3);
  assert.equal(result!.filter, "LZWDecode"); assert.deepEqual(result!.raw, bytes);
});
