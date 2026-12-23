import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-txt-namespaces/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-txt-namespaces/${name}.odt`, import.meta.url)));
async function convert(input: Uint8Array, filter = "txt") {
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

for (const {name, odtSHA256, expected} of reference.cases) it(`matches recorded WASM TXT namespace boundaries: ${name}`, async () => {
  const input = fixture(name);
  assert.equal(createHash("sha256").update(input).digest("hex"), odtSHA256);
  assert.deepEqual(await convert(input), encode(expected));
});
it("preserves alias boundaries with an explicit UTF8 filter", async () => {
  assert.deepEqual(await convert(fixture("hardbreak-alias"), "txt:Text:UTF8"), encode("\uFEFFAlpha\nBeta\nGamma\n"));
});
for (const name of ["paragraphs-alias", "empty-alias", "hardbreak-alias"]) it(`preserves namespace boundaries through the synchronous API: ${name}`, () => {
  const input = fixture(name), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", "txt", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  const expected = reference.cases.find(value => value.name === name)!.expected;
  assert.deepEqual(files.get("/input.txt"), encode(expected));
});
it("resolves default, local and rebound namespaces without treating foreign names as ODF", async () => {
  const input = createStoredZipArchive({"content.xml": encode(`<o:document-content xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:foreign"><o:body><o:text><h xmlns="urn:oasis:names:tc:opendocument:xmlns:text:1.0">Ω<line-break/>😀</h><t:p xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0">A<text:line-break/>B<t:s t:c="2"/>C<t:tab/>D</t:p><text:p xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"/><p xmlns="urn:oasis:names:tc:opendocument:xmlns:text:1.0">End</p></o:text></o:body></o:document-content>`)});
  assert.deepEqual(await convert(input), encode("\uFEFFΩ\n😀\nAB  C\tD\n\nEnd\n"));
});

for (const mode of ["output-limit", "cancel"] as const) it(`preserves alias input and prior output on ${mode}`, async () => {
  const input = fixture("alias"), previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel namespace conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt", "/input.odt"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});
