import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const str = (c: string) => ({t: "Str", c});
const caps = (c: unknown[]) => ({t: "SmallCaps", c});
const surrounded = (node: unknown) => [str("before"), {t: "Space"}, node, {t: "Space"}, str("after")];
const input = (content: unknown[]) => new TextEncoder().encode(JSON.stringify({
  "pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [{t: "Para", c: content}],
}));

// First six cases recorded with Pandoc 3.11 and 3.15 -f json -t plain --wrap=none.
const cases = [
  {name: "mixed case", content: surrounded(caps([str("Mixed Case")])), expected: "before MIXED CASE after\n"},
  {name: "uppercase control", content: surrounded(caps([str("UPPER")])), expected: "before UPPER after\n"},
  {name: "emphasis and code", content: surrounded(caps([{t: "Emph", c: [str("mixed")]}, {t: "Space"}, {t: "Code", c: [["", [], []], "keep"]}])), expected: "before MIXED keep after\n"},
  {name: "Unicode expansion", content: surrounded(caps([str("straße café żółć")])), expected: "before STRASSE CAFÉ ŻÓŁĆ after\n"},
  {name: "empty control", content: [caps([])], expected: "\n"},
  {name: "ordinary emphasis control", content: surrounded({t: "Emph", c: [str("Mixed")]}), expected: "before Mixed after\n"},
  {name: "nested small caps", content: surrounded(caps([str("one"), caps([str("two")]), caps([]), str("three")])), expected: "before ONETWOTHREE after\n"},
  {name: "nested link and span", content: surrounded(caps([{t: "Link", c: [["", [], []], [{t: "Span", c: [["", [], []], [str("label")]]}], ["target", "Title"]]}])), expected: "before LABEL after\n"},
  {name: "Unicode across storage chunks", content: surrounded(caps([str("a".repeat(4095) + "𐐨ß")])), expected: "before " + "A".repeat(4095) + "𐐀SS after\n"},
];

for (const mode of ["memory", "retained", "cli"]) {
  it.each(cases)(`preserves $name in plain SmallCaps (${mode})`, async ({content, expected}) => {
    const fs = createMemoryFuseFileSystem(), bytes = input(content), original = bytes.slice();
    const options = {from: "json", to: "plain", wrap: "none" as const};
    let output = "", stderr = "";
    const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, close: vi.fn(), abort: vi.fn()};
    try {
      if (mode === "memory") expect(await convert([{bytes}], options, {})).toMatchObject({text: expected, diagnostics: []});
      else if (mode === "retained") {
        const result = await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink});
        expect(result.diagnostics).toEqual([]);
        expect(output).toBe(expected);
        expect(sink.close).toHaveBeenCalledOnce();
        expect(sink.abort).not.toHaveBeenCalled();
      } else {
        expect(await createPandocCommand().execute({command: "pandoc", args: ["-fjson", "-tplain", "--wrap=none"], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
        })).toEqual({exitCode: 0});
        expect(stderr).toBe("");
        expect(output).toBe(expected);
      }
      expect(bytes).toEqual(original);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });
}

for (const retained of [false, true]) {
  it(`accounts for expanded SmallCaps output bytes (retained=${retained})`, async () => {
    for (const outputBytes of [6, 7]) {
      const fs = createMemoryFuseFileSystem(), write = vi.fn(), close = vi.fn(), abort = vi.fn();
      const context = {limits: {outputBytes}, output: {write, close, abort}};
      const options = {from: "json", to: "plain", wrap: "none" as const};
      try {
        const bytes = input([caps([str("ΐ")])]);
        const conversion = retained
          ? convertToOutput([{bytes}], options, {...context, workingFiles: {fs, directory: "/"}})
          : convert([{bytes}], options, context);
        if (outputBytes === 6) {
          await expect(conversion).rejects.toMatchObject({code: "E_LIMIT"});
          expect(write).not.toHaveBeenCalled();
          expect(close).not.toHaveBeenCalled();
        } else {
          await expect(conversion).resolves.toMatchObject({diagnostics: []});
          expect(write.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes)).join("")).toBe("Ϊ́\n");
          expect(close).toHaveBeenCalledOnce();
        }
        expect(abort).not.toHaveBeenCalled();
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
      } finally {await fs.destroy();}
    }
  });
}
