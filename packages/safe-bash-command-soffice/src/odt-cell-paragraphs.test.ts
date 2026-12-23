import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-cell-paragraphs.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array, filter = "txt:Text:UTF8") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", filter, "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.txt"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

// Exact archives and TXT bytes from the recorded WASM conversions.
for (const sample of reference.cases) for (const filter of ["txt:Text:UTF8", "txt:Text (encoded):UTF8"]) {
  it(`preserves recorded ODT cell paragraphs: ${sample.name} (${filter})`, async () => {
    const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    assert.deepEqual(await convert(input, filter), encode(sample.expected));
  });
}

it("preserves cell paragraphs through the synchronous API and CRLF encoding", () => {
  const sample = reference.cases[1]!, input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  const files = new Map([["/input.odt", input.slice()]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8,CRLF", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode(sample.expected.replaceAll("\n", "\r\n")));
  assert.deepEqual(files.get("/input.odt"), input);
});

it("keeps empty edge paragraphs, headings, inline controls and literal content in aliased cells", async () => {
  const input = createStoredZipArchive({"content.xml": encode(`<o:document-content xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:b="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><o:body><o:text><b:table><b:table-row><b:table-cell><t:p/><t:h>Ω<t:span>&amp;😀</t:span><t:tab/>X<t:line-break/>Y</t:h><t:p></t:p></b:table-cell><b:table-cell><t:p>A<o:annotation><t:p>Hidden</t:p></o:annotation>B</t:p><t:p>C</t:p></b:table-cell></b:table-row></b:table><t:p>After</t:p></o:text></o:body></o:document-content>`)});
  const expected = encode("\uFEFF\nΩ&😀\tX\nY\n\tAB\nC\nAfter\n");
  assert.deepEqual(await convert(input), expected);
  const files = new Map([["/input.odt", input.slice()]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text:UTF8", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), expected);
});

for (const mode of ["cancel", "input-limit", "output-limit"] as const) it(`keeps cell paragraph conversion atomic on ${mode}`, async () => {
  const input = new Uint8Array(Buffer.from(reference.cases[1]!.inputBase64, "base64")), previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel cell conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 10} : mode === "input-limit" ? {maxInputBytes: input.length - 1} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort(failure);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});
