import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { DocumentBudget } from "./budget.js";
import { editDocumentRevisionDecisions } from "./revision-decisions.js";
import { readPackage, xmlStructure } from "../tests/assertions.js";
import { run, textContext, textFixture } from "../tests/fixtures/text.js";

const context = { ...textContext, encoding: { order: "input", compression: "store" } as const };
const identity = 'w:id="1" w:author="Ada" w:date="2026-12-11T00:00:00Z"';
const history = (previous: string) => `<w:pPrChange ${identity}><w:pPr>${previous}</w:pPr></w:pPrChange>`;
const body = (current: string, previous: string) => `<w:p><w:pPr>${current}${history(previous)}</w:pPr>${run("Review paragraph")}</w:p>`;
const encode = (value: string) => new TextEncoder().encode(value);

for (const action of ["accept", "reject"] as const) {
  for (const strict of [false, true]) {
    it.each([
      "center", "both", "distribute", "mediumKashida", "highKashida", "lowKashida", "thaiDistribute", "numTab", "start", "end",
      ...(strict ? [] : ["left", "right"]), null
    ])(`${action} preserves paragraph alignment and unrelated parts (strict=${strict}, jc=%s)`, async alignment => {
      const unrelated = '<w:pStyle w:val="Normal"/><w:bidi w:val="0"/>';
      const jc = alignment === null ? "" : `<w:jc w:val="${alignment}"/>`;
      const other = `<w:jc w:val="${strict ? "start" : "left"}"/>`;
      // Exercise every admitted value in both the previous and current snapshot.
      const current = unrelated + (action === "accept" ? jc : other);
      const previous = unrelated + (action === "reject" ? jc : other);
      const input = await textFixture(body(current, previous), {}, strict);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.docx", input);
      await writeFuseFile(filesystem, "/output.docx", encode("KEEP"));
      const result = await editDocumentRevisionDecisions(input, {
        operation: `revisions.${action}`, options: { all: true, output: "/output.docx", force: true }
      }, { ...context, filesystem });
      expect(result.changed).toBe(true);
      expect(result.changes).toHaveLength(1);
      const before = readPackage(input), after = readPackage(await readFuseFile(filesystem, "/output.docx"));
      const expected = readPackage(await textFixture(`<w:p><w:pPr>${unrelated}${jc}</w:pPr>${run("Review paragraph")}</w:p>`, {}, strict));
      expect([...after.keys()]).toEqual([...before.keys()]);
      for (const [name, bytes] of after) {
        if (name === "word/document.xml") expect(xmlStructure(bytes)).toEqual(xmlStructure(expected.get(name)!));
        else expect(bytes, name).toEqual(before.get(name));
      }
      expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
    });
  }

  for (const owner of ["current", "previous"] as const) {
    it.each([
      '<w:jc/>', '<w:jc w:val=""/>', '<w:jc w:val="justify"/>', '<w:jc w:val="CENTER"/>', '<w:jc w:val=" center "/>',
      '<w:jc val="center"/>', '<w:jc w:val="center" w:unknown="x"/>', '<w:jc w:val="center"><w:bidi/></w:jc>',
      '<w:jc w:val="center">bad</w:jc>', '<w:jc w:val="left"/><w:jc w:val="right"/>',
      '<x:jc xmlns:x="urn:foreign" x:val="center"/>', '<w:spacing w:after="120"/>'
    ])(`${action} refuses malformed or unsupported ${owner} properties atomically: %s`, async properties => {
      const valid = '<w:jc w:val="center"/>';
      const input = await textFixture(body(owner === "current" ? properties : valid, owner === "previous" ? properties : valid));
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.docx", input);
      await writeFuseFile(filesystem, "/output.docx", encode("KEEP"));
      await expect(editDocumentRevisionDecisions(input, {
        operation: `revisions.${action}`, options: { all: true, output: "/output.docx", force: true }
      }, { ...context, filesystem })).rejects.toMatchObject({ code: "unsupported-edit" });
      expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
      expect(await readFuseFile(filesystem, "/output.docx")).toEqual(encode("KEEP"));
    });
  }

  it.each(["left", "right"])(`${action} refuses Transitional-only jc=%s in Strict history`, async value => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/output.docx", encode("KEEP"));
    for (const [current, previous] of [[value, "start"], ["start", value]]) {
      const input = await textFixture(body(`<w:jc w:val="${current}"/>`, `<w:jc w:val="${previous}"/>`), {}, true);
      await expect(editDocumentRevisionDecisions(input, {
        operation: `revisions.${action}`, options: { all: true, output: "/output.docx", force: true }
      }, { ...context, filesystem })).rejects.toMatchObject({ code: "unsupported-edit" });
      expect(await readFuseFile(filesystem, "/output.docx")).toEqual(encode("KEEP"));
    }
  });

  it.each([
    { name: "nested", content: body('<w:jc w:val="center"/>', history('<w:jc w:val="left"/>').replace('w:id="1"', 'w:id="2"')), code: "unsupported-edit" },
    { name: "overlapping", content: body('<w:jc w:val="center"/>' + history('<w:jc w:val="right"/>').replace('w:id="1"', 'w:id="2"'), '<w:jc w:val="left"/>'), code: "unsupported-edit" },
    { name: "review range", content: `<w:moveFromRangeStart w:id="8"/>${body('<w:jc w:val="center"/>', '<w:jc w:val="left"/>')}<w:moveFromRangeEnd w:id="8"/>`, code: "unsupported-edit" },
    { name: "cancelled", code: "cancelled" },
    { name: "work limit", code: "limit-exceeded" },
    { name: "output limit", code: "limit-exceeded" }
  ])(`${action} preserves source and output on $name`, async scenario => {
    const input = await textFixture(scenario.content ?? body('<w:jc w:val="center"/>', '<w:jc w:val="left"/>'));
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.docx", input);
    await writeFuseFile(filesystem, "/output.docx", encode("KEEP"));
    const controller = new AbortController();
    if (scenario.name === "cancelled") controller.abort();
    const budget = new DocumentBudget(scenario.name === "work limit" ? { work: 1 } : scenario.name === "output limit" ? { serializedOutput: 1 } : {}, controller.signal);
    await expect(editDocumentRevisionDecisions(input, {
      operation: `revisions.${action}`, options: { all: true, output: "/output.docx", force: true }
    }, { ...context, filesystem, signal: controller.signal, budget })).rejects.toMatchObject({ code: scenario.code });
    expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
    expect(await readFuseFile(filesystem, "/output.docx")).toEqual(encode("KEEP"));
  });
}
