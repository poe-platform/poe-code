import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createPandocCommand} from "../src/commands/pandoc/index.js";

const mathNamespace = "http://schemas.openxmlformats.org/officeDocument/2006/math";
function descendants(node: XmlElement, name: string): XmlElement[] {
  return node.children.flatMap(child => [...(child.namespace === mathNamespace && child.localName === name ? [child] : []), ...descendants(child, name)]);
}

test("installed Pandoc retains fenced MathML matrix cells through HTML, JSON and DOCX", async () => {
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  const matrix = '<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><mrow><mi>A</mi><mo>=</mo><mfenced open="(" close=")"><mtable><mtr><mtd><mi>α</mi></mtd><mtd><mi>β</mi></mtd></mtr><mtr><mtd><mi>γ</mi></mtd><mtd><mi>δ</mi></mtd></mtr></mtable></mfenced></mrow></math>';
  const execute = async (args: string[]) => {
    let stderr = "";
    const result = await createPandocCommand().execute({command: "pandoc", ...createCommandArguments(args), fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    return {exitCode: result.exitCode, stderr};
  };
  try {
    await writeFuseFile(fs, "/matrix.html", encoder.encode(matrix));
    assert.deepEqual(await execute(["-f", "html", "-t", "json", "/matrix.html", "-o", "/matrix.json"]), {exitCode: 0, stderr: ""});
    const ast = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/matrix.json")));
    assert.deepEqual(ast.blocks[0].c[0].c, [{t: "DisplayMath"}, String.raw`A = \left(\begin{matrix}α & β \\ γ & δ\end{matrix}\right)`]);
    for (const from of ["html", "json"]) {
      assert.deepEqual(await execute(["-f", from, `/matrix.${from}`, "-o", "/matrix.docx"]), {exitCode: 0, stderr: ""});
      const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/matrix.docx")).get("word/document.xml")));
      const matrices = descendants(document, "m");
      assert.equal(matrices.length, 1);
      const rows = matrices[0]!.children.filter(node => node.localName !== "mPr");
      assert.deepEqual(rows.map(row => [row.namespace, row.localName]), [[mathNamespace, "mr"], [mathNamespace, "mr"]]);
      assert.deepEqual(rows.map(row => row.children.map(cell => [cell.namespace, cell.localName, descendants(cell, "t").map(t => t.text).join("")])), [
        [[mathNamespace, "e", "α"], [mathNamespace, "e", "β"]], [[mathNamespace, "e", "γ"], [mathNamespace, "e", "δ"]]
      ]);
      const delimiters = descendants(document, "d");
      assert.equal(delimiters.length, 1);
      assert.deepEqual(descendants(delimiters[0]!, "m"), matrices);
      for (const [name, expected] of [["begChr", "("], ["endChr", ")"]]) {
        assert.deepEqual(descendants(delimiters[0]!, name!).map(node => node.attributes.find(attr => attr.namespace === mathNamespace && attr.localName === "val")?.value), [expected]);
      }
    }
    const original = await readFuseFile(fs, "/matrix.docx");
    await writeFuseFile(fs, "/bad.html", encoder.encode('<math><mtable><mtr><mtd columnspan="2"><mi>x</mi></mtd></mtr></mtable></math>'));
    const invalid = await execute(["-f", "html", "/bad.html", "-o", "/matrix.docx"]);
    assert.equal(invalid.exitCode, 5);
    assert.ok(invalid.stderr.includes("E_UNSUPPORTED_FEATURE"));
    assert.deepEqual(await readFuseFile(fs, "/matrix.docx"), original);
  } finally {await fs.destroy();}
});
