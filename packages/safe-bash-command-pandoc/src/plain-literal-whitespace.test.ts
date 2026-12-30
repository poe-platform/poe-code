import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";
import type {Inline} from "./ast-types.js";

const str = (c: string): Inline => ({t: "Str", c});
const space: Inline = {t: "Space"};
const code = (text: string): Inline => ({t: "Code", c: [["", [], []], text]});
const json = (inlines: Inline[]) => JSON.stringify({
  "pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [{t: "Para", c: inlines}],
});

// Recorded Pandoc 3.11 / 3.15 plain output; maintained tests need no native binary.
const cases = [
  {name: "two code spaces", source: "before `a  b` after", expected: "before a  b after\n"},
  {name: "three code spaces", source: "before `a   b` after", expected: "before a   b after\n"},
  {name: "normalized code tab", source: "before `a\tb` after", expected: "before a   b after\n"},
  {name: "ordinary prose", source: "before a  b after", expected: "before a b after\n"},
  {name: "single code space", source: "before `a b` after", expected: "before a b after\n"},
  ...[str, code].flatMap(literal => ["a  b", " a   b ", "a\tb"].map(text => ({
    name: `${literal(text).t} ${JSON.stringify(text)}`, from: "json",
    source: json([str("before"), space, literal(text), space, str("after")]),
    expected: `before ${text} after\n`,
  }))),
];

for (const mode of ["memory", "retained", "cli"]) {
  for (const wrap of ["auto", "none", "preserve"] as const) {
    it.each(cases)(`preserves $name (${mode}, ${wrap})`, async entry => {
      await check(entry.source, "from" in entry ? entry.from : "markdown", entry.expected, wrap, 72, mode);
    });
  }
  it.each([
    ["code", [str("before"), space, code("a  b"), space, str("after")], "before\na  b\nafter\n"],
    ["literal Str", [str("before"), space, str("a  b"), space, str("after")], "before\na  b\nafter\n"],
    ["nested emphasis", [str("before"), space, {t: "Emph", c: [str("a  b"), space, str("after")]}], "before\na  b\nafter\n"],
    ["script fallback", [str("before"), space, {t: "Subscript", c: [str("a  b"), space, str("after")]}], "before\n_(a  b after)\n"],
    ["numeric script", [str("before"), space, {t: "Superscript", c: [str("12"), space, str("34")]}], "before\n¹² ³⁴\n"],
    ["Unicode small caps", [{t: "SmallCaps", c: [str("ß"), space, str("a  b"), space, str("after")]}], "SS A  B\nAFTER\n"],
    ["long literal", [str("before"), space, code("a".repeat(4095) + "😀  b"), space, str("after")], "before\n" + "a".repeat(4095) + "😀  b\nafter\n"],
    ["hard line break", [code("a  b"), {t: "LineBreak"}, str("after"), space, str("word")], "a  b\nafter\nword\n"],
  ] satisfies [string, Inline[], string][])(`wraps semantic separators around %s (${mode})`, async (_name, inlines, expected) => {
    await check(json(inlines), "json", expected, "auto", 8, mode);
  });
}

async function check(source: string, from: string, expected: string, wrap: "auto" | "none" | "preserve", columns: number, mode: string) {
  const fs = createMemoryFuseFileSystem(), bytes = new TextEncoder().encode(source);
  const chunks: Uint8Array[] = [];
  const sink = {async write(bytes: Uint8Array) {await Promise.resolve(); chunks.push(bytes.slice());}, close: vi.fn(), abort: vi.fn()};
  try {
    if (mode === "memory") expect(await convert([{bytes}], {from, to: "plain", wrap, columns}, {})).toMatchObject({text: expected, diagnostics: []});
    else if (mode === "retained") {
      const result = await convertToOutput([{bytes}], {from, to: "plain", wrap, columns}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink});
      expect(result.diagnostics).toEqual([]);
      expect(sink.close).toHaveBeenCalledOnce();
      expect(sink.abort).not.toHaveBeenCalled();
    } else {
      const stderr = vi.fn();
      expect(await createPandocCommand().execute({command: "pandoc", args: ["-f", from, "-tplain", `--wrap=${wrap}`, `--columns=${columns}`],
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink, stderr: {write: stderr},
      })).toEqual({exitCode: 0});
      expect(stderr).not.toHaveBeenCalled();
    }
    if (mode !== "memory") expect(new TextDecoder().decode(Buffer.concat(chunks))).toBe(expected);
    expect(new TextDecoder().decode(bytes)).toBe(source);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {await fs.destroy();}
}
