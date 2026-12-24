import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded LibreOffice WASM 2.7.2, pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: TXT and ODT retain zero,
// zero, one and two terminal hard breaks for one through four HTML breaks.
// Plain paragraph PDF displacement is 0, 0, 15.85 and 31.7pt respectively.
// Default list spacing after two breaks is independent of content normalization.
const cases = [
  {name: "plain", html: "Alpha", text: "Alpha", delta: 0},
  {name: "one", html: "Alpha<br>", text: "Alpha", delta: 0},
  {name: "two", html: "Alpha<br><br>", text: "Alpha", delta: 0},
  {name: "three", html: "Alpha<br><br><br>", text: "Alpha\n", delta: 15.85},
  {name: "four", html: "Alpha<br><br><br><br>", text: "Alpha\n\n", delta: 31.7},
  {name: "only", html: "<br>", text: "", delta: 0},
  {name: "only two", html: "<br><br>", text: "", delta: 0},
  {name: "only three", html: "<br><br><br>", text: "\n", delta: 15.85},
  {name: "leading", html: "<br>Alpha", text: "\nAlpha", delta: 15.85},
  {name: "internal", html: "Alpha<br>Tail", text: "Alpha\nTail", delta: 15.85},
  {name: "internal two", html: "Alpha<br><br>Tail", text: "Alpha\n\nTail", delta: 31.7},
  {name: "span", html: "<span>Alpha<br></span>", text: "Alpha", delta: 0},
  {name: "whitespace", html: "Alpha<br> \n\t ", text: "Alpha", delta: 0},
  {name: "empty span", html: "Alpha<br><span></span>", text: "Alpha", delta: 0},
];

for (const tag of ["p", "ol", "ul"]) for (const sample of cases) test(`HTML terminal breaks: ${tag} ${sample.name}`, async () => {
  const first = tag === "p" ? "" : tag === "ol" ? "1. " : "• ", second = tag === "p" ? "" : tag === "ol" ? "2. " : "• ";
  const body = tag === "p" ? `<p>${sample.html}</p><p>Beta</p>` : `<${tag}><li>${sample.html}</li><li>Beta</li></${tag}>`;
  const html = `<p>Before</p>${body}<p>After</p>`;
  const expected = ["Before", first + sample.text, second + "Beta", "After"];
  const blocks = parseHtmlBlocks(html);
  assert.deepEqual(blocks.map(block => block.text), expected);
  for (const block of blocks) for (const style of block.styles ?? []) {
    assert.ok(style.start < style.end && style.end <= block.text!.length, "styles stay inside retained content");
  }
  for (const editable of [true, "odt"] as const) {
    const editableBlocks = parseHtmlBlocks(html, false, undefined, undefined, editable);
    assert.deepEqual(editableBlocks.map(block => block.text), ["Before", sample.text, "Beta", "After"]);
    if (tag !== "p") assert.ok(editable === "odt" ? editableBlocks[1]!.htmlListItems?.length : editableBlocks[1]!.list);
  }
  const input = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    // Exercise each shared exporter once; list PDF spacing after two terminal
    // breaks has its own regression scope, so it is not asserted here.
    for (const target of tag === "p" ? ["txt", "pdf"] : ["txt"]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", target, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/input.${target}`);
      if (target === "txt") assert.equal(new TextDecoder().decode(output),
        expected.map((paragraph, index) => tag !== "p" && (index === 1 || index === 2) ? "    " + paragraph : paragraph).join("\n") + "\n");
      else {
        const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const text = glyphs.map(glyph => glyph.unicode).join("");
        const beta = glyphs[text.indexOf("Beta")]!, before = glyphs[0]!;
        assert.equal(pdf.pageCount, 1);
        assert.ok(Math.abs(before.baselineY - beta.baselineY - 60 - sample.delta) < 0.01);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("terminal break normalization keeps nested and sibling paragraph scope, styles and bookmarks", () => {
  const blocks = parseHtmlBlocks('<ol><li><b>Alpha<br><br><br></b><span id="end"></span>' +
    '<ul><li><br></li><li>Child<br></li></ul>Tail<br><br></li><li>Beta<br></li></ol>' +
    '<ol><li><br></li><li>Sibling</li></ol><p><br></p><p>After</p>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha\n", "• ", "• Child", "Tail", "2. Beta", "1. ", "2. Sibling", "", "After"]);
  assert.deepEqual(blocks[0]!.bookmarks, [{name: "end", offset: 9, start: true}, {name: "end", offset: 9, start: false}]);
  assert.ok(blocks[0]!.styles!.some(style => style.start === 3 && style.end === 9 && style.bold));
  assert.deepEqual(parseHtmlBlocks("<pre>Alpha\n\n<br></pre><p>Beta<br></p>").map(block => block.text), ["Alpha", "", "", "Beta"]);
  for (const margin of [0, 6, 30]) {
    const [block] = parseHtmlBlocks(`<p style="margin-bottom:${margin}pt">Alpha<br><br></p>`);
    assert.equal(block!.text, "Alpha");
    assert.equal(block!.spaceAfter, margin);
  }
});

for (const route of ["sync", "async"]) for (const target of ["cat", "txt"]) test(`HTML break-only paragraphs survive ${target} (${route})`, async () => {
  const input = new TextEncoder().encode('<p>Before<br></p><a name="anchor"></a><p id="blank"><br></p><p>After<br><br><br></p>');
  const files = new Map([["/input.html", input]]);
  const args = target === "cat" ? ["--cat", "/input.html"] : ["--convert-to", "txt", "/input.html"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(target === "cat" ? result.stdout : new TextDecoder().decode(files.get("/input.txt")), "Before\n\nAfter\n\n");
  assert.deepEqual(files.get("/input.html"), input);
});

for (const target of ["pdf", "txt"]) for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`HTML terminal breaks keep ${target} output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode("<p>Alpha<br><br><br></p><ol><li><br></li><li>Beta<br></li></ol>");
  const previous = new TextEncoder().encode("saved output"), controller = new AbortController(), reason = new Error("cancel conversion");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, `/output/input.${target}`, previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", target, "--outdir", "/output", "/input.html"]),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, `/output/input.${target}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [`input.${target}`]);
  } finally {await fs.destroy();}
});
