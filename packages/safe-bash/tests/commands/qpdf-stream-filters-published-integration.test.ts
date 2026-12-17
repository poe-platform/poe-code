import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosDict, cosName, cosStream, dictGet, dictSet, encodeAsciiHex, encodeJpeg } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands } from "../../src/index.js";

for (const jpeg of [false, true]) test(`published qpdf transforms ${jpeg ? "JPEG at level all" : "ASCII with default compression"} through Shell`, async () => {
  const plain = Uint8Array.of(255, 255), doc = PdfDocument.create();
  const encoded = jpeg ? encodeJpeg({ width: 2, height: 1, data: new Uint8Array(8).fill(255) }, 100, "gray") : encodeAsciiHex(plain);
  dictSet(doc.addPage().pageDict, "Contents", doc.cos.allocateObject(cosStream(encoded, { dict: cosDict({ Filter: cosName(jpeg ? "DCTDecode" : "ASCIIHexDecode") }) })));
  const input = doc.save(), fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    await writeFuseFile(fs, "/input.pdf", input);
    const result = await shell.exec(`qpdf /input.pdf ${jpeg ? "--stream-data=uncompress --decode-level=all " : ""}/output.pdf`);
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    const output = PdfDocument.load(await readFuseFile(fs, "/output.pdf"));
    const stream = output.cos.resolve(dictGet(output.getPages()[0]!.pageDict, "Contents"));
    assert.equal(stream?.kind, "stream"); if (stream?.kind !== "stream") throw Error("Missing stream");
    const filter = dictGet(stream.dict, "Filter");
    assert.equal(filter?.kind === "name" ? filter.decoded : undefined, jpeg ? undefined : "FlateDecode");
    assert.deepEqual(output.cos.decodeStream(stream), plain);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
