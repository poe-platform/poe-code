import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-list-margins-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare changes from 0pt:
// List containers apply authored spacing per item, not once around the list.
// Default lower spacing and marker fonts are independent of these deltas.
function source(tag: string, prop: string, scope: string, value: number) {
  const style = `style="margin-${prop}:${value}pt"`;
  return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p>Before</p>' +
    `<${tag} ${scope === "container" ? style : ""}><li ${scope === "first" ? style : ""}>${scope === "paragraph" ? `<p ${style}>Alpha</p>` : "Alpha"}</li>` +
    `<li ${scope === "second" ? style : ""}>Beta</li><li >Gamma</li></${tag}><p>After</p></body></html>`;
}

for (const tag of ["ol", "ul"]) for (const prop of ["top", "bottom"])
for (const scope of prop === "bottom" ? ["container", "first", "second", "paragraph"] : ["container", "first", "second"])
test(`HTML list margin-${prop} matches recorded PDF deltas: ${tag} ${scope}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let control: number[] = [];
  const reference = cases.find(row => row.tag === tag && row.prop === prop && row.scope === scope && row.value === 0)!;
  try {
    for (const value of [0, 6, 30]) {
      const html = source(tag, prop, scope, value), input = new TextEncoder().encode(html);
      const sample = cases.find(row => row.tag === tag && row.prop === prop && row.scope === scope && row.value === value)!;
      assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
      await writeFuseFile(fs, "/input.html", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      const text = glyphs.map(glyph => glyph.unicode).join("");
      assert.equal(text, tag === "ol" ? "Before1. Alpha2. Beta3. GammaAfter" : "Before• Alpha• Beta• GammaAfter");
      const positions = ["Before", "Alpha", "Beta", "Gamma", "After"].map(word => page.height - glyphs[text.indexOf(word)]!.baselineY);
      if (value === 0) control = positions;
      assert.deepEqual(positions.map((position, index) => Math.round((position - control[index]!) * 100) / 100),
        sample.baselines.map((position, index) => Math.round((position - reference.baselines[index]!) * 100) / 100));
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    }
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});

test("HTML list upper margins preserve zero overrides, nested containers and sibling scope", () => {
  const blocks = parseHtmlBlocks('<ol style="margin-top:6pt"><li style="margin-top:30pt">Alpha</li>' +
    '<li style="margin-top:0pt">Beta<ul style="margin-top:30pt"><li>Child</li><li style="margin-top:0pt">Reset</li></ul></li>' +
    '<li>Gamma</li></ol><ul><li>Sibling</li></ul><p>After</p>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha", "2. Beta", "• Child", "• Reset", "3. Gamma", "• Sibling", "After"]);
  assert.deepEqual(blocks.map(block => block.spaceBefore ?? 0), [30, 0, 30, 0, 6, 0, 0]);
  assert.deepEqual(blocks.map(block => block.spaceAfter), [0, 0, 0, 0, 14.15, 14.15, 14.15]);
});

test("HTML list lower margins preserve zero overrides, nested containers and sibling scope", () => {
  const blocks = parseHtmlBlocks('<ol style="margin-bottom:6pt"><li style="margin-bottom:30pt">Alpha</li>' +
    '<li style="margin-bottom:0pt">Beta<ul style="margin-bottom:30pt"><li>Child</li><li style="margin-bottom:0pt">Reset</li></ul></li>' +
    '<li>Gamma<ul><li>Inherited</li></ul></li></ol><ul><li>Sibling</li></ul><p>After</p>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha", "2. Beta", "• Child", "• Reset", "3. Gamma", "• Inherited", "• Sibling", "After"]);
  assert.deepEqual(blocks.map(block => block.spaceAfter), [30, 0, 30, 0, 6, 6, 14.15, 14.15]);
  assert.deepEqual(blocks.map(block => block.spaceBefore ?? 0), [0, 0, 0, 0, 0, 0, 0, 0]);
  const reset = parseHtmlBlocks('<ol style="margin-bottom:6pt"><li>Outer<ul style="margin-bottom:0pt">' +
    '<li>Child<br><br></li></ul></li><li>Next</li></ol>');
  assert.deepEqual(reset.map(block => block.spaceAfter), [6, 0, 6]);
});

for (const failure of ["output limit", "cancel before publication"] as const)
test(`HTML list margins preserve bounded atomic output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(source("ol", "bottom", "container", 30));
  const previous = new TextEncoder().encode("previous PDF"), stopped = new Error("cancelled before publication");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.html"]),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel before publication") controller.abort(stopped);}}, stderr: {async write() {}}
    }), failure === "cancel before publication" ? (error: unknown) => error === stopped : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
