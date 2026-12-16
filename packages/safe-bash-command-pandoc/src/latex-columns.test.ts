import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import {convert, readDocument} from "./engine.js";
import type {ColSpec} from "./ast-types.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const table = (spec: string, row = String.raw`one & two \\`) => String.raw`\begin{tabular}{${spec}}${row}\end{tabular}`;
const left: ColSpec = ["AlignLeft", {t: "ColWidthDefault"}];
const right: ColSpec = ["AlignRight", {t: "ColWidthDefault"}];
// Pandoc 3.8.3's LaTeX/Table.hs parseAligns contract: p/m/b/X are left aligned;
// only positive multiples of \linewidth become relative widths. Absolute widths
// use ColWidthDefault. Repetition and intercolumn material do not add cells.
it.each<[string, ColSpec[]]>([
  ["p{3cm}r", [left, right]],
  ["|lr|", [left, right]],
  [String.raw`m{.25\linewidth}b{2em}`, [["AlignLeft", {t: "ColWidth", c: .25}], left]],
  ["Xr", [left, right]],
  [String.raw`@{}*{2}{p{3cm}|}@{\hspace{1em}}`, [left, left]],
  [String.raw`*{1}{*{2}{r}}`, [right, right]],
  ["|l\t% comment\n r|", [left, right]],
  [String.raw`p{0\linewidth}p{-1\linewidth}`, [left, left]]
])("reads tabular column specification %s", async (spec, expected) => {
  const result = await readDocument({bytes: bytes(table(spec))}, {from: "latex"}, {});
  const block = result.blocks[0];
  expect(block?.t).toBe("Table");
  if (block?.t !== "Table") throw new Error("Expected table");
  expect(block.c[2]).toEqual(expected);
  expect(block.c[0][2]).toContainEqual(["latex-column-spec", spec]);
  expect(block.c[4][0]?.[3][0]?.[1].map(cell => cell[4])).toEqual([
    [{t: "Plain", c: [{t: "Str", c: "one"}]}], [{t: "Plain", c: [{t: "Str", c: "two"}]}]
  ]);
});

it("applies column prefixes and suffixes to each cell", async () => {
  const result = await convert([{bytes: bytes(table(String.raw`>{before }p{2cm}<{ after}r`))}], {from: "latex", to: "json"}, {});
  expect(result.kind).toBe("text");
  if (result.kind !== "text") throw new Error("Expected JSON");
  expect(JSON.parse(result.text).blocks[0].c[4][0][3][0][1][0][4]).toEqual([{t: "Plain", c: [
    {t: "Str", c: "before"}, {t: "Space"}, {t: "Str", c: "one"}, {t: "Space"}, {t: "Str", c: "after"}
  ]}]);
  expect(result.diagnostics).toEqual([]);
});

it("supports paragraph column specifications in multicolumn cells", async () => {
  const result = await readDocument({bytes: bytes(table("lr", String.raw`\multicolumn{2}{p{3cm}}{wide} \\`))}, {from: "latex"}, {});
  const block = result.blocks[0];
  expect(block?.t === "Table" && block.c[4][0]?.[3][0]?.[1][0]?.slice(1)).toEqual([
    "AlignLeft", 1, 2, [{t: "Plain", c: [{t: "Str", c: "wide"}]}]
  ]);
});

it.each(["*{1000000000}{l}", "*{999999999999999999999}{l}", "*{2}{*{3}{l}}"])("bounds expanded columns before allocation: %s", async spec => {
  const publish = vi.fn();
  await expect(convert([{bytes: bytes(table(spec))}], {from: "latex", to: "json"}, {limits: {tableColumns: 4}, output: {publish}})).rejects.toMatchObject({code: "E_LIMIT"});
  expect(publish).not.toHaveBeenCalled();
});

it.each(["p", "p{}", "*{x}{l}", "*{-1}{l}", "@", ">{x}", ">{}", "l<", "*{0}{l}"])("rejects malformed or empty specifications: %s", async spec => {
  await expect(readDocument({bytes: bytes(table(spec))}, {from: "latex"}, {})).rejects.toMatchObject({code: "E_PARSE"});
});

it.each([String.raw`p{\write18{payload}}r`, String.raw`@{\openin{x}}lr`, "Qr"])("preserves capability restrictions: %s", async spec => {
  await expect(convert([{bytes: bytes(table(spec))}], {from: "latex", to: "json", lossy: true}, {})).rejects.toMatchObject({code: "E_CAPABILITY"});
});

it("converts paragraph columns through the command with clean status and output", async () => {
  let output = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    args: ["-f", "latex", "-t", "json"], stdin: (async function* () {yield bytes(table("p{3cm}r"));})(),
    signal: new AbortController().signal,
    stdout: {async write(part) {output += new TextDecoder().decode(part);}},
    stderr: {async write(part) {stderr += new TextDecoder().decode(part);}}
  });
  expect(result.exitCode).toBe(0);
  expect(stderr).toBe("");
  expect(JSON.parse(output).blocks[0].c[2]).toEqual([
    [{t: "AlignLeft"}, {t: "ColWidthDefault"}], [{t: "AlignRight"}, {t: "ColWidthDefault"}]
  ]);
});
