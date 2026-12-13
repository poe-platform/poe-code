import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-note-script-fit/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); await backing.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Keep paint size and layout distinct.
// Keep all measured widths on command; sample sync widths and script kinds.
for (const sample of measurements) {
  const routes: Route[] = (["command", "file", "async", "sync"] as const).filter(route => route === "command" || {
    file: ["note-script-boundary-footnote-superscript-175p6"],
    async: ["note-script-boundary-endnote-subscript-171p1"],
    sync: ["note-script-boundary-footnote-superscript-175p6", "note-script-boundary-footnote-superscript-176", "note-script-boundary-footnote-superscript-176p4",
      "note-script-boundary-endnote-subscript-171p1", "note-script-boundary-endnote-subscript-171p4", "note-script-boundary-endnote-subscript-171p7",
      "note-script-boundary-footnote-direct7-176", "note-script-boundary-endnote-direct7-171p4"]
  }[route].includes(sample.name));
  for (const route of routes) it(`fits automatic note scripts before PDF rounding: ${sample.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-script-fit/${sample.name}.docx`, import.meta.url)));
    const glyphs = (await convert(input, route)).filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
    const script = glyphs.filter(g => g.unicode === "H");
    assert.deepEqual([...new Set(script.map(g => g.baselineY))].map(y => script.filter(g => g.baselineY === y).length / 2), sample.lineWords);
    for (const [index, glyph] of glyphs.entries()) {
      const [x, y, size] = sample.glyphs[index]!;
      assert.equal(glyph.fontSize, size, `glyph ${index} paint size`);
      assert.ok(Math.abs(glyph.baselineY - (792 - y!)) < 0.06, `glyph ${index} baseline`);
      assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.2, `glyph ${index} x ${glyph.matrix[4]}, expected ${x}`);
    }
  });
}

for (const route of ["command", "file"] as const) for (const failure of ["output limit", "cancel publication"] as const)
it(`keeps note-script source and output atomic on ${failure} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-note-script-fit/note-script-boundary-footnote-superscript-176.docx", import.meta.url)));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  const controller = new AbortController(), cancelled = new Error("cancel script publication");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!;
    let intercepted = false;
    if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => {
      const source = (async function* () {
        for await (const bytes of chunks) {intercepted = true; controller.abort(cancelled); yield bytes;}
      })();
      return publish(parent, name, source, options);
    };
    const limits = failure === "output limit" ? {maxOutputBytes: 1} : {};
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    const streams = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...streams})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...streams}),
    failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === cancelled);
    assert.equal(intercepted, failure === "cancel publication");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy(); await backing.destroy();}
});

it("keeps the asynchronous note-script map unchanged on cancellation", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-note-script-fit/note-script-boundary-endnote-subscript-171p4.docx", import.meta.url)));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), controller = new AbortController();
  controller.abort();
  await assert.rejects(runSofficeCli(["--headless", "--convert-to", "pdf", "/input.docx"], files, "/", {signal: controller.signal}), {name: "AbortError"});
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});

for (const kind of ["footnote", "endnote"] as const)
for (const route of ["command", "sync"] as const)
it(`retains script advances over a longer ${kind} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-script-fit/${kind}-superscript-long.docx`, import.meta.url)));
  const glyphs = await convert(input, route), script = glyphs.filter(g => g.unicode === "H");
  const rows = [...new Set(script.map(g => g.baselineY))].map(y => script.filter(g => g.baselineY === y));
  assert.deepEqual(rows.map(row => row.length / 2), [11, 14, 14, 14, 7]);
  assert.ok(script.every(g => g.fontSize === 7));
  const reference = measurements.find(sample => sample.name === `note-script-boundary-${kind}-superscript-${kind === "footnote" ? "176" : "171p4"}`)!;
  const original = reference.glyphs.filter((_, index) => reference.text[index] === "H");
  for (const [index, row] of rows.entries()) for (const [offset, glyph] of row.slice(0, 14).entries()) {
    const expected = original[(index ? 22 : 0) + offset]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected[0]!) < 0.2);
  }
  assert.equal(glyphs.filter(g => g.unicode.trim()).map(g => g.unicode).join(""), reference.text.replace("HH".repeat(20), "HH".repeat(60)));
});
