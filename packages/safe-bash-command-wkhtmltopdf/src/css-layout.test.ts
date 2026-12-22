import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./command.js";
import { pdfAstRendererProfile } from "./pdf-renderer.js";
import { requireRendererFeatures } from "./engine.js";

async function render(t: TestContext, html: string, args: string[] = [], cli = false) {
  const doc = PdfDocument.create();
  const page = doc.addPage({ width: 612, height: 792 });
  t.mock.method(PdfDocument, "create", () => doc);
  t.mock.method(doc, "addPage", () => page);
  const draw = t.mock.method(page, "drawText");
  const link = t.mock.method(page, "addLinkAnnotation");
  const image = t.mock.method(page, "drawImage");
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  const context = {
    command: "wkhtmltopdf", env: {},
    args: ["--page-size", "Letter", "--margin-top", "0", "--margin-left", "0", ...args, "-", "/out.pdf"],
    fs, cwd: "/", signal: new AbortController().signal,
    stdin: toByteSource(html), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } },
  };
  const result = cli ? await createWkhtmltopdfCommand().execute(context) : await runWkhtmltopdf(context);
  assert.equal(result.exitCode, 0, new TextDecoder().decode(Buffer.concat(stderr)));
  const pdf = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
  return {
    text: pdf.getPage(0).extractText(),
    calls: draw.mock.calls.map(call => ({ text: call.arguments[0], ...call.arguments[1] })),
    links: link.mock.calls.map(call => call.arguments[0]),
    images: image.mock.calls.map(call => call.arguments[1]),
  };
}

for (const cli of [false, true]) {
  test(`absolute CSS stamps keep their coordinates without moving normal flow (cli=${cli})`, async t => {
    const { calls, text } = await render(t, `<div style="position:absolute; top:120pt; left:56pt">REVIEWED</div><div>Body</div>`, [], cli);
    assert.ok(text.includes("REVIEWED"));
    const stamp = calls.find(call => call.text === "REVIEWED")!;
    const body = calls.find(call => call.text === "Body")!;
    assert.equal(stamp.x, 56);
    assert.equal(stamp.y, 792 - 120 - 11);
    assert.equal(body.x, 0);
    assert.equal(body.y, 792 - 11);
  });
}

test("stylesheets cascade by specificity, source order, inline styles and important", async t => {
  const { calls } = await render(t, `<style>
    div { top: 1pt; left: 1pt }
    .stamp { position: absolute; top: 100pt; left: 20pt }
    #review { top: 120pt }
    .stamp { top: 2pt; left: 56pt !important }
  </style><div id="review" class="stamp" style="left:3pt">REVIEWED</div>`);
  assert.equal(calls[0]!.x, 56);
  assert.equal(calls[0]!.y, 792 - 120 - 11);
});

test("nested boxes apply margins and padding once and restore the sibling origin", async t => {
  const { calls } = await render(t, `<body style="margin:0"><div style="margin:20pt 30pt; padding:5pt 7pt"><div>A</div><div>B</div></div><div>C</div></body>`);
  assert.deepEqual(calls.map(call => [call.text, call.x, call.y]), [
    ["A", 37, 792 - 25 - 11],
    ["B", 37, 792 - 25 - 21 - 11],
    ["C", 0, 792 - 20 - 5 - 42 - 5 - 20 - 11],
  ]);
});

test("absolute children use their positioned ancestor, not preceding flowing content", async t => {
  const { calls } = await render(t, `<div style="position:relative; margin-top:40pt; margin-left:20pt; padding:5pt"><div>Before</div><div style="position:absolute; top:10pt; left:12pt">Stamp</div><div>After</div></div>`);
  assert.deepEqual(calls.map(call => [call.text, call.x, call.y]), [
    ["Before", 25, 792 - 45 - 11],
    ["Stamp", 32, 792 - 50 - 11],
    ["After", 25, 792 - 45 - 21 - 11],
  ]);
});

for (const [unit, value] of [["pt", 72], ["px", 96], ["in", 1], ["mm", 25.4], ["cm", 2.54], ["pc", 6]] as const) {
  test(`CSS ${unit} units use CSS pixel density independently of printer DPI`, async t => {
    const { calls } = await render(t, `<div style="position:absolute; top:${value}${unit}; left:${value}${unit}">Stamp</div>`, ["--dpi", "300"]);
    assert.ok(Math.abs(calls[0]!.x! - 72) < 0.001);
    assert.ok(Math.abs(calls[0]!.y! - (792 - 72 - 11)) < 0.001);
  });
}

test("relative offsets move the box while keeping its normal flow space", async t => {
  const { calls } = await render(t, `<div style="position:relative; top:12pt; left:8pt">A</div><div>B</div>`);
  assert.deepEqual(calls.map(call => [call.text, call.x, call.y]), [["A", 8, 792 - 12 - 11], ["B", 0, 792 - 21 - 11]]);
});

test("child and descendant selectors, shorthand order, and source order determine box spacing", async t => {
  const { calls } = await render(t, `<style>
    article .stamp { margin-left:90pt; margin:10pt 20pt; padding:2pt }
    article > div.stamp { margin-top:30pt }
    article > div.stamp { margin-top:40pt }
    aside .stamp { margin-top:999pt }
  </style><article><div class="stamp">A</div></article>`);
  assert.equal(calls[0]!.x, 22);
  assert.equal(calls[0]!.y, 792 - 42 - 11);
});

