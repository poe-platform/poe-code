import { readFileSync } from "node:fs";
import { SaxesParser } from "saxes";
import { expect, it } from "vitest";
import { Document } from "./document-model.js";
import { DocumentBudget } from "./budget.js";
import { readPackage } from "../tests/assertions.js";
import { textContext, textFixture, run, w } from "../tests/fixtures/text.js";
import { compiledPublicRuntime } from "../tests/compiled-public-runtime.js";
import recorded from "../tests/fixtures/python-comment-ranges/recorded.json" with { type: "json" };

const context = { ...textContext, limits: { ...textContext.limits, maxArchiveBytes: 2097152, maxEntryBytes: 1048576, maxTotalBytes: 2097152, maxRetainedBytes: 256 * 1024 * 1024 }, timestamp: new Date("2026-12-24T00:00:00Z") };

// Independent ZIP/XML readers compare marker positions to the recorded original.
function events(bytes: Uint8Array) {
  const parts = readPackage(bytes, context.limits);
  const result: string[] = [];
  const parser = new SaxesParser({ xmlns: true });
  let inText = false;
  parser.on("opentag", node => {
    if (node.uri !== w) return;
    if (node.local === "p") result.push("paragraph");
    if (node.local === "t") inText = true;
    if (["commentRangeStart", "commentRangeEnd", "commentReference"].includes(node.local))
      result.push(`${node.local}:${Object.values(node.attributes).find(a => a.uri === w && a.local === "id")!.value}`);
  });
  parser.on("text", text => { if (inText) result.push(`text:${text}`); });
  parser.on("closetag", node => { if (node.uri === w && node.local === "t") inText = false; });
  parser.write(new TextDecoder().decode(parts.get("word/document.xml"))).close();
  return result;
}

for (const sample of recorded.cases) it(`authors recorded ${sample.name} comment ranges and reopens them`, async () => {
  const document = await Document(undefined, context);
  const runs = sample.paragraphs.flatMap(text => {
    const paragraph = document.add_paragraph();
    return [...text].map(text => paragraph.add_run(text));
  });
  sample.ranges.forEach(([first, last], index) => {
    const comment = sample.comments[index]!;
    expect(document.add_comment([runs[first!]!, runs[last!]!], comment.text, comment.author, comment.initials).comment_id).toBe(comment.id);
  });
  const chunks: Uint8Array[] = [];
  await document.save({ async write(bytes) { chunks.push(bytes); } });
  const output = new Uint8Array(Buffer.concat(chunks));
  expect(events(output)).toEqual(sample.events);
  const reopened = await Document(output, context);
  expect([...reopened.comments].map(comment => ({ id: comment.comment_id, text: comment.text, author: comment.author, initials: comment.initials }))).toEqual(sample.comments);
  const unchanged: Uint8Array[] = [];
  await reopened.save({ async write(bytes) { unchanged.push(bytes); } });
  expect(Buffer.concat(unchanged)).toEqual(Buffer.from(output));
});

for (const name of ["overlap", "nested"]) it(`reads and preserves every original ${name} package part`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`../tests/fixtures/python-comment-ranges/${name}.docx`, import.meta.url)));
  const sample = recorded.cases.find(sample => sample.name === name)!;
  const document = await Document(input, context);
  expect([...document.comments].map(comment => ({ id: comment.comment_id, text: comment.text, author: comment.author, initials: comment.initials }))).toEqual(sample.comments);
  expect(events(input)).toEqual(sample.events);
  const chunks: Uint8Array[] = [];
  await document.save({ async write(bytes) { chunks.push(bytes); } });
  expect(readPackage(new Uint8Array(Buffer.concat(chunks)), context.limits)).toEqual(readPackage(input, context.limits));
});

it("anchors an existing comment inside another without reusing either identity", async () => {
  const document = await Document(undefined, context);
  const paragraph = document.add_paragraph(), runs = [..."ABCD"].map(text => paragraph.add_run(text));
  document.add_comment([runs[0]!, runs[3]!], "Outer", "Author", "A");
  const inner = document.comments.add_comment("Inner", "Author", "A");
  runs[1]!.mark_comment_range(runs[2]!, inner.comment_id);
  expect([...document.comments].map(comment => comment.comment_id)).toEqual([0, 1]);
  const before = document.store.snapshot();
  expect(() => runs[0]!.mark_comment_range(runs[3]!, inner.comment_id)).toThrow("already has an anchor");
  expect(document.store.snapshot()).toEqual(before);
});

