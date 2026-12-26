import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createHtmlqCommand, evalSyncHtmlq, htmlqBytes } from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();

// Recorded with native htmlq 0.5.0 (bfcb1d1), independently checked with html5lib 1.1.
const cases = [
  ["<form><p>A</form>B", "p", "A\n"],
  ["<form><div><p>A</form>B</div>C", "p", "A\n"],
  ["<form><ul><li>A</form>B", "li", "A\n"],
  ["<form><dl><dd>A</form>B", "dd", "A\n"],
  ["<form><dl><dt>A</form>B", "dt", "A\n"],
  ["<form><option>A</form>B", "option", "A\n"],
  ["<form><ruby><rt>A</form>B", "rt", "A\n"],
  ['<form id="outer"><p>A<form id="inner">B</form>C</form>', "form", "AB\n"],
  ["<form><p>A</form>B<form>C</form>D", "form", "A\nC\n"],
  ["<form><p>A</p></form>B", "p", "A\n"],
  ["<form><div>A</form>B</div>C", "div", "AB\n"],
  ["<form><span>A</form>B</span>C", "span", "AB\n"],
  ["<form><ul><li>A</form>B", "form", "AB\n"]
] as const;

async function* source(input: string, width: number) {
  const bytes = encoder.encode(input), buffer = new Uint8Array(width);
  for (let offset = 0; offset < bytes.length; offset += width) {
    const part = bytes.subarray(offset, offset + width);
    buffer.set(part);
    yield buffer.subarray(0, part.length);
    yield new Uint8Array();
  }
}

for (const [input, selector, expected] of cases) {
  test(`form end implied tags: ${selector} in ${input}`, async () => {
    const argv = [selector, "-t"];
    assert.equal(evalSyncHtmlq(encoder.encode(input), argv), expected);
    for (const width of [3, input.length]) {
      let output = "", closed = false;
      async function* tracked() {
        try { yield* source(input, width); }
        finally { closed = true; }
      }
      for await (const bytes of htmlqBytes(tracked(), argv, { signal: new AbortController().signal }))
        output += decoder.decode(bytes);
      assert.equal(output, expected);
      assert.equal(closed, true, "release input producer");
    }
  });
}

for (const route of ["stdin", "file", "output"] as const) {
  test(`command ${route} generates form end implied tags and releases storage`, async () => {
    for (const [input, selector, expected] of cases) {
      const fs = createMemoryFuseFileSystem();
      const argv = [selector, "-t"];
      if (route !== "stdin") {
        await writeFuseFile(fs, "/input", encoder.encode(input));
        argv.push("-f", "/input");
      }
      if (route === "output") argv.push("-o", "/output");
      const carrier = createCommandArguments(argv);
      const handles = new Set<Parameters<typeof fs.release>[1]>();
      const cleanups: (() => void | Promise<void>)[] = [];
      let output = "", errors = "", closed = false;
      const context = {
        command: "htmlq", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: {}, signal: new AbortController().signal,
        fs: { ...fs,
          async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
            const opened = await fs.createAnonymous!(...args);
            handles.add(opened.fh);
            return opened;
          },
          async release(...args: Parameters<typeof fs.release>) {
            await fs.release(...args);
            handles.delete(args[1]);
          }
        },
        stdin: (async function* () {
          assert.equal(route, "stdin", "file input must not consume stdin");
          try { yield* source(input, 3); }
          finally { closed = true; }
        })(),
        stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
        stderr: { async write(bytes: Uint8Array) { errors += decoder.decode(bytes); } },
        registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); }
      } as unknown as CommandContext;
      const result = await createHtmlqCommand().execute(context);
      assert.equal(result.exitCode, 0, input);
      assert.equal(errors, "", input);
      assert.equal(output, route === "output" ? "" : expected, input);
      if (route === "output") assert.equal(decoder.decode(await readFuseFile(fs, "/output")), expected);
      assert.equal(closed, route === "stdin");
      assert.equal(handles.size, 0, "release anonymous handles before returning");
      for (const cleanup of cleanups) { await cleanup(); await cleanup(); }
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(),
        route === "stdin" ? [] : route === "file" ? ["input"] : ["input", "output"]);
    }
  });
}
