import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./command.js";
import { collectCss } from "./css.js";
import { parse } from "parse5";

const html = `<!doctype html><meta charset="utf-8"><title>Media</title><style>
p { color:black }
@media screen { #rule { color:blue } }
@media print { #rule { color:red } }
</style><style media="screen">#sheet { color:blue }</style><style media="print">#sheet { color:red }</style><p id="rule">RULE</p><p id="sheet">SHEET</p>`;

async function fixture(source = html, args = ["--print-media-type"], memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024)) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/output.pdf", new TextEncoder().encode("KEEP"));
  const errors: string[] = [];
  const controller = new AbortController();
  return { fs, errors, controller, context: {
    command: "wkhtmltopdf", args: [...args, "input.html", "output.pdf"], fs, cwd: "/", env: {},
    memoryBudget, signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { errors.push(new TextDecoder().decode(bytes)); } },
  } };
}

// Recorded with wkhtmltopdf 0.12.6 (patched Qt), --quiet and the HTML above:
// both invocations exit 0 with empty stderr, RULE/SHEET are blue by default,
// and red with --print-media-type. No native executable runs in this suite.
test("screen and print select the recorded upstream colors for rules and style elements", async () => {
  for (const [args, color] of [[[], { r: 0, g: 0, b: 1 }], [["--print-media-type"], { r: 1, g: 0, b: 0 }]] as const) {
    const f = await fixture(html, [...args]);
    assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, f.errors.join(""));
    assert.deepEqual(f.errors, []);
    const page = PdfDocument.load(await readFuseFile(f.fs, "/output.pdf")).getPage(0);
    assert.equal(page.extractText().trim(), "RULE\nSHEET");
    for (const glyph of page.evaluateDisplayList().glyphs) assert.deepEqual(glyph.color, color);
    assert.equal(f.context.memoryBudget.liveBytes, 0);
  }
});

test("command entry point accepts print media without CSS", async () => {
  const f = await fixture("<h1>Hello</h1><p>A compact paragraph with <b>bold</b> text.</p>");
  assert.equal((await createWkhtmltopdfCommand().execute(f.context)).exitCode, 0, f.errors.join(""));
  assert.ok(PdfDocument.load(await readFuseFile(f.fs, "/output.pdf")).getPage(0).extractText().includes("Hello"));
});

test("matching nested media preserves cascade order and ignores inactive unsupported declarations", async () => {
  const f = await fixture(`<style>
    @media screen { p { display:flex } }
    p { color:blue }
    @media all { @media only print { p { color:red!important } } }
    @media not screen { p { color:green } }
    @media screen, print { p { font-size:20pt } }
    p { color:black }
  </style><p>PRINT</p>`);
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, f.errors.join(""));
  const glyph = PdfDocument.load(await readFuseFile(f.fs, "/output.pdf")).getPage(0).evaluateDisplayList().glyphs[0]!;
  assert.deepEqual(glyph.color, { r: 1, g: 0, b: 0 });
  assert.equal(glyph.fontSize, 20);
});

test("media selection stays local to each input and includes page rules", async () => {
  const source = `<style media="screen, print">p { color:green }</style><style>
    @media screen { @page { size:200pt 300pt } }
    @media print { @page { size:300pt 400pt } }
  </style><p>PAGE</p>`;
  const f = await fixture(source, []);
  await writeFuseFile(f.fs, "/second.html", new TextEncoder().encode(source));
  f.context.args = ["input.html", "second.html", "--print-media-type", "output.pdf"];
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, f.errors.join(""));
  const doc = PdfDocument.load(await readFuseFile(f.fs, "/output.pdf"));
  assert.equal(doc.pageCount, 2);
  assert.deepEqual(doc.getPage(0).getMediaBox(), [0, 0, 200, 300]);
  assert.deepEqual(doc.getPage(1).getMediaBox(), [0, 0, 300, 400]);
  for (let i = 0; i < 2; i++) assert.deepEqual(doc.getPage(i).evaluateDisplayList().glyphs[0]!.color, { r: 0, g: 128 / 255, b: 0 });
});

test("unsupported media features and stylesheet acquisition preserve the destination", async () => {
  for (const source of [
    "<style>@media print and (min-width:1px) { p { color:red } }</style><p>PRINT</p>",
    '<style media="(color)">p { color:red }</style><p>PRINT</p>',
    '<link rel="stylesheet" media="print" href="https://example.com/print.css"><p>PRINT</p>',
    '<style>@media print { @import "file:///host.css"; }</style><p>PRINT</p>',
  ]) {
    const f = await fixture(source);
    assert.equal((await runWkhtmltopdf(f.context)).exitCode, 1);
    assert.ok(f.errors.join("").includes("UNSUPPORTED_CAPABILITY"));
    assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.pdf")), "KEEP");
    assert.equal(f.context.memoryBudget.liveBytes, 0);
  }
});

test("print media obeys caller memory and output budgets without publication", async () => {
  const f = await fixture(html, ["--print-media-type"], new PdfMemoryBudget(1024));
  await assert.rejects(runWkhtmltopdf(f.context), { code: "E_LIMIT" });
  assert.equal(f.context.memoryBudget.liveBytes, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.pdf")), "KEEP");
  const output = await fixture();
  assert.equal((await runWkhtmltopdf(output.context, { limits: { maxOutputBytes: 10 } })).exitCode, 1);
  assert.ok(output.errors.join("").includes("LIMIT_EXCEEDED"));
  assert.equal(new TextDecoder().decode(await readFuseFile(output.fs, "/output.pdf")), "KEEP");
  assert.equal(output.context.memoryBudget.liveBytes, 0);
});

test("media traversal remains cancellable between rules", () => {
  const controller = new AbortController();
  const steps = collectCss(parse(`<style>@media print { ${"p { color:red }".repeat(128)} }</style>`), controller.signal, "print");
  for (let i = 0; i < 10; i++) assert.equal(steps.next().done, false);
  const reason = new Error("cancel media traversal");
  controller.abort(reason);
  assert.throws(() => steps.next(), error => error === reason);
});

test("cancelled print conversion preserves output and releases caller memory", async () => {
  const f = await fixture();
  const pending = runWkhtmltopdf(f.context);
  const reason = new Error("cancel print conversion");
  f.controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.pdf")), "KEEP");
  assert.equal(f.context.memoryBudget.liveBytes, 0);
});
