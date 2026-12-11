import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

const para = (text: string) => ({t: "Para" as const, c: [{t: "Str" as const, c: text}]});
const list = (start: number, ...items: string[]) => ({t: "OrderedList", c: [[start, "Decimal", "Period"], items.map(text => [para(text)])]});

it.each([
  {name: "resume", blocks: [list(1, "First", "Second"), para("Interlude"), list(3, "Third")]},
  {name: "start-seven", blocks: [list(7, "First", "Second"), para("Interlude"), list(9, "Third")]},
  {name: "restart", blocks: [list(1, "First", "Second"), para("Interlude"), list(1, "Third")]},
  {name: "contiguous", blocks: [list(1, "First", "Second", "Third")]}
])("preserves $name numbering in the semantic AST and command HTML", async ({name, blocks}) => {
  // Synthetic DOCX and independent Pandoc 3.14 HTML, also checked with LibreOffice.
  const bytes = readFileSync(new URL(`./fixtures/continued-lists/${name}.docx`, import.meta.url));
  const expected = readFileSync(new URL(`./fixtures/continued-lists/${name}-native.html`, import.meta.url), "utf8");
  const limits = {work: 10000000, retainedBytes: 8000000};
  expect((await readDocument({bytes}, {from: "docx"}, {limits})).blocks).toEqual(blocks);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand({limits}).execute({command: "pandoc",
    args: ["-f", "docx", "-t", "html", "/input.docx", "--fail-if-warnings", "-o", "/output.html"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(stdout).toBe("");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/output.html"))).toBe(expected);
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
});

it.each([undefined, 0, 1])("resumes nested lists and honors lvlRestart=%s", async restart => {
  const model = await Document(readFileSync(new URL("./fixtures/continued-lists/resume.docx", import.meta.url)));
  const edge = [...model.part.rels.values()].find(edge => edge.reltype.endsWith("/numbering"))!;
  model.store.change(edge.target_part.partname.toString(), xml => {
    const definition = xml.root.children.find(node => node.localName === "abstractNum")!;
    xml.insertChildren(definition, `<w:lvl xmlns:w="${xml.root.namespace}" w:ilvl="1"><w:start w:val="1"/>` +
      `<w:numFmt w:val="decimal"/>${restart === undefined ? "" : `<w:lvlRestart w:val="${restart}"/>`}<w:lvlText w:val="%2."/></w:lvl>`);
  });
  model.store.change(model.part.partname.toString(), xml => {
    const body = xml.root.children.find(node => node.localName === "body")!;
    const item = (text: string, level?: number) => `<w:p>${level === undefined ? "" :
      `<w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr></w:pPr>`}<w:r><w:t>${text}</w:t></w:r></w:p>`;
    xml.replaceElement(body, `<w:body xmlns:w="${xml.root.namespace}">${item("Outer", 0)}${item("Inner", 1)}` +
      `${item("Interlude")}${item("Resumed", 1)}${item("Sibling", 0)}${item("Nested", 1)}</w:body>`);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  expect((await readDocument({bytes: Buffer.concat(chunks)}, {from: "docx"}, {})).blocks).toEqual([
    {t: "OrderedList", c: [[1, "Decimal", "Period"], [[para("Outer"), list(1, "Inner")]]]},
    para("Interlude"), list(2, "Resumed"),
    {t: "OrderedList", c: [[2, "Decimal", "Period"], [[para("Sibling"), list(restart === 0 ? 3 : 1, "Nested")]]]}
  ]);
});
