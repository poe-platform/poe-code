import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(body: string | Uint8Array) {
  const input = typeof body !== "string" ? body : createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`)});
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
}

for (const [body, expected] of [
  ['Alpha<text:s text:c="3"/>Beta', "Alpha   Beta"],
  ['Alpha<text:s/><text:s text:c="2"/>Beta', "Alpha   Beta"],
  ['Alpha <text:s/> Beta', "Alpha   Beta"],
  ['<text:s text:c="2"/>Alpha<text:s/>', "  Alpha "],
] as const) it(`preserves counted ODT spaces: ${body}`, async () => {
  const glyphs = await convert(body);
  assert.equal(glyphs.map(g => g.unicode).join(""), expected);
  const beta = glyphs.find(g => g.unicode === "B");
  if (beta) assert.ok(Math.abs(beta.matrix[4] - glyphs[0]!.matrix[4] - measureStandard14TextWidth("Alpha   ", "Helvetica", 11)) < 0.002);
});

it("uses styled space advances between ordinary runs", async () => {
  const glyphs = await convert('A<text:span text:style-name="Bold">B<text:s text:c="3"/>C</text:span>D');
  assert.equal(glyphs.map(g => g.unicode).join(""), "AB   CD");
  assert.ok(glyphs.slice(1, 6).every(g => g.fontName === "Helvetica-Bold"));
  assert.equal(glyphs[6]!.fontName, "Helvetica");
});

it("retains long counted spaces in bounded storage chunks and honors cancellation", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { toByteSource } = await import("safe-bash-contracts");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  for (const cancel of [false, true]) {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
    const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
    const xml = await openRetainedXml(toByteSource('<office><text:p>A<text:s text:c="32769"/>B</text:p></office>'), {signal, workingStorage: {fs, directory: "/"}});
    const blocks = new RetainedOfficeBlocks(storage, signal);
    const original = storage.write.bind(storage);
    let chunks = 0;
    storage.write = async (position, bytes) => {
      assert.ok(bytes.length <= 16384);
      if (bytes.length === 16384 && bytes.every(byte => byte === 32)) {
        chunks++;
        if (cancel) controller.abort(new Error("stop spaces"));
      }
      return original(position, bytes);
    };
    try {
      const operation = retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
      if (cancel) await assert.rejects(operation, /stop spaces/);
      else {
        await operation;
        let text = "";
        for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) text += new TextDecoder().decode(bytes);
        assert.equal(text, "A" + " ".repeat(32769) + "B");
        assert.ok(chunks >= 2);
      }
    } finally { await xml.close(); await storage.close(); }
  }
});


it("preserves the supplied counted-space reproduction", async () => {
  const glyphs = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-spaces.odt", import.meta.url))));
  assert.equal(glyphs.map(g => g.unicode).join(""), "Alpha   Beta");
});

it("leaves source and existing PDF untouched when counted-space output exceeds its budget", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office><text:p>Alpha<text:s text:c="3"/>Beta</text:p></office>')});
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, limits: {maxOutputBytes: 100}, stdout: {async write() {}}, stderr: {async write() {}}}), RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
