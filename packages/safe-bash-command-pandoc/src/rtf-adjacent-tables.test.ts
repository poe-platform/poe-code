import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import type {CommandContext} from "safe-bash-contracts";
import {convert, convertToOutput, readDocument, writeDocument} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import {createPandocCommand} from "./command.js";
import type {Attr, Block, Inline, Row} from "./ast-types.js";

const attr: Attr = ["", [], []];
function table(name: string, columns: number): Block {
  const rows: Row[] = Array.from({length: 2}, (_, row) => [attr, Array.from({length: columns}, (_, col) =>
    [attr, "AlignDefault", 1, 1, [
      {t: "Para", c: [{t: "Strong", c: [{t: "Str", c: `${name}${row}${col}`}]}]},
      {t: "Para", c: [{t: "Emph", c: [{t: "Str", c: "café"}]}]}
    ]])]);
  return {t: "Table", c: [attr, [null, []], Array.from({length: columns}, () => ["AlignDefault", {t: "ColWidthDefault"}]),
    [attr, []], [[attr, 0, [], rows]], [attr, []]]};
}
const fixtures: {name: string; blocks: Block[]}[] = [
  {name: "equal column counts", blocks: [table("A", 2), table("B", 2)]},
  {name: "different column counts", blocks: [table("A", 3), table("B", 2)]},
  {name: "single table", blocks: [table("A", 2)]},
  {name: "paragraph-separated tables", blocks: [table("A", 3), {t: "Para", c: [{t: "Str", c: "between"}]}, table("B", 2)]}
];
function inlines(nodes: readonly Inline[]): Inline[] {
  // Readers make default font sizes explicit; retain the actual run formatting.
  return nodes.flatMap(node => node.t === "Span" ? inlines(node.c[1])
    : node.t === "Strong" || node.t === "Emph" ? [{...node, c: inlines(node.c)}] : [node]);
}
function content(blocks: readonly Block[]): unknown[] {
  return blocks.flatMap((block): unknown[] => {
    if (block.t === "Div") return content(block.c[1]);
    if (block.t === "Para") return block.c.length ? [{t: "Para", c: inlines(block.c)}] : [];
    if (block.t === "Table") return [{t: "Table", rows: block.c[4].flatMap(body => body[3].map(row => row[1].map(cell => content(cell[4]))))}];
    return [block];
  });
}

it.each(fixtures)("round-trips $name through both RTF writers", async ({blocks}) => {
  const document = {blocks, metadata: {}, resources: []};
  const resident = await writeDocument(document, {to: "rtf"}, {});
  if (resident.kind !== "text") throw new Error("Expected RTF text");
  const json = await writeDocument(document, {to: "json"}, {});
  if (json.kind !== "text") throw new Error("Expected JSON text");
  const fs = createMemoryFuseFileSystem();
  let retained = "";
  await convertToOutput([{bytes: new TextEncoder().encode(json.text)}], {from: "json", to: "rtf"}, {
    workingFiles: {fs, directory: "/"},
    output: {async write(bytes) {retained += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
  });
  expect(retained).toBe(resident.text);
  for (const text of [resident.text, retained]) {
    const result = await readDocument({bytes: new TextEncoder().encode(text)}, {from: "rtf"}, {});
    expect(content(result.blocks)).toEqual(content(blocks));
  }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(fixtures)("preserves $name through the DOCX → RTF → JSON/DOCX CLI", async ({blocks}) => {
  const source = await writeDocument({blocks, metadata: {}, resources: []}, {to: "docx"}, {});
  if (source.kind !== "binary") throw new Error("Expected DOCX bytes");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source.bytes);
  const stderr = {write: vi.fn(async () => {})};
  const context: CommandContext = {command: "pandoc", args: [], cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: {write: vi.fn(async () => {})}, stderr};
  const command = createPandocCommand();
  expect(await command.execute({...context, args: ["/input.docx", "-o", "/output.rtf"]})).toEqual({exitCode: 0});
  for (const format of ["json", "docx"]) {
    expect(await command.execute({...context, args: ["/output.rtf", "-o", `/back.${format}`]})).toEqual({exitCode: 0});
    const result = await readDocument({bytes: await readFuseFile(fs, `/back.${format}`)}, {from: format}, {});
    expect(content(result.blocks)).toEqual(content(blocks));
  }
  expect(stderr.write).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/input.docx")).toEqual(source.bytes);
});

it.each([false, true])("accounts for table separators before publishing (retained=%s)", async retained => {
  const document = {blocks: fixtures[1]!.blocks, metadata: {}, resources: []};
  const json = await writeDocument(document, {to: "json"}, {});
  const rtf = await writeDocument(document, {to: "rtf"}, {});
  if (json.kind !== "text" || rtf.kind !== "text") throw new Error("Expected text");
  const input = [{bytes: new TextEncoder().encode(json.text)}], options = {from: "json", to: "rtf"};
  for (const mode of ["exact", "limit", "cancel"] as const) {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const output = {write: vi.fn(async () => {}), close: vi.fn(async () => {}), abort: vi.fn(async () => {})};
    const bound = ExecutionContext.prototype.bound;
    const check = vi.spyOn(ExecutionContext.prototype, "bound").mockImplementation(function (this: ExecutionContext, key, value) {
      bound.call(this, key, value);
      if (mode === "cancel" && key === "outputBytes" && value >= rtf.text.length - 2) controller.abort();
    });
    try {
      const context = {signal: controller.signal, output, limits: {outputBytes: rtf.text.length - (mode === "limit" ? 1 : 0)}};
      const operation = retained
        ? convertToOutput(input, options, {...context, workingFiles: {fs, directory: "/"}})
        : convert(input, options, context);
      if (mode === "exact") {
        await operation;
        expect(output.close).toHaveBeenCalledOnce();
      } else {
        await expect(operation).rejects.toMatchObject({code: mode === "limit" ? "E_LIMIT" : "E_CANCELLED"});
        expect(output.write).not.toHaveBeenCalled();
        expect(output.close).not.toHaveBeenCalled();
      }
    } finally {check.mockRestore();}
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});

it("keeps CLI source and existing output intact when table output exceeds its limit", async () => {
  const source = await writeDocument({blocks: fixtures[1]!.blocks, metadata: {}, resources: []}, {to: "docx"}, {});
  if (source.kind !== "binary") throw new Error("Expected DOCX bytes");
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("keep");
  await writeFuseFile(fs, "/input.docx", source.bytes);
  await writeFuseFile(fs, "/output.rtf", original);
  const context: CommandContext = {command: "pandoc", args: ["/input.docx", "-o", "/output.rtf"], cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: {write: vi.fn(async () => {})}, stderr: {write: vi.fn(async () => {})}};
  expect(await createPandocCommand({limits: {outputBytes: 500}}).execute(context)).toEqual({exitCode: 7});
  expect(await readFuseFile(fs, "/input.docx")).toEqual(source.bytes);
  expect(await readFuseFile(fs, "/output.rtf")).toEqual(original);
  expect((await readFuseDirectory(fs, "/")).map(entry => entry.name)).toEqual([
    new TextEncoder().encode("input.docx"), new TextEncoder().encode("output.rtf")
  ]);
});
