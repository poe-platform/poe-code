import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tag = (content: string) => `<w:smartTag w:uri="urn:example" w:element="person"><w:smartTagPr><w:attr w:name="INVISIBLE" w:val="METADATA"/></w:smartTagPr>${content}</w:smartTag>`;
async function documentWithBody(body: string) {
  const model = await Document();
  model.store.change(model.part.partname.toString(), xml => {
    const container = xml.root.children.find(node => node.localName === "body")!;
    xml.replaceElement(container, `<w:body xmlns:w="${xml.root.namespace}">${body}</w:body>`);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  return Buffer.concat(chunks);
}

it.each([0, 1, 2])("retains ordered, formatted runs with %s smart-tag wrappers", async depth => {
  let content = run("Ada", "<w:b/>") + run(" ") + run("Lovelace", "<w:i/>");
  const control = await documentWithBody(`<w:p>${run("Before ")}${content}${run(" after")}</w:p>`);
  for (let level = 0; level < depth; level++) content = tag(content);
  const bytes = await documentWithBody(`<w:p>${run("Before ")}${content}${run(" after")}</w:p>`);
  const original = Buffer.from(bytes);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([{t: "Para", c: [
    {t: "Str", c: "Before"}, {t: "Space"}, {t: "Strong", c: [{t: "Str", c: "Ada"}]},
    {t: "Space"}, {t: "Emph", c: [{t: "Str", c: "Lovelace"}]}, {t: "Space"}, {t: "Str", c: "after"}
  ]}]);
  for (const to of ["json", "plain", "markdown", "html"]) {
    const result = await convert([{bytes}], {from: "docx", to, failIfWarnings: true}, {});
    expect(result).toEqual(await convert([{bytes: control}], {from: "docx", to, failIfWarnings: true}, {}));
    expect(result.diagnostics).toEqual([]);
  }
  expect(bytes).toEqual(original);
});

it("keeps smart tags inside hyperlinks and content controls without traversing unknown wrappers", async () => {
  const content = tag(run("Ada") + tag(run(" Lovelace")));
  const bytes = await documentWithBody(`<w:p><w:hyperlink w:anchor="target"><w:sdt><w:sdtContent>${content}</w:sdtContent></w:sdt></w:hyperlink>` +
    `<w:unknown>${run("HIDDEN")}</w:unknown><x:smartTag xmlns:x="urn:foreign">${run("FOREIGN")}</x:smartTag></w:p>`);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([{t: "Para", c: [
    {t: "Link", c: [["", [], []], [{t: "Str", c: "Ada"}, {t: "Space"}, {t: "Str", c: "Lovelace"}], ["#target", ""]]}
  ]}]);
});

// Unmodified Apache POI fixture at d0aa8ad5e18dbf1e08021267a460bc9ade83a971.
// https://github.com/apache/poi/blob/d0aa8ad5e18dbf1e08021267a460bc9ade83a971/test-data/document/smarttag-snippet.docx
// License accompanies the fixture.
it.each(["json", "plain", "markdown", "html"])("retains public smart-tag prose through the command to %s", async to => {
  const bytes = readFileSync(new URL("./fixtures/apache-poi-controls/smarttag-snippet.docx", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["--fail-if-warnings", "-f", "docx", "-t", to, "/input.docx"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  const plain = to === "plain" ? {kind: "text", text: stdout} : await convert([{bytes: new TextEncoder().encode(stdout)}], {from: to, to: "plain"}, {});
  expect(plain).toMatchObject({kind: "text", text: expect.stringContaining("Carnegie Mellon University School")});
  expect(plain).toMatchObject({kind: "text", text: expect.stringContaining("Alice")});
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
});

it.each(["work", "retainedBytes", "xmlDepth", "xmlNodes", "outputBytes", "cancel"] as const)("keeps smart-tag conversion bounded and source intact on %s failure", async mode => {
  const bytes = await documentWithBody(`<w:p>${tag(tag(run("Ada Lovelace")))}</w:p>`.repeat(30));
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
