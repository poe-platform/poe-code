import { expect, it, vi } from "vitest";
import { Volume } from "memfs";
import { extractDocumentText, inspectDocumentBookmarks, openDocumentLocations, readDocumentArchive, removeDocumentContent } from "./index.js";
import { paragraph, run, table, textContext, textFixture, w } from "../tests/fixtures/text.js";

const start = '<w:bookmarkStart w:id="0" w:name="_GoBack"/>';
const end = '<w:bookmarkEnd w:id="0"/>';
const banana = `<w:p>${run("Banana")}${start}${end}</w:p>`;

it.each([{ strict: false, collapsed: true }, { strict: true, collapsed: true }, { strict: false, collapsed: false }])("removes a contained cursor bookmark with its paragraph (%j)", async ({ strict, collapsed }) => {
  const properties = '<w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>';
  const apple = `<w:p>${properties}${run("Apple")}</w:p>`;
  const removed = `<w:p>${properties}${collapsed ? run("Banana") + start + end : start + run("Banana") + end}</w:p>`;
  const input = await textFixture(apple + removed, {
    numbering: { kind: "numbering", xml: `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>` },
    styles: { kind: "styles", xml: `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/></w:style></w:styles>` }
  }, strict);
  const original = input.slice();
  const fs = Volume.fromJSON({ "/output": "" });
  const data = await removeDocumentContent(input, { operation: "paragraphs.remove", options: { paragraph: 2, output: "-" } }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { fs.appendFileSync("/output", bytes); } }
  });
  const output = new Uint8Array(fs.readFileSync("/output") as Buffer);
  expect(data.changes).toHaveLength(1);
  expect(data.changes[0]!.after).toBeNull();
  expect((await extractDocumentText(output, textContext)).text).toBe("Apple");
  expect(await inspectDocumentBookmarks(output, {}, textContext)).toMatchObject({ items: [], issues: [] });
  const before = await readDocumentArchive(input, textContext);
  const after = await readDocumentArchive(output, textContext);
  for (const member of before.members) {
    const changed = after.members.find(item => item.name === member.name)!;
    if (member.name === "word/document.xml") {
      expect(new TextDecoder().decode(changed.bytes)).toBe(new TextDecoder().decode(member.bytes).replace(removed, ""));
    } else expect(changed.bytes).toEqual(member.bytes);
  }
  expect(input).toEqual(original);
});

it.each([
  ["start only", `<w:p>${run("Banana")}${start}</w:p>`],
  ["end only", `<w:p>${run("Banana")}${end}</w:p>`],
  ["reversed", `<w:p>${end}${start}${run("Banana")}</w:p>`],
  ["duplicate end", `<w:p>${run("Banana")}${start}${end}${end}</w:p>`],
  ["spanning next paragraph", `<w:p>${start}${run("Banana")}</w:p><w:p>${run("Cherry")}${end}</w:p>`],
  ["spanning previous paragraph", `<w:p>${start}${run("Apple")}</w:p><w:p>${run("Banana")}${end}</w:p>`],
  ["unrelated bookmark", banana.replace("_GoBack", "Keep")],
  ["permission range", banana.replace(start + end, `${start}${end}<w:permStart w:id="1"/><w:permEnd w:id="1"/>`)],
  ["comment range", banana.replace(start + end, `${start}${end}<w:commentRangeStart w:id="1"/><w:commentRangeEnd w:id="1"/>`)],
  ["review history", banana.replace(run("Banana"), `<w:ins w:id="1" w:author="Editor">${run("Banana")}</w:ins>`)]
])("rejects %s atomically across selected paragraphs", async (label, body) => {
  const input = await textFixture(paragraph("First") + body, label === "comment range" ? {
    comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}"><w:comment w:id="1" w:author="Editor">${paragraph("Keep comment")}</w:comment></w:comments>` }
  } : {});
  const original = input.slice();
  const write = vi.fn();
  await expect(removeDocumentContent(input, {
    operation: "paragraphs.remove", options: { all: true, output: "-" }
  }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { write } })).rejects.toMatchObject({ code: ["start only", "end only", "reversed", "duplicate end"].includes(label) ? "invalid-package" : "unsupported-edit" });
  expect(write).not.toHaveBeenCalled();
  expect(input).toEqual(original);
});

it.each([
  ["hyperlink", '<w:hyperlink w:anchor="_GoBack">' + run("Jump") + '</w:hyperlink>'],
  ["REF", '<w:fldSimple w:instr=" REF _GoBack ">' + run("Cached") + '</w:fldSimple>'],
  ["PAGEREF", '<w:fldSimple w:instr=" PAGEREF _GoBack ">' + run("1") + '</w:fldSimple>'],
  ["split complex REF", '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF _Go</w:instrText></w:r><w:r><w:instrText>Back </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run("Cached") + '<w:r><w:fldChar w:fldCharType="end"/></w:r>']
])("rejects external %s consumers in the body and header", async (_label, reference) => {
  for (const header of [false, true]) {
    const input = await textFixture(paragraph("Apple") + banana + (header ? "" : `<w:p>${reference}</w:p>`), header ? {
      header: { kind: "header", xml: `<w:hdr xmlns:w="${w}"><w:p>${reference}</w:p></w:hdr>` }
    } : {});
    const original = input.slice();
    const write = vi.fn();
    await expect(removeDocumentContent(input, { operation: "paragraphs.remove", options: { paragraph: 2, output: "-" } }, {
      ...textContext, encoding: { order: "input", compression: "store" }, stdout: { write }
    })).rejects.toMatchObject({ code: "unsupported-edit" });
    expect(write).not.toHaveBeenCalled();
    expect(input).toEqual(original);
  }
});

it("keeps cursor bookmarks protected for scalar ranges and table removal", async () => {
  const input = await textFixture(table([banana]));
  const document = await openDocumentLocations(input, textContext);
  const select = document.range(document.at("paragraph", 1).token, 0, 6).token;
  const write = vi.fn();
  const context = { ...textContext, encoding: { order: "input", compression: "store" } as const, stdout: { write } };
  await expect(removeDocumentContent(input, { operation: "paragraphs.remove", options: { select, markers: "include", output: "-" } }, context)).rejects.toMatchObject({ code: "unsupported-edit" });
  await expect(removeDocumentContent(input, { operation: "tables.remove", options: { table: 1, output: "-" } }, context)).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(write).not.toHaveBeenCalled();
});
