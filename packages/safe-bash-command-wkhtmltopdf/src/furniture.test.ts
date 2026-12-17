import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, type PdfDisplayList } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

async function render(args: string[], html = "<p>Body</p>", cli = false, font?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode(html));
  await writeFuseFile(fs, "/output.pdf", new TextEncoder().encode("KEEP"));
  if (font) await writeFuseFile(fs, "/font.ttf", font);
  const memoryBudget = new PdfMemoryBudget(128 * 1024 * 1024);
  const errors: string[] = [];
  const context = {
    command: "wkhtmltopdf", env: {}, fs, cwd: "/", memoryBudget,
    args: ["--quiet", "--page-size", "Letter", "--margin-top", "72pt", "--margin-bottom", "72pt", "--margin-left", "36pt", "--margin-right", "72pt", ...args, "/input.html", "/output.pdf"],
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("file output must not write to stdout"); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(new TextDecoder().decode(bytes)); } },
  };
  const result = cli ? await createWkhtmltopdfCommand().execute(context) : await runWkhtmltopdf(context);
  assert.equal(memoryBudget.liveBytes, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.html")), html);
  const bytes = await readFuseFile(fs, "/output.pdf");
  if (result.exitCode) assert.equal(new TextDecoder().decode(bytes), "KEEP");
  return { result, bytes, errors: errors.join("") };
}

// Contract: furniture sits outside the body margins; millimetre spacing moves it
// outward. Reference: wkhtmltopdf 024b2b2b, pdfconverter.cc endPage/fillParms and
// outline.cc fillHeaderFooterParms. Exact Qt glyph rasterization is not claimed.
for (const edge of ["header", "footer"]) {
  test(`${edge} uses the requested face and size with measured alignment inside unequal margins`, async () => {
    const { result, bytes, errors } = await render([
      `--${edge}-left`, "L", `--${edge}-center`, "WiWi", `--${edge}-right`, "iiii",
      `--${edge}-font-name`, "Times New Roman", `--${edge}-font-size`, "24",
    ]);
    assert.equal(result.exitCode, 0, errors);
    const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
    const furniture = glyphs.filter(g => g.fontSize === 24);
    assert.equal(furniture.map(g => g.unicode).join(""), "LWiWiiiii");
    assert.ok(furniture.every(g => g.fontName === "Times-Roman"));
    assert.equal(furniture[0]!.matrix[4], 36);
    // Times-Roman advances in thousandths: W=944, i=278.
    assert.ok(Math.abs(furniture[1]!.matrix[4] - (36 + (504 - 58.656) / 2)) < 0.001);
    assert.ok(Math.abs(furniture[5]!.matrix[4] - (540 - 26.688)) < 0.001);
  });

  test(`${edge} spacing and rule move outward without changing body layout`, async () => {
    const outputs: PdfDisplayList[] = [];
    for (const spacing of [0, 5]) {
      const { result, bytes, errors } = await render([`--${edge}-left`, "Furniture", `--${edge}-line`, `--${edge}-spacing`, String(spacing)]);
      assert.equal(result.exitCode, 0, errors);
      outputs.push(PdfDocument.load(bytes).getPage(0).evaluateDisplayList());
    }
    const baseline = (index: number, letter: string) => outputs[index]!.glyphs.find(g => g.unicode === letter)!.baselineY;
    assert.equal(baseline(0, "B"), 709);
    assert.equal(baseline(1, "B"), 709);
    assert.ok(edge === "header" ? baseline(0, "F") > 720 : baseline(0, "F") < 72);
    assert.ok(Math.abs(baseline(1, "F") - baseline(0, "F") - (edge === "header" ? 1 : -1) * 5 * 72 / 25.4) < 0.001);
    assert.notDeepEqual(outputs[0]!.paths, outputs[1]!.paths);
  });
}

test("default Arial furniture remains available through the command entry point", async () => {
  const { result, bytes, errors } = await render(["--footer-right", "Page [page]/[topage]"], "<p>Body</p>", true);
  assert.equal(result.exitCode, 0, errors);
  const page = PdfDocument.load(bytes).getPage(0);
  assert.ok(page.extractText().includes("Page 1/1"));
  assert.ok(page.evaluateDisplayList().glyphs.some(g => g.unicode === "P" && g.fontSize === 12 && g.fontName === "Helvetica"));
});

test("heading tokens follow pages, keep the first heading of each level, and repeat across copies", async () => {
  const html = '<title>Page title</title><p>Intro</p><div class="page-break"></div><h1>Alpha</h1><h1>Later</h1><h2>Details</h2><h3>Fine</h3><div class="page-break"></div><p>Continued</p><div class="page-break"></div><h1>Beta</h1>';
  const { result, bytes, errors } = await render([
    "--copies", "2", "--page-offset", "4", "--title", "Document title",
    "--header-left", "[SECTION]|[subsection]|[subsubsection]",
    "--footer-left", "[page]/[frompage]/[topage]/[sitepage]/[sitepages] [title] [doctitle] [custom]",
    "--replace", "custom", "VALUE",
  ], html);
  assert.equal(result.exitCode, 0, errors);
  const doc = PdfDocument.load(bytes);
  assert.equal(doc.pageCount, 8);
  for (let copy = 0; copy < 2; copy++) for (let page = 0; page < 4; page++) {
    const text = doc.getPage(copy * 4 + page).extractText();
    assert.ok(text.includes(["||", "Alpha|Details|Fine", "Alpha|Details|Fine", "Beta|Details|Fine"][page]!), text);
    assert.ok(text.includes(`${page + 5}/5/8/${page + 1}/4 Page title Document title VALUE`), text);
  }
});

test("date tokens use one local clock instant and locale formatting", async t => {
  const now = new Date("2026-12-17T00:30:40Z");
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  t.mock.method(Date.prototype, "getFullYear", () => 2026);
  t.mock.method(Date.prototype, "getMonth", () => 11);
  t.mock.method(Date.prototype, "getDate", () => 16);
  t.mock.method(Date.prototype, "toLocaleDateString", () => "12/16/2026");
  t.mock.method(Date.prototype, "toLocaleTimeString", () => "4:30 PM");
  const { result, bytes, errors } = await render(["--header-left", "[isodate]|[date]|[time]"]);
  assert.equal(result.exitCode, 0, errors);
  assert.ok(PdfDocument.load(bytes).getPage(0).extractText().includes("2026-12-16|12/16/2026|4:30 PM"));
});

test("supplied font controls furniture measurement and overrides font-name", async () => {
  const font = await readFile(new URL("./fixtures/cjk-font/regular.ttf", import.meta.url));
  const { result, bytes, errors } = await render(["--font-file", "font.ttf", "--header-right", "中文", "--header-font-size", "20", "--header-font-name", "Caller face"], "<p>ASCII</p>", false, font);
  assert.equal(result.exitCode, 0, errors);
  const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.filter(g => "中文".includes(g.unicode));
  assert.equal(glyphs.length, 2);
  assert.equal(glyphs[0]!.fontSize, 20);
  assert.ok(Math.abs(glyphs[1]!.matrix[4] + glyphs[1]!.advanceWidth - 540) < 0.001);
});

for (const args of [["--header-font-name", "Unavailable Face", "--header-left", "Text"], ["--header-font-name", "constructor", "--header-left", "Text"], ["--header-html", "header.html"], ["--footer-html", "footer.html"]]) {
  test(`unsupported furniture stays explicit and preserves output: ${args.join(" ")}`, async () => {
    const { result, errors } = await render(args);
    assert.equal(result.exitCode, 1);
    assert.match(errors, /UNSUPPORTED_CAPABILITY/);
  });
}
