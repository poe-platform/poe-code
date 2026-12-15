import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded from @matbee/libreoffice-converter 2.7.2 (b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
// Each style-chain output matches its renderer's direct plain/emboss/imprint control.
const reference = JSON.parse(await readFile(new URL("./fixtures/docx-relief-basedon/wasm.json", import.meta.url), "utf8")) as {
  cases: Record<string, string>; glyphs: [string, number, number, number][];
};
for (const route of ["command", "sync"] as const)
for (const [name, mode] of Object.entries(reference.cases))
it(`resolves basedOn relief ${name} as ${mode} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-relief-basedon/${name}.docx`, import.meta.url)));
  check(await convert(input, route), mode);
});
for (const route of ["file", "async"] as const)
it(`keeps repeated emboss enabled in a character basedOn chain (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-relief-basedon/character-emboss-emboss1.docx", import.meta.url)));
  check(await convert(input, route), "emboss");
});

for (const route of ["command", "sync"] as const)
for (const layer of ["paragraph", "character"])
for (const value of [0, 1])
it(`direct imprint=${value} replaces a resolved ${layer} relief chain (${route})`, async () => {
  const source = await readFile(new URL(`./fixtures/docx-relief-basedon/${layer}-emboss-emboss1.docx`, import.meta.url));
  const entries = Object.fromEntries(readZipArchiveEntries(source));
  const document = new TextDecoder().decode(entries["word/document.xml"]);
  entries["word/document.xml"] = new TextEncoder().encode(document.replace("</w:rPr>", `<w:imprint w:val="${value}"/></w:rPr>`));
  check(await convert(createStoredZipArchive(entries), route), value ? "imprint" : "plain");
});

for (const route of ["command", "sync"] as const)
for (const paragraph of ["emboss", "imprint"])
for (const character of ["emboss", "imprint"])
it(`applies a resolved ${character} character chain over paragraph ${paragraph} (${route})`, async () => {
  const source = await readFile(new URL(`./fixtures/docx-relief-basedon/character-${character}-${character}1.docx`, import.meta.url));
  const entries = Object.fromEntries(readZipArchiveEntries(source));
  const styles = new TextDecoder().decode(entries["word/styles.xml"]);
  entries["word/styles.xml"] = new TextEncoder().encode(styles.replace('<w:basedOn w:val="Normal"/><w:rPr/>', `<w:basedOn w:val="Normal"/><w:rPr><w:${paragraph}/></w:rPr>`));
  check(await convert(createStoredZipArchive(entries), route), paragraph === character ? "plain" : character);
});

for (const failure of ["none", "storage failure", "cancel publication", "output limit"] as const)
it(`basedOn relief conversion preserves bounded storage and atomic output: ${failure}`, async () => {
  const source = await readFile(new URL("./fixtures/docx-relief-basedon/character-emboss-emboss1.docx", import.meta.url));
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const original = input.slice(), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384, "bounded backing writes");
        if (++writes === 8 && failure === "storage failure") throw stopped;
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        largest = Math.max(largest, bytes.length);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const run = () => runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "none") {
      assert.equal((await run()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(run, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0 && writes > 0); assert.equal(closed, created); assert.equal(scratch.size, 0);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    else check(PdfDocument.load(await readFuseFile(fs, "/input.pdf")), "emboss");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

function check(pdf: PdfDocument, mode: string) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(display.glyphs.filter(g => g.actualText !== "").map(g => g.unicode).join(""), "Mix Ab12");
  for (const [i, glyph] of display.glyphs.filter(g => g.actualText !== "").entries()) {
    const [, size, x, y] = reference.glyphs[i]!;
    assert.equal(glyph.fontSize, size);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.11, `glyph ${i} x`);
    assert.ok(Math.abs(page.height - glyph.baselineY - y) < 0.001, `glyph ${i} baseline`);
  }
  const painted = display.glyphs.filter(g => g.actualText !== "" && g.unicode !== " ");
  assert.equal(display.paths.length, 0);
  const shadows = display.glyphs.filter(g => g.actualText === "");
  assert.equal(shadows.length, mode === "plain" ? 0 : painted.length);
  for (const glyph of painted) {
    const color = mode === "plain" ? 0 : 1;
    assert.deepEqual(glyph.color, {r: color, g: color, b: color});
  }
  for (const [i, shadow] of shadows.entries()) {
    const glyph = painted[i]!, offset = mode === "emboss" ? 0.3 : -0.3;
    assert.deepEqual(shadow.color, {r: 0, g: 0, b: 0});
    assert.equal(shadow.charCode, glyph.charCode);
    assert.ok(Math.abs(shadow.matrix[4] - glyph.matrix[4] - offset) < 0.001);
    assert.ok(Math.abs(shadow.baselineY - glyph.baselineY + offset) < 0.001);
    assert.ok(display.operations!.findIndex(op => op.value === shadow) < display.operations!.findIndex(op => op.value === glyph));
  }
}
