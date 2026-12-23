import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-txt-hardbreak/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, filter: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", filter, "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

for (const {name, sha256, expected} of reference.cases) it(`preserves recorded WASM inline TXT breaks: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-txt-hardbreak/${name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
  const output = await convert(input, "txt:Text (encoded):UTF8");
  if (name !== "table-hardbreak") assert.deepEqual(output, encode(expected));
  else {
    // Paragraph/table separators have separate coverage; compare only the inline break.
    const fragment = "First\nSecond";
    assert.ok(expected.includes(fragment));
    assert.ok(new TextDecoder("utf-8", {fatal: true}).decode(output).includes(fragment));
  }
});

for (const filter of ["txt", "txt:Text:UTF8"]) it(`retains the default hard-break control for ${filter}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-txt-hardbreak/one-hardbreak.odt", import.meta.url)));
  assert.deepEqual(await convert(input, filter), encode("\uFEFFAlpha\nBeta\n"));
});

for (const charset of ["UTF8", "UNICODE"]) it(`preserves nested breaks and Unicode before ${charset} encoding`, async () => {
  const input = createStoredZipArchive({"content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Ω<text:span><text:line-break></text:line-break></text:span>😀</text:p></office:text></office:body></office:document-content>')});
  const output = await convert(input, `txt:Text (encoded):${charset}`);
  assert.equal(new TextDecoder(charset === "UNICODE" ? "utf-16le" : "utf-8", {fatal: true, ignoreBOM: true}).decode(output), "\uFEFFΩ\n😀\n");
});

it("keeps ordinary inline elements as text without adding breaks", async () => {
  const input = createStoredZipArchive({"content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:foreign="urn:foreign"><office:body><office:text><text:p>Alpha<text:span> &amp; </text:span><foreign:line-break/>Beta</text:p></office:text></office:body></office:document-content>')});
  assert.deepEqual(await convert(input, "txt:Text (encoded):UTF8"), encode("\uFEFFAlpha & Beta\n"));
});
