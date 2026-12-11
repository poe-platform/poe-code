import { readFileSync } from "node:fs";
import { Volume } from "memfs";
import { expect, it } from "vitest";
import { editDocumentComments, inspectDocumentComments } from "./comments.js";
import { validateDocumentArchive } from "./validation.js";
import { readArchive } from "./archive.js";
import { extractDocumentText } from "./text.js";
import { assertPackageLinks, readPackage } from "../tests/assertions.js";
import { textContext, textFixture, w } from "../tests/fixtures/text.js";

// BSD-2-Clause fixture from mammoth.js, revision 46b90953765e0bbd64be32b07f167ca83464aa41:
// https://github.com/mwilliamson/mammoth.js/blob/46b90953765e0bbd64be32b07f167ca83464aa41/test/test-data/comments.docx
const mammoth = new Uint8Array(readFileSync(new URL("../tests/fixtures/mammoth-comments/comments.docx", import.meta.url)));
const reference = '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="2"/></w:r>';

for (const all of [false, true]) it(`removes public DOCX point comments with exact preservation; all=${all}`, async () => {
  const context = { signal: textContext.signal };
  const input = mammoth.slice();
  const before = new Map((await readArchive(input, context)).members.map(member => [member.name, member.bytes]));
  const memory = Volume.fromJSON({ "/output": "" });
  const result = await editDocumentComments(input, { operation: "comments.remove", options: { ...(all ? { all: true } : { comment: 2 }), output: "-" } },
    { ...context, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } });
  expect(result.changes).toHaveLength(all ? 2 : 1);
  const output = new Uint8Array(memory.readFileSync("/output") as Buffer), after = readPackage(output);
  expect(validateDocumentArchive(await readArchive(output, context)).valid).toBe(true);
  expect([...after.keys()]).toEqual([...before.keys()]);
  for (const [name, bytes] of before) if (!["word/document.xml", "word/comments.xml"].includes(name)) expect(after.get(name), name).toEqual(bytes);
  const decode = new TextDecoder();
  let expected = decode.decode(before.get("word/document.xml")).replace(reference, "");
  if (all) expected = expected.replace('<w:commentRangeStart w:id="0"/>', "").replace('<w:commentRangeEnd w:id="0"/>', "").replace(reference.replace('w:id="2"', 'w:id="0"'), "");
  expect(decode.decode(after.get("word/document.xml"))).toBe(expected);
  let expectedComments = decode.decode(before.get("word/comments.xml"));
  for (const id of all ? [0, 2] : [2]) {
    const start = expectedComments.indexOf(`<w:comment w:id="${id}"`);
    const end = expectedComments.indexOf("</w:comment>", start) + "</w:comment>".length;
    expect(start).toBeGreaterThan(-1);
    expectedComments = expectedComments.slice(0, start) + expectedComments.slice(end);
  }
  expect(decode.decode(after.get("word/comments.xml"))).toBe(expectedComments);
  const read = await inspectDocumentComments(output, { operation: "comments.list", options: {} }, context);
  expect(read.items.map(item => item.comment_id)).toEqual(all ? [] : [0]);
  expect(read.issues).toEqual([]);
  expect((await extractDocumentText(output, context)).text).toBe("Ouch.");
  expect(input).toEqual(mammoth);
});

for (const strict of [false, true]) it(`gets and sets a point comment without changing its anchor; strict=${strict}`, async () => {
  const input = await textFixture(`<w:p><w:r><w:t>Ouch.</w:t></w:r>${reference}</w:p>`, {
    comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}"><w:comment w:id="2" w:author="Author"><w:p><w:r><w:t>Fin.</w:t></w:r></w:p></w:comment></w:comments>` }
  }, strict);
  const original = input.slice(), memory = Volume.fromJSON({ "/output": "" });
  const request = { operation: "comments.get", options: { comment: 1 } } as const;
  expect((await inspectDocumentComments(input, request, textContext)).items[0]).toMatchObject({ comment_id: 2, text: "Fin.", range: null, issues: [] });
  expect(await inspectDocumentComments(input, request, textContext, "resource")).toMatchObject({ item: { support: "read", text: "Fin." } });
  await editDocumentComments(input, { operation: "comments.set", options: { comment: 1, text: "Updated point", output: "-" } },
    { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } });
  const output = new Uint8Array(memory.readFileSync("/output") as Buffer), parts = readPackage(output);
  assertPackageLinks(parts);
  for (const [name, bytes] of readPackage(input)) if (name !== "word/comments.xml") expect(parts.get(name), name).toEqual(bytes);
  expect((await inspectDocumentComments(output, request, textContext)).items[0]).toMatchObject({ comment_id: 2, text: "Updated point", range: null, issues: [] });
  expect(input).toEqual(original);
});

for (const strict of [false, true])
for (const shape of ["start-only", "end-only", "duplicate-reference", "unsafe-reference"] as const)
for (const operation of ["comments.remove", "comments.set"] as const)
it(`rejects ${shape} atomically for ${operation}; strict=${strict}`, async () => {
  const markers = shape === "start-only" ? '<w:commentRangeStart w:id="2"/>' + reference
    : shape === "end-only" ? '<w:commentRangeEnd w:id="2"/>' + reference
    : shape === "duplicate-reference" ? reference + reference : `<w:hyperlink>${reference}</w:hyperlink>`;
  const input = await textFixture(`<w:p><w:r><w:t>Ouch.</w:t></w:r>${markers}</w:p>`, {
    comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}"><w:comment w:id="2"><w:p><w:r><w:t>Fin.</w:t></w:r></w:p></w:comment></w:comments>` }
  }, strict);
  const original = input.slice(), memory = Volume.fromJSON({ "/output": "Retained output" });
  const issue = shape === "unsafe-reference" ? "unsafe-anchor" : "inconsistent-range";
  const incomplete = shape === "start-only" || shape === "end-only";
  if (!incomplete) {
    const read = await inspectDocumentComments(input, { operation: "comments.list", options: {} }, textContext);
    expect(read.items[0]!.issues).toContain(issue);
  }
  const request = operation === "comments.set"
    ? { operation, options: { all: true, text: "Replacement", output: "-" } }
    : { operation, options: { all: true, output: "-" } };
  await expect(editDocumentComments(input, request,
    { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } }))
    .rejects.toMatchObject(incomplete
      ? { code: "invalid-package", diagnostics: expect.arrayContaining([expect.objectContaining({ code: "comment-range", message: shape === "start-only" ? "Comment range start has no end." : "Comment end has no preceding start." })]) }
      : { code: "unsupported-edit", message: "Selected comment anchors are unsafe." });
  expect(memory.readFileSync("/output", "utf8")).toBe("Retained output");
  expect(input).toEqual(original);
});
