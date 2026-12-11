import { readFile } from "node:fs/promises";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { Volume } from "memfs";
import { createDocxInspectionCommandEngine } from "../../safe-bash-command-docx/src/inspection-command.js";
import { paragraph, run, textContext, textFixture, w, r } from "../tests/fixtures/text.js";
import { assertPackageLinks, assertWordReferences, readPackage, xmlStructure } from "../tests/assertions.js";
import * as docx from "./index.js";

const start = '<w:bookmarkStart w:id="0" w:name="_GoBack"/>';
const end = '<w:bookmarkEnd w:id="0"/>';
const boundary = (refs = "") => `<w:p><w:pPr><w:sectPr>${refs}</w:sectPr></w:pPr></w:p>`;
function nodes(root: ReturnType<typeof xmlStructure>, local: string): ReturnType<typeof xmlStructure>[] {
  return [...(root.name.endsWith("}" + local) ? [root] : []), ...root.children.flatMap(child => typeof child === "string" ? [] : nodes(child, local))];
}
function bookmarkInventory(parts: ReturnType<typeof readPackage>) {
  return [...parts].filter(([name]) => name.startsWith("word/") && name.endsWith(".xml")).flatMap(([part, bytes]) => {
    const xml = xmlStructure(bytes);
    return ["bookmarkStart", "bookmarkEnd"].flatMap(tag => nodes(xml, tag).map(node => ({ part, tag, attributes: node.attributes })));
  });
}

async function command(input: Uint8Array, args: string[], existing?: Uint8Array) {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/input.docx", input);
  if (existing) await writeFuseFile(filesystem, "/output.docx", existing);
  const volume = Volume.fromJSON({ "/out": "", "/err": "" });
  const result = await createDocxInspectionCommandEngine().execute({
    args: args.map(arg => new TextEncoder().encode(arg)), cwd: "/", signal: textContext.signal, filesystem,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } },
    stderr: { async write(bytes) { volume.appendFileSync("/err", bytes); } }
  });
  return { filesystem, result, out: volume.readFileSync("/out", "utf8").toString(), err: volume.readFileSync("/err", "utf8").toString() };
}

it.each([false, true])("localizes the real inherited footer without duplicating its cursor bookmark (inPlace=%s)", async inPlace => {
  const input = new Uint8Array(await readFile(new URL("../tests/fixtures/python-docx-header-footer/hdr-header-footer.docx", import.meta.url)));
  const original = input.slice();
  const validation = await command(input, ["validate", "/input.docx"]);
  expect(validation.result.exitCode, validation.err).toBe(0);
  const output = await command(input, ["footers", "set", "/input.docx", "--section", "2", "--variant", "default", "--link-to-previous", "false", "--text", "Section two footer", ...(inPlace ? ["--in-place"] : ["-o", "/output.docx"])]);
  expect(output.result.exitCode, output.err).toBe(0);
  const bytes = await readFuseFile(output.filesystem, inPlace ? "/input.docx" : "/output.docx");
  const context = { signal: textContext.signal };
  const before = new Map((await docx.readArchive(input, context)).members.map(member => [member.name, member.bytes]));
  const parts = readPackage(bytes);
  assertPackageLinks(parts);
  assertWordReferences(parts);
  expect(bookmarkInventory(parts)).toEqual(bookmarkInventory(before));
  const footers = await docx.inspectDocumentStories(bytes, { operation: "footers.list", options: {} }, context);
  expect(footers.items.filter(item => item.variant === "default").map(item => item.text)).toEqual(["Footer for section 1", "Section two footer"]);
  expect((await docx.inspectDocumentBookmarks(bytes, { scope: "all-stories" }, context)).items.map(item => [item.name, item.id, item.location.value.part])).toEqual([["_GoBack", "0", "/word/footer2.xml"]]);
  for (const [name, originalBytes] of before) {
    if (!["[Content_Types].xml", "word/document.xml", "word/_rels/document.xml.rels"].includes(name)) expect(parts.get(name), name).toEqual(originalBytes);
  }
  for (const kind of ["headers", "footers"] as const) {
    const prior = await docx.inspectDocumentStories(input, { operation: `${kind}.list`, options: {} }, context);
    const after = await docx.inspectDocumentStories(bytes, { operation: `${kind}.list`, options: {} }, context);
    expect(after.items.filter(item => kind !== "footers" || item.section !== 2 || item.variant !== "default").map(item => [item.section, item.variant, item.part, item.text]))
      .toEqual(prior.items.filter(item => kind !== "footers" || item.section !== 2 || item.variant !== "default").map(item => [item.section, item.variant, item.part, item.text]));
  }
  const validOutput = await command(bytes, ["validate", "/input.docx"]);
  expect(validOutput.result.exitCode, validOutput.err).toBe(0);
  if (!inPlace) expect(await readFuseFile(output.filesystem, "/input.docx")).toEqual(input);
  expect(input).toEqual(original);
});

