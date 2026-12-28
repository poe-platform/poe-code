import {expect, it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

async function output(source: string, from: string, to: string, mode: string) {
  const bytes = new TextEncoder().encode(source), options = {from, to};
  if (mode === "sdk") {
    const result = await convert([{bytes}], options, {});
    expect(result.diagnostics).toEqual([]);
    if (result.kind !== "text") throw new Error("Expected text output");
    return result.text;
  }
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  const decoder = new TextDecoder();
  const sink = {async write(chunk: Uint8Array) {stdout += decoder.decode(chunk, {stream: true});}};
  try {
    if (mode === "retained") {
      const result = await convertToOutput([{bytes}], options, {
        workingFiles: {fs, directory: "/", cacheBytes: 16384},
        output: {...sink, async close() {}, async abort() {}}
      });
      expect(result.diagnostics).toEqual([]);
    } else {
      const result = await createPandocCommand().execute({command: "pandoc", args: ["-f", from, "-t", to],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {yield bytes;})(), stdout: sink,
        stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}}
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
    }
    return stdout + decoder.decode();
  } finally {await fs.destroy();}
}

for (const mode of ["sdk", "retained", "cli"]) {
  for (const from of ["markdown", "html", "gfm"]) {
    it(`matches Pandoc 3.15 Unicode heading IDs and duplicate suffixes: ${from}, ${mode}`, async () => {
      // Recorded from Pandoc 3.15, including ASCII and dotted-I controls.
      const cases = [
        ["ΟΣ", "οσ"], ["A\u00a0B", "a-b"], ["A\u2003B", "a-b"],
        ["A B", "a-b"], ["Hello", "hello"], ["İstanbul", from === "gfm" ? "i\u0307stanbul" : "istanbul"]
      ] as const;
      for (const [heading, id] of cases) {
        const source = from === "html" ? `<h1>${heading}</h1><h1>${heading}</h1>` : `# ${heading}\n\n# ${heading}\n`;
        const document = JSON.parse(await output(source, from, "json", mode));
        expect(document.blocks.map((block: {c: [number, [string]]}) => block.c[1][0]), heading).toEqual([id, `${id}-1`]);
      }
    });
  }

  it(`keeps a live fragment link pointed at its generated heading: ${mode}`, async () => {
    expect(await output("# A\u00a0B\n\n[Go](#a-b)\n", "markdown", "html", mode))
      .toBe('<h1 id="a-b">A\u00a0B</h1>\n<p><a href="#a-b">Go</a></p>\n');
  });

  it(`preserves GFM punctuation and heading collisions: ${mode}`, async () => {
    const source = "# A.B_C-D\n\n# AB_C-D\n\n# AB_C-D\n";
    for (const from of ["markdown", "gfm"]) {
      const document = JSON.parse(await output(source, from, "json", mode));
      expect(document.blocks.map((block: {c: [number, [string]]}) => block.c[1][0])).toEqual(
        from === "gfm" ? ["ab_c-d", "ab_c-d-1", "ab_c-d-2"] : ["a.b_c-d", "ab_c-d", "ab_c-d-1"]
      );
    }
  });

  it(`normalizes Unicode across retained text chunk boundaries: ${mode}`, async () => {
    const prefix = "A".repeat(8191), source = `# ${prefix}𐐀ΟΣ\u2003İ\n`;
    for (const from of ["markdown", "gfm"]) {
      const document = JSON.parse(await output(source, from, "json", mode));
      expect(document.blocks[0].c[1][0]).toBe("a".repeat(8191) + "𐐨οσ-" + (from === "gfm" ? "i\u0307" : "i"));
    }
  });
}
