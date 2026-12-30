import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

// Recorded with Pandoc 3.15; CommonMark/GFM leave escaped spaces literal.
const cases = [
  {text: "a\\ b", markdown: "a\u00a0b", commonmark: "a\\ b"},
  {text: "a\\ \\ b", markdown: "a\u00a0\u00a0b", commonmark: "a\\ \\ b"},
  {text: "雪\\ café", markdown: "雪\u00a0café", commonmark: "雪\\ café"},
  {text: "a\u00a0b", markdown: "a\u00a0b", commonmark: "a\u00a0b"},
  {text: "a b", markdown: "a b", commonmark: "a b"},
  {text: "`a\\ b`", markdown: "a\\ b", commonmark: "a\\ b", code: true},
];

for (const mode of ["memory", "retained", "cli"]) {
  for (const from of ["markdown", "markdown-superscript-subscript", "commonmark", "gfm"]) {
    for (const to of ["json", "html", "plain"]) {
      it.each(cases)(`preserves escaped spaces in $text (${mode}, ${from}, ${to})`, async entry => {
        const expected = from.startsWith("markdown") ? entry.markdown : entry.commonmark;
        const inlines = entry.code ? [{t: "Code", c: [["", [], []], expected]}] : expected.split(" ").flatMap((text, index) => [
          ...index ? [{t: "Space"}] : [], {t: "Str", c: text},
        ]);
        const fs = createMemoryFuseFileSystem();
        const bytes = new TextEncoder().encode(entry.text + "\n");
        const options = {from, to, wrap: "none" as const};
        let output = "";
        const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}};
        try {
          if (mode === "memory") {
            const result = await convert([{bytes}], options, {});
            expect(result.diagnostics).toEqual([]);
            if (result.kind !== "text") throw new Error("Expected text output");
            output = result.text;
          } else if (mode === "retained") {
            const result = await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink});
            expect(result.diagnostics).toEqual([]);
          } else {
            let errors = "";
            expect(await createPandocCommand().execute({command: "pandoc", args: ["-f", from, "-t", to, "--wrap=none"], cwd: "/", env: {}, fs,
              signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
              stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}
            })).toEqual({exitCode: 0});
            expect(errors).toBe("");
          }
          if (to === "json") {
            const document = JSON.parse(output);
            expect(document.blocks).toEqual([{t: "Para", c: inlines}]);
            expect(document.meta).toEqual({});
          } else expect(output).toBe(to === "html" ? `<p>${entry.code ? `<code>${expected}</code>` : expected}</p>\n` : expected + "\n");
          expect(await readFuseDirectory(fs, "/")).toEqual([]);
        } finally {await fs.destroy();}
      });
    }
  }
}
