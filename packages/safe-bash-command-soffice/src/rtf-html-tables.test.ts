import assert from "node:assert/strict";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// Body order and cell ownership recorded from LibreOffice WASM 2.7.2 RTF imports.
const cases = [
  {name: "plain", body: String.raw`Alpha Beta\par `, content: "Alpha Beta"},
  {name: "one cell", body: String.raw`\trowd\cellx2880\intbl Alpha\cell \row `, content: [["Alpha"]]},
  {name: "two cells", body: String.raw`\trowd\cellx2880\cellx5760\intbl Alpha\cell Beta\cell \row `, content: [["Alpha", "Beta"]]},
  {name: "grid", body: String.raw`\trowd\cellx2880\cellx5760\intbl Alpha\cell Beta\cell \row \trowd\cellx2880\cellx5760\intbl Gamma\cell Delta\cell \row `, content: [["Alpha", "Beta"], ["Gamma", "Delta"]]},
  {name: "empty cells", body: String.raw`\trowd\cellx2880\cellx5760\intbl Alpha\cell \cell \row \trowd\cellx2880\cellx5760\intbl \cell Delta\cell \row `, content: [["Alpha", ""], ["", "Delta"]]},
  // Separators inside a cell must not be mistaken for row/cell boundaries.
  {name: "cell separators and escaping", body: String.raw`\trowd\cellx2880\cellx5760\intbl A\tab B\line <&\u233?>\cell Neighbor\cell \row `, content: [["A\tB\n<&é>", "Neighbor"]]}
];

function bodyContents(output: Uint8Array) {
  const blocks: (string | string[][])[] = [];
  let table: string[][] | undefined, row: string[] | undefined;
  function visit(node: DefaultTreeAdapterMap["node"], inBody = false, append?: (text: string) => void) {
    if ("tagName" in node) {
      inBody ||= node.tagName === "body";
      if (node.tagName === "table") { table = []; blocks.push(table); }
      if (node.tagName === "tr") { assert.ok(table); row = []; table.push(row); }
      if (node.tagName === "td") {
        assert.ok(row);
        const cells = row, index = cells.length;
        cells.push(""); append = text => { cells[index] += text; };
      }
      if (node.tagName === "p" && !append) {
        const index = blocks.length;
        blocks.push(""); append = text => { blocks[index] += text; };
      }
    }
    const text = node.nodeName === "#text" && "value" in node ? node.value : node.nodeName === "br" ? "\n" : "";
    if (append) append(text);
    else if (inBody) assert.equal(text.trim(), "", "text escaped its paragraph or cell");
    if ("childNodes" in node) for (const child of node.childNodes) visit(child, inBody, append);
  }
  visit(parse(new TextDecoder().decode(output)));
  return blocks;
}

for (const route of ["async", "file"] as const) for (const sample of cases) it(`preserves ordinary RTF HTML table structure (${route}, ${sample.name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 Before\par ${sample.body}\pard After}`);
  const original = input.slice(), args = ["--headless", "--convert-to", "html", "--outdir", "/out", "/input.rtf"];
  let output: Uint8Array;
  if (route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/out/input.html")!;
    assert.deepEqual(files.get("/input.rtf"), original);
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    output = await readFuseFile(fs, "/out/input.html");
    if (sample.name === "empty cells") {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/out/input.html"), output);
      assert.equal((await runSofficeFileCli(["--convert-to", "txt", "--outdir", "/out", "/input.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/input.txt")), "Before\n\nAlpha\t\n\tDelta\n\nAfter\n");
    }
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", "out"]);
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), sample.name === "empty cells" ? ["input.html", "input.txt"] : ["input.html"]);
  }
  assert.deepEqual(bodyContents(output), ["Before", sample.content, "After"]);
});
