import {expect, it, vi} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (content: string, instruction = " DOCPROPERTY Title ") => `<w:fldSimple w:instr='${instruction}'>${content}</w:fldSimple>`;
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

it.each([
  [' DATE \\@ "yyyy-MM-dd" ', "2026-12-11", [{t: "Str", c: "2026-12-11"}]],
  [" DOCPROPERTY Title ", "Quarterly review", [{t: "Str", c: "Quarterly"}, {t: "Space"}, {t: "Str", c: "review"}]]
] as const)("preserves cached %s text and formatting through the command", async (instruction, text, inlines) => {
  const content = run(text, "<w:b/>");
  const complex = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    `<w:r><w:instrText xml:space="preserve">${instruction}</w:instrText></w:r>` +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + content +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  // Both forms match the native Pandoc 3.14 JSON oracle.
  for (const cached of [complex, field(content, instruction)]) {
    const bytes = await documentWithBody(`<w:p>${run("Before ")}${cached}${run(" after.")}</w:p>`);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", bytes);
    for (const to of ["json", "html"]) {
      let stdout = "", stderr = "";
      const result = await createPandocCommand().execute({command: "pandoc",
        args: ["-f", "docx", "-t", to, "/input.docx", "--fail-if-warnings", "-o", `/output.${to}`],
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(stdout).toBe("");
      const output = new TextDecoder().decode(await readFuseFile(fs, `/output.${to}`));
      if (to === "json") expect(JSON.parse(output).blocks).toEqual([{t: "Para", c: [
        {t: "Str", c: "Before"}, {t: "Space"}, {t: "Strong", c: inlines}, {t: "Space"}, {t: "Str", c: "after."}
      ]}]);
      else expect(output).toBe(`<p>Before <strong>${text}</strong> after.</p>\n`);
    }
    expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
  }
});

it("retains nested cached inlines in links and controls while keeping instructions and foreign wrappers hidden", async () => {
  const content = run("Quarterly", "<w:b/>") + field(run(" review", "<w:i/>"));
  const bytes = await documentWithBody(`<w:p>${run("Before ")}<w:hyperlink w:anchor="target"><w:sdt><w:sdtContent>` +
    field(content) +
    '</w:sdtContent></w:sdt></w:hyperlink>' + field("") +
    `<x:fldSimple xmlns:x="urn:foreign">${run("FOREIGN")}</x:fldSimple>${run(" after.")}</w:p>`);
  expect(await convert([{bytes}], {from: "docx", to: "html", failIfWarnings: true}, {})).toMatchObject({
    kind: "text", diagnostics: [],
    text: '<p>Before <a href="#target"><strong>Quarterly</strong><em> review</em></a> after.</p>\n'
  });
});

it.each(["work", "retainedBytes", "xmlDepth", "xmlNodes", "outputBytes", "cancel"] as const)("keeps cached-field reads bounded and source intact on %s failure", async mode => {
  const bytes = await documentWithBody(`<w:p>${field(field(run("Quarterly review", "<w:b/>")))}</w:p>`.repeat(30));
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
