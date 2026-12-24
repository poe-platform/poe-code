import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
import {createSofficeCommand} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDF/TXT labels, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, html-css-list-types and controls.
// These controls cover numeric longhand selection.
for (const tag of ["ol", "ul"]) {
  const defaults = tag === "ol" ? ["1.", "2."] : ["•", "•"];
  for (const [value, labels] of [
    ["decimal", ["1.", "2."]],
    ["lower-alpha", ["a.", "b."]],
    ["upper-alpha", ["A.", "B."]],
    ["lower-roman", ["i.", "ii."]],
    ["upper-roman", ["I.", "II."]]
  ] as const) for (const scope of ["container", "first", "paragraph"]) {
    test(`${tag} numeric list-style-type ${value} on ${scope}`, () => {
      const style = `style="list-style-type:${value}"`;
      const source = `<${tag} ${scope === "container" ? style : ""}><li ${scope === "first" ? style : ""}>` +
        `${scope === "paragraph" ? `<p ${style}>Alpha</p>` : "Alpha"}</li><li>Beta</li></${tag}>`;
      const expected = scope === "container" ? labels : defaults;
      assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), [`${expected[0]} Alpha`, `${expected[1]} Beta`]);
    });
  }
  for (const [style, labels] of [
    ["list-style-type:lower-latin", ["a.", "b."]],
    ["list-style-type:upper-latin", ["A.", "B."]],
    ["list-style-type:UPPER-ROMAN", ["I.", "II."]],
    ["list-style-type:lower-alpha;list-style-type:upper-roman", ["I.", "II."]],
    ["list-style-type:lower-alpha!important;list-style-type:upper-roman", ["I.", "II."]],
    ["list-style-type:lower-alpha;list-style-type:unknown", ["a.", "b."]],
    ["list-style-type:lower-alpha;list-style-type:none", ["a.", "b."]],
    ["list-style-type:none", defaults],
    ["list-style-type:unknown", defaults]
  ] as const) {
    test(`${tag} preserves recorded declaration precedence: ${style}`, () => {
      assert.deepEqual(parseHtmlBlocks(`<${tag} style="${style}"><li>Alpha</li><li>Beta</li></${tag}>`).map(block => block.text),
        [`${labels[0]} Alpha`, `${labels[1]} Beta`]);
    });
  }
  for (const [selector, attribute] of [
    [".numbered", 'class="numbered"'],
    [`${tag}.numbered`, 'class="numbered"'],
    ["#numbered", 'id="numbered"'],
    [tag, ""],
    [".numbered", 'class="numbered extra"']
  ]) {
    test(`${tag} ignores stylesheet-only ${selector} numbering`, () => {
      const source = `<style>${selector}{list-style-type:lower-alpha}</style>` +
        `<${tag} ${attribute}><li>Alpha</li><li>Beta</li></${tag}>`;
      assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), [`${defaults[0]} Alpha`, `${defaults[1]} Beta`]);
    });
  }
  test(`${tag} inline numbering works alongside a stylesheet rule`, () => {
    const source = `<style>.numbered{list-style-type:lower-alpha}</style>` +
      `<${tag} class="numbered" style="list-style-type:upper-roman"><li>Alpha</li><li>Beta</li></${tag}>`;
    assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), ["I. Alpha", "II. Beta"]);
  });
}

for (const [tag, type] of [["ol", "I"], ["ul", "circle"]]) {
  test(`${tag} inline numeric style overrides HTML type=${type}`, () => {
    const source = `<${tag} type="${type}" style="list-style-type:lower-alpha"><li>Alpha</li><li>Beta</li></${tag}>`;
    assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), ["a. Alpha", "b. Beta"]);
  });
}

test("public PDF and TXT commands preserve numeric CSS labels and source bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    '<ol style="list-style-type:lower-alpha"><li>Alpha</li><li>Beta</li></ol>' +
    '<ul style="list-style-type:decimal"><li>Alpha</li><li>Beta</li></ul></body></html>';
  const input = new TextEncoder().encode(source);
  try {
    await writeFuseFile(fs, "/list.html", input);
    for (const format of ["pdf", "txt"]) {
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/list.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/list.${format}`);
      if (format === "pdf") {
        assert.deepEqual(PdfDocument.load(output).extractPages({mode: "raw"}).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))),
          ["a. Alpha", "b. Beta", "1. Alpha", "2. Beta"]);
      } else {
        assert.deepEqual(output, new TextEncoder().encode("\uFEFF    a. Alpha\n    b. Beta\n    1. Alpha\n    2. Beta\n"));
      }
      assert.deepEqual(await readFuseFile(fs, "/list.html"), input);
    }
  } finally {await fs.destroy();}
});

test("numeric CSS conversion respects output limits without replacing a destination", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode('<ul style="list-style-type:upper-roman"><li>Alpha</li></ul>');
  const existing = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/list.html", input);
    for (const format of ["pdf", "txt"]) {
      await writeFuseFile(fs, `/list.${format}`, existing);
      await assert.rejects(async () => createSofficeCommand({limits: {maxOutputBytes: 1}}).execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/", "/list.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write() {}}
      }), /limit/i);
      assert.deepEqual(await readFuseFile(fs, `/list.${format}`), existing);
      assert.deepEqual(await readFuseFile(fs, "/list.html"), input);
    }
  } finally {await fs.destroy();}
});
