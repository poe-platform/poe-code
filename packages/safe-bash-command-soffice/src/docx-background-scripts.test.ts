import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";

async function convert(name: string, route: "command" | "sync") {
  const input = await readFile(new URL(`./fixtures/docx-background-scripts/${name}.docx`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const files = new Map([["/input.docx", new Uint8Array(input)]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM 24.8.8:
// Arial 12pt keeps a 13.75pt background at Y72..85.75 (body),
// Y125.5..139.25 (endnote), even when the glyphs are reduced to 7pt.
for (const route of ["command", "sync"] as const)
for (const context of ["body", "endnote"] as const)
for (const script of ["baseline", "superscript", "subscript"] as const)
  it(`preserves full ${context} background bounds for ${script} (${route})`, async () => {
    const plain = await convert(`${context}-none-${script}`, route);
    const backgrounds = (page: typeof plain) => page.paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 1 && path.fillColor.b === 0);
    assert.equal(backgrounds(plain).length, 0);
    // Background paint restarts PDF text matrices; compare at micro-point precision.
    const geometry = (page: typeof plain) => page.glyphs.map(g => ({text: g.unicode, size: g.fontSize, font: g.fontName, color: g.color,
      matrix: g.matrix.map(v => Math.round(v * 1e6) / 1e6), width: g.advanceWidth}));
    for (const kind of ["shading", "highlight"]) {
      const page = await convert(`${context}-${kind}-${script}`, route);
      assert.deepEqual(geometry(page), geometry(plain), `${kind} preserves every glyph and its layout`);
      const paths = backgrounds(page);
      assert.equal(paths.length, 1, "one continuous background across the whole styled portion");
      assert.deepEqual(page.paths.filter(path => !paths.includes(path)), plain.paths, "other painted paths remain unchanged");
      const target = page.glyphs.filter(g => g.color.r === 0.8 && g.color.g === 0 && g.color.b === 0);
      assert.equal(target.map(g => g.unicode).join(""), "HH HH");
      const baseline = (context === "body" ? 83.25 : 136.7) + (script === "superscript" ? -4.75 : script === "subscript" ? 1 : 0);
      for (const glyph of target) {
        assert.equal(glyph.fontSize, script === "baseline" ? 12 : 7);
        assert.ok(Math.abs(792 - glyph.baselineY - baseline) < 0.06);
      }
      const rectangles = paths.map(path => {
        assert.equal(path.segments.length, 1);
        const rect = path.segments[0]!;
        if (rect.kind !== "rect") throw new Error("expected background rectangle");
        const top = 792 - rect.y - rect.height;
        assert.ok(Math.abs(top - (context === "body" ? 72 : 125.5)) < 0.06, `${kind} top ${top}`);
        assert.ok(Math.abs(rect.height - 13.75) < 0.06, `${kind} height ${rect.height}`);
        return rect;
      }).sort((a, b) => a.x - b.x);
      const left = rectangles[0]!.x, right = rectangles.at(-1)!.x + rectangles.at(-1)!.width;
      const snap = context === "body" && script === "baseline";
      // LTR body and endnote glyphs paint 0.1pt after the layout origin.
      const origin = target[0]!.matrix[4] - 0.1;
      const expectedLeft = snap ? Math.ceil(Math.round(origin * 20) / 2) / 10 : origin;
      assert.ok(Math.abs(left - expectedLeft) < 0.001);
      const following = page.glyphs[page.glyphs.indexOf(target.at(-1)!) + 1]!;
      // Arial hmtx: four H glyphs (1479) and one space (569), at 12pt / 2048 UPEM.
      const width = script !== "baseline" ? 22.0072 : (4 * 1479 + 569) * 12 / 2048;
      // Endnotes and body scripts round completed portions to a whole twip,
      // independently of the background's raw coverage and paint-grid edges.
      const followingX = context === "endnote" && script === "baseline" || context === "body" && script !== "baseline"
        ? origin + Math.round(width * 20) / 20 + 0.1 : right + 0.1;
      assert.ok(Math.abs(followingX - following.matrix[4]) < (snap ? 0.1 : 0.06), `following ${following.matrix[4]}, expected ${followingX}, right ${right}, origin ${origin}`);
      // Reference device-grid edges allow one twip of rounding.
      const expectedRight = snap ? (Math.floor((Math.round(origin * 20) + Math.round(width * 20) - 1) / 2) * 2 + 1) / 20 : origin + width;
      assert.ok(Math.abs(right - expectedRight) < 0.06, "background follows the script layout width and body paint grid");
      for (let i = 1; i < rectangles.length; i++)
        assert.ok(Math.abs(rectangles[i]!.x - rectangles[i - 1]!.x - rectangles[i - 1]!.width) < 0.06, "spaces keep a continuous background");
      const covered = page.glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > left && g.matrix[4] + g.advanceWidth / 2 < right && g.baselineY > rectangles[0]!.y && g.baselineY < rectangles[0]!.y + rectangles[0]!.height);
      assert.deepEqual(covered, target, "unshaded neighbors stay outside the background");
    }
  });
