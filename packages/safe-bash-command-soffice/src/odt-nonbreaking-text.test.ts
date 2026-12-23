import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-nonbreaking-text.json" with {type: "json"};

async function convert(xml: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(xml)});
  const original = input.slice();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", `txt:${filter}:UTF8`, "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

for (const filter of ["Text", "Text (encoded)"]) for (const sample of reference.cases)
it(`preserves recorded ODT nonbreaking text through ${filter}: ${sample.name}`, async () => {
  assert.equal(Buffer.from(await convert(sample.xml, filter)).toString("hex"), sample.expectedHex);
});

it("retains nonbreaking characters across spans and storage chunks alongside ASCII normalization and explicit controls", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const text = "x".repeat(16382) + "\u202f\u00a0";
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p> \t\r\n<text:span>\u00a0${text}</text:span><text:tab/>C<text:line-break/>\u202f \t</text:p><text:p>\u202f\u202f</text:p></office:text></office:body></office:document-content>`;
  assert.deepEqual(await convert(xml, "Text"), new TextEncoder().encode(`\uFEFF\u00a0${text}\tC\n\u202f\n\u202f\u202f\n`));
});
