import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument, cosName, dictGet, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands, toByteSource } from "../../src/index.js";
import { createQpdfCommand } from "../../src/commands/qpdf/index.js";

// Independent PDF 2.0 input with a UTF-8 BOM annotation string (Café 🚀).
const input = readFileSync(new URL("../fixtures/qpdf-json-version.pdf", import.meta.url));
const original = PdfDocument.load(input);
const pixels = original.renderPageToPng(0);

function verify(bytes: Uint8Array, version: string) {
  const output = PdfDocument.load(bytes);
  const override = dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Version");
  assert.equal(Math.max(Number(output.version), override?.kind === "name" ? Number(override.decoded) : 0), Number(version));
  assert.equal(Buffer.from(bytes.subarray(0, 8)).toString(), `%PDF-${output.version}`);
  assert.equal(output.getPageCount(), 1);
  assert.deepEqual(output.getPage(0).getContentAst(), original.getPage(0).getContentAst());
  assert.deepEqual(output.renderPageToPng(0), pixels);
  const annotations = output.cos.resolveArray(dictGet(output.getPage(0).dict, "Annots"));
  assert.equal(annotations?.items.length, 1);
  const annotation = output.cos.resolveDict(annotations!.items[0]);
  const contents = annotation && dictGet(annotation, "Contents");
  assert.equal(contents?.kind, "string");
  if (contents?.kind === "string") assert.equal(Buffer.from(contents.bytes).toString("hex"), "efbbbf436166c3a920f09f9a80");
}

for (const source of ["header", "catalog"]) test(`bundled qpdf JSON updates preserve the ${source} PDF version`, async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    let bytes: Uint8Array = input;
    if (source === "catalog") {
      const document = PdfDocument.load(input);
      document.setVersion("1.7");
      dictSet(document.cos.resolveDict(document.cos.rootRef)!, "Version", cosName("2.0"));
      bytes = document.save();
    }
    await writeFuseFile(fs, "/input.pdf", bytes);
    await writeFuseFile(fs, "/empty.json", new TextEncoder().encode('{"qpdf":[{"jsonversion":2},{}]}'));
    const exported = await shell.exec("qpdf --json-output --json-stream-data=inline /input.pdf /full.json");
    assert.equal(exported.exitCode, 0, exported.stderr);
    assert.equal(exported.stderr, "");
    const full = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/full.json")));
    // Binary JSON strings preserve the original encoding; u: strings ask QPDF to re-encode Unicode.
    for (const object of Object.values(full.qpdf[1]) as { value?: Record<string, unknown> }[]) {
      if (object.value?.["/Subtype"] === "/Text") object.value["/Contents"] = "b:efbbbf436166c3a920f09f9a80";
    }
    await writeFuseFile(fs, "/full.json", new TextEncoder().encode(JSON.stringify(full)));
    for (const mode of ["rewrite", "empty", "full"]) {
      const flags = mode === "rewrite" ? [""] : ["", "--min-version=1.7", "--min-version=2.0", "--force-version=2.0", "--force-version=1.7"];
      for (const flag of flags) {
        const result = await shell.exec(`qpdf /input.pdf ${mode === "rewrite" ? "" : `--update-from-json=/${mode}.json`} ${flag} /output.pdf`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
        const output = await readFuseFile(fs, "/output.pdf");
        // Upstream forces the header while retaining an existing catalog /Version override.
        if (flag === "--force-version=1.7") assert.equal(Buffer.from(output.subarray(0, 8)).toString(), "%PDF-1.7");
        verify(output, source === "header" && flag === "--force-version=1.7" ? "1.7" : "2.0");
      }
    }
    const errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({
      command: "qpdf", args: ["/input.pdf", "--update-from-json=/empty.json", "--min-version=1.7", "/direct.pdf"],
      fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(5000),
      stdout: { async write() { assert.fail("Unexpected stdout"); } },
      stderr: { async write(chunk) { errors.push(chunk.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(errors).toString(), "");
    verify(await readFuseFile(fs, "/direct.pdf"), "2.0");
    assert.ok(Buffer.from(await readFuseFile(fs, "/input.pdf")).equals(bytes));
  } finally { await shell.dispose(); await fs.destroy(); }
});