for (const kind of ["header", "footer"] as const) for (const strict of [false, true]) for (const text of [undefined, "Section two story"]) it(
  `clones ${kind} cursor markers and preserves later inheritance (strict=${strict}, text=${text})`, async () => {
    const root = kind === "header" ? "hdr" : "ftr";
    const input = await textFixture(paragraph("Body retained") + boundary(`<w:${kind}Reference w:type="default" r:id="original"/>`) + boundary() + boundary() + '<w:sectPr/>', {
      original: { kind, xml: `<w:${root} xmlns:w="${w}"><!--keep--><w:p>${run("Original story")}${start}${end}</w:p></w:${root}>` }
    }, strict);
    const output = await command(input, [kind + "s", "set", "/input.docx", "--section", "2", "--link-to-previous", "false", ...(text === undefined ? [] : ["--text", text]), "-o", "/output.docx"]);
    expect(output.result.exitCode, output.err).toBe(0);
    const bytes = await readFuseFile(output.filesystem, "/output.docx");
    const parts = readPackage(bytes), before = readPackage(input);
    assertPackageLinks(parts);
    assertWordReferences(parts);
    expect(bookmarkInventory(parts)).toEqual(bookmarkInventory(before));
    expect(parts.get("word/original.xml")).toEqual(before.get("word/original.xml"));
    if (text === undefined) expect(new TextDecoder().decode(parts.get(`word/${kind}1.xml`))).toBe(new TextDecoder().decode(before.get("word/original.xml")).replace(start + end, ""));
    // Resolve the emitted section bindings independently of the production section reader.
    const rel = strict ? "http://purl.oclc.org/ooxml/officeDocument/relationships" : r;
    const relationships = new Map(nodes(xmlStructure(parts.get("word/_rels/document.xml.rels")!), "Relationship").map(node => [node.attributes["{}Id"], node.attributes["{}Target"]]));
    const sections = nodes(xmlStructure(parts.get("word/document.xml")!), "sectPr");
    expect(sections.map(section => {
      const ref = nodes(section, kind + "Reference")[0];
      return ref ? relationships.get(ref.attributes[`{${rel}}id`]) : null;
    })).toEqual(["original.xml", `${kind}1.xml`, "original.xml", null]);
    expect(nodes(xmlStructure(parts.get("word/document.xml")!), "t").flatMap(node => node.children)).toEqual(["Body retained"]);
    const stories = await docx.inspectDocumentStories(bytes, { operation: `${kind}s.list`, options: {} }, textContext);
    expect(stories.items.filter(item => item.variant === "default").map(item => [item.text, item.linked])).toEqual([
      ["Original story", false], [text ?? "Original story", false], ["Original story", false], ["Original story", true]
    ]);
    expect(await readFuseFile(output.filesystem, "/input.docx")).toEqual(input);
  }
);

it.each([
  ["named bookmark", `<w:p>${start.replace("_GoBack", "Keep")}${end}${run("Story")}</w:p>`, ""],
  ["ranged cursor", `<w:p>${start}${run("Story")}${end}</w:p>`, ""],
  ["cross-paragraph cursor", `<w:p>${start}${run("Story")}</w:p><w:p>${end}</w:p>`, ""],
  ["hyperlink reference", `<w:p>${run("Story")}${start}${end}</w:p>`, `<w:hyperlink w:anchor="_GoBack">${run("Jump")}</w:hyperlink>`],
  ["REF reference", `<w:p>${run("Story")}${start}${end}</w:p>`, `<w:fldSimple w:instr=" REF _GoBack ">${run("Cached")}</w:fldSimple>`],
  ["PAGEREF reference", `<w:p>${run("Story")}${start}${end}</w:p>`, `<w:fldSimple w:instr=" PAGEREF _GoBack ">${run("1")}</w:fldSimple>`],
  ["complex field reference", `<w:p>${run("Story")}${start}${end}</w:p>`, '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF _Go</w:instrText></w:r><w:r><w:instrText>Back </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run("Cached") + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'],
  ["permission range", `<w:p><w:permStart w:id="1"/>${run("Story")}<w:permEnd w:id="1"/></w:p>`, ""],
  ["review history", `<w:p><w:ins w:id="1" w:author="Editor">${run("Story")}</w:ins></w:p>`, ""],
  ["comment range", `<w:p><w:commentRangeStart w:id="1"/>${run("Story")}<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>`, ""]
])("rejects cloning %s before touching new, existing or in-place outputs", async (label, content, reference) => {
  const input = await textFixture(`<w:p>${reference}</w:p>` + boundary('<w:footerReference w:type="default" r:id="original"/>') + '<w:sectPr/>', {
    original: { kind: "footer", xml: `<w:ftr xmlns:w="${w}">${content}</w:ftr>` },
    ...(label === "comment range" ? { comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}"><w:comment w:id="1" w:author="Editor">${paragraph("Retain comment")}</w:comment></w:comments>` } } : {})
  });
  const validation = await command(input, ["validate", "/input.docx"]);
  expect(validation.result.exitCode, validation.err).toBe(0);
  const sentinel = new TextEncoder().encode("Retain existing output");
  for (const mode of ["new", "existing", "in-place"]) {
    const output = await command(input, ["footers", "set", "/input.docx", "--section", "2", "--link-to-previous", "false", "--json",
      ...(mode === "in-place" ? ["--in-place"] : ["-o", "/output.docx", ...(mode === "existing" ? ["--force"] : [])])], mode === "existing" ? sentinel : undefined);
    expect(output.result.exitCode).toBe(1);
    expect(JSON.parse(output.out)).toMatchObject({ ok: false, errors: [{ code: "unsupported-edit" }] });
    expect(await readFuseFile(output.filesystem, "/input.docx")).toEqual(input);
    if (mode === "existing") expect(await readFuseFile(output.filesystem, "/output.docx")).toEqual(sentinel);
    else await expect(readFuseFile(output.filesystem, "/output.docx")).rejects.toMatchObject({ code: "ENOENT" });
  }
});
