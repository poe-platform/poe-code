import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-body-italic-highlight/metrics.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM background bounds.
// Original glyph positions must remain unchanged.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-body-italic-highlight/${name}`, import.meta.url)));
for (const route of ["sync", "file", "async", "command"] as const)
for (const sample of measurements)
it(`retains terminal italic highlight bounds without moving glyphs: ${sample.name} (${route})`, async () => {
  const input = await fixture(`${sample.name}.docx`), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    let stderr = "";
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, ...streams})
      : await createSofficeCommand().execute({...context, ...streams, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs} = page.evaluateDisplayList();
    const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.0001, `${actual} expected ${expected}`);
    assert.equal(glyphs.length, sample.glyphs.length);
    for (const [index, expected] of sample.glyphs.entries()) {
      const glyph = glyphs[index]!;
      assert.equal(glyph.unicode, expected[0]);
      assert.equal(glyph.fontName.replaceAll("-", ""), String(expected[1]).replaceAll("-", ""));
      assert.equal(glyph.fontSize, expected[2]);
      const origin = expected[4] as number[];
      // Writer rounds horizontal placement to twips; recorded device coordinates retain fractions.
      assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) <= 1 / 40, `glyph ${index} stays within half a twip`);
      near(page.height - glyph.baselineY, origin[1]!);
    }
    const paths = page.evaluateDisplayList().paths.filter(path => path.fillColor);
    assert.equal(paths.length, sample.backgrounds.length);
    for (const [index, path] of paths.entries()) {
      assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
      const points = path.segments.flatMap(s => s.kind === "rect" ? [[s.x, s.y], [s.x + s.width, s.y + s.height]] : s.kind === "move" || s.kind === "line" ? [[s.x, s.y]] : []);
      const bounds = [Math.min(...points.map(p => p[0]!)), page.height - Math.max(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), page.height - Math.min(...points.map(p => p[1]!))];
      bounds.forEach((value, axis) => near(value, sample.backgrounds[index]![axis]!));
    }
  } finally { await fs.destroy(); }
});

for (const route of ["sync", "file"] as const)
for (const boundary of ["manual", "wrap"] as const)
it(`reserves italic background only at a manual break, not an ordinary wrap (${boundary}, ${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const displays = [];
    for (const suffix of ["", "-plain"]) {
      const input = await fixture(`${boundary}${suffix}.docx`);
      const files = new Map([["/input.docx", input]]);
      await writeFuseFile(fs, "/input.docx", input);
      const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, cwd: "/", signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      displays.push(pdf.getPage(0).evaluateDisplayList());
    }
    assert.deepEqual(displays[0]!.glyphs, displays[1]!.glyphs);
    assert.equal(new Set(displays[0]!.glyphs.map(g => g.baselineY)).size, 2);
    const paths = displays[0]!.paths.filter(p => p.fillColor);
    assert.equal(paths.length, 1);
    const rect = paths[0]!.segments[0]!;
    assert.equal(rect.kind, "rect");
    if (rect.kind === "rect") assert.ok(Math.abs(rect.x + rect.width - (boundary === "manual" ? 99.15 : 97.95)) < 0.0001);
  } finally { await fs.destroy(); }
});
