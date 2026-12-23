import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-encoded-bullets.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
// Ignore only leading ASCII spaces: indentation is a separate TXT behavior.
// Keep the recorded BOM, list labels, ordinary body text and paragraph endings.
function withoutIndent(bytes: Uint8Array) {
  return new TextDecoder("utf-8", {ignoreBOM: true}).decode(bytes).split("\n").map(line => {
    const start = line.startsWith("\uFEFF") ? 1 : 0;
    let end = start;
    while (line[end] === " ") end++;
    return line.slice(0, start) + line.slice(end);
  }).join("\n");
}
const samples = reference.cases.map(sample => ({...sample, name: sample.input, text: sample.expected,
  input: new Uint8Array(readFileSync(new URL(`./fixtures/${sample.input}`, import.meta.url)))}));

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", format = "txt:Text:UTF8") {
  const original = input.slice(), args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
  const outputPath = `/output/input.${format.split(":")[0]}`;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return files.get(outputPath)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return await readFuseFile(fs, outputPath);
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync"] as const) for (const sample of samples) {
  it(`matches recorded WASM TXT bullet depth: ${sample.name} (${route})`, async () => {
    assert.equal(hash(sample.input), sample.inputSHA256);
    assert.equal(withoutIndent(await convert(sample.input, route)), withoutIndent(encode(sample.text)));
  });
}
for (const route of ["file", "async"] as const) it(`normalizes nested bullets through the ${route} API`, async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const sample = samples[1]!;
  assert.equal(withoutIndent(await convert(sample.input, route)), withoutIndent(encode(sample.text)));
});
for (const route of ["command", "sync"] as const) it(`normalizes nested bullets in encoded TXT (${route})`, async () => {
  const sample = samples[1]!;
  assert.equal(withoutIndent(await convert(sample.input, route, "txt:Text (encoded):UTF8")), withoutIndent(encode(sample.text)));
});
for (const route of ["command", "sync"] as const) it(`preserves authored nested PDF bullets (${route})`, async () => {
  const pdf = PdfDocument.load(await convert(samples[1]!.input, route, "pdf"));
  const text = pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(text.split("•").length - 1, 4);
  assert.ok(!text.includes("◦"));
});
it("preserves the original DOCX bytes and nested HTML lists", async () => {
  const input = samples[1]!.input;
  assert.deepEqual(await convert(input, "command", "docx"), input);
  const html = new TextDecoder().decode(await convert(input, "command", "html"));
  assert.equal(html.split("<ul>").length - 1, 2);
  assert.ok(html.includes("Nested first"));
  assert.ok(!html.includes("◦"));
});

for (const mode of ["cancel", "input-limit", "output-limit"] as const) it(`keeps standard TXT bullets atomic on ${mode}`, async () => {
  const input = samples[1]!.input, previous = encode("previous TXT"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), failure = new Error("cancel bullet conversion");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text:UTF8", "/input.docx"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 10} : mode === "input-limit" ? {maxInputBytes: input.length - 1} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort(failure);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await fs.destroy();}
});
