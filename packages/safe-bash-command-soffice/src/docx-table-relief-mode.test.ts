import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-table-relief-mode/wasm.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(name: string, route: Route) {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-relief-mode/${name}.docx`, import.meta.url)));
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
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const display = page.evaluateDisplayList();
    assert.equal(display.glyphs.filter(g => g.actualText !== "").map(g => g.unicode).join(""), "Mix Ab12".repeat(8));
    for (const [i, glyph] of display.glyphs.filter(g => g.actualText !== "").entries()) {
      const expected = reference.glyphs[i]!;
      assert.equal(glyph.fontSize, expected.size);
      assert.ok(Math.abs(glyph.matrix[4] - expected.origin[0]!) < 0.11, `glyph ${i} x`);
      assert.ok(Math.abs(page.height - glyph.baselineY - expected.origin[1]!) < 0.001, `glyph ${i} baseline`);
    }
    return display;
  } finally { await fs.destroy(); }
}

// The recorded WASM classifications compare each renderer with its own direct-only controls.
// Retained and synchronous renderers each run the matrix once; wrappers get replacement/reset checks.
for (const route of ["command", "sync"] as const) {
  const controls = new Map<string, Awaited<ReturnType<typeof convert>>>();
  for (const mode of ["plain", "emboss", "imprint"])
  it(`preserves direct table ${mode} (${route})`, async () => {
    const display = await convert(`control-${mode}`, route);
    assert.equal(display.paths.length, 0);
    assert.equal(display.glyphs.filter(g => g.actualText === "").length, mode === "plain" ? 0 : 64);
    for (const glyph of display.glyphs.filter(g => g.actualText !== "" && g.unicode !== " ")) {
      const color = mode === "plain" ? 0 : 1;
      assert.deepEqual(glyph.color, {r: color, g: color, b: color});
    }
    const foreground = display.glyphs.filter(g => g.actualText !== "");
    for (const [i, relief] of display.glyphs.filter(g => g.actualText === "").entries()) {
      const glyph = foreground[i]!, offset = mode === "emboss" ? 0.3 : -0.3;
      assert.deepEqual(relief.color, {r: 0, g: 0, b: 0});
      assert.equal(relief.fontName, glyph.fontName);
      assert.equal(relief.charCode, glyph.charCode);
      assert.ok(Math.abs(relief.matrix[4] - glyph.matrix[4] - offset) < 0.001);
      assert.ok(Math.abs(relief.baselineY - glyph.baselineY + offset) < 0.001);
      assert.ok(display.glyphs.indexOf(relief) < display.glyphs.indexOf(glyph));
    }
    controls.set(mode, display);
  });
  for (const [name, mode] of Object.entries(reference.cases).filter(([name]) => !name.startsWith("control-")))
  it(`resolves table relief ${name} as ${mode} (${route})`, async () => {
    const display = await convert(name, route), control = controls.get(mode)!;
    assert.equal(display.paths.length, control.paths.length);
    assert.deepEqual(display.paths, control.paths);
    assert.deepEqual(display.glyphs, control.glyphs);
  });
}

for (const route of ["file", "async"] as const)
for (const [name, mode] of [["imprint-emboss1-character", "emboss"], ["emboss-imprint0-direct", "plain"]])
it(`replaces inherited table relief ${name} (${route})`, async () => {
  const display = await convert(name!, route), control = await convert(`control-${mode}`, route);
  assert.equal(display.paths.length, control.paths.length);
  assert.deepEqual(display.paths, control.paths);
  assert.deepEqual(display.glyphs, control.glyphs);
});
