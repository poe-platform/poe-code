import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Volume } from "memfs";
import { describe, expect, it, onTestFinished } from "vitest";
import { readPackage, xmlStructure } from "../tests/assertions.js";
import { textContext, textFixture } from "../tests/fixtures/text.js";
import { executeDocumentBatch } from "./batch.js";
import { DocumentBudget } from "./budget.js";
import { extractDocumentText } from "./text.js";
import { openDocumentLocations } from "./locations.js";
import type { PublicationContext } from "./publication.js";
import { editDocumentRevisionDecisions } from "./revision-decisions.js";
import { editDocumentRevisions } from "./revision-edit.js";
import { replaceDocumentText } from "./text-replace.js";

const metadata = { author: "QA & Review", timestamp: "2026-12-14T21:00:00Z" };
async function publish(edit: (context: PublicationContext) => Promise<unknown>): Promise<Uint8Array> {
  const memory = Volume.fromJSON({ "/output": "" });
  await edit({ ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } });
  return new Uint8Array(memory.readFileSync("/output") as Buffer);
}
function elements(input: Uint8Array) {
  const pending = [xmlStructure(readPackage(input).get("word/document.xml")!)];
  const nodes: typeof pending = [];
  while (pending.length) {
    const node = pending.pop()!;
    nodes.push(node);
    pending.push(...node.children.filter(child => typeof child !== "string").reverse());
  }
  return nodes;
}
function preservedParts(input: Uint8Array, output: Uint8Array) {
  const before = readPackage(input), after = readPackage(output);
  expect([...after.keys()]).toEqual([...before.keys()]);
  for (const [name, bytes] of before) if (name !== "word/document.xml") expect(after.get(name), name).toEqual(bytes);
}

for (const strict of [false, true]) describe(`native tracked breaks; strict=${strict}`, () => {
  const w = strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const name = (local: string) => `{${w}}${local}`;
  const breaks = (input: Uint8Array) => elements(input).filter(node => node.name === name("br")).map(node => node.attributes);
  const run = (content: string) => `<w:r><w:rPr><w:b/></w:rPr>${content}</w:r>`;
  for (const clear of [undefined, "left", "right", "all"]) {
    const br = `<w:br${clear === undefined ? "" : ` w:clear="${clear}"`}/>`;
    const attributes = clear === undefined ? {} : { [name("clear")]: clear };
    for (const separate of [false, true]) for (const tracked of [false, true]) {
      it(`retains clear=${clear} outside replacement; separate=${separate}, tracked=${tracked}`, async () => {
        const input = await textFixture(`<w:p>${separate ? run("<w:t>A</w:t>") + run(br) + run("<w:t>B</w:t>") : run(`<w:t>A</w:t>${br}<w:t>B</w:t>`)}</w:p>`, {}, strict);
        const original = input.slice();
        const output = await publish(context => replaceDocumentText(input, { find: "A", with: "X", all: true, output: "-",
          ...(tracked ? { trackChanges: true, ...metadata } : {}) }, context));
        expect(breaks(output)).toEqual([attributes]);
        expect((await extractDocumentText(output, textContext)).text).toBe("X\nB");
        preservedParts(input, output);
        for (const node of elements(output).filter(node => node.name === name("r"))) {
          expect(node.children).toContainEqual(expect.objectContaining({ name: name("rPr"), children: [expect.objectContaining({ name: name("b") })] }));
        }
        if (tracked) {
          const revisions = elements(output).filter(node => [name("ins"), name("del")].includes(node.name));
          expect(revisions).toHaveLength(2);
          expect(new Set(revisions.map(node => node.attributes[name("id")])).size).toBe(2);
          for (const node of revisions) expect(node.attributes).toMatchObject({ [name("author")]: metadata.author, [name("date")]: metadata.timestamp });
          expect((await extractDocumentText(output, textContext, { view: "original" })).text).toBe("A\nB");
          for (const action of ["accept", "reject"] as const) {
            const decided = await publish(context => editDocumentRevisionDecisions(output, { operation: `revisions.${action}`, options: { all: true, output: "-" } }, context));
            expect(breaks(decided)).toEqual([attributes]);
            expect((await extractDocumentText(decided, textContext)).text).toBe(action === "accept" ? "X\nB" : "A\nB");
            preservedParts(input, decided);
          }
        }
        expect(input).toEqual(original);
      });
    }
    for (const operation of ["append", "delete-letter", "delete-break"] as const) {
      it(`retains clear=${clear} through revisions.add ${operation} and decisions`, async () => {
        const input = await textFixture(`<w:p>${run(`<w:t>A🌊</w:t>${br}<w:t>B</w:t>`)}</w:p>`, {}, strict);
        const document = await openDocumentLocations(input, textContext);
        const select = document.range(document.at("paragraph", 1).token, operation === "delete-break" ? 2 : 0, operation === "delete-break" ? 3 : 1).token;
        const output = await publish(context => editDocumentRevisions(input, { ...metadata, output: "-",
          ...(operation === "append" ? { kind: "insert", paragraph: 1, text: "X\nY" } : { kind: "delete", select }) }, context));
        expect(breaks(output)).toEqual(operation === "append" ? [attributes, {}] : [attributes]);
        expect((await extractDocumentText(output, textContext, { view: "original" })).text).toBe("A🌊\nB");
        for (const action of ["accept", "reject"] as const) {
          const decided = await publish(context => editDocumentRevisionDecisions(output, { operation: `revisions.${action}`, options: { all: true, output: "-" } }, context));
          expect(breaks(decided)).toEqual(action === "reject" ? [attributes] : operation === "delete-break" ? [] : operation === "append" ? [attributes, {}] : [attributes]);
          expect((await extractDocumentText(decided, textContext)).text).toBe(action === "reject" ? "A🌊\nB" : operation === "append" ? "A🌊\nBX\nY" : operation === "delete-break" ? "A🌊B" : "🌊\nB");
          preservedParts(input, decided);
        }
      });
    }
  }
  it("retains native break types, carriage returns and text-node whitespace across multiple matches", async () => {
    const input = await textFixture(`<w:p>${run('<w:br w:type="textWrapping" w:clear="all"/><w:t>A&#10;A</w:t><w:cr/><w:tab/><w:br w:clear="left"/>')}</w:p>`, {}, strict);
    const output = await publish(context => replaceDocumentText(input, { find: "A", with: "X", all: true, trackChanges: true, ...metadata, output: "-" }, context));
    const rejected = await publish(context => editDocumentRevisionDecisions(output, { operation: "revisions.reject", options: { all: true, output: "-" } }, context));
    for (const result of [output, rejected]) {
      expect(breaks(result)).toEqual([{ [name("type")]: "textWrapping", [name("clear")]: "all" }, { [name("clear")]: "left" }]);
      expect(elements(result).filter(node => node.name === name("cr"))).toHaveLength(1);
      expect(elements(result).filter(node => node.name === name("tab"))).toHaveLength(1);
    }
    expect((await extractDocumentText(rejected, textContext)).text).toBe("\nA\nA\n\t\n");
  });
});

