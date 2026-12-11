import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tag = (content: string) => `<w:customXml w:uri="urn:example" w:element="person"><w:customXmlPr><w:attr w:name="INVISIBLE" w:val="METADATA"/></w:customXmlPr>${content}</w:customXml>`;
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

it.each([0, 1, 2])("retains ordered, formatted runs with %s custom XML wrappers", async depth => {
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

it.each([false, true])("keeps custom XML annotations inside and around hyperlinks and controls (outer: %s)", async outer => {
  const content = tag(run("Ada") + tag(run(" Lovelace")));
  const link = `<w:hyperlink w:anchor="target"><w:sdt><w:sdtContent>${content}</w:sdtContent></w:sdt></w:hyperlink>`;
  const bytes = await documentWithBody(`<w:p>${outer ? tag(link) : link}` +
    `<w:unknown>${run("HIDDEN")}</w:unknown><x:customXml xmlns:x="urn:foreign">${run("FOREIGN")}</x:customXml></w:p>`);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([{t: "Para", c: [
    {t: "Link", c: [["", [], []], [{t: "Str", c: "Ada"}, {t: "Space"}, {t: "Str", c: "Lovelace"}], ["#target", ""]]}
  ]}]);
});

it.each(["plain", "custom", "nested", "smartTag", "sdt", "plain.docx", "custom-inline.docx", "custom-nested.docx"])("retains %s inline text through the command with fail-if-warnings", async wrapper => {
  let content = run("Target text");
  if (wrapper === "custom") content = tag(content);
  if (wrapper === "nested") content = tag(tag(content));
  if (wrapper === "smartTag") content = `<w:smartTag>${content}</w:smartTag>`;
  if (wrapper === "sdt") content = `<w:sdt><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  const bytes = wrapper.endsWith(".docx") ? readFileSync(new URL(`./fixtures/${wrapper}`, import.meta.url))
    : await documentWithBody(`<w:p>${run("Before ")}${content}${run(" After.")}</w:p>`);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["--fail-if-warnings", "-f", "docx", "-t", "plain", "/input.docx"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(stdout).toBe("Before Target text After.\n");
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
});

it.each(["work", "retainedBytes", "xmlDepth", "xmlNodes", "outputBytes", "cancel"] as const)("keeps custom XML conversion bounded and source intact on %s failure", async mode => {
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

it("leaves block-level custom XML outside the inline projection", async () => {
  const bytes = await documentWithBody(tag(`<w:p>${run("BLOCK")}</w:p>`) + `<w:p>${run("Visible")}</w:p>`);
  expect(await convert([{bytes}], {from: "docx", to: "plain", failIfWarnings: true}, {})).toMatchObject({text: "Visible\n"});
});
