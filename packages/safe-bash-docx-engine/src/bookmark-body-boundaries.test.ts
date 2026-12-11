import { readFile } from "node:fs/promises";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import * as docx from "./index.js";
import { assertPackageLinks, assertPreserved, readPackage } from "../tests/assertions.js";
import { paragraph, run, table, textContext, textFixture, w } from "../tests/fixtures/text.js";

const start = (id = "0", name = "poi") => `<w:bookmarkStart w:id="${id}" w:name="${name}"/>`;
const end = (id = "0") => `<w:bookmarkEnd w:id="${id}"/>`;
const context = { ...textContext, limits: { ...textContext.limits, maxExtraBytes: 1024 } };
const decoder = new TextDecoder();
const encoder = new TextEncoder();

async function rename(input: Uint8Array, references: "update" | "reject" = "update") {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const existing = encoder.encode("existing destination");
  await writeFuseFile(filesystem, "/input.docx", input);
  await writeFuseFile(filesystem, "/output.docx", existing);
  try {
    await docx.editDocumentBookmarks(input, {
      operation: "bookmarks.set",
      options: { bookmark: 1, name: "release", references, output: "/output.docx", force: true }
    }, { ...context, filesystem, encoding: { order: "input", compression: "store" } });
  } catch (error) {
    expect(await readFuseFile(filesystem, "/output.docx")).toEqual(existing);
    throw error;
  } finally {
    expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
  }
  return readFuseFile(filesystem, "/output.docx");
}

it("lists and renames the original Apache POI body-end bookmarks without moving any XML", async () => {
  const input = new Uint8Array(await readFile(new URL("../tests/fixtures/apache-poi-bookmarks/bookmarks.docx", import.meta.url)));
  const before = await docx.inspectDocumentBookmarks(input, {}, context);
  expect(before.issues).toEqual([]);
  expect(before.items.map(({ id, name }) => ({ id, name }))).toEqual([{ id: "0", name: "poi" }, { id: "1", name: "xwpf" }]);
  const output = await rename(input);
  const after = await docx.inspectDocumentBookmarks(output, {}, context);
  expect(after.issues).toEqual([]);
  expect(after.items.map(({ id, name, end, location }) => ({ id, name, end, path: location.value.path })))
    .toEqual(before.items.map(({ id, name, end, location }) => ({ id, name: name === "poi" ? "release" : name, end, path: location.value.path })));
  const original = new Map((await docx.readDocumentArchive(input, context)).members.map(member => [member.name, member.bytes])), result = readPackage(output);
  const expected = encoder.encode(decoder.decode(original.get("word/document.xml")).replace('w:name="poi"', 'w:name="release"'));
  assertPreserved(original, result, new Map([["word/document.xml", expected]]));
  assertPackageLinks(result);
  expect((await docx.extractDocumentText(output, context)).text).toBe((await docx.extractDocumentText(input, context)).text);
});

for (const strict of [false, true]) for (const boundary of ["body-body", "paragraph-body", "body-paragraph"])
it(`preserves ${boundary} boundaries and updates hyperlink/REF targets; strict=${strict}`, async () => {
  const range = boundary === "body-body" ? start() + paragraph("Coast") + end()
    : boundary === "paragraph-body" ? `<w:p>${start()}${run("Coast")}</w:p>${end()}`
    : `${start()}<w:p>${run("Coast")}${end()}</w:p>`;
  const body = range + `<w:p><w:hyperlink w:anchor="poi">${run("Jump")}</w:hyperlink><w:fldSimple w:instr=" REF poi ">${run("Cached")}</w:fldSimple></w:p>`
    + `<w:p>${start("1", "xwpf")}${run("Other")}${end("1")}</w:p><w:sectPr/>`;
  const input = await textFixture(body, {}, strict);
  expect((await docx.inspectDocumentBookmarks(input, {}, context)).issues).toEqual([]);
  await expect(rename(input, "reject")).rejects.toMatchObject({ code: "unsupported-edit" });
  const output = await rename(input);
  const original = readPackage(input), result = readPackage(output);
  const expected = encoder.encode(decoder.decode(original.get("word/document.xml"))
    .replace('w:name="poi"', 'w:name="release"').replace('w:anchor="poi"', 'w:anchor="release"').replace(' REF poi ', ' REF release '));
  assertPreserved(original, result, new Map([["word/document.xml", expected]]));
  assertPackageLinks(result);
  expect((await docx.inspectDocumentBookmarks(output, {}, context)).items.map(item => item.name)).toEqual(["release", "xwpf"]);
});

it.each([
  [start() + paragraph("Coast") + end("1"), "missing-end"],
  [start() + end() + start("0", "Other") + end(), "duplicate-id"],
  [start() + end() + start("1") + end("1"), "duplicate-name"],
  [start() + start("1", "Other") + end() + end("1"), "crossing"],
  [start() + start("1", "Other") + end("1") + end(), "overlap"],
  [end() + paragraph("Coast") + start(), "end-before-start"],
  [`<w:p>${start()}${run("Coast")}</w:p>` + table([`<w:p>${end()}</w:p>`]), "illegal-boundary"],
  [`<w:p><w:r>${start()}<w:t>Coast</w:t></w:r></w:p>${end()}`, "illegal-boundary"],
  [`<w:ins w:id="5" w:author="Editor">${start()}${paragraph("Coast")}</w:ins>${end()}`, "illegal-boundary"],
  [`<w:p><w:fldSimple w:instr=" PAGE ">${start()}${run("1")}</w:fldSimple></w:p>${end()}`, "illegal-boundary"],
  [`<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r></w:p>${start()}${paragraph("1")}${end()}<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`, "illegal-boundary"]
])("rejects unsafe body ranges atomically: %s", async (body, issue) => {
  const input = await textFixture(body);
  expect((await docx.inspectDocumentBookmarks(input, {}, context)).issues.join(" ")).toContain(issue);
  await expect(rename(input)).rejects.toMatchObject({ code: expect.toBeOneOf(["unsupported-edit", "invalid-package"]) });
});

it("rejects a body range ending in another story without replacing the destination", async () => {
  const input = await textFixture(start() + paragraph("Coast"), {
    header: { kind: "header", xml: `<w:hdr xmlns:w="${w}"><w:p>${end()}</w:p></w:hdr>` }
  });
  expect((await docx.inspectDocumentBookmarks(input, {}, context)).issues.join(" ")).toContain("illegal-boundary");
  await expect(rename(input)).rejects.toMatchObject({ code: expect.toBeOneOf(["unsupported-edit", "invalid-package"]) });
});
