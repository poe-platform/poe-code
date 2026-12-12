import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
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
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Actual LibreOffice WASM 24.8.8.0 PDFs, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Compare relative baselines;
// absolute header/footer placement is independent of script formatting.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["header", "footer"] as const)
for (const variant of ["inherited", "reset", "bolditalic", "split"] as const)
it(`DOCX ${kind} superscript ${variant} matches WASM (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-superscript/script-context-next-${kind}-superscript-${variant}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  const story = glyphs.filter(g => kind === "header" ? g.baselineY > 730 : g.baselineY < 100);
  const body = glyphs.filter(g => !story.includes(g));
  assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  for (const glyph of body) assert.equal(glyph.fontSize, 12);
  const text = story.map(g => g.unicode).join("");
  assert.equal(text, variant === "split" ? "Before XY After" : "Before X After");
  const before = story[0]!, after = story[text.indexOf("A")]!, script = story[text.indexOf("X")]!;
  for (const glyph of story) {
    const raised = variant !== "reset" && "XY".includes(glyph.unicode);
    close(glyph.fontSize, raised ? 7 : 12, `${glyph.unicode} size`);
    close(glyph.baselineY - before.baselineY, raised ? 4.75 : 0, `${glyph.unicode} rise`);
  }
  if (variant === "bolditalic") assert.ok(["LiberationSans-BoldItalic", "Helvetica-BoldOblique"].includes(script.fontName), script.fontName);
  close(after.matrix[4]! - script.matrix[4]!, variant === "reset" ? 11.324 : variant === "split" ? 12.574 : 7.974, "script and space advance", 0.15);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`DOCX superscript stories preserve source and output on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-superscript/script-context-next-header-superscript-inherited.docx", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel DOCX superscript story");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

// Compact glyph records from the attached actual WASM PDFs, with PDF coordinates.
for (const route of ["command", "file", "async", "sync"] as const)
it(`DOCX footer scripts retain source font bounds (${route})`, async () => {
  const cases: {name: string; glyphs: {text: string; x: number; y: number; size: number}[]}[] = JSON.parse(
    await readFile(new URL("./fixtures/docx-story-superscript/source-bounds-wasm.json", import.meta.url), "utf8"));
  for (const fixture of cases) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-superscript/${fixture.name}.docx`, import.meta.url)));
    const glyphs = (await convert(input, route)).filter(g => g.unicode.trim());
    // PDF content order differs; compare the story and body independently.
    for (const footer of [true, false]) {
      const actual = glyphs.filter(g => (g.baselineY < 100) === footer);
      const expected = fixture.glyphs.filter(g => (g.y < 100) === footer);
      assert.equal(actual.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
      for (const [index, glyph] of actual.entries()) {
        const reference = expected[index]!;
        close(glyph.baselineY, reference.y, `${fixture.name} ${glyph.unicode} baseline`, 0.11);
        close(glyph.fontSize, reference.size, `${fixture.name} ${glyph.unicode} size`, 0.01);
        // Ordinary baseline controls have an independent font-family fallback difference.
        if (fixture.name.endsWith("superscript")) close(glyph.matrix[4]!, reference.x, `${fixture.name} ${glyph.unicode} advance`, 0.2);
      }
    }
  }
});
