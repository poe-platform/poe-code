import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { writeArchive } from "./archive-write.js";
import { executeDocumentBatch } from "./batch.js";
import { textContext, textFixture, w } from "../tests/fixtures/text.js";
import { readArchive } from "./archive.js";
import { editDocumentControlRepeats } from "./control-repeat.js";
import { inspectDocumentControls } from "./controls.js";
import { applyDocumentTemplate } from "./template.js";
import { DocumentXmlEditor } from "./xml-write.js";
import type { XmlElement } from "./package-xml.js";
import { validateDocumentArchive } from "./validation.js";

const field = '<w:sdt><w:sdtPr><w:id w:val="3"/><w:tag w:val="name"/><w:text/></w:sdtPr><w:sdtContent><w:r><w:rPr><w:b/></w:rPr><w:t>Old</w:t></w:r></w:sdtContent></w:sdt>';
const markers = (id: string, content: string) => `<w:commentRangeStart w:id="${id}"/>${content}<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
const comment = (id: string) => `<w:comment w:id="${id}" w:author="Editor" w:initials="ED" w:date="2025-01-01T00:00:00Z"><w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Note Ω😀</w:t></w:r></w:p></w:comment>`;
const records = (count: number) => Array.from({ length: count }, () => ({ values: [{ binding: "name", value: "Fixed size Ω😀" }] }));
const id = (node: XmlElement) => node.attributes.find(attr => attr.namespace === node.namespace && attr.localName === "id")!.value;

async function fixture(strict = false, row = false, marked = true, stored = true) {
  const paragraph = `<w:p><w:bookmarkStart w:id="4" w:name="local"/>${marked ? markers("9", field) : field}<w:bookmarkEnd w:id="4"/><w:hyperlink w:anchor="local"><w:r><w:t>Jump</w:t></w:r></w:hyperlink></w:p>`;
  const region = `<w:sdt xmlns:v="http://schemas.microsoft.com/office/word/2012/wordml"><w:sdtPr><w:id w:val="1"/><w:tag w:val="items"/><v:repeatingSection/></w:sdtPr><w:sdtContent><w:sdt><w:sdtPr><w:id w:val="2"/><v:repeatingSectionItem/></w:sdtPr><w:sdtContent>${row ? `<w:tr><w:tc>${paragraph}</w:tc></w:tr>` : paragraph}</w:sdtContent></w:sdt></w:sdtContent></w:sdt>`;
  const outside = `<w:p>${stored ? markers("98", '<w:r><w:t>Outside</w:t></w:r>') : '<w:r><w:t>Outside</w:t></w:r>'}</w:p><w:sectPr/>`;
  return textFixture((row ? `<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>${region}</w:tbl>` : region) + outside,
    stored ? { comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}">${comment("9")}${comment("98")}${comment("99")}</w:comments>` } } : {}, strict);
}

it.each([{ strict: false, row: false }, { strict: true, row: false }, { strict: false, row: true }, { strict: true, row: true }])(
  "bounds owned classic bodies through repeat/clear/refill in $strict Strict, $row row documents", async ({ strict, row }) => {
    let input = await fixture(strict, row);
    const baseline = await readArchive(input, textContext);
    const original = new DocumentXmlEditor(baseline.members.find(member => member.name === "word/comments.xml")!.bytes);
    const untouched = original.root.children.slice(1).map(node => original.sourceXml(node));
    const document = new DocumentXmlEditor(baseline.members.find(member => member.name === "word/document.xml")!.bytes);
    const outside = document.root.children[0]!.children.slice(1).map(node => document.sourceXml(node));
    for (const count of [1, 1, 0, 2, 1, 0, 1, 1]) {
      const chunks: Uint8Array[] = [];
      await editDocumentControlRepeats(input, { control: 1, data: records(count), output: "-" }, {
        ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } }
      });
      input = Buffer.concat(chunks);
      const archive = await readArchive(input, textContext);
      expect(validateDocumentArchive(archive).valid).toBe(true);
      const comments = new DocumentXmlEditor(archive.members.find(member => member.name === "word/comments.xml")!.bytes);
      expect(comments.root.children).toHaveLength(Math.max(1, count) + 2);
      expect(comments.root.children.filter(node => ["98", "99"].includes(id(node))).map(node => comments.sourceXml(node))).toEqual(untouched);
      const xml = new DocumentXmlEditor(archive.members.find(member => member.name === "word/document.xml")!.bytes);
      expect(xml.root.children[0]!.children.slice(1).map(node => xml.sourceXml(node))).toEqual(outside);
      const pending = [xml.root], nodes: XmlElement[] = [];
      while (pending.length) { const node = pending.pop()!; nodes.push(node); pending.push(...node.children); }
      const ids = (name: string) => nodes.filter(node => node.localName === name).map(id).sort();
      const live = ids("commentReference");
      expect(new Set(live).size).toBe(live.length);
      expect(ids("commentRangeStart")).toEqual(live);
      expect(ids("commentRangeEnd")).toEqual(live);
      expect(ids("bookmarkStart")).toEqual(ids("bookmarkEnd"));
      const bookmarkNames = nodes.filter(node => node.localName === "bookmarkStart").map(node => node.attributes.find(attr => attr.localName === "name")!.value).sort();
      expect(nodes.filter(node => node.localName === "hyperlink").map(node => node.attributes.find(attr => attr.localName === "anchor")!.value).sort()).toEqual(bookmarkNames);
      for (const reference of live) {
        const body = comments.root.children.find(node => id(node) === reference)!;
        expect(body.attributes.filter(attr => attr.namespace === body.namespace && attr.localName !== "id")).toEqual(original.root.children[0]!.attributes.filter(attr => attr.namespace === body.namespace && attr.localName !== "id"));
        expect(comments.sourceXml(body, new Map(), true)).toBe(original.sourceXml(original.root.children[0]!, new Map(), true));
      }
      const controls = (await inspectDocumentControls(input, {}, textContext)).items;
      expect(controls.filter(item => item.kind === "repeating-item")).toHaveLength(Math.max(1, count));
      for (const control of controls.filter(item => item.tag === "name")) expect(control).toMatchObject({ value: count ? "Fixed size Ω😀" : "", placeholder: !count });
      expect(nodes.filter(node => node.localName === "b")).toHaveLength(Math.max(1, count));
      for (const member of baseline.members.filter(member => !["word/document.xml", "word/comments.xml"].includes(member.name)))
        expect(archive.members.find(candidate => candidate.name === member.name)!.bytes).toEqual(member.bytes);
    }
  }
);

