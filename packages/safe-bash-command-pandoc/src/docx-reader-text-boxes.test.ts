import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (text: string) => `<w:p>${run(text)}</w:p>`;
const box = (content: string, shape = "shape") => `<w:r><w:pict><v:${shape}><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:${shape}></w:pict></w:r>`;
async function documentWithBody(body: string) {
  const model = await Document();
  model.store.change(model.part.partname.toString(), xml => {
    const container = xml.root.children.find(node => node.localName === "body")!;
    xml.replaceElement(container, `<w:body xmlns:w="${xml.root.namespace}" xmlns:v="urn:schemas-microsoft-com:vml">${body}</w:body>`);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  return Buffer.concat(chunks);
}

it.each(["text-box", "vml-only", "plain-control"].flatMap(fixture => ["plain", "html", "markdown"].map(to => ({fixture, to}))))(
  "exports the public $fixture label once through the command to $to", async ({fixture, to}) => {
    const bytes = readFileSync(new URL(`./fixtures/mammoth-text-box/${fixture}.docx`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", bytes);
    let stdout = "", stderr = "";
    const result = await createPandocCommand().execute({command: "pandoc", args: ["--fail-if-warnings", "-f", "docx", "-t", to, "/input.docx"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toBe(to === "html" ? "<p>Datum plane</p>\n" : "Datum plane\n");
    expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
  }
);

it.each(["shape", "rect", "roundrect"])("retains %s text-box paragraphs, formatting and links after the containing paragraph", async shape => {
  const content = `<w:p>${run("Bold", "<w:b/>")}${run(" and ")}` +
    `<w:hyperlink w:anchor="target">${run("linked", "<w:i/>")}</w:hyperlink></w:p>` + para("Second paragraph");
  const carrier = `<w:p>${run("Before ")}${box(content, shape)}${run("after")}</w:p>`;
  const tail = '<w:p><w:bookmarkStart w:id="1" w:name="target"/>' + run("Next") + '<w:bookmarkEnd w:id="1"/></w:p>';
  const bytes = await documentWithBody(carrier + tail), original = Buffer.from(bytes);
  const control = await documentWithBody(`<w:p>${run("Before ")}${run("after")}</w:p>` + content + tail);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual((await readDocument({bytes: control}, {from: "docx"}, {})).blocks);
  for (const to of ["plain", "html", "markdown"]) {
    expect(await convert([{bytes}], {from: "docx", to, failIfWarnings: true}, {}))
      .toEqual(await convert([{bytes: control}], {from: "docx", to, failIfWarnings: true}, {}));
  }
  expect(bytes).toEqual(original);
});

it("preserves grouped, nested text boxes and table-cell scope without visiting inactive or unknown content", async () => {
  const table = (content: string) => `<w:tbl><w:tblGrid><w:gridCol w:w="4680"/></w:tblGrid><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>`;
  const nested = `<w:p>${run("Outer")}${box(para("Inner"))}</w:p>` + table(para("Box cell"));
  const grouped = `<w:r><w:pict><v:group><v:shape><v:textbox><w:txbxContent>${nested}</w:txbxContent></v:textbox></v:shape>` +
    `<v:rect><v:textbox><w:txbxContent>${para("Sibling")}</w:txbxContent></v:textbox></v:rect></v:group></w:pict></w:r>`;
  const ignored = `<w:del w:id="1" w:author="Author">${box(para("Deleted"))}</w:del><w:unknown>${box(para("Unknown"))}</w:unknown>`;
  const bytes = await documentWithBody(table(`<w:p>${run("Cell")}${grouped}${ignored}</w:p>` + para("End cell")) + para("End body"));
  const control = await documentWithBody(table(para("Cell") + para("Outer") + para("Inner") + table(para("Box cell")) + para("Sibling") + para("End cell")) + para("End body"));
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual((await readDocument({bytes: control}, {from: "docx"}, {})).blocks);
});

it.each(["work", "retainedBytes", "xmlDepth", "xmlNodes", "outputBytes", "cancel"] as const)("keeps text-box conversion bounded and source intact on %s failure", async mode => {
  const bytes = await documentWithBody(`<w:p>${box(para("Visible"))}</w:p>`.repeat(30));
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

it("does not mistake a rectangular text box for a horizontal rule", async () => {
  const bytes = await documentWithBody(`<w:p>${box(para("Label"), "rect")}</w:p>`);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([
    {t: "Para", c: [{t: "Str", c: "Label"}]}
  ]);
});
