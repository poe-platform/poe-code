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

for (const route of ["command", "async", "sync"] as const) {
  for (const [tag, attribute, span] of [
    ["td", 'colspan="2"', 2], ["th", 'colspan="3"', 3],
    ["td", "", 1], ["td", 'colspan="1"', 1], ["td", 'colspan="0"', 1],
    ["td", 'colspan="-2"', 1], ["td", 'colspan="invalid"', 1],
    ["td", 'colspan=" +2tail"', 2], ["td", 'colspan="1001"', 1000],
    ["td", `colspan="${"9".repeat(400)}"`, 1000]
  ] as const) test(`HTML DOCX ${tag} ${attribute.slice(0, 40) || "ordinary"} (${route})`, async () => {
    const input = new TextEncoder().encode(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><table border="1"><tr><${tag} ${attribute}>Wide</${tag}></tr><tr><td>Left</td><td>Right</td></tr></table><table><tr><td>Plain</td></tr></table></body></html>`);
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
        const spans = nodes.filter(node => node.localName === "gridSpan");
        assert.ok(spans.length <= 1);
        return {text: nodes.filter(node => node.localName === "t").map(node => node.text).join(""),
          span: spans[0]?.attributes.find(attr => attr.localName === "val")?.value ?? "1"};
      })), [[{text: "Wide", span: String(span)}], [{text: "Left", span: "1"}, {text: "Right", span: "1"}]]);
      for (const cell of [...elements(tables[0]!)].filter(node => node.localName === "tc")) {
        assert.equal(cell.children.filter(node => node.localName === "tcPr").length, 1);
        assert.equal([...elements(cell)].filter(node => node.localName === "tcBorders").length, 1);
      }
      assert.ok(![...elements(tables[1]!)].some(node => node.localName === "gridSpan"));
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html"), input);
    } finally {await fs.destroy();}
  });
}
