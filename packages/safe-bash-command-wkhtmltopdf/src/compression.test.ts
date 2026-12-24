import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument, PdfMemoryBudget, dictGet, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, createPdfAstRenderer, runWkhtmltopdf, wkhtmltopdfLimits } from "./index.js";
import { parseInvocation } from "./parser.js";

const html = '<!doctype html><meta charset="utf-8"><title>Audit</title><h1>Hello</h1><p>A compact paragraph with <b>bold</b> text.</p>';

async function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode(html));
  await writeFuseFile(fs, "/output.pdf", new TextEncoder().encode("KEEP"));
  const controller = new AbortController();
  const diagnostics: Uint8Array[] = [];
  return {
    controller, diagnostics,
    context: {
      command: "wkhtmltopdf", args: [...args, "input.html", "output.pdf"], env: {},
      fs, cwd: "/", signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { diagnostics.push(bytes); } },
    },
  };
}

// Recorded with wkhtmltopdf 0.12.6 (with patched qt), --quiet and the HTML above.
// The baseline page stream uses FlateDecode; --no-pdf-compression has no Filter
// on any stream, including its embedded fonts. Neither invocation emits stderr.
for (const expected of [
  { args: [], filter: "FlateDecode" },
  { args: ["--no-pdf-compression"], filter: undefined },
]) {
  test(`PDF stream filters match native for ${expected.args[0] ?? "default compression"}`, async () => {
    const f = await fixture(expected.args);
    const result = await runWkhtmltopdf(f.context);
    assert.equal(result.exitCode, 0, Buffer.concat(f.diagnostics).toString());
    assert.equal(Buffer.concat(f.diagnostics).toString(), "");
    const doc = PdfDocument.load(await readFuseFile(f.context.fs, "/output.pdf"));
    assert.equal(doc.pageCount, 1);
    assert.equal(doc.getMetadata().title, "Audit");
    const page = doc.getPage(0);
    assert.equal(page.extractText().trim(), "Hello\nA compact paragraph with bold text.");
    const stream = doc.cos.resolve(dictGet(page.pageDict, "Contents"));
    assert.equal(stream?.kind, "stream");
    assert.ok(stream?.kind === "stream");
    const filter = dictGet(stream.dict, "Filter");
    assert.equal(filter?.kind === "name" ? filter.decoded : filter, expected.filter);
    if (expected.filter === undefined) {
      for (const { value } of doc.cos.objects.values()) {
        if (value.kind !== "stream") continue;
        assert.equal(dictGet(value.dict, "Filter"), undefined);
        assert.equal(dictGet(value.dict, "DecodeParms"), undefined);
      }
    }
  });
}

test("command emits uncompressed PDF and retires only its own memory", async () => {
  const f = await fixture(["--no-pdf-compression"]);
  const budget = new PdfMemoryBudget(8 * 1024 * 1024), release = budget.reserve(123);
  const result = await createWkhtmltopdfCommand().execute({ ...f.context, memoryBudget: budget });
  assert.equal(result.exitCode, 0, Buffer.concat(f.diagnostics).toString());
  assert.ok(new TextDecoder().decode(await readFuseFile(f.context.fs, "/output.pdf")).startsWith("%PDF-"));
  assert.equal(budget.liveBytes, 123);
  release();
});

test("uncompressed output respects output limits without replacing an existing file", async () => {
  const f = await fixture(["--no-pdf-compression"]);
  const result = await runWkhtmltopdf(f.context, { limits: { maxOutputBytes: 1 } });
  assert.equal(result.exitCode, 1);
  assert.ok(Buffer.concat(f.diagnostics).toString().includes("LIMIT_EXCEEDED"));
  assert.equal(new TextDecoder().decode(await readFuseFile(f.context.fs, "/output.pdf")), "KEEP");
});

test("uncompressed conversion retains shared-budget rejection and cancellation", async () => {
  for (const cancel of [false, true]) {
    const f = await fixture(["--no-pdf-compression"]);
    const budget = new PdfMemoryBudget(cancel ? 8 * 1024 * 1024 : 1);
    if (cancel) f.controller.abort(new Error("cancel conversion"));
    if (cancel) await assert.rejects(runWkhtmltopdf({ ...f.context, memoryBudget: budget }), error => error === f.controller.signal.reason);
    else await assert.rejects(runWkhtmltopdf({ ...f.context, memoryBudget: budget }), { code: "E_LIMIT" });
    assert.equal(new TextDecoder().decode(await readFuseFile(f.context.fs, "/output.pdf")), "KEEP");
    assert.equal(budget.liveBytes, 0);
  }
});

test("uncompressed embedded fonts and PNGs retain text, pixels and stream dictionaries", async () => {
  const f = await fixture(["--no-pdf-compression", "--font-file", "/font.ttf"]);
  await writeFuseFile(f.context.fs, "/font.ttf", await readFile(new URL("./fixtures/cjk-font/regular.ttf", import.meta.url)));
  const png = encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) });
  await writeFuseFile(f.context.fs, "/input.html", new TextEncoder().encode(`<p>中文</p><img src="data:image/png;base64,${Buffer.from(png).toString("base64")}">`));
  const result = await runWkhtmltopdf(f.context);
  assert.equal(result.exitCode, 0, Buffer.concat(f.diagnostics).toString());
  const doc = PdfDocument.load(await readFuseFile(f.context.fs, "/output.pdf"));
  assert.equal(doc.getPage(0).extractText().trim(), "中文");
  assert.deepEqual(doc.getPage(0).evaluateDisplayList().images[0]!.decodedRgba, new Uint8Array([255, 0, 0, 255]));
  for (const { value } of doc.cos.objects.values()) {
    if (value.kind === "stream") assert.equal(dictGet(value.dict, "Filter"), undefined);
  }
});

test("uncompressed rendering can be cancelled after work starts and releases its memory", async () => {
  const controller = new AbortController(), budget = new PdfMemoryBudget(8 * 1024 * 1024);
  const pending = createPdfAstRenderer().open({
    job: parseInvocation(["--no-pdf-compression", "input", "output"], {}),
    inputs: [new TextEncoder().encode("<p>text</p>".repeat(512))],
    signal: controller.signal, memoryBudget: budget, limits: wkhtmltopdfLimits,
  });
  assert.ok(budget.liveBytes > 0);
  const reason = new Error("cancel active rendering");
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(budget.liveBytes, 0);
});

test("no-pdf-compression preserves the JPEG codec selected by image-quality", async () => {
  const f = await fixture(["--no-pdf-compression", "--image-quality", "80"]);
  const png = encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) });
  await writeFuseFile(f.context.fs, "/input.html", new TextEncoder().encode(`<img src="data:image/png;base64,${Buffer.from(png).toString("base64")}">`));
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, Buffer.concat(f.diagnostics).toString());
  const doc = PdfDocument.load(await readFuseFile(f.context.fs, "/output.pdf"));
  const filters = [...doc.cos.objects.values()].flatMap(({ value }) => value.kind === "stream" ? [dictGet(value.dict, "Filter")] : []);
  assert.deepEqual(filters.filter(filter => filter !== undefined).map(filter => filter.kind === "name" ? filter.decoded : filter), ["DCTDecode"]);
  assert.equal(doc.getPage(0).evaluateDisplayList().images.length, 1);
});
