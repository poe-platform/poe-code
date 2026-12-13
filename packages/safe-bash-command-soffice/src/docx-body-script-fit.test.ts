import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-body-script-fit/metrics.json" with {type: "json"};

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
for (const [index, sample] of measurements.entries()) {
  const routes: Route[] = index === 1 || index === 7 || index === 13 ? ["command", "file", "async", "sync"] : ["command"];
  for (const route of routes) it(`fits automatic body scripts before PDF rounding: ${sample.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-script-fit/${sample.name}.docx`, import.meta.url)));
    const glyphs = (await convert(input, route)).filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
    const script = glyphs.filter(g => g.unicode === "H");
    if (sample.name.startsWith("script-fit-boundary")) assert.equal(script.filter(g => g.baselineY === script[0]!.baselineY).length / 2, sample.firstLineWords);
    for (const [index, glyph] of glyphs.entries()) {
      const [x, y, size] = sample.glyphs[index]!;
      assert.equal(glyph.fontSize, size, `glyph ${index} paint size`);
      // The independent 16pt control retains the existing 0.1pt PDF1 baseline
      // difference and sub-0.3pt device-advance quantization over the long run.
      assert.ok(Math.abs(glyph.baselineY - (792 - y!)) < (sample.name.startsWith("times-16") ? 0.11 : 0.06), `glyph ${index} baseline`);
      // Sync already collapses the two authored blanks before After, including
      // the direct-7pt control. Compare that unchanged word's internal placement;
      // command/file/async compare every absolute nonspace origin.
      const after = sample.text.indexOf("After");
      const relative = route === "sync" && sample.name.startsWith("script-fit-boundary") && index >= after && index < after + 5;
      const actualX = glyph.matrix[4] - (relative ? glyphs[after]!.matrix[4] : 0);
      const expectedX = x! - (relative ? sample.glyphs[after]![0]! : 0);
      assert.ok(Math.abs(actualX - expectedX) < (sample.name.startsWith("times-16") ? 0.3 : 0.2), `glyph ${index} x ${glyph.matrix[4]}, expected ${x}`);
    }
  });
}

for (const route of ["command", "file"] as const) for (const failure of ["output limit", "cancel publication"] as const)
it(`keeps body-script source and output atomic on ${failure} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-body-script-fit/script-fit-boundary-superscript-168p6.docx", import.meta.url)));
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

it("keeps the asynchronous body-script map unchanged on cancellation", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-body-script-fit/script-fit-boundary-subscript-168p6.docx", import.meta.url)));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), controller = new AbortController();
  controller.abort();
  await assert.rejects(runSofficeCli(["--headless", "--convert-to", "pdf", "/input.docx"], files, "/", {signal: controller.signal}), {name: "AbortError"});
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});
