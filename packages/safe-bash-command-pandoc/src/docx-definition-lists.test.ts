import {expect, it} from "vitest";
import {SaxesParser} from "saxes";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {toByteSource} from "safe-bash-contracts/io";
import {convert, readDocument, writeDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

const encoder = new TextEncoder();
const markdown = "*Term*\n:   First *meaning*.\n:   Second [meaning](https://example.com).\n\n    Another paragraph.\n\n    - outer\n      - inner\n\nOther\n:   Final meaning.\n";
const html = '<dl><dt><em>Term</em></dt><dd>First <em>meaning</em>.</dd><dd><p>Second <a href="https://example.com">meaning</a>.</p><p>Another paragraph.</p><ul><li>outer<ul><li>inner</li></ul></li></ul></dd><dt>Other</dt><dd>Final meaning.</dd></dl>';

interface Element {name: string; attributes: Record<string, string>; children: (Element | string)[]}
function xml(source: Uint8Array): Element {
  const root: Element = {name: "root", attributes: {}, children: []}, stack = [root];
  const parser = new SaxesParser();
  parser.on("opentag", tag => {
    const node: Element = {name: tag.name, attributes: tag.attributes, children: []};
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  parser.on("text", value => {stack.at(-1)!.children.push(value);});
  parser.on("closetag", () => {stack.pop();});
  parser.write(new TextDecoder().decode(source)).close();
  return root;
}
function elements(node: Element, name: string): Element[] {
  return node.children.flatMap(child => typeof child === "string" ? [] : [...(child.name === name ? [child] : []), ...elements(child, name)]);
}
function text(node: Element): string {
  return node.children.map(child => typeof child === "string" ? child : text(child)).join("");
}
function inspect(bytes: Uint8Array): void {
  const parts = readZipArchiveEntries(bytes);
  const paragraphs = elements(xml(parts.get("word/document.xml")!), "w:p");
  expect(paragraphs.map(text)).toEqual(["Term", "First meaning.", "Second meaning.", "Another paragraph.", "outer", "inner", "Other", "Final meaning."]);
  expect(paragraphs.map(p => elements(p, "w:b").length > 0)).toEqual([true, false, false, false, false, false, true, false]);
  expect(paragraphs.map(p => elements(p, "w:keepNext").length > 0)).toEqual([true, false, false, false, false, false, true, false]);
  expect(elements(paragraphs[0]!, "w:i")).toHaveLength(1);
  const emphasis = elements(paragraphs[1]!, "w:r").find(run => text(run) === "meaning")!;
  expect(elements(emphasis, "w:i")).toHaveLength(1);
  const link = elements(paragraphs[2]!, "w:hyperlink")[0]!;
  expect(text(link)).toBe("meaning");
  const relationships = elements(xml(parts.get("word/_rels/document.xml.rels")!), "Relationship");
  expect(relationships.find(rel => rel.attributes.Id === link.attributes["r:id"])?.attributes).toMatchObject({Target: "https://example.com", TargetMode: "External"});
  expect(paragraphs.map(p => elements(p, "w:ilvl").map(level => level.attributes["w:val"]))).toEqual([[], [], [], [], ["0"], ["1"], [], []]);
}

it.each([["markdown", markdown], ["html", html]] as const)("exports typed %s definitions through the shared writer without modifying the source", async (from, source) => {
  const bytes = encoder.encode(source), before = bytes.slice();
  const document = await readDocument({bytes}, {from}, {});
  const snapshot = structuredClone(document);
  const definitions = document.blocks[0]!;
  expect(definitions.t).toBe("DefinitionList");
  if (definitions.t !== "DefinitionList") throw new Error("Expected typed definitions");
  expect(definitions.c).toHaveLength(2);
  expect(definitions.c[0]![1].map(definition => definition.map(block => block.t))).toEqual([["Plain"], ["Para", "Para", "BulletList"]]);
  const output = await writeDocument(document, {to: "docx"}, {});
  if (output.kind !== "binary") throw new Error("Expected DOCX");
  inspect(output.bytes);
  expect(document).toEqual(snapshot);
  expect(bytes).toEqual(before);
});

it.each(["markdown", "html", "json"])("exports separate definitions through the real %s command", async from => {
  const fs = createMemoryFuseFileSystem();
  let source = from === "html" ? html : markdown;
  if (from === "json") {
    const output = await convert([{bytes: encoder.encode(markdown)}], {from: "markdown", to: "json"}, {});
    if (output.kind !== "text") throw new Error("Expected JSON");
    expect(JSON.parse(output.text).blocks[0].t).toBe("DefinitionList");
    source = output.text;
  }
  const bytes = encoder.encode(source);
  await writeFuseFile(fs, "/input", bytes);
  let errors = "";
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["-f", from, "-t", "docx", "/input", "-o", "/output.docx"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}
  });
  expect({exitCode: result.exitCode, errors}).toEqual({exitCode: 0, errors: ""});
  inspect(await readFuseFile(fs, "/output.docx"));
  expect(await readFuseFile(fs, "/input")).toEqual(bytes);
});

it.each(["unsupported", "nodes", "depth", "outputBytes", "retainedBytes", "cancelled"] as const)("preserves the destination when definition export is %s", async failure => {
  const fs = createMemoryFuseFileSystem();
  const source = encoder.encode(failure === "unsupported" ? 'Term\n:   Meaning\n\n    ```{=latex}\n    unsupported\n    ```\n' : markdown);
  await writeFuseFile(fs, "/input", source);
  const original = encoder.encode("KEEP");
  await writeFuseFile(fs, "/output.docx", original);
  const limits = failure === "unsupported" || failure === "cancelled" ? {} : {[failure]: 1};
  const pending = createPandocCommand({limits}).execute({
    command: "pandoc", args: ["-f", "markdown", "-t", "docx", "/input", "-o", "/output.docx"], cwd: "/", env: {}, fs,
    signal: failure === "cancelled" ? AbortSignal.abort() : new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  if (failure === "cancelled") await expect(pending).rejects.toMatchObject({name: "AbortError"});
  else expect((await pending).exitCode).toBe(failure === "unsupported" ? 5 : 7);
  expect(await readFuseFile(fs, "/input")).toEqual(source);
  expect(await readFuseFile(fs, "/output.docx")).toEqual(original);
});

it("cancels definition export at a cooperative checkpoint", async () => {
  const controller = new AbortController();
  let checkpoints = 0;
  await expect(convert([{bytes: encoder.encode(markdown)}], {from: "markdown", to: "docx"}, {
    signal: controller.signal, async yield() {checkpoints++; controller.abort();}
  })).rejects.toMatchObject({code: "E_CANCELLED"});
  expect(checkpoints).toBe(1);
});