it.each([true, false])("preserves comments storage unchanged without replaced markers (stored: %s)", async stored => {
  const input = await fixture(false, false, false, stored), chunks: Uint8Array[] = [];
  await applyDocumentTemplate(input, { data: records(2), output: "-" }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } } });
  const before = await readArchive(input, textContext), after = await readArchive(Buffer.concat(chunks), textContext);
  expect(after.members.find(member => member.name === "word/comments.xml")?.bytes).toEqual(before.members.find(member => member.name === "word/comments.xml")?.bytes);
});

it("produces the same bounded comments through template and in-place repeat", async () => {
  const filesystem = createMemoryFuseFileSystem();
  let input = await fixture();
  await writeFuseFile(filesystem, "/source", input);
  for (let generation = 0; generation < 2; generation++) {
    const chunks: Uint8Array[] = [];
    await applyDocumentTemplate(input, { data: records(1), output: "-" }, {
      ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } }
    });
    await editDocumentControlRepeats(input, { control: 1, data: records(1), inPlace: true,
      input: { path: "/source", stat: await statFusePath(filesystem, "/source", { followFinal: false }) }
    }, { ...textContext, filesystem, encoding: { order: "input", compression: "store" } });
    input = new Uint8Array(await readFuseFile(filesystem, "/source"));
    expect(input).toEqual(new Uint8Array(Buffer.concat(chunks)));
    const archive = await readArchive(input, textContext);
    expect(new DocumentXmlEditor(archive.members.find(member => member.name === "word/comments.xml")!.bytes).root.children).toHaveLength(3);
  }
});

it.each(["shared", "crossing", "missing", "modern", "later-batch", "limit", "cancelled"])(
  "preserves source and destination atomically on %s refusal", async failure => {
    const source = await readArchive(await fixture(), textContext);
    const archive = { ...source, members: source.members.map(member => {
      let xml = new TextDecoder().decode(member.bytes);
      if (member.name === "word/document.xml") {
        if (failure === "shared") xml = xml.replace('<w:sectPr/>', '<w:p><w:r><w:commentReference w:id="9"/></w:r></w:p><w:sectPr/>');
        if (failure === "crossing") xml = xml.replace('<w:commentRangeEnd w:id="9"/>', '').replace('<w:sectPr/>', '<w:p><w:commentRangeEnd w:id="9"/></w:p><w:sectPr/>');
      }
      if (failure === "missing" && member.name === "word/comments.xml") xml = xml.replace(comment("9"), "");
      if (failure === "modern" && member.name === "[Content_Types].xml") xml = xml.replace('</Types>', '<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/></Types>');
      return { ...member, bytes: new TextEncoder().encode(xml) };
    }) };
    if (failure === "modern") archive.members.push({ name: "word/commentsExtended.xml", bytes: new TextEncoder().encode('<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"/>'), directory: false, modified: new Date("2025-01-02T03:04:06Z") });
    const chunks: Uint8Array[] = [];
    await writeArchive(archive, { async write(bytes) { chunks.push(bytes); } }, { order: "input", compression: "store" }, textContext);
    const input = new Uint8Array(Buffer.concat(chunks)), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/source", input);
    await writeFuseFile(filesystem, "/destination", new TextEncoder().encode("sentinel"));
    const controller = new AbortController(); if (failure === "cancelled") controller.abort();
    const context = { ...textContext, filesystem, signal: controller.signal, encoding: { order: "input", compression: "store" } as const };
    for (const inPlace of [false, true]) {
      const publication = { input: { path: "/source", stat: await statFusePath(filesystem, "/source", { followFinal: false }) },
        ...(inPlace ? { inPlace: true } : { output: "/destination", force: true }) };
      if (failure === "later-batch") {
        await expect(executeDocumentBatch(input, { version: 1, operations: [
          { id: "repeat", operation: "controls.repeat", arguments: { control: 1, data: records(2) } },
          { id: "missing", operation: "controls.bind", arguments: { all: true, binding: "missing", valueJson: "Invalid" } }
        ] }, publication, context)).rejects.toMatchObject({ operationIndex: 1, operationId: "missing" });
      } else {
        const promise = editDocumentControlRepeats(input, { ...publication, control: 1, data: records(1),
          ...(failure === "limit" ? { limit: [{ name: "matches" as const, value: 0 }] } : {}) }, context);
        if (failure === "modern") await expect(promise).rejects.toThrow("Modern comments cannot be cloned");
        else await expect(promise).rejects.toMatchObject({ code: failure === "limit" ? "limit-exceeded" : failure === "cancelled" ? "cancelled" : failure === "missing" ? "invalid-package" : "unsupported-edit" });
      }
      expect(await readFuseFile(filesystem, "/source")).toEqual(input);
      expect(new TextDecoder().decode(await readFuseFile(filesystem, "/destination"))).toBe("sentinel");
    }
  }
);
