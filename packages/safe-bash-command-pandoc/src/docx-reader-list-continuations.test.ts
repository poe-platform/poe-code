import "safe-bash-docx-engine";
import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import {convertToOutput, readDocument} from "./engine.js";
import type {Block} from "./ast-types.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/list-continuations/${name}`, import.meta.url));
const para = (text: string): Block => ({t: "Para", c: text.split(" ").flatMap((word, index) =>
  index ? [{t: "Space" as const}, {t: "Str" as const, c: word}] : [{t: "Str" as const, c: word}])});

it.each(["ordered", "bullet", "quote"])("retains native %s list hierarchy through the command", async name => {
  const bytes = fixture(`${name}.docx`), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc",
    args: ["--fail-if-warnings", "-f", "docx", "-t", "html", "/input.docx"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(stdout.replaceAll("<blockquote>\n", "<blockquote>"))
    .toBe(fixture(`${name}-native.html`).toString().replaceAll("<blockquote>\n", "<blockquote>"));
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
  const items = [[para("First"), para("Continuation paragraph")], [para("Second")]];
  if (name !== "quote") expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([
    name === "ordered" ? {t: "OrderedList", c: [[1, "Decimal", "Period"], items]} : {t: "BulletList", c: items}
  ]);
});

const numbered = (text: string, level: number, indent = "") =>
  `<w:p><w:pPr><w:pStyle w:val="FirstParagraph"/><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1001"/></w:numPr>${indent}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const continuation = (text: string, indent: number, style = "BodyText") =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/><w:ind w:left="${indent}" w:firstLine="0"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
async function withBody(body: string) {
  const model = await Document(fixture("ordered.docx"));
  model.store.change(model.part.partname.toString(), xml => {
    const old = xml.root.children.find(node => node.localName === "body")!;
    xml.replaceElement(old, `<w:body xmlns:w="${xml.root.namespace}">${body}</w:body>`);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  return Buffer.concat(chunks);
}

it("attaches nested continuations to the matching item and returns to its parent", async () => {
  const bytes = await withBody(numbered("Outer", 0) + numbered("Inner", 1) + continuation("Inner continuation", 1440) +
    continuation("Another inner paragraph", 1440) + numbered("Next inner", 1) + continuation("Outer continuation", 720) + numbered("Sibling", 0));
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([
    {t: "OrderedList", c: [[1, "Decimal", "Period"], [
      [para("Outer"), {t: "OrderedList", c: [[1, "Decimal", "Period"], [
        [para("Inner"), para("Inner continuation"), para("Another inner paragraph")], [para("Next inner")]
      ]]}, para("Outer continuation")], [para("Sibling")]
    ]]}
  ]);
});

it.each(["left", "start"])("honors a list item's direct %s indentation", async attribute => {
  const bytes = await withBody(numbered("First", 0, `<w:ind w:${attribute}="1080"/>`) + continuation("Continued", 1080) + numbered("Second", 0));
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([
    {t: "OrderedList", c: [[1, "Decimal", "Period"], [[para("First"), para("Continued")], [para("Second")]]]}
  ]);
});

it.each([[0, "BodyText", "Para"], [360, "BodyText", "BlockQuote"], [1440, "BodyText", "BlockQuote"], [720, "BlockText", "BlockQuote"]] as const)(
  "keeps an unrelated %s-twip %s paragraph outside the list", async (indent, style, kind) => {
    const bytes = await withBody(numbered("First", 0) + continuation("Outside", indent, style) + continuation("Still outside", 720));
    const blocks = (await readDocument({bytes}, {from: "docx"}, {})).blocks;
    expect(blocks).toEqual([
      {t: "OrderedList", c: [[1, "Decimal", "Period"], [[para("First")]]]},
      ...(kind === "Para" ? [para("Outside"), {t: "BlockQuote", c: [para("Still outside")]}]
        : [{t: "BlockQuote", c: [para("Outside"), para("Still outside")]}])
    ]);
  }
);

it.each(["work", "retainedBytes", "cancel"] as const)("bounds continuation processing on %s failure", async mode => {
  const bytes = fixture("ordered.docx"), original = Buffer.from(bytes), controller = new AbortController();
  const write = vi.fn(async () => {}), yieldTurn = vi.fn(async () => {controller.abort();});
  await expect(convertToOutput([{bytes}], {from: "docx", to: "html"}, {
    limits: mode === "cancel" ? {} : {[mode]: 1}, signal: controller.signal,
    ...(mode === "cancel" ? {yield: yieldTurn} : {}), output: {write, async close() {}, async abort() {}}
  })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
  if (mode === "cancel") expect(yieldTurn).toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(bytes).toEqual(original);
});
