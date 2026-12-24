import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, dictGet, encodePng } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf, type WkhtmltopdfCommandOptions } from "./index.js";
import reference from "./zoom-reference.json" with { type: "json" };

async function render(html: string, args: string[] = [], options: WkhtmltopdfCommandOptions = {},
  signal = new AbortController().signal, memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024), sdk = false) {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(html), original = new TextEncoder().encode("existing PDF");
  await writeFuseFile(fs, "/input.html", input);
  await writeFuseFile(fs, "/out.pdf", original);
  const diagnostics: Uint8Array[] = [];
  const context = {
    command: "wkhtmltopdf", env: {}, fs, cwd: "/", signal, memoryBudget,
    args: [...args, "/input.html", "/out.pdf"], stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes: Uint8Array) { diagnostics.push(bytes); } },
  };
  try {
    const result = sdk ? await runWkhtmltopdf(context, options) : await createWkhtmltopdfCommand(options).execute(context);
    const bytes = await readFuseFile(fs, "/out.pdf");
    if (result.exitCode) assert.deepEqual(bytes, original);
    return { ...result, bytes, stderr: Buffer.concat(diagnostics).toString() };
  } catch (error) {
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
    throw error;
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.equal(memoryBudget.liveBytes, 0);
  }
}

function near(actual: number, expected: number, tolerance = 0.002) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
}

test("zoom scales text bounds like recorded upstream while retaining the page box", async () => {
  const standard = await render(reference.html);
  assert.equal(standard.exitCode, 0, standard.stderr);
  const basePage = PdfDocument.load(standard.bytes).getPage(0);
  const base = basePage.evaluateDisplayList().glyphs;
  const nativeBase = reference.cases[0]!.headingBounds;
  for (const entry of reference.cases) {
    const result = await render(reference.html, ["--zoom", String(entry.zoom)], {}, undefined, undefined, true);
    assert.equal(result.exitCode, entry.exitCode, result.stderr);
    assert.equal(result.stderr, entry.stderr);
    const page = PdfDocument.load(result.bytes).getPage(0);
    assert.deepEqual(page.getSize(), basePage.getSize());
    const glyphs = page.evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => g.unicode), base.map(g => g.unicode));
    const heading = glyphs.slice(0, 5), original = base.slice(0, 5);
    const width = heading.at(-1)!.bbox[2] - heading[0]!.bbox[0];
    const originalWidth = original.at(-1)!.bbox[2] - original[0]!.bbox[0];
    near(width / originalWidth, (entry.headingBounds[2]! - entry.headingBounds[0]!) / (nativeBase[2]! - nativeBase[0]!));
    for (const [i, glyph] of glyphs.entries()) {
      near((glyph.bbox[2] - glyph.bbox[0]) / (base[i]!.bbox[2] - base[i]!.bbox[0]), entry.zoom);
      near((glyph.bbox[3] - glyph.bbox[1]) / (base[i]!.bbox[3] - base[i]!.bbox[1]), entry.zoom);
    }
    near(glyphs[0]!.bbox[0], base[0]!.bbox[0]);
  }
});

test("zoom scales images, link rectangles and internal destinations together", async () => {
  const png = encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) });
  const html = `<p><a href="#target">Go</a> <a href="https://example.com">Web</a></p><p id="target">Target</p><img width="40" height="20" src="data:image/png;base64,${Buffer.from(png).toString("base64")}">`;
  const pages = [];
  for (const zoom of [1, 1.5]) {
    const result = await render(html, ["--zoom", String(zoom)]);
    assert.equal(result.exitCode, 0, result.stderr);
    const doc = PdfDocument.load(result.bytes), page = doc.getPage(0);
    const display = page.evaluateDisplayList();
    const annots = doc.cos.resolveArray(dictGet(page.dict, "Annots"))!;
    const internal = doc.cos.resolveDict(annots.items[0])!;
    const dest = doc.cos.resolveArray(dictGet(internal, "Dest"))!;
    const target = display.glyphs.find(glyph => glyph.unicode === "T")!;
    const x = dest.items[2]!, y = dest.items[3]!;
    assert.equal(x.kind, "number"); assert.equal(y.kind, "number");
    if (x.kind === "number" && y.kind === "number") {
      near(x.value, target.bbox[0]);
      near(y.value, target.baselineY + 11 * zoom);
    }
    const external = display.annotations.find(link => link.uri === "https://example.com")!;
    const web = display.glyphs.find(glyph => glyph.unicode === "W")!;
    near(external.rect[0], web.bbox[0]);
    near(external.rect[1], web.baselineY);
    pages.push(display);
  }
  for (const axis of [0, 3]) {
    const a = pages[0]!.images[0]!.matrix, b = pages[1]!.images[0]!.matrix;
    near(b[axis]!, a[axis]! * 1.5);
  }
});

