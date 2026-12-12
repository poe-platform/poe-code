import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";
import { docxStoryLayout, type DocxStories } from "./docx-stories.js";

// Baselines recorded from LibreOffice WASM 24.8.8 / converter 2.7.2.
// X uses recorded font advances anchored to the existing left margin;
// body baselines retain the existing output. Unrelated parity is out of scope.
const cases: {name: string; baseline: number; size: number; font: string; x: number[]; bodyBaselines: number[]}[] =
  JSON.parse(await readFile(new URL("./fixtures/docx-footer-baseline/expected.json", import.meta.url), "utf8"));
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.051, `${actual} != ${expected}`);
for (const route of ["command", "file", "sync", "async"]) for (const fixture of cases)
it(`anchors plain DOCX footer ${fixture.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-footer-baseline/${fixture.name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0); assert.equal(page.width, 612); assert.equal(page.height, 792);
    const glyphs = page.evaluateDisplayList().glyphs, footer = glyphs.filter(g => g.baselineY < 100), body = glyphs.filter(g => g.baselineY >= 100);
    assert.equal(footer.map(g => g.unicode).join(""), "HH HH");
    footer.forEach((g, i) => { near(792 - g.baselineY, fixture.baseline); near(g.matrix[4], fixture.x[i]!); assert.equal(g.fontSize, fixture.size); assert.equal(g.fontName, fixture.font); });
    assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
    [...new Set(body.map(g => 792 - g.baselineY))].forEach((y, i) => near(y, fixture.bodyBaselines[i]!));
  } finally { await fs.destroy(); }
});

it("anchors a two-line footer to the final font independently of the first line", () => {
  for (const firstSize of [8, 24, 36]) {
    const stories: DocxStories = {header: [], footer: [{text: "HH", size: firstSize}, {text: "\n"}, {text: "HH", size: 8}, {text: "\n"}],
      margins: {left: 90, right: 90, top: 72, bottom: 72, header: 36, footer: 36}};
    const layout = docxStoryLayout(612, 792, stories), last = layout.footer.at(-1)!;
    assert.equal(layout.footer.length, 2);
    near(layout.footerY - layout.footer[0]!.height - (last.ascent ?? last.height - 4), 37.7);
  }
});
