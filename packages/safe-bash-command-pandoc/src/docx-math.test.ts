import {expect, it} from "vitest";
import {SaxesParser} from "saxes";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {toByteSource} from "safe-bash-contracts/io";
import {convert, readDocument, writeDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

const encoder = new TextEncoder();
const sample = "# Equations\n\nEinstein: $E=mc^2$.\n\n$$x^2+y^2=z^2$$\n";

// Read the XML tree independently of the TeX writer, including operand placement.
interface Element {name: string; children: (Element | string)[]}
function documentXml(bytes: Uint8Array): Element {
  const root: Element = {name: "root", children: []}, stack = [root];
  const parser = new SaxesParser({xmlns: true});
  parser.on("opentag", tag => {const node = {name: tag.name, children: []}; stack.at(-1)!.children.push(node); stack.push(node);});
  parser.on("text", text => {stack.at(-1)!.children.push(text);});
  parser.on("closetag", () => {stack.pop();});
  parser.write(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml"))).close();
  return root;
}
function elements(node: Element, name: string): Element[] {
  return node.children.flatMap(child => typeof child === "string" ? [] : [...(child.name === name ? [child] : []), ...elements(child, name)]);
}
function text(node: Element): string {return node.children.map(child => typeof child === "string" ? child : text(child)).join("");}
function semantics(node: Element): unknown {
  if (node.name === "m:r") return text(node);
  return [node.name, ...node.children.filter(child => typeof child !== "string").map(semantics)];
}
const sup = (base: string, exponent: string) => ["m:sSup", ["m:e", base], ["m:sup", exponent]];
function assertSample(bytes: Uint8Array): void {
  const doc = documentXml(bytes), equations = elements(doc, "m:oMath");
  expect(equations.map(semantics)).toEqual([
    ["m:oMath", "E", "=", "m", sup("c", "2")],
    ["m:oMath", sup("x", "2"), "+", sup("y", "2"), "=", sup("z", "2")]
  ]);
  expect(elements(doc, "m:oMathPara").map(semantics)).toEqual([["m:oMathPara", semantics(equations[1]!)]]);
  expect(elements(elements(doc, "w:p")[0]!, "w:pStyle")).toHaveLength(1);
  expect(elements(doc, "w:p").map(text)).toEqual(["Equations", "Einstein: E=mc2.", "x2+y2=z2"]);
}

it("exports ordinary Markdown math through the shared writer without changing its source", async () => {
  const bytes = encoder.encode(sample), original = bytes.slice();
  const document = await readDocument({bytes}, {from: "markdown"}, {});
  const snapshot = structuredClone(document);
  const result = await writeDocument(document, {to: "docx"}, {});
  if (result.kind !== "binary") throw new Error("Expected DOCX");
  assertSample(result.bytes);
  expect(document).toEqual(snapshot);
  expect(bytes).toEqual(original);
  expect(document.blocks).toContainEqual({t: "Para", c: [{t: "Math", c: ["DisplayMath", "x^2+y^2=z^2"]}]});
});

it.each(["markdown", "json"])("exports editable equations through the real CLI from %s", async from => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const source = encoder.encode(sample);
  await writeFuseFile(fs, "/work/input.md", source);
  if (from === "json") {
    const retained = await createPandocCommand().execute({
      command: "pandoc", args: ["-f", "markdown", "-t", "json", "input.md", "-o", "input.json"], cwd: "/work", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    expect(retained.exitCode).toBe(0);
    const ast = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/work/input.json")));
    expect(ast.blocks[1].c[2]).toEqual({t: "Math", c: [{t: "InlineMath"}, "E=mc^2"]});
    expect(ast.blocks[2].c[0]).toEqual({t: "Math", c: [{t: "DisplayMath"}, "x^2+y^2=z^2"]});
  }
  const errors: string[] = [];
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["-f", from, "-t", "docx", from === "json" ? "input.json" : "input.md", "-o", "output.docx"], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes: Uint8Array) {errors.push(new TextDecoder().decode(bytes));}}
  });
  expect({exitCode: result.exitCode, errors}).toEqual({exitCode: 0, errors: []});
  assertSample(await readFuseFile(fs, "/work/output.docx"));
  expect(await readFuseFile(fs, "/work/input.md")).toEqual(source);
});

