import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {WD_STYLE_TYPE} from "safe-bash-docx-engine";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const revision = (kind: string, content: string) => `<w:${kind} w:id="1" w:author="Editor">${content}</w:${kind}>`;
async function documentWithBody(body: string) {
  let id = 0;
  body = body.replaceAll('w:id="1"', () => `w:id="${id++}"`);
  const model = await Document();
  model.styles.add_style("Source Code", WD_STYLE_TYPE.PARAGRAPH).style_id = "SourceCode";
  model.store.change(model.part.partname.toString(), xml => {
    const container = xml.root.children.find(node => node.localName === "body")!;
    xml.replaceElement(container, `<w:body xmlns:w="${xml.root.namespace}">${body}</w:body>`);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  return Buffer.concat(chunks);
}

it("projects a tracked replacement as final formatted text without changing the document", async () => {
  const before = run("Draft amount: "), after = run(" euros.");
  const inserted = run("12", "<w:b/><w:i/>");
  const bytes = await documentWithBody(`<w:p>${before}${revision("del", '<w:r><w:delText>10</w:delText></w:r>')}${revision("ins", inserted)}${after}</w:p>`);
  const original = Buffer.from(bytes);
  const accepted = await documentWithBody(`<w:p>${before}${inserted}${after}</w:p>`);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([{t: "Para", c: [
    {t: "Str", c: "Draft"}, {t: "Space"}, {t: "Str", c: "amount:"}, {t: "Space"},
    {t: "Emph", c: [{t: "Strong", c: [{t: "Str", c: "12"}]}]}, {t: "Space"}, {t: "Str", c: "euros."}
  ]}]);
  for (const to of ["json", "plain", "markdown", "html"]) {
    expect(await convert([{bytes}], {from: "docx", to, failIfWarnings: true}, {}))
      .toEqual(await convert([{bytes: accepted}], {from: "docx", to, failIfWarnings: true}, {}));
  }
  expect(bytes).toEqual(original);
});

it("keeps nested revisions at their destination inside links, controls, tables and code", async () => {
  const visible = revision("ins", run("kept", "<w:b/>") + revision("moveTo", run(" here", "<w:i/>")));
  const hidden = revision("del", visible) + revision("moveFrom", visible);
  const table = `<w:tbl><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:p>${hidden}${visible}</w:p></w:tc></w:tr></w:tbl>`;
  const bytes = await documentWithBody(`<w:p>${hidden}<w:hyperlink w:anchor="target"><w:sdt><w:sdtContent>${visible}</w:sdtContent></w:sdt></w:hyperlink>` +
    `<x:ins xmlns:x="urn:foreign">${run("FOREIGN")}</x:ins></w:p>` + table +
    `<w:p><w:pPr><w:pStyle w:val="SourceCode"/></w:pPr>${hidden}${visible}</w:p>`);
  const rich = [{t: "Strong", c: [{t: "Str", c: "kept"}]}, {t: "Emph", c: [{t: "Space"}, {t: "Str", c: "here"}]}];
  const document = await readDocument({bytes}, {from: "docx"}, {});
  expect(document.blocks[0]).toEqual({t: "Para", c: [{t: "Link", c: [["", [], []], rich, ["#target", ""]]}]});
  expect(document.blocks[1]).toMatchObject({t: "Table", c: expect.any(Array)});
  expect(JSON.stringify(document.blocks[1])).toContain(JSON.stringify({t: "Plain", c: rich}));
  expect(document.blocks[2]).toEqual({t: "CodeBlock", c: [["", [], []], "kept here"]});
  expect(await convert([{bytes}], {from: "docx", to: "html", failIfWarnings: true}, {})).toMatchObject({
    kind: "text", diagnostics: [], text: expect.not.stringContaining("FOREIGN")
  });
});

// Unmodified jgm/pandoc fixtures at e115735cb489052ea1df41c5c8820874cf03cfe3:
// https://github.com/jgm/pandoc/tree/e115735cb489052ea1df41c5c8820874cf03cfe3/test/docx
// License accompanies the fixtures; .txt files are native Pandoc 3.14 default output.
it.each(["insertion", "deletion", "move"])("converts public tracked %s through the command to the exact native final text", async kind => {
  const bytes = readFileSync(new URL(`./fixtures/pandoc-tracked-changes/${kind}.docx`, import.meta.url));
  const expected = readFileSync(new URL(`./fixtures/pandoc-tracked-changes/${kind}.txt`, import.meta.url), "utf8");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc",
    args: ["-f", "docx", "-t", "plain", "/input.docx", "--fail-if-warnings", "-o", "/output.txt"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stdout).toBe("");
  expect(stderr).toBe("");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/output.txt"))).toBe(expected);
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
});

it.each(["work", "retainedBytes", "xmlDepth", "xmlNodes", "outputBytes", "cancel"] as const)("keeps revision traversal bounded and source intact on %s failure", async mode => {
  const bytes = await documentWithBody(`<w:p>${revision("ins", revision("moveTo", run("Final text")))}</w:p>`.repeat(30));
  const original = Buffer.from(bytes), controller = new AbortController(), write = vi.fn(async () => {});
  const yieldTurn = vi.fn(async () => {controller.abort();});
  await expect(convertToOutput([{bytes}], {from: "docx", to: "html"}, {
    limits: mode === "cancel" ? {} : {[mode]: 1}, signal: controller.signal,
    ...(mode === "cancel" ? {yield: yieldTurn} : {}), output: {write, async close() {}, async abort() {}}
  })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
  if (mode === "cancel") expect(yieldTurn).toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(bytes).toEqual(original);
});