test("explicit box width wraps text and height reserves flow space", async t => {
  const { calls } = await render(t, `<div style="width:40pt; height:60pt; padding:5pt">Alpha Beta Gamma</div><div>After</div>`);
  assert.deepEqual(calls.map(call => call.text), ["Alpha", "Beta", "Gamma", "After"]);
  assert.equal(calls[3]!.y, 792 - 70 - 11);
});

test("first-child ignores text and comments and has class specificity", async t => {
  const { calls } = await render(t, `<style>
    article > div:first-child { margin-left:30pt }
    article > div { margin-left:10pt }
  </style><article> <!-- before --> <div>A</div><div>B</div></article>
  <article><span>Lead</span><div>C</div></article>`);
  assert.deepEqual(calls.filter(call => ["A", "B", "C"].includes(call.text)).map(call => [call.text, call.x]), [["A", 30], ["B", 10], ["C", 10]]);
});

test("adjacent sibling selectors ignore non-elements but do not skip elements or cross parents", async t => {
  const { calls } = await render(t, `<style>
    article > div + div { margin-left:20pt }
    article > div:first-child + div + div { margin-left:30pt }
  </style><article><div>A</div> <!-- between --> <div>B</div><div>C</div><span>Lead</span><div>D</div></article>
  <article><div>E</div></article>`);
  assert.deepEqual(calls.filter(call => ["A", "B", "C", "D", "E"].includes(call.text)).map(call => [call.text, call.x]), [["A", 0], ["B", 20], ["C", 30], ["D", 0], ["E", 0]]);
});

test("stylesheets apply page breaks to positioned content", async t => {
  const doc = PdfDocument.create();
  t.mock.method(PdfDocument, "create", () => doc);
  const fs = createMemoryFuseFileSystem();
  const result = await runWkhtmltopdf({
    args: ["--page-size", "Letter", "--margin-top", "0", "--margin-left", "0", "-", "/out.pdf"],
    fs, cwd: "/", signal: new AbortController().signal,
    stdin: toByteSource(`<style>.next { page-break-before:always }</style><div>First</div><div class="next" style="position:absolute;top:120pt;left:56pt"><a href="https://example.com">Link</a></div>`),
    stdout: { async write() {} }, stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(doc.pageCount, 2);
  assert.equal(doc.getPage(0).extractText().trim(), "First");
  assert.equal(doc.getPage(1).extractText().trim(), "Link");
});

test("link annotations follow CSS positions", async t => {
  const { links } = await render(t, '<div style="position:absolute;top:120pt;left:56pt"><a href="https://example.com">Link</a></div>');
  assert.deepEqual(links[0]!.rect, [56, 792 - 120 - 11, 76.174, 792 - 120]);
});

test("positioned PNGs honor CSS width and retain their aspect ratio", async t => {
  const png = encodePng({ width: 2, height: 1, data: new Uint8Array(8).fill(255) });
  const { images } = await render(t, `<img style="position:absolute;top:120pt;left:56pt;width:40pt" src="data:image/png;base64,${Buffer.from(png).toString("base64")}">`);
  assert.deepEqual(images[0], { x: 56, y: 792 - 120 - 20, width: 40, height: 20 });
});

for (const html of [
  '<div style="page-break-before:avoid">A</div>',
  '<div style="page-break-after:avoid">A</div>',
  '<div style="display:flex">A</div>',
  '<style>.grid { display:grid }</style><div class="grid">A</div>',
  '<div style="position:fixed; top:120pt">A</div>',
  '<div style="transform:translateY(120pt)">A</div>',
  '<div style="top:calc(100pt + 20pt)">A</div>',
  '<table><tr><td style="padding:10pt">A</td></tr></table>',
  '<style>div:hover { top:120pt }</style><div>A</div>',
  '<link rel="stylesheet" href="/layout.css"><div>A</div>',
  '<div style="writing-mode:vertical-rl">A</div>',
  '<p style="font-weight:bold">A</p>',
  '<strong><span style="position:absolute;top:120pt">A</span></strong>',
  '<svg style="width:40pt"><rect width="80" height="20"/></svg>',
]) {
  test(`unsupported CSS fails without overwriting the destination: ${html}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = new TextEncoder().encode("Original PDF");
    await writeFuseFile(fs, "/out.pdf", original);
    const stderr: Uint8Array[] = [];
    const result = await runWkhtmltopdf({
      args: ["-", "/out.pdf"], fs, cwd: "/", signal: new AbortController().signal,
      stdin: toByteSource(html), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(new TextDecoder().decode(Buffer.concat(stderr)), /CSS/);
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
  });
}

test("the renderer does not advertise unimplemented layout capabilities", () => {
  for (const feature of ["flex", "grid", "widows-orphans", "font-shaping", "table-spans"] as const) {
    assert.throws(() => requireRendererFeatures(pdfAstRendererProfile, [feature]), { code: "UNSUPPORTED_CAPABILITY" });
  }
});