for (const failure of ["late-selection", "cancelled", "limit", "unsupported"] as const) {
  it(`keeps the input and destination intact on ${failure}`, async () => {
    const input = await textFixture(`<w:p><w:r><w:t>A</w:t><w:br w:clear="all"${failure === "unsupported" ? ' w:type="page"' : ""}/><w:t>B</w:t></w:r></w:p>`);
    const original = input.slice(), sentinel = new TextEncoder().encode("KEEP");
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.docx", input);
    await writeFuseFile(filesystem, "/output.docx", sentinel);
    const controller = new AbortController();
    if (failure === "cancelled") controller.abort();
    const context = { ...textContext, filesystem, signal: controller.signal,
      budget: new DocumentBudget(failure === "limit" ? { insertedNodes: 0 } : {}, controller.signal),
      encoding: { order: "input", compression: "store" } as const };
    const args = { find: "A", with: "X", all: true, trackChanges: true, ...metadata } as const;
    const output = { output: "/output.docx", force: true };
    if (failure === "late-selection") {
      await expect(executeDocumentBatch(input, { version: 1, operations: [
        { operation: "text.replace", arguments: args },
        { operation: "text.replace", arguments: { find: "missing", with: "Y", all: true } }
      ] }, output, context)).rejects.toMatchObject({ code: "missing-selection", operationIndex: 1 });
    } else {
      await expect(replaceDocumentText(input, { ...args, ...output }, context)).rejects.toMatchObject({
        code: failure === "cancelled" ? "cancelled" : failure === "limit" ? "limit-exceeded" : "unsupported-edit"
      });
    }
    expect(input).toEqual(original);
    expect(await readFuseFile(filesystem, "/input.docx")).toEqual(original);
    expect(await readFuseFile(filesystem, "/output.docx")).toEqual(sentinel);
  });
}

it.each(["<w:p/>", "<w:p><w:r/></w:p>", "<w:p><w:r><w:t/></w:r></w:p>"])("inserts into an empty source %s", async body => {
  const input = await textFixture(body);
  const output = await publish(context => editDocumentRevisions(input, { kind: "insert", text: "X\nY", paragraph: 1, ...metadata, output: "-" }, context));
  expect((await extractDocumentText(output, textContext)).text).toBe("X\nY");
  expect((await extractDocumentText(output, textContext, { view: "original" })).text).toBe("");
});
