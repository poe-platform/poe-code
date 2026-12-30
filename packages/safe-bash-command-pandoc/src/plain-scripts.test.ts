import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";
import cases from "./fixtures/plain-scripts.json" with {type: "json"};

// Recorded with Pandoc 3.15 -f json -t plain --wrap=none.
const input = (tag: string, content: unknown[]) => new TextEncoder().encode(JSON.stringify({
  "pandoc-api-version": [1, 23, 1, 2], meta: {},
  blocks: [{t: "Para", c: [{t: "Str", c: "x"}, {t: tag, c: content}, {t: "Str", c: "y"}]}],
}));

for (const mode of ["memory", "retained", "cli"]) {
  for (const tag of ["Subscript", "Superscript"] as const) {
    it.each(cases)(`preserves $name in plain ${tag} (${mode})`, async entry => {
      const fs = createMemoryFuseFileSystem();
      const bytes = input(tag, entry.content);
      const options = {from: "json", to: "plain", wrap: "none" as const};
      let output = "", stderr = "";
      const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, close: vi.fn(), abort: vi.fn()};
      try {
        if (mode === "memory") expect(await convert([{bytes}], options, {})).toMatchObject({text: entry[tag], diagnostics: []});
        else if (mode === "retained") {
          const result = await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink});
          expect(result.diagnostics).toEqual([]);
          expect(output).toBe(entry[tag]);
          expect(sink.close).toHaveBeenCalledOnce();
          expect(sink.abort).not.toHaveBeenCalled();
        } else {
          expect(await createPandocCommand().execute({command: "pandoc", args: ["-fjson", "-tplain", "--wrap=none"], cwd: "/", env: {}, fs,
            signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
            stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
          })).toEqual({exitCode: 0});
          expect(stderr).toBe("");
          expect(output).toBe(entry[tag]);
        }
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
      } finally {await fs.destroy();}
    });
  }
}

for (const retained of [false, true]) {
  it.each([false, true])(`keeps long script conversion all-or-nothing (retained=${retained}, fallback=%s)`, async fallback => {
    const fs = createMemoryFuseFileSystem();
    const text = "2".repeat(5000) + (fallback ? "😀" : "");
    const bytes = input("Subscript", [{t: "Str", c: text}]);
    const options = {from: "json", to: "plain", wrap: "none" as const};
    const expected = `x${fallback ? `_(${text})` : "₂".repeat(5000)}y\n`;
    let output = "";
    try {
      if (retained) await convertToOutput([{chunks: [bytes.subarray(0, 100), bytes.subarray(100)]}], options, {
        workingFiles: {fs, directory: "/", cacheBytes: 16384},
        output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}},
      });
      else {
        const result = await convert([{bytes}], options, {});
        if (result.kind !== "text") throw new Error("Expected text output");
        output = result.text;
      }
      expect(output).toBe(expected);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });

  it.each(["digit", "word"])(`enforces script output byte limits (retained=${retained}, %s)`, async name => {
    const entry = cases.find(entry => entry.name === name)!;
    for (const delta of [-1, 0]) {
      const fs = createMemoryFuseFileSystem();
      const write = vi.fn(), close = vi.fn(), abort = vi.fn();
      const context = {limits: {outputBytes: new TextEncoder().encode(entry.Subscript).length + delta}, output: {write, close, abort}};
      const options = {from: "json", to: "plain", wrap: "none" as const};
      try {
        const conversion = retained
          ? convertToOutput([{bytes: input("Subscript", entry.content)}], options, {...context, workingFiles: {fs, directory: "/"}})
          : convert([{bytes: input("Subscript", entry.content)}], options, context);
        if (delta < 0) {
          await expect(conversion).rejects.toMatchObject({code: "E_LIMIT"});
          expect(write).not.toHaveBeenCalled();
          expect(close).not.toHaveBeenCalled();
          expect(abort).not.toHaveBeenCalled();
        } else {
          await expect(conversion).resolves.toMatchObject({diagnostics: []});
          expect(close).toHaveBeenCalledOnce();
          expect(abort).not.toHaveBeenCalled();
          expect(write.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes)).join("")).toBe(entry.Subscript);
        }
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
      } finally {await fs.destroy();}
    }
  });

  it(`preserves Markdown scripts and ordinary formatting (retained=${retained})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode("~alpha~ ^alpha^ H~2~O x^2^ *em* **strong** ~~gone~~");
    const options = {from: "markdown", to: "plain", wrap: "none" as const};
    let output = "";
    try {
      if (retained) await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/"}, output: {
        async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {},
      }});
      else {
        const result = await convert([{bytes}], options, {});
        if (result.kind !== "text") throw new Error("Expected text output");
        output = result.text;
      }
      expect(output).toBe("_(alpha) ^(alpha) H₂O x² em strong ~~gone~~\n");
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });
}
