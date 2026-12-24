import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, dictGet } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf, type WkhtmltopdfCommandOptions } from "./index.js";
import reference from "./forms-reference.json" with { type: "json" };

async function render(html: string, args = ["--enable-forms"], options: WkhtmltopdfCommandOptions = {},
  signal = new AbortController().signal, memoryBudget = new PdfMemoryBudget(32 * 1024 * 1024), sdk = false) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("existing PDF");
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode(html));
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
  } finally { assert.equal(memoryBudget.liveBytes, 0); }
}

function value(v: ReturnType<typeof dictGet>): unknown {
  if (v?.kind === "name") return v.decoded;
  if (v?.kind === "string") return new TextDecoder(v.bytes[0] === 254 ? "utf-16be" : "utf-8").decode(v.bytes);
  if (v?.kind === "array") return v.items.map(value);
  if (v?.kind === "number" || v?.kind === "boolean") return v.value;
  return undefined;
}

function widgets(doc: PdfDocument, page = 0) {
  return (doc.cos.resolveArray(dictGet(doc.getPage(page).dict, "Annots"))?.items ?? [])
    .map(ref => ({ ref, dict: doc.cos.resolveDict(ref)! })).filter(({ dict }) => value(dictGet(dict, "Subtype")) === "Widget");
}

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.002, `${actual} != ${expected}`);
}

test("enable-forms emits native-style field dictionaries, values and positioned geometry", async () => {
  const result = await render(reference.html, ["--enable-forms", "--margin-left", "0", "--margin-top", "0"]);
  assert.equal(result.exitCode, reference.exitCode, result.stderr);
  assert.equal(result.stderr, reference.stderr);
  const doc = PdfDocument.load(result.bytes), page = doc.getPage(0);
  const fields = widgets(doc);
  assert.equal(fields.length, reference.fields.length);
  const form = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm"))!;
  assert.deepEqual(doc.cos.resolveArray(dictGet(form, "Fields"))!.items.map(value => value.kind === "ref" && value.objectNumber), fields.map(({ ref }) => ref.kind === "ref" && ref.objectNumber));
  assert.ok(doc.cos.resolveDict(dictGet(form, "DR")));
  for (const [i, { dict }] of fields.entries()) {
    const expected = reference.fields[i]!;
    for (const key of ["T", "FT", "F", "Ff", "MaxLen"] as const) assert.equal(value(dictGet(dict, key)), expected[key]);
    if (expected.V !== undefined) assert.equal(value(dictGet(dict, "V")), expected.V);
    if (expected.AS !== undefined) assert.equal(value(dictGet(dict, "AS")), expected.AS);
    const pageRef = dictGet(dict, "P");
    assert.ok(pageRef?.kind === "ref");
    assert.equal(pageRef.objectNumber, page.ref.objectNumber);
    assert.equal(pageRef.generationNumber, page.ref.generationNumber);
    const rect = value(dictGet(dict, "Rect")) as number[];
    near(rect[0]!, expected.Rect[0]!);
    near(rect[2]! - rect[0]!, expected.Rect[2]! - expected.Rect[0]!);
    near(rect[3]! - rect[1]!, expected.Rect[3]! - expected.Rect[1]!);
    near(page.height - rect[3]!, reference.pageHeight - expected.Rect[3]!);
  }
  assert.equal(value(dictGet(fields[4]!.dict, "V")), "hello\nworld", "retain textarea contents even though Qt omits its V");
  assert.equal(value(dictGet(fields[2]!.dict, "V")), "Yes");
  assert.equal(value(dictGet(fields[3]!.dict, "V")), "Off");
  const normal = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(dictGet(fields[2]!.dict, "AP"))!, "N"))!;
  for (const state of ["Yes", "Off"]) assert.equal(doc.cos.resolve(dictGet(normal, state))?.kind, "stream");
});

test("forms are opt-in, accept documents without controls, and use the final page setting", async () => {
  for (const args of [[], ["--disable-forms"], ["--enable-forms", "--disable-forms"]]) {
    const result = await render('<p>Report <input name="answer" value="42"></p>', args);
    assert.equal(result.exitCode, 0, result.stderr);
    const doc = PdfDocument.load(result.bytes);
    assert.equal(widgets(doc).length, 0);
    assert.ok(doc.getPage(0).extractText().includes("Report"));
  }
  const result = await render("<h1>Hello</h1><p>A compact paragraph.</p>", undefined, {}, undefined, undefined, true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(widgets(PdfDocument.load(result.bytes)).length, 0);
});

test("inline controls take space, wrap, paginate, and stay aligned after zoom and copies", async () => {
  const html = '<p>Before <input name="first" value="42" style="width:80px;height:24px"> after<br><input type="checkbox" name="agree" checked> yes</p><p class="page-break"><input name="second" value="next"></p>';
  const result = await render(html, ["--enable-forms", "--zoom", "1.5", "--copies", "2", "--collate", "--page-width", "220pt"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const doc = PdfDocument.load(result.bytes);
  assert.equal(doc.pageCount, 4);
  for (const page of [0, 2]) {
    const fields = widgets(doc, page);
    assert.equal(fields.length, 2);
    const first = value(dictGet(fields[0]!.dict, "Rect")) as number[];
    near(first[2]! - first[0]!, (60 + 1.5) * 1.5);
    const second = value(dictGet(fields[1]!.dict, "Rect")) as number[];
    assert.ok(second[3]! < first[1]!);
    assert.equal(widgets(doc, page + 1).length, 1);
  }
});

for (const limits of [{ maxOutputBytes: 100 }, { resources: { maxWork: 1 } }, { maxPages: 1 }]) {
  test(`forms preserve output on caller limits ${JSON.stringify(limits)}`, async () => {
    const result = await render('<input name="x"><p class="page-break"><input name="y"></p>', undefined, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("LIMIT_EXCEEDED"), result.stderr);
  });
}

test("forms retain caller memory budgets", async () => {
  await assert.rejects(render(reference.html, undefined, {}, undefined, new PdfMemoryBudget(1)), { code: "E_LIMIT" });
});

test("cancellation during form emission preserves the destination and reason", async t => {
  const controller = new AbortController(), reason = new Error("cancel form rendering");
  const doc = PdfDocument.create(), addPage = doc.addPage.bind(doc);
  t.mock.method(PdfDocument, "create", () => doc);
  t.mock.method(doc, "addPage", (...args: Parameters<typeof doc.addPage>) => {
    const page = addPage(...args);
    controller.abort(reason);
    return page;
  });
  await assert.rejects(render(reference.html, undefined, {}, controller.signal), error => error === reason);
});

test("form settings are scoped per input object", async () => {
  const result = await render('<input name="answer" value="42">', ["/input.html", "--enable-forms"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const doc = PdfDocument.load(result.bytes);
  assert.equal(doc.pageCount, 2);
  assert.equal(widgets(doc, 0).length, 1);
  assert.equal(widgets(doc, 1).length, 0);
});

for (const html of ['<input type="file" name="upload">', '<table><tr><td><input name="answer"></td></tr></table>']) {
  test(`unsupported form layout preserves output: ${html}`, async () => {
    const result = await render(html);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("UNSUPPORTED_CAPABILITY"), result.stderr);
  });
}
