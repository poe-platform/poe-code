import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";
import { createPdfAstRenderer } from "./pdf-renderer.js";

const wideHtml = '<!doctype html><body style="margin:0"><div style="width:900pt;position:relative;font-size:12pt"><div style="margin-left:120pt">MARKER</div><div style="position:absolute;left:720pt;top:0">OVERFLOW</div></div></body>';
// Recorded with wkhtmltopdf 0.12.6.1 (patched Qt), Letter, zero margins, --quiet.
// Default: exit 0, empty stderr, one 612x792 page, MARKER x=81.6, size=8.16.
// --disable-smart-shrinking: exit 0, empty stderr, one 612x792 page,
// MARKER x=120, size=12; OVERFLOW is outside the page and clipped.
const nativeDisabled = { exitCode: 0, stderr: "", pages: 1, mediaBox: [0, 0, 612, 792], markerX: 120, fontSize: 12 };

async function fixture(html = wideHtml) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("existing PDF");
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode(html));
  await writeFuseFile(fs, "/out.pdf", original);
  const errors: Uint8Array[] = [];
  const controller = new AbortController();
  const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
  return {
    original, controller, errors,
    context: {
      command: "wkhtmltopdf", env: {}, fs, cwd: "/", signal: controller.signal, memoryBudget,
      args: ["--quiet", "--page-size", "Letter", "--margin-top", "0", "--margin-bottom", "0",
        "--margin-left", "0", "--margin-right", "0", "--disable-smart-shrinking", "/input.html", "/out.pdf"],
      stdin: toByteSource(""), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } },
    },
  };
}

test("disabled smart shrinking preserves native dimensions on a document wider than the print area", async () => {
  const f = await fixture();
  const result = await runWkhtmltopdf(f.context);
  assert.equal(result.exitCode, nativeDisabled.exitCode, Buffer.concat(f.errors).toString());
  assert.equal(Buffer.concat(f.errors).toString(), nativeDisabled.stderr);
  const doc = PdfDocument.load(await readFuseFile(f.context.fs, "/out.pdf"));
  assert.equal(doc.pageCount, nativeDisabled.pages);
  const page = doc.getPage(0);
  assert.deepEqual(page.getMediaBox(), nativeDisabled.mediaBox);
  const glyphs = page.evaluateDisplayList().glyphs;
  const marker = glyphs.find(glyph => glyph.unicode === "M")!;
  assert.equal(marker.matrix[4], nativeDisabled.markerX);
  assert.equal(marker.fontSize, nativeDisabled.fontSize);
  const overflow = glyphs.find(glyph => glyph.unicode === "O")!;
  assert.equal(overflow.matrix[4], 720);
  assert.ok(overflow.bbox[0] > page.width, "overflow must stay outside the physical page instead of shrinking to fit");
  assert.equal(f.context.memoryBudget.liveBytes, 0);
});

test("the command accepts disabled shrinking and the standard invocation still succeeds", async () => {
  for (const disabled of [true, false]) {
    const f = await fixture('<!doctype html><meta charset="utf-8"><title>Audit</title><h1>Hello</h1><p>A compact paragraph with <b>bold</b> text.</p>');
    if (!disabled) f.context.args = f.context.args.filter(arg => arg !== "--disable-smart-shrinking");
    const result = await createWkhtmltopdfCommand().execute(f.context);
    assert.equal(result.exitCode, 0, Buffer.concat(f.errors).toString());
    assert.equal(f.errors.length, 0);
    const page = PdfDocument.load(await readFuseFile(f.context.fs, "/out.pdf")).getPage(0);
    assert.ok(page.extractText().includes("Hello"));
    assert.ok(page.extractText().includes("bold"));
    assert.equal(f.context.memoryBudget.liveBytes, 0);
  }
});

for (const limits of [{ maxOutputBytes: 1 }, { maxPages: 1 }, { resources: { maxRetainedBytes: 1 } }]) {
  test(`disabled shrinking retains caller limits ${JSON.stringify(limits)} and existing output`, async () => {
    const f = await fixture('<p>First</p><p style="page-break-before:always">Second</p>');
    const result = await runWkhtmltopdf(f.context, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(Buffer.concat(f.errors).toString().includes("LIMIT_EXCEEDED"));
    assert.deepEqual(await readFuseFile(f.context.fs, "/out.pdf"), f.original);
    assert.equal(f.context.memoryBudget.liveBytes, 0);
  });
}

test("disabled shrinking preserves output on unsupported content and memory exhaustion", async () => {
  const unsupported = await fixture('<div style="display:flex">Unsupported</div>');
  assert.equal((await runWkhtmltopdf(unsupported.context)).exitCode, 1);
  assert.ok(Buffer.concat(unsupported.errors).toString().includes("Unsupported CSS"));
  assert.deepEqual(await readFuseFile(unsupported.context.fs, "/out.pdf"), unsupported.original);
  assert.equal(unsupported.context.memoryBudget.liveBytes, 0);
  const bounded = await fixture();
  bounded.context.memoryBudget = new PdfMemoryBudget(100);
  await assert.rejects(runWkhtmltopdf(bounded.context), { code: "E_LIMIT" });
  assert.deepEqual(await readFuseFile(bounded.context.fs, "/out.pdf"), bounded.original);
  assert.equal(bounded.context.memoryBudget.liveBytes, 0);
});

test("disabled shrinking retains cancellation during rendering and preserves output", async () => {
  const f = await fixture("<p>text</p>".repeat(512));
  const reason = new Error("cancel rendering");
  const renderer = createPdfAstRenderer();
  await assert.rejects(runWkhtmltopdf(f.context, { renderer: {
    profile: renderer.profile,
    async open(request) {
      const pending = renderer.open(request);
      assert.ok(f.context.memoryBudget.liveBytes > 0);
      f.controller.abort(reason);
      return pending;
    },
  } }), error => error === reason);
  assert.deepEqual(await readFuseFile(f.context.fs, "/out.pdf"), f.original);
  assert.equal(f.context.memoryBudget.liveBytes, 0);
});
