import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictGet, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands, toByteSource } from "../../src/index.js";
import { createQpdfCommand } from "../../src/commands/qpdf/index.js";

test("qpdf JSON updates preserve supplied decimal precision through shell and command APIs", async () => {
  const decimals = ["0.00048828125", "-0.123456789012345", "0.00000001", "123456789.12345678", "0.000000000001"];
  const document = PdfDocument.create();
  const page = document.addPage();
  const matrix = ["0.00048828125", "0", "0", "0.00048828125", "0", "0"];
  dictSet(page.pageDict, "Resources", cosDict({
    Font: cosDict({ F1: cosDict({
      Type: cosName("Font"), Subtype: cosName("Type3"),
      FontMatrix: cosArray(matrix.map(raw => cosNumber(Number(raw), raw)))
    }) })
  }));
  dictSet(page.pageDict, "Precision", cosArray(decimals.map(raw => cosNumber(Number(raw), raw))));
  const input = document.save();
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(qpdfCommands());
  try {
    await writeFuseFile(fs, "/input.pdf", input);
    for (const command of [
      "qpdf /input.pdf /rewrite.pdf",
      "qpdf --json --json-stream-data=inline /input.pdf > /inline.json",
      "qpdf --update-from-json=/inline.json /input.pdf /roundtrip.pdf"
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
    const exported = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/inline.json")));
    const exportedPage = exported.qpdf[1][`obj:${exported.pages[0].object}`].value;
    assert.deepEqual(exportedPage["/Precision"], decimals.map(Number));
    assert.deepEqual(exportedPage["/Resources"]["/Font"]["/F1"]["/FontMatrix"], matrix.map(Number));

    const stderr: Uint8Array[] = [];
    const direct = await createQpdfCommand().execute({
      command: "qpdf", args: ["--update-from-json=/inline.json", "/input.pdf", "/direct.pdf"],
      fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(5000),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    assert.equal(direct.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), "");

    for (const path of ["/rewrite.pdf", "/roundtrip.pdf", "/direct.pdf"]) {
      const output = PdfDocument.load(await readFuseFile(fs, path));
      const outputPage = output.getPages()[0]!;
      const precision = output.cos.resolveArray(dictGet(outputPage.pageDict, "Precision"))!;
      const resources = output.cos.resolveDict(dictGet(outputPage.pageDict, "Resources"))!;
      const fonts = output.cos.resolveDict(dictGet(resources, "Font"))!;
      const font = output.cos.resolveDict(dictGet(fonts, "F1"))!;
      const fontMatrix = output.cos.resolveArray(dictGet(font, "FontMatrix"))!;
      for (const [nodes, expected] of [[precision.items, decimals], [fontMatrix.items, matrix]] as const) {
        assert.equal(nodes.length, expected.length, path);
        nodes.forEach((node, index) => {
          assert.equal(node.kind, "number", path);
          if (node.kind !== "number") throw new Error("Expected PDF number");
          assert.equal(node.value, Number(expected[index]), path);
          assert.match(node.raw, /^[+-]?(?:\d+\.?\d*|\.\d+)$/, "PDF numbers must use decimal syntax");
          assert.equal(Number(node.raw), Number(expected[index]), path);
        });
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
