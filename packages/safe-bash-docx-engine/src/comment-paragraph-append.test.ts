import { Volume } from "memfs";
import { expect, it } from "vitest";
import { readArchive } from "./archive.js";
import { writeArchive } from "./archive-write.js";
import { editDocumentParagraphs } from "./paragraph-edit.js";
import { DocumentXmlEditor } from "./xml-write.js";
import { assertPackageLinks, readPackage, xmlStructure } from "../tests/assertions.js";
import { run, textContext, textFixture, w } from "../tests/fixtures/text.js";

const w14 = "http://schemas.microsoft.com/office/word/2010/wordml";
const w15 = "http://schemas.microsoft.com/office/word/2012/wordml";
const cid = "http://schemas.microsoft.com/office/word/2016/wordml/cid";
const cex = "http://schemas.microsoft.com/office/word/2018/wordml/cex";
const metadata = [
  ["thread", "commentsExtended", w15, "commentsEx", "http://schemas.microsoft.com/office/2011/relationships/commentsExtended"],
  ["ids", "commentsIds", cid, "commentsIds", "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds"],
  ["extra", "commentsExtensible", cex, "commentsExtensible", "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible"]
] as const;
const paragraph = (id: string, content: string) => `<w:p x:paraId="${id}">${content}</w:p>`;
const comment = (id: number, content: string) => `<w:comment w:id="${id}" w:author="Mira">${content}</w:comment>`;
const originalParagraph = paragraph("0A000001", run("Reviewed"));
const context = { ...textContext, encoding: { order: "input", compression: "store" } } as const;

async function fixture(options: { modern?: boolean; thread?: boolean; rich?: boolean; unsupported?: string; strict?: boolean } = {}) {
  const { modern = true, thread = false, rich = false, unsupported, strict = false } = options;
  const richParagraph = paragraph("00000001", '<w:pPr><w:keepNext/></w:pPr><w:hyperlink w:anchor="reference"><w:r><w:rPr><w:b/></w:rPr><w:t>Earlier</w:t></w:r></w:hyperlink>');
  const contents = [
    `<m:commentEx m:paraId="0A000001" m:done="0"${unsupported === "attribute" ? ' future:checksum="opaque"' : ""}/>` + (thread ? `<m:commentEx m:paraId="0A000002" m:paraIdParent="0A000001" m:done="1"${unsupported === "child" ? ' future:checksum="opaque"' : ""}/><m:commentEx m:paraId="0A000003" m:done="0" future:checksum="retained"/>` : "") + (unsupported === "orphan" ? '<m:commentEx m:paraId="0A000099"/>' : ""),
    '<m:commentId m:paraId="0A000001" m:durableId="00000011"/><m:commentId m:paraId="0A000002" m:durableId="00000022"/><m:commentId m:paraId="0A000003" m:durableId="00000033"/>',
    `<m:commentExtensible m:durableId="00000011" m:dateUtc="2026-01-02T03:04:05Z">${unsupported === "payload" ? '<m:extLst><future:data/></m:extLst>' : ""}</m:commentExtensible><m:commentExtensible m:durableId="00000022"/><m:commentExtensible m:durableId="00000033"/>`
  ];
  const descriptors = modern ? thread ? metadata : metadata.slice(0, 1) : [];
  const source = await textFixture('<w:p><w:commentRangeStart w:id="4"/>' + run("Alpha") + '<w:commentRangeEnd w:id="4"/><w:r><w:commentReference w:id="4"/></w:r></w:p>', {
    comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}" xmlns:x="${w14}">${comment(4, (rich ? richParagraph : "") + originalParagraph)}${thread ? comment(9, paragraph("0A000002", run("Reply"))) + comment(12, paragraph("0A000003", run("Unrelated"))) : ""}</w:comments>` },
    ...Object.fromEntries(descriptors.map(([name, kind, ns, root], index) => [name, { kind, xml: `<m:${root} xmlns:m="${ns}" xmlns:future="urn:future">${contents[index]}</m:${root}>` }]))
  }, strict);
  const archive = await readArchive(source, textContext);
  const rels = archive.members.find(member => member.name === "word/_rels/document.xml.rels")!;
  const editor = new DocumentXmlEditor(rels.bytes);
  for (const [name, , , , relationship] of descriptors) {
    const edge = editor.root.children.find(node => node.attributes.some(a => a.localName === "Id" && a.value === name))!;
    editor.setAttribute(edge, "Type", unsupported === "relationship" ? "urn:unknown" : relationship);
  }
  const volume = Volume.fromJSON({ "/input": "" });
  await writeArchive({ ...archive, members: archive.members.map(member => member === rels ? { ...member, bytes: editor.serialize() } : member) },
    { async write(bytes) { volume.appendFileSync("/input", bytes); } }, context.encoding, textContext);
  return new Uint8Array(volume.readFileSync("/input") as Uint8Array);
}

type Node = ReturnType<typeof xmlStructure>;
const elements = (node: Node): Node[] => node.children.filter((child): child is Node => typeof child !== "string");
const root = (parts: Map<string, Uint8Array>, name: string) => elements(xmlStructure(parts.get(name)!))[0]!;
const attr = (node: Node, ns: string, name: string) => node.attributes[`{${ns}}${name}`];

