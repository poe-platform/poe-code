import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { evalSyncHtmlq, htmlq, htmlqBytes, type HtmlOptions } from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
async function* source(input: string, width: number) {
  const bytes = encoder.encode(input);
  for (let offset = 0; offset < bytes.length; offset += width)
    yield bytes.subarray(offset, offset + width);
}

async function stored(input: AsyncIterable<Uint8Array>, argv: readonly string[], options: HtmlOptions) {
  const fs = createMemoryFuseFileSystem();
  let output = "", errors = "", opened = 0, released = 0;
  const result = await htmlq({
    command: "htmlq", args: [], cwd: "/", env: {},
    fs: { ...fs,
      async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
        opened++;
        return fs.createAnonymous!(...args);
      },
      async release(...args: Parameters<typeof fs.release>) {
        released++;
        return fs.release(...args);
      }
    },
    signal: options.signal, stdin: input,
    stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { errors += decoder.decode(bytes); } }
  } as unknown as CommandContext, { argv, ...(options.limits ? { limits: options.limits } : {}) });
  assert.equal(released, opened);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  return { ...result, output, errors };
}

// htmlq 0.5.0 / html5ever 0.26.0: InFrameset, AfterFrameset,
// AfterAfterFrameset and the InBody image-to-img rule.
const cases = [
  ['<frameset><frame src=x></frameset>', "html", '<html><head></head><frameset><frame src="x"></frameset></html>\n'],
  ['<head><title>T</title></head><frameset cols="*,*"><frame src=a><frameset><frame src=b/></frameset></frameset>', "html", '<html><head><title>T</title></head><frameset cols="*,*"><frame src="a"><frameset><frame src="b/"></frameset></frameset></html>\n'],
  ['<frameset>bad \t<frame src=x></frame><!--inside--><p>ignored</p><noframes><p>fallback</p></noframes></frameset>tail \n<!--after--></html><!--document--><frame src=y>', "html", '<html><head></head><frameset> \t<frame src="x"><!--inside--><noframes><p>fallback</p></noframes></frameset> \n<!--after--></html>\n'],
  ['<frameset></frameset></html><noframes>fallback</noframes>ignored \t<html lang=en>', "html", '<html lang="en"><head></head><frameset></frameset><noframes>fallback</noframes> \t</html>\n'],
  ['<frameset><frame src=x>', "body", ''],
  ['<div><b> </b></div><frameset><frame src=x></frameset>', "html", '<html><head></head><frameset><frame src="x"></frameset></html>\n'],
  ['<input type=hidden><frameset><frame src=x></frameset>', "html", '<html><head></head><frameset><frame src="x"></frameset></html>\n'],
  ['<body><frameset><frame src=x></frameset><p>kept</p>', "body", '<body><p>kept</p></body>\n'],
  ['text<frameset><frame src=x></frameset><p>kept</p>', "body", '<body>text<p>kept</p></body>\n'],
  ['<input><frameset><frame src=x></frameset>', "body", '<body><input></body>\n'],
  ['<image src=x>tail', "body", '<body><img src="x">tail</body>\n'],
  ['<image src=x>', "img", '<img src="x">\n'],
  ['<img src=x>', "img", '<img src="x">\n'],
  ['<svg><image href=x /></svg><image src=y>', "body", '<body><svg><image href="x"></image></svg><img src="y"></body>\n'],
  ['<svg><foreignObject><image src=x></foreignObject></svg>', "img", '<img src="x">\n'],
  ['<image src=x><frameset><frame src=y></frameset>', "body", '<body><img src="x"></body>\n'],
  ['<table><image src=x></table>', "body", '<body><img src="x"><table></table></body>\n']
] as const;

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} framesets and HTML image aliases follow HTML5 construction`, async () => {
    for (const [input, selector, expected] of cases) {
      if (implementation === "sync") {
        assert.equal(evalSyncHtmlq(encoder.encode(input), [selector]), expected, input);
        continue;
      }
      for (const width of [1, encoder.encode(input).length]) {
        const options = { signal: new AbortController().signal };
        let output = "";
        if (implementation === "async") {
          for await (const bytes of htmlqBytes(source(input, width), [selector], options)) output += decoder.decode(bytes);
        } else {
          const result = await stored(source(input, width), [selector], options);
          assert.equal(result.exitCode, 0);
          assert.equal(result.errors, "");
          output = result.output;
        }
        assert.equal(output, expected, input);
      }
    }
  });
}

for (const implementation of ["async", "stored"] as const) {
  test(`${implementation} frameset and image limits stop input and release storage`, async () => {
    for (const input of ['<frameset><frame src=x></frameset>tail', '<image src=x>tail']) {
      const run = async (limits: HtmlOptions["limits"] = {}, cancel = false) => {
        const controller = new AbortController();
        let consumed = 0, closed = false, output = "", error: unknown;
        async function* tracked() {
          try {
            for await (const bytes of source(input, 1)) {
              consumed += bytes.length;
              if (cancel && consumed === 12) controller.abort(new Error("cancel tree construction"));
              yield bytes;
            }
          } finally { closed = true; }
        }
        try {
          const options = { signal: controller.signal, limits };
          if (implementation === "async") {
            for await (const bytes of htmlqBytes(tracked(), ["html"], options)) output += decoder.decode(bytes);
          } else {
            const result = await stored(tracked(), ["html"], options);
            error = result.error;
            output = result.output;
            assert.equal(result.exitCode, error ? 1 : 0);
          }
        } catch (caught) { error = caught; }
        assert.equal(closed, consumed > 0);
        return { output, error, consumed };
      };
      const complete = await run();
      assert.equal(complete.error, undefined);
      const bytes = encoder.encode(complete.output).length;
      assert.equal((await run({ outputBytes: bytes })).output, complete.output);
      for (const limits of [{ outputBytes: bytes - 1 }, { nodes: 3 }, { attributes: 0 }, { depth: 1 }]) {
        const result = await run(limits);
        assert.equal((result.error as { code: string }).code, "E_LIMIT");
        if (!Object.hasOwn(limits, "outputBytes")) assert.ok(result.consumed < input.length);
      }
      const cancelled = await run({}, true);
      assert.ok(cancelled.error);
      assert.ok(cancelled.consumed < input.length);
    }
  });
}
