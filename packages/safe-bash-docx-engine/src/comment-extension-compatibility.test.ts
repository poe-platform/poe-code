import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { Volume } from "memfs";
import * as docx from "./index.js";
import { createDocxInspectionCommandEngine } from "../../safe-bash-command-docx/src/inspection-command.js";
import { paragraph, run, textContext, textFixture, w } from "../tests/fixtures/text.js";

const w14 = "http://schemas.microsoft.com/office/word/2010/wordml";
const w15 = "http://schemas.microsoft.com/office/word/2012/wordml";
const cid = "http://schemas.microsoft.com/office/word/2016/wordml/cid";
const cex = "http://schemas.microsoft.com/office/word/2018/wordml/cex";
const metadata = [
  ["thread", "commentsExtended", w15, "commentsEx", "http://schemas.microsoft.com/office/2011/relationships/commentsExtended"],
  ["ids", "commentsIds", cid, "commentsIds", "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds"],
  ["extra", "commentsExtensible", cex, "commentsExtensible", "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible"],
  ["authors", "people", w15, "people", "http://schemas.microsoft.com/office/2011/relationships/people"]
] as const;
const context: docx.PublicationContext = { ...textContext, encoding: { order: "input", compression: "store" } };
const comment = (id: number, pid: string, text: string) => `<w:comment w:id="${id}" w:author="Mira"><w:p x:paraId="${pid}">${run(text)}</w:p></w:comment>`;
async function fixture(options: { thread?: string; ids?: string; extra?: string; body?: string; strict?: boolean; metadataAttributes?: string } = {}) {
  const contents = [options.thread ?? '<m:commentEx m:paraId="000000A1" m:done="1"/><m:commentEx m:paraId="000000B2" m:paraIdParent="000000A1" m:done="0"/>',
    options.ids ?? '<m:commentId m:paraId="000000A1" m:durableId="00000011"/><m:commentId m:paraId="000000B2" m:durableId="00000022"/>',
    options.extra ?? '<m:commentExtensible m:durableId="00000011" m:dateUtc="2026-01-02T03:04:05Z"/><m:commentExtensible m:durableId="00000022"/>',
    '<m:person m:author="Mira"><m:presenceInfo m:providerId="None" m:userId="Mira"/></m:person>'];
  const bytes = await textFixture(options.body ?? paragraph("Coastal survey"), {
    comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}" xmlns:x="${w14}" xmlns:newer="urn:future:annotation" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x newer">${comment(4, "000000A1", "Check depth") + comment(9, "000000B2", "Depth confirmed")}</w:comments>` },
    ...Object.fromEntries(metadata.map(([name, kind, ns, root], i) => [name, { kind, xml: `<m:${root} xmlns:m="${ns}" xmlns:newer="urn:future:annotation" xmlns:w14="${w14}" xmlns:compat="http://schemas.openxmlformats.org/markup-compatibility/2006" ${options.metadataAttributes ?? ""}>${contents[i]!}</m:${root}>` }]))
  }, options.strict);
  const archive = await docx.readArchive(bytes, textContext);
  const member = archive.members.find(m => m.name === "word/_rels/document.xml.rels")!;
  const editor = new docx.DocumentXmlEditor(member.bytes);
  for (const [name, , , , rel] of metadata) editor.setAttribute(editor.root.children.find(n => n.attributes.some(a => a.localName === "Id" && a.value === name))!, "Type", rel);
  const volume = Volume.fromJSON({ "/out": "" });
  await docx.writeArchive({ ...archive, members: archive.members.map(m => m === member ? { ...m, bytes: editor.serialize() } : m) }, { async write(b) { volume.appendFileSync("/out", b); } }, context.encoding, textContext);
  return new Uint8Array(volume.readFileSync("/out") as Buffer);
}
const read = (bytes: Uint8Array) => docx.inspectDocumentComments(bytes, { operation: "comments.list", options: {} }, textContext);
async function command(bytes: Uint8Array, args: string[], existingOutput?: Uint8Array) {
  const volume = Volume.fromJSON({ "/out": "", "/err": "" });
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/input.docx", bytes);
  if (existingOutput) await writeFuseFile(filesystem, "/removed.docx", existingOutput);
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(s => new TextEncoder().encode(s)), cwd: "/", signal: textContext.signal,
    filesystem,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write(b) { volume.appendFileSync("/out", b); } }, stderr: { async write(b) { volume.appendFileSync("/err", b); } }
  });
  expect(await readFuseFile(filesystem, "/input.docx")).toEqual(bytes);
  return { result, filesystem, bytes: new Uint8Array(volume.readFileSync("/out") as Buffer), error: volume.readFileSync("/err", "utf8").toString() };
}
async function parts(bytes: Uint8Array) { return new Map((await docx.readArchive(bytes, textContext)).members.map(m => [m.name, new TextDecoder().decode(m.bytes)])); }

for (const strict of [false, true]) for (const metadataAttributes of ["", 'compat:Ignorable="w14"', 'compat:Ignorable="w14 m newer" compat:MustUnderstand="m" compat:ProcessContent="newer:wrapper" compat:PreserveElements="newer:*" compat:PreserveAttributes="newer:flag"']) for (const all of [false, true]) it(
  `removes comments through CLI file publication with MC declarations (${metadataAttributes}; all=${all}; strict=${strict})`, async () => {
    const body = '<w:p><w:commentRangeStart w:id="4"/>' + run("Alpha") + '<w:commentRangeEnd w:id="4"/><w:r><w:commentReference w:id="4"/></w:r></w:p>';
    const input = await fixture({ body, metadataAttributes, strict });
    const validation = await command(input, ["validate", "/input.docx"]);
    expect(validation.result.exitCode, validation.error).toBe(0);
    const output = await command(input, ["comments", "remove", "/input.docx", ...(all ? ["--all"] : ["--comment", "2"]), "-o", "/removed.docx"]);
    expect(output.result.exitCode, output.error).toBe(0);
    const bytes = await readFuseFile(output.filesystem, "/removed.docx"), before = await parts(input), after = await parts(bytes);
    expect((await read(bytes)).items.map(item => item.comment_id)).toEqual(all ? [] : [4]);
    expect(after.get("word/document.xml")).toContain("<w:t>Alpha</w:t>");
    expect(after.get("word/document.xml")!.includes("commentRangeStart")).toBe(!all);
    for (const [name, , , root] of metadata) {
      const part = `word/${name}.xml`, source = before.get(part)!;
      const editor = new docx.DocumentXmlEditor(new TextEncoder().encode(source));
      const retained = all ? [] : name === "authors" ? editor.root.children : editor.root.children.slice(0, 1);
      expect(after.get(part)).toBe(source.slice(0, source.indexOf(">") + 1) + retained.map(node => editor.sourceXml(node)).join("") + `</m:${root}>`);
    }
    for (const [name, xml] of before) if (!["word/document.xml", "word/comments.xml", ...metadata.map(([name]) => `word/${name}.xml`)].includes(name)) expect(after.get(name), name).toBe(xml);
  }
);

it.each([
  ["unbound prefix", { metadataAttributes: 'compat:Ignorable="missing"' }, "invalid-xml"],
  ["malformed prefix", { metadataAttributes: 'compat:Ignorable="w14:bad"' }, "invalid-xml"],
  ["reserved compatibility namespace", { metadataAttributes: 'compat:Ignorable="compat"' }, "invalid-xml"],
  ["unknown MC attribute", { metadataAttributes: 'compat:Ignorable="w14" compat:Unknown="w14"' }, "invalid-xml"],
  ["unbound processing prefix", { metadataAttributes: 'compat:Ignorable="w14" compat:ProcessContent="missing:item"' }, "invalid-xml"],
  ["required unknown namespace", { metadataAttributes: 'compat:Ignorable="w14" compat:MustUnderstand="newer"' }, "unsupported-profile"],
  ["unknown root attribute", { metadataAttributes: 'compat:Ignorable="newer" newer:flag="opaque"' }, "unsupported-edit"],
  ["unknown affected attribute", { thread: '<m:commentEx m:paraId="000000A1" newer:flag="opaque"/>' }, "unsupported-edit"],
  ["unknown affected payload", { ids: '<m:commentId m:paraId="000000A1" m:durableId="00000011"><newer:payload/></m:commentId>' }, "unsupported-edit"],
  ["unknown root payload", { thread: '<m:commentEx m:paraId="000000A1"/><newer:payload/>' }, "unsupported-edit"],
  ["malformed identifier", { ids: '<m:commentId m:paraId="000000A1" m:durableId="invalid"/>' }, "unsupported-edit"],
  ["duplicate metadata", { ids: '<m:commentId m:paraId="000000A1" m:durableId="00000011"/><m:commentId m:paraId="000000A1" m:durableId="00000022"/>' }, "unsupported-edit"],
  ["invalid thread", { thread: '<m:commentEx m:paraId="000000A1" m:paraIdParent="000000FF"/>' }, "unsupported-edit"]
] as const)("rejects %s with MC declarations without publishing or replacing output", async (_label, options, code) => {
  const input = await fixture({ metadataAttributes: 'compat:Ignorable="w14 newer"', ...options });
  const sentinel = new TextEncoder().encode("Keep existing output");
  for (const existing of [false, true]) {
    const output = await command(input, ["comments", "remove", "/input.docx", "--all", "-o", "/removed.docx", ...(existing ? ["--force"] : []), "--json"], existing ? sentinel : undefined);
    expect(output.result.exitCode).toBe(1);
    expect(JSON.parse(new TextDecoder().decode(output.bytes))).toMatchObject({ ok: false, affected: 0, errors: [{ code }] });
    if (existing) expect(await readFuseFile(output.filesystem, "/removed.docx")).toEqual(sentinel);
    else await expect(readFuseFile(output.filesystem, "/removed.docx")).rejects.toMatchObject({ code: "ENOENT" });
  }
});

it("preserves opaque unselected metadata beside valid MC declarations", async () => {
  const retained = '<m:commentExtensible m:durableId="00000011" newer:flag="opaque"><newer:payload/></m:commentExtensible>';
  const input = await fixture({ metadataAttributes: 'compat:Ignorable="w14 newer"', extra: retained + '<m:commentExtensible m:durableId="00000022"/>' });
  const output = await command(input, ["comments", "remove", "/input.docx", "--comment", "2", "-o", "/removed.docx"]);
  expect(output.result.exitCode, output.error).toBe(0);
  const after = await parts(await readFuseFile(output.filesystem, "/removed.docx"));
  expect(after.get("word/extra.xml")).toContain(retained);
});

