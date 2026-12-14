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
const reference = JSON.parse(await readFile(new URL("./fixtures/docx-body-case-precedence/wasm.json", import.meta.url), "utf8")) as {
  cases: Record<string, string>; glyphs: Record<string, [string, number, number, number][]>;
};
for (const route of ["command", "sync"] as const)
for (const [name, mode] of Object.entries(reference.cases))
it(`resolves body case ${name} as ${mode} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-case-precedence/body-mode-cross-next-case-${name}.docx`, import.meta.url)));
  check(await convert(input, route), reference.glyphs[mode]!);
});

for (const route of ["file", "async"] as const)
it(`replaces paragraph caps with character small caps (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-body-case-precedence/body-mode-cross-next-case-caps-smallCaps1-character.docx", import.meta.url)));
  check(await convert(input, route), reference.glyphs.smallCaps!);
});

// The basedOn chain is resolved before the separate paragraph/character layers.
// Same recorded WASM build as above; one nearest authored mode, including resets.
const chains = JSON.parse(await readFile(new URL("./fixtures/docx-case-basedon/wasm.json", import.meta.url), "utf8")) as typeof reference;
for (const route of ["command", "sync"] as const)
for (const [name, mode] of Object.entries(chains.cases))
it(`resolves basedOn case ${name} as ${mode} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-case-basedon/${name}.docx`, import.meta.url)));
  check(await convert(input, route), chains.glyphs[mode]!);
});
for (const route of ["file", "async"] as const)
it(`keeps repeated caps enabled in a character basedOn chain (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-case-basedon/character-caps-caps1.docx", import.meta.url)));
  check(await convert(input, route), chains.glyphs.caps!);
});

for (const route of ["command", "sync"] as const)
for (const layer of ["paragraph", "character"])
for (const value of [0, 1])
it(`direct smallCaps=${value} replaces a resolved ${layer} caps chain (${route})`, async () => {
  const source = await readFile(new URL(`./fixtures/docx-case-basedon/${layer}-caps-caps1.docx`, import.meta.url));
  const entries = Object.fromEntries(readZipArchiveEntries(source));
  const document = new TextDecoder().decode(entries["word/document.xml"]);
  entries["word/document.xml"] = new TextEncoder().encode(document.replace("</w:rPr>", `<w:smallCaps w:val="${value}"/></w:rPr>`));
  check(await convert(createStoredZipArchive(entries), route), chains.glyphs[value ? "smallCaps" : "plain"]!);
});

for (const failure of ["none", "storage failure", "cancel publication", "output limit"] as const)
it(`basedOn case conversion preserves bounded storage and atomic output: ${failure}`, async () => {
  const source = await readFile(new URL("./fixtures/docx-case-basedon/character-caps-caps1.docx", import.meta.url));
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
    else check(PdfDocument.load(await readFuseFile(fs, "/input.pdf")), chains.glyphs.caps!);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

function check(pdf: PdfDocument, expected: [string, number, number, number][]) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs.filter(g => g.unicode !== " ");
  assert.equal(glyphs.length, expected.length);
  assert.equal(page.width, 612);
  assert.equal(page.height, 792);
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g[0]).join(""));
  glyphs.forEach((glyph, i) => {
    const [, size, x, y] = expected[i]!;
    assert.ok(Math.abs(glyph.fontSize - size) < 0.001, `glyph ${i} size: ${glyph.fontSize} vs ${size}`);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.15, `glyph ${i} x: ${glyph.matrix[4]} vs ${x}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - y) < 0.06, `glyph ${i} baseline`);
  });
}
