import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
import {createSofficeCommand} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDF/TXT labels, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, html-list-shorthand and controls.
// Only a leading type selects markers; TXT keeps its default bullet shape.
for (const tag of ["ol", "ul"]) {
  const defaults = tag === "ol" ? ["1.", "2."] : ["•", "•"];
  for (const [value, labels] of [
    ["upper-roman", ["I.", "II."]],
    ["upper-roman inside", ["I.", "II."]],
    ["upper-roman outside", ["I.", "II."]],
    ["upper-roman none", ["I.", "II."]],
    ["inside upper-roman", defaults],
    ["outside upper-roman", defaults],
    ["none upper-roman", defaults],
    ["none", defaults],
    ["circle inside", tag === "ul" ? ["\ue009", "\ue009"] : defaults],
    ["inside circle", defaults]
  ] as const) {
    test(`${tag} list-style preserves recorded token order: ${value}`, () => {
      assert.deepEqual(parseHtmlBlocks(`<${tag} style="list-style:${value}"><li>Alpha</li><li>Beta</li></${tag}>`).map(block => block.text),
        [`${labels[0]} Alpha`, `${labels[1]} Beta`]);
    });
  }
  test(`${tag} shorthand selection stays scoped to inline container declarations`, () => {
    for (const source of [
      `<style>${tag}{list-style:upper-roman inside}</style><${tag}><li>Alpha</li><li>Beta</li></${tag}>`,
      `<${tag}><li style="list-style:upper-roman inside">Alpha</li><li>Beta</li></${tag}>`,
      `<${tag}><li><p style="list-style:upper-roman inside">Alpha</p></li><li>Beta</li></${tag}>`,
      `<${tag} style="list-styl:upper-roman"><li>Alpha</li><li>Beta</li></${tag}>`
    ]) assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), [`${defaults[0]} Alpha`, `${defaults[1]} Beta`]);
  });
}

for (const [value, pdfLabels, txtLabels] of [
  ["upper-roman inside", ["I.", "II."], ["I.", "II."]],
  ["circle inside", ["\ue009", "\ue009"], ["•", "•"]]
] as const) {
  test(`public PDF and TXT commands preserve shorthand ${value}, input bytes and atomic output limits`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
      `<ul style="list-style:${value}"><li>Alpha</li><li>Beta</li></ul></body></html>`);
    try {
      await writeFuseFile(fs, "/list.html", input);
      for (const format of ["pdf", "txt"]) {
        const context = {
          command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/list.html"]),
          signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
        };
        const result = await createSofficeCommand().execute(context);
        assert.equal(result.exitCode, 0);
        const output = await readFuseFile(fs, `/output/list.${format}`);
        if (format === "pdf") {
          assert.deepEqual(PdfDocument.load(output).extractPages({mode: "raw"}).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))),
            [`${pdfLabels[0]} Alpha`, `${pdfLabels[1]} Beta`]);
        } else {
          assert.deepEqual(output, new TextEncoder().encode(`\uFEFF    ${txtLabels[0]} Alpha\n    ${txtLabels[1]} Beta\n`));
        }
        await assert.rejects(async () => createSofficeCommand({limits: {maxOutputBytes: 1}}).execute(context), /limit/i);
        assert.deepEqual(await readFuseFile(fs, `/output/list.${format}`), output);
        assert.deepEqual(await readFuseFile(fs, "/list.html"), input);
      }
    } finally {await fs.destroy();}
  });
}
