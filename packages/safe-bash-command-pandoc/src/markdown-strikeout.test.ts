import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";
import cases from "./fixtures/markdown-strikeout.json" with {type: "json"};

// Recorded with Pandoc 3.15 -f <from> -t <html|plain|json> --wrap=none.
// JSON compares exact blocks/meta; the declared API version differs.
for (const mode of ["memory", "retained", "cli"]) {
  for (const to of ["html", "plain", "json"] as const) {
    it.each(cases)(`preserves strikeout: $from $input (${mode}, ${to})`, async entry => {
      const fs = createMemoryFuseFileSystem();
      const bytes = new TextEncoder().encode(entry.input);
      const options = {from: entry.from, to, wrap: "none" as const};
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
          let stderr = "";
          const result = await createPandocCommand().execute({command: "pandoc", args: ["-f", entry.from, "-t", to, "--wrap=none"], cwd: "/", env: {}, fs,
            signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
            stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
          });
          expect(result).toEqual({exitCode: 0});
          expect(stderr).toBe("");
        }
        if (to === "json") {
          const {blocks, meta} = JSON.parse(output);
          expect({blocks, meta}).toEqual(entry.json);
        } else expect(output).toBe(entry[to]);
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
      } finally {await fs.destroy();}
    });
  }
}