test("zoom reflows and paginates inside unchanged physical margins", async () => {
  const html = `<p>${Array.from({ length: 6 }, (_, i) => `LINE${i}`).join("<br>")}</p>`;
  const pageArgs = ["--page-height", "180pt", "--page-width", "200pt"];
  const counts = [];
  for (const zoom of [0.5, 1, 1.5]) {
    const result = await render(html, [...pageArgs, "--zoom", String(zoom)]);
    assert.equal(result.exitCode, 0, result.stderr);
    const doc = PdfDocument.load(result.bytes);
    counts.push(doc.pageCount);
    const words = [];
    for (let i = 0; i < doc.pageCount; i++) {
      const page = doc.getPage(i);
      words.push(...page.extractText().trim().split(/\s+/));
      for (const glyph of page.evaluateDisplayList().glyphs) {
        assert.ok(glyph.bbox[1] >= 36 && glyph.bbox[3] <= page.height - 36);
      }
    }
    assert.deepEqual(words, Array.from({ length: 6 }, (_, i) => `LINE${i}`));
  }
  assert.deepEqual(counts, [1, 1, 2]);
  const failure = await render(html, [...pageArgs, "--zoom", "1.5"], { limits: { maxPages: 1 } });
  assert.equal(failure.exitCode, 1);
  assert.ok(failure.stderr.includes("LIMIT_EXCEEDED"), failure.stderr);
});

test("zoom wraps text to the smaller logical body width", async () => {
  const lineCounts = [];
  for (const zoom of [1, 1.5]) {
    const result = await render("<p>WWWW WWWW WWWW WWWW</p>", ["--page-width", "150pt", "--zoom", String(zoom)]);
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.bytes).getPage(0);
    const glyphs = page.evaluateDisplayList().glyphs;
    lineCounts.push(new Set(glyphs.map(g => g.baselineY)).size);
    assert.equal(page.extractText().trim().split(/\s+/).join(" "), "WWWW WWWW WWWW WWWW");
    for (const glyph of glyphs) assert.ok(glyph.bbox[2] <= 150 - 10 * 72 / 25.4);
  }
  assert.deepEqual(lineCounts, [2, 4]);
});

test("zoom is scoped per input and leaves text furniture at its requested size", async () => {
  const result = await render("<p>Body</p>", ["--header-left", "Header", "/input.html", "--zoom", "1.5"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const doc = PdfDocument.load(result.bytes);
  assert.equal(doc.pageCount, 2);
  const body = [0, 1].map(i => doc.getPage(i).evaluateDisplayList().glyphs.find(g => g.unicode === "B")!);
  near(body[0]!.bbox[3] - body[0]!.bbox[1], 1.5 * (body[1]!.bbox[3] - body[1]!.bbox[1]));
  const headers = [0, 1].map(i => doc.getPage(i).evaluateDisplayList().glyphs.find(g => g.unicode === "H")!);
  assert.deepEqual(headers[0]!.bbox, headers[1]!.bbox);
});

for (const limits of [{ maxOutputBytes: 100 }, { resources: { maxWork: 1 } }]) {
  test(`zoom preserves output on caller limit failure ${JSON.stringify(limits)}`, async () => {
    const result = await render(reference.html, ["--zoom", "1.5"], { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("LIMIT_EXCEEDED"), result.stderr);
  });
}

test("zoom retains the shared memory budget", async () => {
  await assert.rejects(render(reference.html, ["--zoom", "1.5"], {}, undefined, new PdfMemoryBudget(1)), { code: "E_LIMIT" });
});

test("cancellation during zoomed drawing preserves the destination and reason", async t => {
  const controller = new AbortController(), reason = new Error("cancel zoom rendering");
  const doc = PdfDocument.create(), addPage = doc.addPage.bind(doc);
  t.mock.method(PdfDocument, "create", () => doc);
  t.mock.method(doc, "addPage", (...args: Parameters<typeof doc.addPage>) => {
    const page = addPage(...args);
    controller.abort(reason);
    return page;
  });
  await assert.rejects(render(reference.html, ["--zoom", "1.5"], {}, controller.signal), error => error === reason);
  assert.equal(doc.pageCount, 1);
});
