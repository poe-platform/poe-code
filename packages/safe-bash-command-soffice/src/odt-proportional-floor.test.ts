import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const fixture = (name: string) => readFile(new URL(`./fixtures/odt-proportional-floor/${name}.odt`, import.meta.url));

// Recorded LibreOfficeDev 24.8.8.0.0 WASM, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. These full-settings inputs differ
// only in line-height and false/omitted PropLineSpacingShrinksFirstLine.
// Reference 25% and 50% pages are pixel-identical at 144/288/576 DPI.
// Explicit true has separate first-line compatibility behavior.
for (const route of ["command", "sync"] as const)
for (const flag of ["false", "empty"])
for (const [percent, baselines] of [
  [25, [70.9, 81.25, 91.6]], [50, [70.9, 81.25, 91.6]],
  [75, [70.9, 86.45, 102]], [100, [70.9, 91.6, 112.3]]
] as const) it(`matches recorded ODT proportional baselines at ${percent}% (${flag}, ${route})`, async () => {
  const input = new Uint8Array(await fixture(`${flag}-${percent}`)), original = input.slice();
  const previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.images.length, 0); assert.equal(display.paths.length, 0);
    const ys = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
    assert.equal(ys.length, baselines.length);
    for (const [index, expected] of baselines.entries()) {
      const glyphs = display.glyphs.filter(glyph => glyph.baselineY === ys[index]);
      assert.equal(glyphs.map(glyph => glyph.unicode).join("").trimEnd(), "One two three four five six seven eight nine ten.");
      assert.ok(Math.abs(page.height - ys[index]! - expected) < 0.001, `line ${index + 1}: ${page.height - ys[index]!} != ${expected}`);
      assert.ok(Math.abs(glyphs[0]!.matrix[4] - 54.1) < 0.001);
    }
    assert.ok(display.glyphs.every(glyph => glyph.fontSize === 18 && glyph.fontName.split("+").at(-1) === "LiberationSans"));
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps compressed ODT source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await fixture("false-25")), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel proportional export");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
