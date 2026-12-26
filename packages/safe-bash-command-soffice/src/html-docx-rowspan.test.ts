import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

const cases = [
  {name: "supplied fixture", html: '<tr><td rowspan="2">Tall</td><td>Top</td></tr><tr><td>Bottom</td></tr>',
    rows: [["Tall:1:restart", "Top:1:"], [":1:continue", "Bottom:1:"]]},
  {name: "combined spans and trailing covered slots", html: '<tr><td>Left</td><th rowspan="3" colspan="2">Wide</th></tr><tr><td>Middle</td></tr><tr></tr><tr><td>After</td></tr>',
    rows: [["Left:1:", "Wide:2:restart"], ["Middle:1:", ":2:continue"], [":1:", ":2:continue"], ["After:1:"]]},
  {name: "staggered spans", html: '<tr><td rowspan="2">A</td><td rowspan="3">B</td><td>C</td></tr><tr><td>D</td></tr><tr><td>E</td><td>F</td></tr>',
    rows: [["A:1:restart", "B:1:restart", "C:1:"], [":1:continue", ":1:continue", "D:1:"], ["E:1:", ":1:continue", "F:1:"]]},
  {name: "zero spans to row group end", html: '<tbody><tr><td rowspan="0">A</td><td>B</td></tr><tr><td>C</td></tr></tbody><tbody><tr><td>D</td></tr></tbody>',
    rows: [["A:1:restart", "B:1:"], [":1:continue", "C:1:"], ["D:1:"]]},
  {name: "large spans stop at row group end", html: '<thead><tr><th rowspan="999999999999999999999">A</th><th>B</th></tr><tr><th>C</th></tr></thead><tbody><tr><td>D</td></tr></tbody>',
    rows: [["A:1:restart", "B:1:"], [":1:continue", "C:1:"], ["D:1:"]]},
  {name: "invalid spans are ordinary cells", html: '<tr><td rowspan="-2">A</td><td rowspan="invalid">B</td><td rowspan="1">C</td></tr><tr><td>D</td></tr>',
    rows: [["A:1:", "B:1:", "C:1:"], ["D:1:"]]},
];

for (const route of ["command", "async", "sync"] as const) for (const fixture of cases) {
  test(`HTML DOCX rowspan: ${fixture.name} (${route})`, async () => {
    const input = new TextEncoder().encode(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><table border="1">${fixture.html}</table><table><tr><td>Plain</td></tr></table></body></html>`);
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input.slice()]]);
    const args = ["--convert-to", "docx:Office Open XML Text", "--outdir", "/output", "/input.html"];
    try {
      await writeFuseFile(fs, "/input.html", input);
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
        await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
        });
      assert.equal(result.exitCode, 0);
      const output = route === "command" ? await readFuseFile(fs, "/output/input.docx") : files.get("/output/input.docx")!;
      const doc = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
      const tables = [...elements(doc)].filter(node => node.localName === "tbl");
      assert.equal(tables.length, 2);
      const rows = tables[0]!.children.filter(node => node.localName === "tr");
      assert.deepEqual(rows.map(row => row.children.filter(node => node.localName === "tc").map(cell => {
        const nodes = [...elements(cell)];
        assert.equal(nodes.filter(node => node.localName === "tcPr").length, 1);
        assert.equal(nodes.filter(node => node.localName === "tcBorders").length, 1);
        const value = (name: string) => nodes.find(node => node.localName === name)?.attributes.find(attr => attr.localName === "val")?.value;
        return `${nodes.filter(node => node.localName === "t").map(node => node.text).join("")}:${value("gridSpan") ?? "1"}:${value("vMerge") ?? ""}`;
      })), fixture.rows);
      assert.ok(![...elements(tables[1]!)].some(node => node.localName === "vMerge"));
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html"), input);
    } finally {await fs.destroy();}
  });
}