it("authors overlapping ranges through the compiled public API", async () => {
  const api = await compiledPublicRuntime;
  const document = await api.Document(undefined, context);
  const paragraph = document.add_paragraph(), runs = [..."ABCD"].map(text => paragraph.add_run(text));
  const sample = recorded.cases.find(sample => sample.name === "overlap")!;
  sample.ranges.forEach(([first, last], index) => {
    const comment = sample.comments[index]!;
    document.add_comment([runs[first!]!, runs[last!]!], comment.text, comment.author, comment.initials);
  });
  const chunks: Uint8Array[] = [];
  await document.save({ async write(bytes) { chunks.push(bytes); } });
  const output = new Uint8Array(Buffer.concat(chunks));
  expect(events(output)).toEqual(sample.events);
  const reopened = await Document(output, context);
  expect([...reopened.comments].map(comment => comment.text)).toEqual(sample.comments.map(comment => comment.text));
});

it("keeps overlapping cell ranges and cross-story anchors unsupported", async () => {
  const document = await Document(undefined, context);
  const paragraph = document.add_table(1, 1).cell(0, 0).paragraphs[0]!;
  const runs = [..."ABCD"].map(text => paragraph.add_run(text));
  document.add_comment([runs[0]!, runs[3]!], "Existing", "Author", "A");
  const body = document.add_paragraph("Body").runs[0]!;
  const header = document.sections[0]!.header.paragraphs[0]!.add_run("Header");
  const before = document.store.snapshot();
  for (const endpoints of [[runs[1]!, runs[2]!], [body, header], [header, header]]) {
    expect(() => document.add_comment(endpoints, "Unsafe", "Author", "A")).toThrow();
    expect(document.store.snapshot()).toEqual(before);
  }
});

for (const content of [
  `<w:sdt><w:sdtPr/><w:sdtContent>${run("B")}</w:sdtContent></w:sdt>`,
  `<w:ins w:id="7" w:author="Other">${run("B")}</w:ins>`,
  `<w:del w:id="7" w:author="Other"><w:r><w:delText>B</w:delText></w:r></w:del>`,
  `<w:hyperlink>${run("B")}</w:hyperlink>`,
  `<w:fldSimple w:instr="PAGE">${run("B")}</w:fldSimple>`,
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r>${run("B")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
]) it(`retains atomic rejection across ${content}`, async () => {
  const document = await Document(await textFixture(`<w:p>${run("A")}${content}${run("C")}${run("D")}</w:p>`), context);
  const runs = document.paragraphs[0]!.runs;
  document.add_comment([runs.at(-2)!, runs.at(-1)!], "Existing", "Author", "A");
  const before = document.store.snapshot();
  expect(() => document.add_comment([runs[0]!, runs.at(-2)!], "Unsafe", "Author", "A")).toThrow("controlled or annotated");
  expect(document.store.snapshot()).toEqual(before);
});

it("rejects reference-run endpoints and foreign document runs atomically", async () => {
  const document = await Document(undefined, context), other = await Document(undefined, context);
  const paragraph = document.add_paragraph(), runs = [..."ABCD"].map(text => paragraph.add_run(text));
  document.add_comment([runs[0]!, runs[2]!], "Existing", "Author", "A");
  const foreign = other.add_paragraph("Foreign").runs[0]!;
  const reference = paragraph.runs.find(run => run.text === "")!;
  const before = document.store.snapshot();
  for (const endpoints of [[runs[0]!, reference], [reference, runs[3]!], [runs[0]!, foreign], [runs[3]!, runs[0]!]]) {
    expect(() => document.add_comment(endpoints, "Unsafe", "Author", "A")).toThrow();
    expect(document.store.snapshot()).toEqual(before);
  }
});

it("rolls back overlapping comment creation when its insertion budget runs out", async () => {
  const budget = new DocumentBudget({ insertedNodes: 10000 });
  const document = await Document(undefined, { ...context, budget });
  const paragraph = document.add_paragraph(), runs = [..."ABCD"].map(text => paragraph.add_run(text));
  document.add_comment([runs[0]!, runs[2]!], "Existing", "Author", "A");
  const before = document.store.snapshot();
  budget.charge("insertedNodes", budget.limits.insertedNodes - budget.usage.insertedNodes);
  expect(() => document.add_comment([runs[1]!, runs[3]!], "Overlapping", "Author", "A")).toThrow("insertedNodes limit");
  expect(document.store.snapshot()).toEqual(before);
});
