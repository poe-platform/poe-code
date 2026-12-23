import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-next-page/reference.json" with {type: "json"};

async function input(name: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/odt-next-page/${name}.odt`, import.meta.url)));
}
async function convert(source: Uint8Array, format: string, route: "command" | "file" | "async" = "command") {
  const extension = format.split(":")[0]!, args = ["--headless", "--convert-to", format, "/input.odt"];
  if (route === "async") {
    const files = new Map([["/input.odt", source.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), source);
    assert.deepEqual([...files.keys()], ["/input.odt", `/input.${extension}`]);
    return files.get(`/input.${extension}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${extension}`]);
    return await readFuseFile(fs, `/input.${extension}`);
  } finally {await fs.destroy();}
}
function checkPdf(bytes: Uint8Array, expected: {text: string; size: number[]}[]) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, expected.length);
  for (const [index, value] of expected.entries()) {
    const page = pdf.getPage(index);
    assert.deepEqual([page.width, page.height], value.size);
    // Story placement has an independent reading-order difference in the recording.
    assert.deepEqual(page.extractText().trim().split("\n").filter(Boolean).sort(), value.text.trim().split("\n").filter(Boolean).sort());
  }
}
for (const [name, expected] of Object.entries(reference.cases)) {
  it(`matches recorded WASM next-page semantics and controls: ${name}`, async () => {
    const source = await input(name);
    assert.equal(createHash("sha256").update(source).digest("hex"), expected.sha256);
    checkPdf(await convert(source, "pdf"), expected.pages);
    if ("txt" in expected) assert.deepEqual(await convert(source, "txt:Text:UTF8"), new TextEncoder().encode(expected.txt));
  });
}
for (const route of ["file", "async"] as const) it(`evaluates next-page fields through ${route}`, async () => {
  const source = await input("next");
  checkPdf(await convert(source, "pdf", route), reference.cases.next.pages);
  assert.deepEqual(await convert(source, "txt:Text:UTF8", route), new TextEncoder().encode(reference.cases.next.txt));
});
it("retains physical next-page boundaries before PDF page selection", async () => {
  const source = await input("next");
  checkPdf(await convert(source, 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"3,1"}}'), [reference.cases.next.pages[2]!, reference.cases.next.pages[0]!]);
});
for (const name of ["next", "story-next"]) for (const format of ["pdf", "txt:Text:UTF8"]) it(`sync ${name} ${format} fails without publishing stale fields`, async () => {
  const source = await input(name), previous = Uint8Array.of(1, 2, 3), path = `/input.${format.split(":")[0]}`;
  const files = new Map([["/input.odt", source], [path, previous]]);
  const result = runSofficeCliSync(["--convert-to", format, "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /asynchronous runSofficeCli API/);
  assert.deepEqual([...files], [["/input.odt", source], [path, previous]]);
});
for (const format of ["pdf", "txt"] as const) for (const mode of ["cancel", "output-limit"] as const) it(`keeps next-page ${format} output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel next-page conversion");
  const source = await input("next"), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odt", source);
    await writeFuseFile(fs, `/input.${format}`, previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", format === "txt" ? "txt:Text:UTF8" : "pdf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort(failure);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`]);
  } finally {await fs.destroy();}
});
