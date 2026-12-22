import {expect, it} from "vitest";
import {SaxesParser} from "saxes";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {toByteSource} from "safe-bash-contracts/io";
import {convert, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

const encoder = new TextEncoder();
const table = '<mtable><mtr><mtd><mi>α</mi></mtd><mtd><mi>β</mi></mtd></mtr><mtr><mtd><mi>γ</mi></mtd><mtd><mi>δ</mi></mtd></mtr></mtable>';
const matrix = `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><mrow><mi>A</mi><mo>=</mo><mfenced open="(" close=")">${table}</mfenced></mrow></math>`;
const tex = String.raw`A = \left(\begin{matrix}α & β \\ γ & δ\end{matrix}\right)`;
const namespace = "http://schemas.openxmlformats.org/officeDocument/2006/math";

interface Element {name: string; namespace: string; value?: string; children: Element[]; text: string}
function mathTree(bytes: Uint8Array): Element {
  const root: Element = {name: "root", namespace: "", children: [], text: ""}, stack = [root];
  const parser = new SaxesParser({xmlns: true});
  parser.on("opentag", tag => {
    const node: Element = {name: tag.local, namespace: tag.uri, children: [], text: ""};
    for (const attr of Object.values(tag.attributes)) if (attr.uri === namespace && attr.local === "val") node.value = attr.value;
    stack.at(-1)!.children.push(node); stack.push(node);
  });
  parser.on("text", text => {for (const node of stack) node.text += text;});
  parser.on("closetag", () => {stack.pop();});
  parser.write(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml"))).close();
  return root;
}
function descendants(node: Element, name: string): Element[] {
  return node.children.flatMap(child => [...(child.namespace === namespace && child.name === name ? [child] : []), ...descendants(child, name)]);
}
function assertMatrix(bytes: Uint8Array): void {
  const root = mathTree(bytes);
  const matrices = descendants(root, "m");
  expect(matrices).toHaveLength(1);
  const rows = matrices[0]!.children.filter(node => node.name !== "mPr");
  expect(rows.map(row => [row.namespace, row.name])).toEqual([[namespace, "mr"], [namespace, "mr"]]);
  expect(rows.map(row => row.children.map(cell => [cell.namespace, cell.name, cell.text]))).toEqual([
    [[namespace, "e", "α"], [namespace, "e", "β"]], [[namespace, "e", "γ"], [namespace, "e", "δ"]]
  ]);
  const fences = descendants(root, "d");
  expect(fences).toHaveLength(1);
  expect(descendants(fences[0]!, "begChr").map(node => node.value)).toEqual(["("]);
  expect(descendants(fences[0]!, "endChr").map(node => node.value)).toEqual([")"]);
  expect(descendants(fences[0]!, "m")).toEqual(matrices);
  expect(descendants(root, "oMathPara")).toHaveLength(1);
  expect(descendants(root, "oMath")[0]!.text).toBe("A=αβγδ");
}

it.each([matrix, matrix.replace("<mtable>", "\n<!-- matrix -->\n<mtable>")])("preserves the fenced MathML matrix in the Pandoc AST and editable DOCX: %s", async html => {
  const bytes = encoder.encode(html);
  const document = await readDocument({bytes}, {from: "html"}, {});
  expect(document.blocks).toEqual([{t: "Plain", c: [{t: "Math", c: ["DisplayMath", tex]}]}]);
  const result = await convert([{bytes}], {from: "html", to: "docx"}, {});
  if (result.kind !== "binary") throw new Error("Expected DOCX");
  assertMatrix(result.bytes);
});

it("preserves matrix cells through the command's HTML → JSON → DOCX path", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/matrix.html", encoder.encode(matrix));
  for (const [from, to, input, output] of [["html", "json", "matrix.html", "matrix.json"], ["json", "docx", "matrix.json", "matrix.docx"], ["html", "docx", "matrix.html", "direct.docx"]]) {
    const errors: string[] = [];
    const result = await createPandocCommand().execute({
      command: "pandoc", args: ["-f", from!, "-t", to!, input!, "-o", output!], cwd: "/work", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {errors.push(new TextDecoder().decode(bytes));}}
    });
    expect({exitCode: result.exitCode, errors}).toEqual({exitCode: 0, errors: []});
  }
  expect(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/work/matrix.json"))).blocks[0].c[0].c).toEqual([{t: "DisplayMath"}, tex]);
  assertMatrix(await readFuseFile(fs, "/work/matrix.docx"));
  assertMatrix(await readFuseFile(fs, "/work/direct.docx"));
});

it("retains fractions, radicals, scripts, nested matrices and empty cells", async () => {
  const body = '<math><mfenced open="[" close="]"><mtable><mtr><mtd><mfrac><msup><mi>x</mi><mn>2</mn></msup><msqrt><mi>y</mi></msqrt></mfrac></mtd><mtd/></mtr>' +
    `<mtr><mtd>${table}</mtd><mtd><msub><mi>x</mi><mi>i</mi></msub></mtd></mtr></mtable></mfenced></math>`;
  const result = await convert([{bytes: encoder.encode(body)}], {from: "html", to: "docx"}, {});
  if (result.kind !== "binary") throw new Error("Expected DOCX");
  const root = mathTree(result.bytes), rows = descendants(root, "m")[0]!.children;
  expect(rows[0]!.children.map(cell => cell.text)).toEqual(["x2y", ""]);
  expect(rows[1]!.children.map(cell => cell.text)).toEqual(["αβγδ", "xi"]);
  for (const name of ["f", "rad", "sSup", "sSub"]) expect(descendants(root, name)).toHaveLength(1);
  expect(descendants(root, "m")).toHaveLength(2);
  expect(descendants(root, "oMathPara")).toHaveLength(0);
  expect(descendants(root, "begChr").map(node => node.value)).toEqual(["["]);
  expect(descendants(root, "endChr").map(node => node.value)).toEqual(["]"]);
});

it.each([
  '<mtable/>', '<mtable><mtr/></mtable>', '<mtable><mi>x</mi></mtable>',
  '<mtable><mtr><mi>x</mi></mtr></mtable>',
  '<mtable><mtr><mtd><mi>x</mi></mtd></mtr><mtr><mtd/><mtd/></mtr></mtable>',
  '<mtable><mlabeledtr><mtd/><mtd/></mlabeledtr></mtable>',
  '<mtable><mtr><mtd columnspan="2"><mi>x</mi></mtd></mtr></mtable>',
  '<mtable rowlines="solid"><mtr><mtd/></mtr></mtable>',
  '<mtable><mtr><mtd><menclose><mi>x</mi></menclose></mtd></mtr></mtable>',
  '<mtable><mtr><mtd><mfrac><mi>x</mi></mfrac></mtd></mtr></mtable>',
  '<mtable><mtr><mtd><mi><mrow><mi>x</mi></mrow></mi></mtd></mtr></mtable>',
  '<mtr><mtd><mi>x</mi></mtd></mtr>', '<mtd><mi>x</mi></mtd>',
  '<mfenced open="invalid"><mtable><mtr><mtd/></mtr></mtable></mfenced>',
  '<mtable>unexpected<mtr><mtd/></mtr></mtable>'
])("rejects unsupported or malformed MathML without overwriting the destination: %s", async body => {
  const bytes = encoder.encode(`<math>${body}</math>`);
  await expect(convert([{bytes}], {from: "html", to: "docx"}, {})).rejects.toMatchObject({code: "E_UNSUPPORTED_FEATURE"});
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/input.html", bytes);
  const original = encoder.encode("Existing destination");
  await writeFuseFile(fs, "/work/output.docx", original);
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["-f", "html", "input.html", "-o", "output.docx"], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  expect(result.exitCode).toBe(5);
  expect(await readFuseFile(fs, "/work/output.docx")).toEqual(original);
});
