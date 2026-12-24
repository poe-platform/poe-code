import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf, wkhtmltopdfLimits } from "./command.js";
import { createPdfAstRenderer } from "./pdf-renderer.js";
import { parseInvocation } from "./parser.js";

async function render(html: string, args: string[] = [], cli = false, limits = {}) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("existing PDF");
  await writeFuseFile(fs, "/out.pdf", original);
  const errors: Uint8Array[] = [];
  const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
  const context = {
    command: "wkhtmltopdf", env: {}, fs, cwd: "/", signal: new AbortController().signal,
    args: [...args, "-", "/out.pdf"], stdin: toByteSource(html), memoryBudget,
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } },
  };
  const result = cli ? await createWkhtmltopdfCommand({ limits }).execute(context) : await runWkhtmltopdf(context, { limits });
  const bytes = await readFuseFile(fs, "/out.pdf");
  if (result.exitCode) assert.deepEqual(bytes, original);
  assert.equal(memoryBudget.liveBytes, 0);
  return { result, bytes, stderr: Buffer.concat(errors).toString() };
}

// Recorded with wkhtmltopdf 0.12.6.1 (patched Qt), --quiet and
// --disable-smart-shrinking; mutool draw -F stext reports point sizes below.
// Disabling native shrinking isolates the CSS pixel minimum from its page scale.
const html = '<p style="font-size:8px">A<span style="font-size:32px">B</span>C</p><p style="font-size:16px">D</p><p style="font-size:0">Z</p><h1 style="font-size:8px">H</h1><pre style="font-size:8px">P</pre><blockquote style="font-size:8px">Q</blockquote><ul style="font-size:8px"><li>L</li></ul><table style="font-size:8px"><tr><td>T</td></tr></table>';
for (const [args, sizes] of [
  [[], [6, 24, 6, 12, 6, 6, 6, 6, 6]],
  [["--minimum-font-size", "16"], [12, 24, 12, 12, 12, 12, 12, 12, 12]],
  [["--minimum-font-size", "24"], [18, 24, 18, 18, 18, 18, 18, 18, 18]],
] as const) {
  test(`text sizes match recorded native minimum: ${args.join(" ") || "standard invocation"}`, async () => {
    const { result, bytes, stderr } = await render(html, [...args]);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs
      .filter(glyph => "ABCDZHPQLT".includes(glyph.unicode));
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCDHPQLT");
    assert.deepEqual(glyphs.map(glyph => glyph.fontSize), sizes);
  });
}

test("command minimum uses CSS pixels regardless of output DPI and keeps larger default headings", async () => {
  const { result, bytes, stderr } = await render("<h1>H</h1><p>A</p><pre>P</pre><blockquote>Q</blockquote><ul><li>L</li></ul><table><tr><td>T</td></tr></table>", ["--minimum-font-size", "24", "--dpi", "300"], true);
  assert.equal(result.exitCode, 0, stderr);
  const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.filter(g => "HAPQLT".includes(g.unicode));
  assert.deepEqual(glyphs.map(g => g.fontSize), [20, 18, 18, 18, 18, 18]);
});

test("minimum changes wrapping and line height before text is drawn", async () => {
  const input = '<p style="width:30pt;font-size:8px"><a href="https://example.com">AA BB</a></p>';
  const normal = await render(input);
  const minimum = await render(input, ["--minimum-font-size", "24"]);
  assert.equal(normal.result.exitCode, 0, normal.stderr);
  assert.equal(minimum.result.exitCode, 0, minimum.stderr);
  const normalGlyphs = PdfDocument.load(normal.bytes).getPage(0).evaluateDisplayList().glyphs;
  const page = PdfDocument.load(minimum.bytes).getPage(0);
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(new Set(normalGlyphs.map(g => g.baselineY)).size, 1);
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 2);
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs.at(-1)!.baselineY - 18 * 15 / 11) < 0.001);
  assert.ok(glyphs.every(g => g.fontSize === 18));
  const links = page.getDisplayList().annotations;
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.ok(Math.abs(link.rect[3] - link.rect[1] - 18) < 0.001);
    assert.ok(link.rect[2] - link.rect[0] <= 30);
  }
});

test("minimum does not change SVG text or point-sized page furniture", async () => {
  const input = '<p>A</p><svg width="100" height="40"><text x="0" y="30">S</text></svg>';
  const args = ["--header-center", "H", "--header-font-size", "8"];
  const normal = await render(input, args);
  const minimum = await render(input, ["--minimum-font-size", "24", ...args]);
  assert.equal(minimum.result.exitCode, 0, minimum.stderr);
  const sizes = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs
    .filter(g => g.unicode === "S" || g.unicode === "H").map(g => g.fontSize);
  assert.deepEqual(sizes(minimum.bytes), sizes(normal.bytes));
});

test("minimum belongs to its input object", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode('<p style="font-size:8px">A</p>'));
  const result = await runWkhtmltopdf({
    args: ["input.html", "--minimum-font-size", "24", "input.html", "out.pdf"], fs, cwd: "/",
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  const doc = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
  assert.equal(doc.pageCount, 2);
  assert.deepEqual([0, 1].map(index => doc.getPage(index).evaluateDisplayList().glyphs[0]!.fontSize), [18, 6]);
});

test("minimum retains atomic failure for invalid input and caller output/page limits", async () => {
  for (const [args, limits] of [
    [["--minimum-font-size", "0"], {}],
    [["--minimum-font-size", "24"], { maxOutputBytes: 10 }],
    [["--minimum-font-size", "24", "--page-height", "50pt", "--margin-top", "0", "--margin-bottom", "0"], { maxPages: 1 }],
  ] as const) {
    const { result } = await render("<p>A<br>B<br>C</p>", [...args], false, limits);
    assert.equal(result.exitCode, 1);
  }
});

test("minimum retains shared memory admission and cooperative cancellation", async () => {
  const controller = new AbortController();
  const budget = new PdfMemoryBudget(8 * 1024 * 1024);
  const request = {
    job: parseInvocation(["--minimum-font-size", "24", "input", "output"], {}),
    inputs: [new TextEncoder().encode('<p style="font-size:8px">text</p>'.repeat(256))],
    signal: controller.signal, limits: wkhtmltopdfLimits, memoryBudget: budget,
  };
  await assert.rejects(createPdfAstRenderer().open({ ...request, memoryBudget: new PdfMemoryBudget(100) }), { code: "E_LIMIT" });
  const pending = createPdfAstRenderer().open(request);
  assert.ok(budget.liveBytes > 0);
  const reason = new Error("cancel minimum text layout");
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(budget.liveBytes, 0);
});
