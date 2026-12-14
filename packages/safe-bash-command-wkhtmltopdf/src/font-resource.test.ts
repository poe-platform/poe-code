import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf, createPdfAstRenderer, parseInvocation, wkhtmltopdfLimits } from "./index.js";

const encoder = new TextEncoder();
const font = await readFile(new URL("./fixtures/cjk-font/regular.ttf", import.meta.url));
async function fixture(html = "<html><body>中文 ASCII</body></html>") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", encoder.encode(html));
  await writeFuseFile(fs, "/font.ttf", font);
  await writeFuseFile(fs, "/output.pdf", encoder.encode("KEEP"));
  const controller = new AbortController();
  const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
  return {
    controller,
    context: {
      command: "wkhtmltopdf", args: ["--font-file", "font.ttf", "input.html", "output.pdf"],
      fs, cwd: "/", env: {}, signal: controller.signal, memoryBudget,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    },
    output: () => readFuseFile(fs, "/output.pdf"),
  };
}

test("SDK embeds a supplied CJK/ASCII font with searchable text", async () => {
  const f = await fixture();
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0);
  assert.equal(PdfDocument.load(await f.output()).getPage(0).extractText().trim(), "中文 ASCII");
  assert.equal(f.context.memoryBudget.liveBytes, 0);
});

test("command uses the supplied font for headings, tables and page furniture too", async () => {
  const f = await fixture("<h1>中文</h1><table><tr><th>ASCII</th></tr><tr><td>中文</td></tr></table>");
  f.context.args.unshift("--header-left", "中文");
  assert.partialDeepStrictEqual(await createWkhtmltopdfCommand().execute(f.context), { exitCode: 0 });
  const text = PdfDocument.load(await f.output()).getPage(0).extractText();
  assert.equal(text.split("中文").length - 1, 3);
  assert.ok(text.includes("ASCII"));
});

for (const html of ["<p>中文 😀</p>", "<p>中文 日</p>"]) {
  test(`missing glyph preserves output: ${html}`, async () => {
    const f = await fixture(html);
    assert.deepEqual(await runWkhtmltopdf(f.context), { kind: "rejected", exitCode: 1, code: "UNSUPPORTED_CAPABILITY" });
    assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
    assert.equal(f.context.memoryBudget.liveBytes, 0);
  });
}

for (const resources of [{ maxInputBytes: font.length - 1 }, { maxRetainedBytes: font.length - 1 }, { maxResources: 1 }]) {
  test(`font resource limit preserves output: ${JSON.stringify(resources)}`, async () => {
    const f = await fixture();
    assert.deepEqual(await runWkhtmltopdf(f.context, { limits: { resources } }), { kind: "rejected", exitCode: 1, code: "LIMIT_EXCEEDED" });
    assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
    assert.equal(f.context.memoryBudget.liveBytes, 0);
  });
}

test("without a supplied font CJK remains an explicit unsupported capability", async () => {
  const f = await fixture();
  f.context.args.splice(0, 2);
  assert.deepEqual(await runWkhtmltopdf(f.context), { kind: "rejected", exitCode: 1, code: "UNSUPPORTED_CAPABILITY" });
  assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
});

test("font reads remain cancellable and preserve the destination", async t => {
  const f = await fixture();
  const read = f.context.fs.read.bind(f.context.fs);
  const reason = new Error("cancel font read");
  t.mock.method(f.context.fs, "read", async (...args: Parameters<typeof read>) => {
    const bytes = await read(...args);
    if (bytes.length === font.length) f.controller.abort(reason);
    return bytes;
  });
  await assert.rejects(runWkhtmltopdf(f.context), error => error === reason);
  assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
  assert.equal(f.context.memoryBudget.liveBytes, 0);
});

test("font output remains subject to the PDF output limit", async () => {
  const f = await fixture();
  assert.deepEqual(await runWkhtmltopdf(f.context, { limits: { maxOutputBytes: 100 } }),
    { kind: "rejected", exitCode: 1, code: "LIMIT_EXCEEDED" });
  assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
  assert.equal(f.context.memoryBudget.liveBytes, 0);
});

test("the output cannot overwrite the explicitly supplied font", async () => {
  const f = await fixture();
  f.context.args[f.context.args.length - 1] = "font.ttf";
  assert.deepEqual(await runWkhtmltopdf(f.context), { kind: "rejected", exitCode: 1, code: "INVALID_VALUE" });
  assert.deepEqual(await readFuseFile(f.context.fs, "/font.ttf"), new Uint8Array(font));
});

for (const path of ["", "-"]) {
  test(`font-file requires an explicit file path: ${JSON.stringify(path)}`, async () => {
    const f = await fixture("<p>ASCII</p>");
    f.context.args[1] = path;
    assert.deepEqual(await runWkhtmltopdf(f.context), { kind: "rejected", exitCode: 1, code: "INVALID_VALUE" });
    assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
  });
}


test("font parsing admits allocations to the shared memory budget", async () => {
  const budget = new PdfMemoryBudget(1023);
  await assert.rejects(createPdfAstRenderer().open({
    job: parseInvocation(["input.html", "output.pdf"], {}), inputs: [], font,
    signal: new AbortController().signal, limits: wkhtmltopdfLimits, memoryBudget: budget,
  }), { code: "E_LIMIT" });
  assert.equal(budget.liveBytes, 0);
});

test("font parsing has a local retained limit even without a shared budget", async () => {
  await assert.rejects(createPdfAstRenderer().open({
    job: parseInvocation(["input.html", "output.pdf"], {}), inputs: [], font,
    signal: new AbortController().signal,
    limits: { ...wkhtmltopdfLimits, resources: { ...wkhtmltopdfLimits.resources, maxRetainedBytes: font.length + 1023 } },
  }), { code: "LIMIT_EXCEEDED" });
});
