import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
import {createSofficeCommand} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDF/TXT labels, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, html-css-list-types and controls.
// PDF uses OpenSymbol shapes; TXT retains the default bullet at this depth.
for (const [value, bullet] of [["disc", "\ue008"], ["circle", "\ue009"], ["square", "\ue00b"]]) {
  for (const tag of ["ol", "ul"]) for (const scope of ["container", "first", "paragraph"]) {
    test(`${tag} bullet list-style-type ${value} on ${scope}`, () => {
      const style = `style="list-style-type:${value}"`;
      const source = `<${tag} ${scope === "container" ? style : ""}><li ${scope === "first" ? style : ""}>` +
        `${scope === "paragraph" ? `<p ${style}>Alpha</p>` : "Alpha"}</li><li>Beta</li></${tag}>`;
      const labels = tag === "ol" ? ["1.", "2."] : scope === "container" ? [bullet, bullet] : ["•", "•"];
      assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), [`${labels[0]} Alpha`, `${labels[1]} Beta`]);
    });
  }

  test(`public PDF and TXT commands preserve CSS ${value} bullets and source bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
      `<ul style="list-style-type:${value}"><li>Alpha</li><li>Beta</li></ul></body></html>`);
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
            [`${bullet} Alpha`, `${bullet} Beta`]);
        } else {
          assert.deepEqual(output, new TextEncoder().encode("\uFEFF    • Alpha\n    • Beta\n"));
        }
        assert.deepEqual(await readFuseFile(fs, "/list.html"), input);
      }
    } finally {await fs.destroy();}
  });
}

for (const [tag, attributes, labels] of [
  ["ul", 'type="square" style="list-style-type:circle"', ["\ue009", "\ue009"]],
  ["ol", 'type="a" style="list-style-type:circle"', ["a.", "b."]],
  ...["ol", "ul"].flatMap(tag => [
    [tag, 'style="list-style-type:decimal;list-style-type:circle"', ["1.", "2."]],
    [tag, 'style="list-style-type:circle;list-style-type:decimal"', ["1.", "2."]]
  ] as const)
] as const) {
  test(`${tag} keeps recorded bullet/type precedence: ${attributes}`, () => {
    assert.deepEqual(parseHtmlBlocks(`<${tag} ${attributes}><li>Alpha</li><li>Beta</li></${tag}>`).map(block => block.text),
      [`${labels[0]} Alpha`, `${labels[1]} Beta`]);
  });
}

for (const [selector, attribute] of [[".bullets", 'class="bullets"'], ["ul.bullets", 'class="bullets"'], ["#bullets", 'id="bullets"'], ["ul", ""]]) {
  test(`HTML ignores stylesheet-only ${selector} bullet selection`, () => {
    const source = `<style>${selector}{list-style-type:circle}</style><ul ${attribute}><li>Alpha</li><li>Beta</li></ul>`;
    assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), ["• Alpha", "• Beta"]);
  });
}

test("bullet CSS conversion respects output limits without replacing a destination", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode('<ul style="list-style-type:circle"><li>Alpha</li></ul>');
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
