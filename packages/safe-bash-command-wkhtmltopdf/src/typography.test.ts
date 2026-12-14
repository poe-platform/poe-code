import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./command.js";

async function render(t: TestContext, html: string, cli = false, args: string[] = [], limits = {}) {
  const doc = PdfDocument.create();
  const page = doc.addPage({ width: 612, height: 792 });
  t.mock.method(PdfDocument, "create", () => doc);
  t.mock.method(doc, "addPage", () => page);
  const draw = t.mock.method(page, "drawText");
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(html);
  const original = new TextEncoder().encode("existing destination");
  await writeFuseFile(fs, "/input.html", source);
  await writeFuseFile(fs, "/output.pdf", original);
  const errors: string[] = [];
  const context = {
    command: "wkhtmltopdf", env: {},
    args: ["--quiet", "--page-width", "8.5in", "--page-height", "11in", "--margin-top", "0", "--margin-right", "0", "--margin-bottom", "0", "--margin-left", "0", ...args, "/input.html", "/output.pdf"],
    fs, cwd: "/", signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(new TextDecoder().decode(bytes)); } },
  };
  const result = cli ? await createWkhtmltopdfCommand({ limits }).execute(context) : await runWkhtmltopdf(context, { limits });
  assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
  const bytes = await readFuseFile(fs, "/output.pdf");
  if (result.exitCode) assert.deepEqual(bytes, original);
  else assert.equal(PdfDocument.load(bytes).pageCount, 1);
  return { result, errors: errors.join(""), calls: draw.mock.calls.map(call => ({ text: call.arguments[0], ...call.arguments[1] })) };
}

for (const cli of [false, true]) {
  test(`small colored positioned stamp preserves page and source (cli=${cli})`, async t => {
    const { result, errors, calls } = await render(t, '<html><body style="margin:0;padding:0"><div style="position:absolute;left:74pt;top:112pt;font-size:10pt;color:#b00020">DEMO ONLY</div><p>Body</p></body></html>', cli);
    assert.equal(result.exitCode, 0, errors);
    assert.deepEqual(calls.map(c => [c.text, c.x, c.y, c.size, c.color]), [
      ["DEMO ONLY", 74, 670, 10, { r: 176 / 255, g: 0, b: 32 / 255 }],
      ["Body", 0, 781, 11, { r: 0.12, g: 0.12, b: 0.12 }],
    ]);
  });
}

test("text style inherits through class rules and restores after overrides", async t => {
  const { result, errors, calls } = await render(t, `<style>
    body { font-size:10pt; color:navy }
    .large { font-size:20pt; color:rgb(255, 0, 0) !important }
    #stamp { color:lime }
  </style><body><div>A</div><div id="stamp" class="large" style="color:blue"><p>B</p></div><div>C</div></body>`);
  assert.equal(result.exitCode, 0, errors);
  assert.deepEqual(calls.map(c => [c.text, c.size, c.color]), [
    ["A", 10, { r: 0, g: 0, b: 128 / 255 }],
    ["B", 20, { r: 1, g: 0, b: 0 }],
    ["C", 10, { r: 0, g: 0, b: 128 / 255 }],
  ]);
  assert.ok(calls[2]!.y! < calls[1]!.y! - 20);
});

test("inline text keeps a shared baseline and advances by selected glyph sizes", async t => {
  const { result, errors, calls } = await render(t, '<p style="font-size:10pt;color:#123">A<span style="font-size:20pt;color:rgb(100% 0% 0%)">W</span>B</p>');
  assert.equal(result.exitCode, 0, errors);
  assert.deepEqual(calls.map(c => [c.text, c.size, c.y]), [["A", 10, 772], ["W", 20, 772], ["B", 10, 772]]);
  assert.ok(Math.abs(calls[1]!.x! - 6.67) < 0.001);
  assert.ok(Math.abs(calls[2]!.x! - 25.55) < 0.001);
  assert.deepEqual(calls[0]!.color, { r: 17 / 255, g: 34 / 255, b: 51 / 255 });
  assert.deepEqual(calls[1]!.color, { r: 1, g: 0, b: 0 });
});

test("wrapping measures narrow and wide glyphs at the selected size", async t => {
  const { result, errors, calls } = await render(t, '<div style="width:40pt;font-size:10pt">iiii iiii WWWW WWWW</div>');
  assert.equal(result.exitCode, 0, errors);
  assert.deepEqual(calls.map(c => c.text), ["iiii iiii", "WWWW", "WWWW"]);
});

