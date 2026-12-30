import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const str = (c: string) => ({t: "Str", c});
const quoted = (type: string, content: unknown[]) => ({t: "Quoted", c: [{t: type}, content]});
const input = (content: unknown[]) => new TextEncoder().encode(JSON.stringify({
  "pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [{t: "Para", c: content}],
}));

// Native Pandoc 3.11 and 3.15 use paired typographic marks for semantic Quoted nodes.
const cases = [
  {name: "double", content: [quoted("DoubleQuote", [str("word")])], expected: "“word”"},
  {name: "single", content: [quoted("SingleQuote", [str("word")])], expected: "‘word’"},
  {name: "nested single", content: [quoted("DoubleQuote", [str("outer"), {t: "Space"}, quoted("SingleQuote", [str("inner")])])], expected: "“outer ‘inner’”"},
  {name: "nested double", content: [quoted("SingleQuote", [quoted("DoubleQuote", [str("inner")])])], expected: "‘“inner”’"},
  {name: "empty double", content: [quoted("DoubleQuote", [])], expected: "“”"},
  {name: "empty single", content: [quoted("SingleQuote", [])], expected: "‘’"},
  {name: "formatted", content: [quoted("DoubleQuote", [{t: "Emph", c: [str("em")]}, {t: "Space"}, {t: "Strong", c: [str("strong")]}, {t: "Space"}, {t: "Code", c: [["", [], []], "code"]}])], expected: "“em strong code”"},
  {name: "literal quotes", content: [str("\"double\" 'single'")], expected: "\"double\" 'single'"},
  {name: "ordinary text", content: [str("word")], expected: "word"},
];

for (const mode of ["memory", "retained", "cli"]) {
  it.each(cases)(`preserves $name quotes in plain output (${mode})`, async ({content, expected}) => {
    const fs = createMemoryFuseFileSystem();
    const bytes = input([str("before"), {t: "Space"}, ...content, {t: "Space"}, str("after")]), original = bytes.slice();
    const options = {from: "json", to: "plain", wrap: "none" as const};
    const text = `before ${expected} after\n`;
    let output = "", stderr = "";
    const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, close: vi.fn(), abort: vi.fn()};
    try {
      if (mode === "memory") expect(await convert([{bytes}], options, {})).toMatchObject({text, diagnostics: []});
      else if (mode === "retained") {
        expect(await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink})).toMatchObject({diagnostics: []});
        expect(output).toBe(text);
        expect(sink.close).toHaveBeenCalledOnce();
        expect(sink.abort).not.toHaveBeenCalled();
      } else {
        expect(await createPandocCommand().execute({command: "pandoc", args: ["-fjson", "-tplain", "--wrap=none"], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
        })).toEqual({exitCode: 0});
        expect(stderr).toBe("");
        expect(output).toBe(text);
      }
      expect(bytes).toEqual(original);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });
}

for (const retained of [false, true]) {
  it.each(["SingleQuote", "DoubleQuote"])(`counts UTF-8 quote bytes toward output limits (retained=${retained}, %s)`, async type => {
    for (const outputBytes of [7, 8]) {
      const fs = createMemoryFuseFileSystem(), write = vi.fn(), close = vi.fn(), abort = vi.fn();
      const bytes = input([quoted(type, [str("x")])]);
      const context = {limits: {outputBytes}, output: {write, close, abort}};
      const options = {from: "json", to: "plain", wrap: "none" as const};
      try {
        const conversion = retained
          ? convertToOutput([{bytes}], options, {...context, workingFiles: {fs, directory: "/"}})
          : convert([{bytes}], options, context);
        if (outputBytes === 7) {
          await expect(conversion).rejects.toMatchObject({code: "E_LIMIT"});
          expect(write).not.toHaveBeenCalled();
          expect(close).not.toHaveBeenCalled();
        } else {
          await expect(conversion).resolves.toMatchObject({diagnostics: []});
          expect(write.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes)).join("")).toBe(type === "DoubleQuote" ? "“x”\n" : "‘x’\n");
          expect(close).toHaveBeenCalledOnce();
        }
        expect(abort).not.toHaveBeenCalled();
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
      } finally {await fs.destroy();}
    }
  });

  it.each(["none", "auto", "preserve"] as const)(`preserves smart Markdown quotes and wrap=%s (retained=${retained})`, async wrap => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode('before "word"\nafter');
    const options = {from: "markdown+smart", to: "plain", wrap};
    const expected = wrap === "preserve" ? "before “word”\nafter\n" : "before “word” after\n";
    let output = "";
    try {
      if (retained) {
        await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/"}, output: {
          async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {},
        }});
        expect(output).toBe(expected);
      } else expect(await convert([{bytes}], options, {})).toMatchObject({text: expected, diagnostics: []});
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });
}