// Independent ZIP reader and SAX parser verify the last-paragraph association,
// unique IDs and reply edges, rather than relying on core DOCX validation.
function assertBindings(parts: Map<string, Uint8Array>) {
  assertPackageLinks(parts);
  const comments = elements(root(parts, "word/comments.xml"));
  const paragraphIds = comments.flatMap(node => elements(node).map(p => attr(p, w14, "paraId")));
  expect(paragraphIds.every(id => id?.length === 8 && [...id].every(c => "0123456789abcdefABCDEF".includes(c)) && parseInt(id, 16) > 0 && parseInt(id, 16) < 0x80000000)).toBe(true);
  expect(new Set(paragraphIds.map(id => id?.toUpperCase())).size).toBe(paragraphIds.length);
  const lastIds = new Set(comments.map(node => attr(elements(node).at(-1)!, w14, "paraId")!.toUpperCase()));
  for (const [part, ns] of [["word/thread.xml", w15], ["word/ids.xml", cid]]) {
    if (!parts.has(part!)) continue;
    for (const entry of elements(root(parts, part!))) {
      expect(lastIds.has(attr(entry, ns!, "paraId")!.toUpperCase())).toBe(true);
      const parent = attr(entry, ns!, "paraIdParent");
      if (parent) expect(lastIds.has(parent.toUpperCase())).toBe(true);
    }
  }
  return comments;
}

async function append(input: Uint8Array, ordinal = 1, paragraph?: number) {
  const volume = Volume.fromJSON({ "/output": "" });
  const result = await editDocumentParagraphs(input, { operation: "paragraphs.add", options: { scope: "comments", comment: ordinal, ...(paragraph === undefined ? {} : { paragraph }), text: "Reviewed", output: "-" } },
    { ...context, stdout: { async write(bytes) { volume.appendFileSync("/output", bytes); } } });
  expect(result.changed).toBe(true);
  return new Uint8Array(volume.readFileSync("/output") as Uint8Array);
}

for (const strict of [false, true]) it(`appends to a modern comment and rebinds its last paragraph; strict=${strict}`, async () => {
  const input = await fixture({ strict }), original = input.slice(), before = readPackage(input);
  const output = await append(input), after = readPackage(output);
  const comments = assertBindings(after), paragraphs = elements(comments[0]!);
  expect(paragraphs).toHaveLength(2);
  expect(paragraphs[0]).toEqual(elements(elements(root(before, "word/comments.xml"))[0]!)[0]);
  expect(comments[0]!.attributes).toEqual(elements(root(before, "word/comments.xml"))[0]!.attributes);
  expect(JSON.stringify(paragraphs[1])).toContain("Reviewed");
  expect(attr(elements(root(after, "word/thread.xml"))[0]!, w15, "done")).toBe("0");
  for (const [name, bytes] of before) if (!["word/comments.xml", "word/thread.xml"].includes(name)) expect(after.get(name), name).toEqual(bytes);
  expect(input).toEqual(original);
  assertBindings(readPackage(await append(output)));
});

it.each([1, 2])("preserves rich earlier paragraphs and logical thread identities when appending to comment %s", async ordinal => {
  const input = await fixture({ thread: true, rich: true }), before = readPackage(input);
  const output = await append(input, ordinal), after = readPackage(output);
  const comments = assertBindings(after), originals = elements(root(before, "word/comments.xml"));
  for (let index = 0; index < comments.length; index++) {
    if (index !== ordinal - 1) expect(comments[index]).toEqual(originals[index]);
    else expect(elements(comments[index]!).slice(0, -1)).toEqual(elements(originals[index]!));
  }
  const threads = elements(root(after, "word/thread.xml"));
  const lastIds = comments.map(node => attr(elements(node).at(-1)!, w14, "paraId"));
  expect(threads.map(node => attr(node, w15, "paraId"))).toEqual(lastIds);
  expect(elements(root(after, "word/ids.xml")).map(node => attr(node, cid, "paraId"))).toEqual(lastIds);
  expect(attr(threads[1]!, w15, "paraIdParent")).toBe(attr(elements(comments[0]!).at(-1)!, w14, "paraId"));
  expect(threads.map(node => attr(node, w15, "done"))).toEqual(["0", "1", "0"]);
  expect(elements(root(after, "word/ids.xml")).map(node => attr(node, cid, "durableId"))).toEqual(["00000011", "00000022", "00000033"]);
  for (const [name, bytes] of before) if (!["word/comments.xml", "word/thread.xml", "word/ids.xml"].includes(name)) expect(after.get(name), name).toEqual(bytes);
});

it("appends without creating extension metadata in a classic document", async () => {
  const input = await fixture({ modern: false }), before = readPackage(input), after = readPackage(await append(input));
  expect([...after.keys()]).toEqual([...before.keys()]);
  expect(elements(elements(root(after, "word/comments.xml"))[0]!)).toHaveLength(2);
  for (const [name, bytes] of before) if (name !== "word/comments.xml") expect(after.get(name), name).toEqual(bytes);
});

it.each(["attribute", "orphan", "relationship", "child", "payload"])("rejects unsupported %s metadata before emitting any output", async unsupported => {
  const input = await fixture({ unsupported, thread: unsupported === "child" || unsupported === "payload" }), original = input.slice(), volume = Volume.fromJSON({ "/output": "" });
  await expect(editDocumentParagraphs(input, { operation: "paragraphs.add", options: { scope: "comments", comment: 1, text: "Reviewed", output: "-" } },
    { ...context, stdout: { async write(bytes) { volume.appendFileSync("/output", bytes); } } })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(volume.readFileSync("/output")).toHaveLength(0);
  expect(input).toEqual(original);
});

it("synchronizes an append selected by the last paragraph", async () => {
  const input = await fixture({ thread: true, rich: true });
  const comments = assertBindings(readPackage(await append(input, 1, 2)));
  expect(elements(comments[0]!)).toHaveLength(3);
});
