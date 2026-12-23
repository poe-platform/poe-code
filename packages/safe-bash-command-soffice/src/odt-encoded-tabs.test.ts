import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-encoded-tabs.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array, filter = "txt:Text (encoded):UTF8") {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", filter, "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.txt"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

// Exact archives and output bytes from the recorded WASM conversion.
for (const sample of reference.cases) {
  for (const filter of ["txt:Text (encoded):UTF8", "txt:Text:UTF8"]) it(`preserves recorded ODT ${sample.name} text (${filter})`, async () => {
    const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    assert.deepEqual(await convert(input, filter), encode(sample.expected));
  });
}

const document = (body: string) => createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
it("preserves repeated, nested, edge and tab-only content without adding line boundaries", async () => {
  const input = document("<text:p><text:tab/>Alpha<text:span><text:tab/><text:tab/></text:span>Beta &amp; &lt;text:tab/&gt;<text:tab/></text:p><text:p><text:tab/></text:p><text:h><text:tab/>Heading<text:tab></text:tab></text:h>");
  assert.deepEqual(await convert(input), encode("\uFEFF\tAlpha\t\tBeta & <text:tab/>\t\n\t\n\tHeading\t\n"));
});
it("keeps tabs through synchronous encoding with CRLF line endings", () => {
  const input = document("<text:p><text:tab/>Alpha<text:tab/>Beta<text:tab/></text:p>"), files = new Map([["/input.odt", input.slice()]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8,CRLF", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode("\uFEFF\tAlpha\tBeta\t\r\n"));
  assert.deepEqual(files.get("/input.odt"), input);
});

for (const mode of ["cancel", "input-limit", "output-limit"] as const) it(`keeps encoded ODT tab output atomic on ${mode}`, async () => {
  const input = new Uint8Array(Buffer.from(reference.cases[1]!.inputBase64, "base64")), previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 10} : mode === "input-limit" ? {maxInputBytes: input.length - 1} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});
