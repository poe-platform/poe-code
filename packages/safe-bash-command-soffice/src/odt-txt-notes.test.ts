import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-txt-notes/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-txt-notes/${name}.odt`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "command") {
  const args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.odt"], original = input.slice();
  if (route === "bytes") {
    const files = new Map([["/input.odt", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    return files.get("/output/input.txt");
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.txt"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

// Exact source documents and TXT bytes recorded with the WASM oracle in reference.json.
for (const {name, odtSHA256, expected} of reference.cases) it(`matches recorded ODT TXT notes: ${name}`, async () => {
  const input = fixture(name);
  assert.equal(createHash("sha256").update(input).digest("hex"), odtSHA256);
  assert.deepEqual(await convert(input), encode(expected));
});
for (const route of ["file", "bytes"] as const) it(`retains citations and following text through ${route}`, async () => {
  const {name, expected} = reference.cases.find(value => value.name === "endnote-pair")!;
  assert.deepEqual(await convert(fixture(name), route), encode(expected));
});
for (const {name, expected} of reference.cases) it(`retains ODT TXT note text through the synchronous API: ${name}`, () => {
  const input = fixture(name), files = new Map([["/input.odt", input.slice()]]);
  const result = runSofficeCliSync(["--convert-to", "txt", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  // The synchronous renderer separates ordinary paragraphs with blank lines.
  assert.equal(new TextDecoder().decode(files.get("/input.txt")).split("\n\n").join("\n"), expected.slice(1));
});
it("skips nested and empty note bodies without losing adjacent notes or whitespace", async () => {
  const note = (label: string, body: string) => `<text:note text:note-class="footnote"><text:note-citation>${label}</text:note-citation>${body}</text:note>`;
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Before ${note("1", `<text:note-body><text:p>${"hidden ".repeat(3000)}<text:span>nested</text:span><text:s/></text:p><text:p>second</text:p></text:note-body>`)}${note("2", "<text:note-body/>")} after &amp; Ω.</text:p><text:p>Next.</text:p></office:text></office:body></office:document-content>`)});
  assert.deepEqual(await convert(input), encode("\uFEFFBefore 12 after & Ω.\nNext.\n"));
});
for (const mode of ["input-limit", "output-limit", "cancel"] as const) it(`preserves files and cleans up ODT TXT notes on ${mode}`, async () => {
  const input = fixture("footnote-pair"), previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel note conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt", "/input.odt"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 10} : mode === "input-limit" ? {maxInputBytes: input.length - 1} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});
