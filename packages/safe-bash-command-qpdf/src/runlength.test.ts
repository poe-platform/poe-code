import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const route of ["buffered", "sync", "retained"]) it(`${route}: honors RunLength decode levels in ordinary and split output`, async () => {
  const plain = new Uint8Array([113, 13, 10, 81]), normalized = new Uint8Array([113, 10, 81]);
  const runLength = new Uint8Array([3, 113, 13, 10, 81, 128]);
  const chain = cosStream(runLength, { compress: true }).rawBytes, flate = cosStream(plain, { compress: true }).rawBytes;
  const document = PdfDocument.create();
  for (const [bytes, filter] of [
    [runLength, cosName("RunLengthDecode")], [runLength, cosName("RL")],
    [chain, cosArray([cosName("FlateDecode"), cosName("RunLengthDecode")])], [flate, cosName("FlateDecode")]
  ] as const) dictSet(document.addPage().pageDict, "Contents", document.cos.allocateObject(cosStream(bytes, { dict: cosDict({ Filter: filter }) })));
  const input = document.save();
  // Payloads recorded with native QPDF 12.4.2; restricted chains remain entirely encoded.
  for (const [flags, expected] of [
    [["--stream-data=uncompress"], [runLength, runLength, chain, plain]],
    [["--stream-data=uncompress", "--decode-level=none"], [runLength, runLength, chain, flate]],
    [["--stream-data=uncompress", "--decode-level=generalized"], [runLength, runLength, chain, plain]],
    [["--stream-data=uncompress", "--decode-level=specialized"], [plain, plain, plain, plain]],
    [["--stream-data=uncompress", "--decode-level=all"], [plain, plain, plain, plain]],
    [["--stream-data=uncompress", "--normalize-content=y", "--decode-level=none"], [runLength, runLength, chain, normalized]],
    [["--qdf", "--decode-level=generalized"], [runLength, runLength, chain, normalized]],
    [["--split-pages", "--stream-data=uncompress", "--decode-level=generalized"], [runLength, runLength, chain, plain]],
    [["--split-pages", "--qdf", "--decode-level=specialized"], [normalized, normalized, normalized, normalized]]
  ] as const) {
    const args = ["in.pdf", ...flags, "out.pdf"], files = new Map([["in.pdf", input]]);
    const names = flags.some(flag => flag === "--split-pages") ? ["out-1.pdf", "out-2.pdf", "out-3.pdf", "out-4.pdf"] : ["out.pdf"];
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args);
        const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
        assert.equal(result.exitCode, 0);
        for (const name of names) files.set(name, await readFuseFile(fs, `/${name}`));
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } finally { await fs.destroy(); }
    } else {
      const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
    }
    let actualIndex = 0;
    const actual = names.flatMap(name => {
      const output = PdfDocument.load(files.get(name)!);
      return output.getPages().map(page => {
        const content = output.cos.resolve(dictGet(page.pageDict, "Contents"));
        const stream = content?.kind === "array" ? output.cos.resolve(content.items[0]) : content;
        if (stream?.kind !== "stream") assert.fail("Missing stream");
        assert.deepEqual(output.cos.decodeStream(stream), expected[actualIndex++] === normalized ? normalized : plain);
        return stream.rawBytes;
      });
    });
    assert.deepEqual(actual, expected, flags.join(" "));
    assert.deepEqual(files.get("in.pdf"), input);
  }
});