for (const [length, size] of [["12pt", 12], ["16px", 12], ["1in", 72], ["2.54cm", 72], ["25.4mm", 72], ["1pc", 12], ["0", 0]] as const) {
  test(`font-size accepts ${length}`, async t => {
    const { result, errors, calls } = await render(t, `<p style="font-size:${length}">A</p>`, false, ["--dpi", "300"]);
    assert.equal(result.exitCode, 0, errors);
    assert.ok(size === 0 ? calls.length === 0 : Math.abs(calls[0]!.size! - size) < 0.001);
  });
}

for (const style of ["font-family:Helvetica", "font-weight:bold", "font-size:-1pt", "font-size:2em", "color:rgba(0,0,0,.5)", "color:#1234", "color:unknown", "color:rgb(1,2)", "overflow:hidden", "box-sizing:border-box"]) {
  test(`unsupported typography stays explicit and atomic: ${style}`, async t => {
    const { result, errors } = await render(t, `<div style="${style}">A</div>`);
    assert.equal(result.exitCode, 1);
    assert.match(errors, /UNSUPPORTED_CAPABILITY/);
  });
}

test("colored typography honors grayscale output", async t => {
  const { result, errors, calls } = await render(t, '<p style="color:red">A</p>', false, ["--grayscale"]);
  assert.equal(result.exitCode, 0, errors);
  assert.deepEqual(calls[0]!.color, { r: 0.299, g: 0.299, b: 0.299 });
});

test("styled output still obeys publication quotas", async t => {
  const { result, errors } = await render(t, '<p style="font-size:10pt;color:red">A</p>', false, [], { maxOutputBytes: 10 });
  assert.equal(result.exitCode, 1);
  assert.match(errors, /LIMIT_EXCEEDED/);
});

for (const [color, expected] of [
  ["#A0B1C2", { r: 160 / 255, g: 177 / 255, b: 194 / 255 }],
  ["RGB(100%, 0%, 50%)", { r: 1, g: 0, b: 0.5 }],
  ["rgb(-10 300 128)", { r: 0, g: 1, b: 128 / 255 }],
  ["ReBeccAPurple", { r: 102 / 255, g: 51 / 255, b: 153 / 255 }],
] as const) {
  test(`text color accepts ${color}`, async t => {
    const { result, errors, calls } = await render(t, `<p style="color:${color}">A</p>`);
    assert.equal(result.exitCode, 0, errors);
    assert.deepEqual(calls[0]!.color, expected);
  });
}

test("inline word boundaries and whitespace survive style changes and wrapping", async t => {
  const { result, errors, calls } = await render(t, '<p style="font-size:10pt;width:40pt">  A <span style="color:red">B</span>  C<br><span style="color:blue">WW</span>WW D </p>');
  assert.equal(result.exitCode, 0, errors);
  assert.deepEqual(calls.map(c => c.text), ["A ", "B", " C", "WW", "WW", "D"]);
  assert.equal(calls[0]!.y, calls[2]!.y);
  assert.equal(calls[3]!.y, calls[4]!.y);
  assert.ok(calls[5]!.y! < calls[4]!.y!);
});

test("explicit inheritance and currentColor keep the parent's computed style", async t => {
  const { result, errors, calls } = await render(t, '<div style="font-size:16px;color:teal"><p style="font-size:inherit;color:currentColor">A</p><p style="font-size:unset;color:inherit">B</p></div>');
  assert.equal(result.exitCode, 0, errors);
  assert.deepEqual(calls.map(c => [c.text, c.size, c.color]), [
    ["A", 12, { r: 0, g: 128 / 255, b: 128 / 255 }],
    ["B", 12, { r: 0, g: 128 / 255, b: 128 / 255 }],
  ]);
});

test("font measurements yield inside long words and honor cancellation", async () => {
  const { layoutTextLines } = await import("./text-layout.js");
  const controller = new AbortController();
  const reason = new Error("cancel typography layout");
  const steps = layoutTextLines([{ text: "W".repeat(4096), style: { fontSize: 10 } }], 400, "Helvetica", 11, controller.signal);
  for (let i = 0; i < 3; i++) assert.equal(steps.next().done, false);
  controller.abort(reason);
  assert.throws(() => steps.next(), error => error === reason);
});
