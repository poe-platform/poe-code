import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import controls from "./fixtures/docx-background-boundaries/controls.json" with {type: "json"};

// Captured before whole-portion background snapping: original glyphs and paint bounds.
// Equivalent boundaries use their single-run control's whole-portion paint bounds.
// Fixtures cross Arial/Times New Roman/Courier New, regular/italic, then
// single run, split runs, split text nodes, reordered properties, changed color/size.
// Cases 37–64 add Times regular/italic at 9/12/18/24pt, two/five letters,
// paired single and per-letter runs. Full matrices exercise both renderers; async/file cover the shared retained route.
for (const route of ["sync", "async", "file", "command"])
for (const index of route === "sync" || route === "command" ? Array.from({length: 64}, (_, i) => i + 1) : [14, 17, 18, 20, 62])
it(`coalesces equivalent body backgrounds ${index} (${route})`, async () => {
  const name = `body-equivalent-background-${String(index).padStart(2, "0")}`;
  const page = (await convert(name, route))!;
  const geometry = {
    glyphs: page.glyphs.map(g => [g.unicode, g.fontSize, g.color, g.matrix, g.advanceWidth, g.baselineY]),
    rects: page.paths.map(path => {
      assert.equal(path.segments.length, 1);
      const rect = path.segments[0]!;
      assert.equal(rect.kind, "rect");
      if (rect.kind !== "rect") throw new Error("expected background rectangle");
      return {x: rect.x, y: rect.y, width: rect.width, height: rect.height, color: path.fillColor};
    })
  };
  const key = `${route === "sync" ? "sync" : "retained"}-${index}`;
  const original = controls[key as keyof typeof controls];
  assert.deepEqual(geometry.glyphs, original.glyphs, "exact original glyph operations");
  const variant = index <= 36 ? (index - 1) % 6 : (index - 37) % 2;
  if (variant >= 4) assert.deepEqual(geometry.rects, original.rects, "real property changes remain separate");
  else {
    assert.equal(geometry.rects.length, 1, "one uninterrupted background across equivalent XML boundaries");
    const first = original.rects[0]!;
    const singleKey = `${route === "sync" ? "sync" : "retained"}-${index - variant}`;
    const single = controls[singleKey as keyof typeof controls].rects[0]!;
    const rect = geometry.rects[0]!;
    assert.equal(rect.x, first.x);
    assert.equal(rect.y, first.y);
    assert.equal(rect.height, first.height);
    assert.deepEqual(rect.color, first.color);
    assert.ok(Math.abs(rect.width - single.width) < 1e-9, "equivalent runs paint the whole-portion width");
  }
});

for (const failure of ["cancellation", "output limit"] as const)
it(`keeps equivalent-background output atomic on ${failure}`, async () => {
  await convert("body-equivalent-background-02", "command", failure);
});

async function convert(name: string, route: string, failure?: "cancellation" | "output limit") {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-background-boundaries/${name}.docx`, import.meta.url)));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() { if (failure === "cancellation") controller.abort(); }},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const execute = async () => route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else {
      const result = await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (failure) { assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous); return; }
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