it.each([
  ["x^2", sup("x", "2")],
  ["x^{2}", sup("x", "2")],
  ["x_i", ["m:sSub", ["m:e", "x"], ["m:sub", "i"]]],
  ["x_{ij}", ["m:sSub", ["m:e", "x"], ["m:sub", "i", "j"]]],
  ["x_i^2", ["m:sSubSup", ["m:e", "x"], ["m:sub", "i"], ["m:sup", "2"]]],
  ["x^{2}_{i}", ["m:sSubSup", ["m:e", "x"], ["m:sub", "i"], ["m:sup", "2"]]],
  ["{ab}^{n+1}", ["m:sSup", ["m:e", "a", "b"], ["m:sup", "n", "+", "1"]]],
  ["x^{y^2}", ["m:sSup", ["m:e", "x"], ["m:sup", sup("y", "2")]]]
])("preserves the exact operands of %s", async (source, expected) => {
  const result = await convert([{bytes: encoder.encode(`$${source}$`)}], {from: "markdown", to: "docx"}, {});
  if (result.kind !== "binary") throw new Error("Expected DOCX");
  expect(elements(documentXml(result.bytes), "m:oMath").map(semantics)).toEqual([["m:oMath", expected]]);
});

it("keeps TeX source whitespace in JSON and the document while rendering ordinary operators", async () => {
  const source = " a + b - 12 = (c/d) < α ";
  const document = {blocks: [{t: "Para" as const, c: [{t: "Math" as const, c: ["InlineMath", source] as const}]}], metadata: {}, resources: []};
  const before = structuredClone(document);
  const json = await writeDocument(document, {to: "json"}, {});
  if (json.kind !== "text") throw new Error("Expected JSON");
  expect(JSON.parse(json.text).blocks[0].c[0].c[1]).toBe(source);
  const result = await convert([{bytes: encoder.encode(json.text)}], {from: "json", to: "docx"}, {});
  if (result.kind !== "binary") throw new Error("Expected DOCX");
  expect(elements(documentXml(result.bytes), "m:oMath").map(semantics)).toEqual([
    ["m:oMath", "a", "+", "b", "-", "1", "2", "=", "(", "c", "/", "d", ")", "<", "α"]
  ]);
  expect(document).toEqual(before);
});

it.each([
  String.raw`\unknown{x}`, String.raw`\begin{matrix}x\end{pmatrix}`, String.raw`\text{hello}`,
  "x^{2", "x}", "x^", "x^^2", "x_1_2", String.raw`\frac{x}`,
  "{".repeat(70) + "x" + "}".repeat(70)
])("rejects unsupported or malformed TeX %s atomically in the writer and CLI", async source => {
  const bytes = encoder.encode(`Before $a^2$. Invalid $${source}$.`), before = bytes.slice();
  await expect(convert([{bytes}], {from: "markdown", to: "docx"}, {})).rejects.toMatchObject({code: "E_UNSUPPORTED_FEATURE"});
  expect(bytes).toEqual(before);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/input.md", bytes);
  const original = encoder.encode("Existing destination");
  await writeFuseFile(fs, "/work/output.docx", original);
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["-f", "markdown", "input.md", "-o", "output.docx"], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  expect(result.exitCode).toBe(5);
  expect(await readFuseFile(fs, "/work/input.md")).toEqual(before);
  expect(await readFuseFile(fs, "/work/output.docx")).toEqual(original);
});

it.each(["outputBytes", "text", "nodes", "depth", "retainedBytes"] as const)("preserves the CLI destination when math exceeds %s", async limit => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const bytes = encoder.encode(sample), original = encoder.encode("Existing destination");
  await writeFuseFile(fs, "/work/input.md", bytes);
  await writeFuseFile(fs, "/work/output.docx", original);
  const result = await createPandocCommand({limits: {[limit]: 1}}).execute({
    command: "pandoc", args: ["-f", "markdown", "input.md", "-o", "output.docx"], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  expect(result.exitCode).toBe(7);
  expect(await readFuseFile(fs, "/work/input.md")).toEqual(bytes);
  expect(await readFuseFile(fs, "/work/output.docx")).toEqual(original);
});

it("cancels math export at a cooperative checkpoint", async () => {
  const controller = new AbortController();
  let yields = 0;
  await expect(convert([{bytes: encoder.encode(sample)}], {from: "markdown", to: "docx"}, {
    signal: controller.signal, async yield() {yields++; controller.abort();}
  })).rejects.toMatchObject({code: "E_CANCELLED"});
  expect(yields).toBe(1);
});
