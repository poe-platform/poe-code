import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./command.js";

async function fixture(args: string[], html: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode(html));
  await writeFuseFile(fs, "/output.pdf", new TextEncoder().encode("KEEP"));
  const diagnostics: Uint8Array[] = [];
  const controller = new AbortController();
  return {
    controller,
    context: {
      command: "wkhtmltopdf", env: {}, args: [...args, "input.html", "output.pdf"], fs, cwd: "/",
      signal: controller.signal, memoryBudget: new PdfMemoryBudget(8 * 1024 * 1024),
      stdin: toByteSource(""), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { diagnostics.push(bytes); } },
    },
    async bytes() { return readFuseFile(fs, "/output.pdf"); },
    stderr() { return Buffer.concat(diagnostics).toString(); },
  };
}

// Recorded with wkhtmltopdf 0.12.6.1 (with patched qt), --quiet, with and
// without --viewport-size 800x600: exit 0, empty stderr, one 595x842 page,
// text "Hello\nA compact paragraph with bold text.". No native execution in tests.
for (const cli of [false, true]) for (const args of [[], ["--viewport-size", "800x600"]]) {
  test(`recorded upstream viewport conversion (cli=${cli}, args=${args})`, async () => {
    const f = await fixture(["--quiet", ...args], '<!doctype html><meta charset="utf-8"><title>Audit</title><h1>Hello</h1><p>A compact paragraph with <b>bold</b> text.</p>');
    const result = cli ? await createWkhtmltopdfCommand().execute(f.context) : await runWkhtmltopdf(f.context);
    assert.equal(result.exitCode, 0, f.stderr());
    assert.equal(f.stderr(), "");
    const doc = PdfDocument.load(await f.bytes());
    assert.equal(doc.pageCount, 1);
    const page = doc.getPage(0);
    assert.ok(Math.abs(page.width - 595) < 1);
    assert.ok(Math.abs(page.height - 842) < 1);
    assert.equal(page.extractText().trim(), "Hello\nA compact paragraph with bold text.");
    assert.equal(f.context.memoryBudget.liveBytes, 0);
  });
}

test("viewport controls wrapping and CSS geometry without changing paper size", async t => {
  const doc = PdfDocument.create();
  const page = doc.addPage({ width: 612, height: 792 });
  t.mock.method(PdfDocument, "create", () => doc);
  t.mock.method(doc, "addPage", () => page);
  const draw = t.mock.method(page, "drawText");
  for (const [size, left, top] of [["200x100", 15, 7.5], ["400x300", 30, 22.5]] as const) {
    draw.mock.resetCalls();
    const f = await fixture(["--viewport-size", size, "--page-size", "Letter", "--margin-top", "0", "--margin-left", "0"],
      '<div style="position:absolute;left:10vw;top:10vh">MARK</div><p>' + "word ".repeat(20) + "</p>");
    assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, f.stderr());
    const mark = draw.mock.calls.find(call => call.arguments[0] === "MARK")!.arguments[1]!;
    assert.equal(mark.x, left);
    assert.equal(mark.y, 792 - top - 11);
    const lines = draw.mock.calls.filter(call => call.arguments[0].startsWith("word"));
    assert.equal(lines.length, size === "200x100" ? 4 : 2);
    const output = PdfDocument.load(await f.bytes()).getPage(0);
    assert.equal(output.width, 612);
    assert.equal(output.height, 792);
  }
});

for (const size of ["", "800", "800X600", "800x600x1", "0x600", "-1x600", "800xNaN", "800x1.5", "2147483648x600"]) {
  test(`invalid viewport ${JSON.stringify(size)} preserves output`, async () => {
    const f = await fixture(["--viewport-size", size], "<p>Hello</p>");
    assert.equal((await runWkhtmltopdf(f.context)).exitCode, 1);
    assert.ok(f.stderr().includes("INVALID_VALUE (--viewport-size)"), f.stderr());
    assert.equal(new TextDecoder().decode(await f.bytes()), "KEEP");
    assert.equal(f.context.memoryBudget.liveBytes, 0);
  });
}

test("viewport rendering retains page and shared memory limits and preserves output on failure", async () => {
  for (const failure of ["pages", "memory", "css"] as const) {
    const f = await fixture(["--viewport-size", "200x100"], failure === "css" ? '<p style="display:flex">Hello</p>' : "<p>Hello</p>".repeat(100));
    if (failure === "memory") {
      f.context.memoryBudget = new PdfMemoryBudget(8192);
      await assert.rejects(runWkhtmltopdf(f.context), { code: "E_LIMIT" });
    } else {
      assert.equal((await runWkhtmltopdf(f.context, { limits: { maxPages: 1 } })).exitCode, 1);
      assert.ok(f.stderr().includes(failure === "pages" ? "LIMIT_EXCEEDED" : "UNSUPPORTED_CAPABILITY"), f.stderr());
    }
    assert.equal(new TextDecoder().decode(await f.bytes()), "KEEP");
    assert.equal(f.context.memoryBudget.liveBytes, 0);
  }
});

test("viewport rendering remains cancellable and releases shared memory", async t => {
  const f = await fixture(["--viewport-size", "800x600"], "<p>Hello</p>".repeat(512));
  const reason = new Error("cancel viewport layout");
  const create = PdfDocument.create;
  t.mock.method(PdfDocument, "create", (...args: Parameters<typeof PdfDocument.create>) => {
    f.controller.abort(reason);
    return create(...args);
  });
  await assert.rejects(runWkhtmltopdf(f.context), error => error === reason);
  assert.equal(new TextDecoder().decode(await f.bytes()), "KEEP");
  assert.equal(f.context.memoryBudget.liveBytes, 0);
});
