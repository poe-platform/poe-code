import {expect, it, vi} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import type {Inline} from "./ast-types.js";
import {convertToOutput, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

async function characterDocument(properties: string, style = '<w:b/><w:i/>') {
  const model = await Document();
  model.store.change(model.styles.part.partname.toString(), xml => {
    xml.insertChildren(xml.root, `<w:style xmlns:w="${xml.root.namespace}" w:type="character" w:styleId="Campaign"><w:name w:val="Campaign"/><w:rPr>${style}</w:rPr></w:style>`);
  });
  model.store.change(model.part.partname.toString(), xml => {
    const body = xml.root.children.find(node => node.localName === "body")!;
    xml.replaceElement(body, `<w:body xmlns:w="${xml.root.namespace}"><w:p>` +
      '<w:r><w:t xml:space="preserve">Before </w:t></w:r>' +
      `<w:r><w:rPr>${properties}</w:rPr><w:t>Target</w:t></w:r>` +
      '<w:r><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:body>');
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  return Buffer.concat(chunks);
}
const reference = '<w:rStyle w:val="Campaign"/>';
const target: Inline = {t: "Str", c: "Target"};
const paragraph = (content: Inline) => [{t: "Para", c: [
  {t: "Str", c: "Before"}, {t: "Space"}, content, {t: "Space"}, {t: "Str", c: "After"}
]}];

it.each([
  {name: "bold style", properties: reference, style: "<w:b/>", content: {t: "Strong", c: [target]}},
  {name: "italic style", properties: reference, style: "<w:i/>", content: {t: "Emph", c: [target]}},
  {name: "both style properties", properties: reference, style: "<w:b/><w:i/>", content: {t: "Emph", c: [{t: "Strong", c: [target]}]}},
  {name: "direct bold", properties: "<w:b/>", style: "", content: {t: "Strong", c: [target]}},
  {name: "direct italic", properties: "<w:i/>", style: "", content: {t: "Emph", c: [target]}},
  {name: "direct true over style false", properties: reference + "<w:b/><w:i/>", style: '<w:b w:val="false"/><w:i w:val="0"/>', content: {t: "Emph", c: [{t: "Strong", c: [target]}]}},
  {name: "style false", properties: reference, style: '<w:b w:val="false"/><w:i w:val="0"/>', content: target},
  {name: "absent style ID", properties: "", style: "<w:b/><w:i/>", content: target},
  {name: "unknown style ID", properties: '<w:rStyle w:val="Unknown"/>', style: "<w:b/><w:i/>", content: target}
] satisfies {name: string; properties: string; style: string; content: Inline}[])("projects $name without changing surrounding runs or source bytes", async ({properties, style, content}) => {
  const bytes = await characterDocument(properties, style), original = Buffer.from(bytes);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual(paragraph(content));
  expect(bytes).toEqual(original);
});

it.each(["", '<w:rStyle w:val="Unknown"/>'])("ignores default character-style formatting for missing reference %s", async properties => {
  const model = await Document(await characterDocument(properties));
  model.store.change(model.styles.part.partname.toString(), xml => {
    const normal = xml.root.children.find(node => node.attributes.some(a => a.localName === "styleId" && a.value === "DefaultParagraphFont"))!;
    xml.insertChildren(normal, `<w:rPr xmlns:w="${xml.root.namespace}"><w:b/><w:i/></w:rPr>`);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  expect((await readDocument({bytes: Buffer.concat(chunks)}, {from: "docx"}, {})).blocks).toEqual(paragraph(target));
});

it.each(["false", "0", "off"])("honors explicit %s overrides independently for each property", async value => {
  for (const [properties, content] of [
    [`<w:b w:val="${value}"/>`, {t: "Emph", c: [target]}],
    [`<w:i w:val="${value}"/>`, {t: "Strong", c: [target]}],
    [`<w:b w:val="${value}"/><w:i w:val="${value}"/>`, target]
  ] as const) {
    const bytes = await characterDocument(reference + properties);
    expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual(paragraph(content));
  }
});

it.each(["json", "html", "markdown"])("preserves character styles through the %s command", async to => {
  for (const [property, tag, html, markdown] of [["b", "Strong", "strong", "**"], ["i", "Emph", "em", "*"]] as const) {
    const bytes = await characterDocument(reference, `<w:${property}/>`);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", bytes);
    let stdout = "", stderr = "";
    const result = await createPandocCommand().execute({command: "pandoc", args: ["--fail-if-warnings", "-f", "docx", "-t", to, "/input.docx"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    if (to === "json") expect(JSON.parse(stdout).blocks).toEqual(paragraph({t: tag, c: [target]}));
    else expect(stdout).toBe(to === "html" ? `<p>Before <${html}>Target</${html}> After</p>\n` : `Before ${markdown}Target${markdown} After\n`);
    expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
  }
});

it.each(["work", "retainedBytes", "xmlNodes", "xmlDepth", "outputBytes", "cancel"] as const)("keeps styled input intact and output atomic on %s failure", async mode => {
  const bytes = await characterDocument(reference), original = Buffer.from(bytes);
  const controller = new AbortController(), write = vi.fn(async () => {});
  const yieldTurn = vi.fn(async () => {controller.abort();});
  await expect(convertToOutput([{bytes}], {from: "docx", to: "html"}, {
    limits: mode === "cancel" ? {} : {[mode]: 1}, signal: controller.signal,
    ...(mode === "cancel" ? {yield: yieldTurn} : {}), output: {write, async close() {}, async abort() {}}
  })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
  if (mode === "cancel") expect(yieldTurn).toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(bytes).toEqual(original);
});
