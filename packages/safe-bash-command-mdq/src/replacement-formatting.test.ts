import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { mdq } from "./index.js";

// Literal expectations follow replacement formatting at each match's start.
// Native mdq v0.10.0 corrupts the first six cases (and panics on Unicode).
const fixtures = [
  { name: "two bold spans grow", input: "**foo** **foo**", replacement: "longer", markdown: "**longer** **longer**", plain: "longer longer" },
  { name: "plain then bold grow", input: "foo **foo** end", replacement: "longer", markdown: "longer **longer** end", plain: "longer longer end" },
  { name: "plain then bold shrink", input: "foo **foo** end", replacement: "x", markdown: "x **x** end", plain: "x x end" },
  { name: "mixed formatting grows", input: "*foo* and **foo**", replacement: "longer", markdown: "_longer_ and **longer**", plain: "longer and longer" },
  { name: "two bold Unicode spans", input: "**foo** **foo**", replacement: "éé", markdown: "**éé** **éé**", plain: "éé éé" },
  { name: "plain then bold Unicode", input: "foo **foo** end", replacement: "éé", markdown: "éé **éé** end", plain: "éé éé end" },
  { name: "single bold grows", input: "**foo**", replacement: "longer", markdown: "**longer**", plain: "longer" },
  { name: "single bold Unicode", input: "**foo**", replacement: "éé", markdown: "**éé**", plain: "éé" },
  { name: "same byte length", input: "**foo** **foo**", replacement: "bar", markdown: "**bar** **bar**", plain: "bar bar" },
  { name: "unformatted growth", input: "foo foo", replacement: "longer", markdown: "longer longer", plain: "longer longer" },
  { name: "first bold then plain", input: "**foo** then foo", replacement: "longer", markdown: "**longer** then longer", plain: "longer then longer" },
  { name: "unformatted Unicode", input: "foo foo", replacement: "éé", markdown: "éé éé", plain: "éé éé" },
  { name: "cumulative shifts after multibyte input", input: "😀 foo **foo** _foo_ ~~foo~~", replacement: "éé", markdown: "😀 éé **éé** _éé_ ~~éé~~", plain: "😀 éé éé éé éé" }
];

for (const fixture of fixtures) for (const output of ["markdown", "json", "plain"] as const) {
  for (const route of [1, 7, 65536, "file", "sdk"] as const) {
    test(`replacement formatting: ${fixture.name} (${output}, ${route})`, async () => {
      const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(fixture.input + "\n");
      const selector = `P: !s/foo/${fixture.replacement}/`;
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      try {
        if (route === "file") await writeFuseFile(fs, "/input.md", input);
        const result = await mdq({
          command: "mdq", args: ["-o", output, "--", selector, ...(route === "file" ? ["input.md"] : [])],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {
            if (route === "file") return;
            const chunkSize = typeof route === "number" ? route : 7;
            for (let at = 0; at < input.length; at += chunkSize) yield input.subarray(at, at + chunkSize);
          })(),
          stdout: { async write(bytes) { stdout.push(Uint8Array.from(bytes)); } },
          stderr: { async write(bytes) { stderr.push(Uint8Array.from(bytes)); } }
        }, route === "sdk" ? { selectors: selector, output } : {});
        assert.equal(result.exitCode, 0);
        assert.equal(Buffer.concat(stderr).toString(), "");
        const actual = Buffer.concat(stdout).toString();
        if (output === "json") assert.deepEqual(JSON.parse(actual), { items: [{ paragraph: fixture.markdown }] });
        else assert.equal(actual, (output === "plain" ? fixture.plain : fixture.markdown) + "\n");
      } finally {
        await fs.destroy();
      }
    });
  }
}

for (const input of ["foo [fo](/url)o", "foo ![fo](/url)o", "foo `fo`o"]) {
  for (const replacement of ["longer", "x", "éé"]) {
    test(`replacement still refuses atomic boundary after ${replacement}: ${input}`, async () => {
      const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      try {
        const result = await mdq({
          command: "mdq", args: [`P: !s/foo/${replacement}/`], cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: (async function* () { yield new TextEncoder().encode(input + "\n"); })(),
          stdout: { async write(bytes) { stdout.push(Uint8Array.from(bytes)); } },
          stderr: { async write(bytes) { stderr.push(Uint8Array.from(bytes)); } }
        });
        assert.equal(result.exitCode, 1);
        assert.equal(Buffer.concat(stdout).toString(), "");
        assert.equal(Buffer.concat(stderr).toString(), "Selection error:\nregex replacement error in paragraph selector: replacement crosses atomic boundary\n");
      } finally {
        await fs.destroy();
      }
    });
  }
}
