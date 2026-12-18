import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { evalSyncHtmlq, htmlq, htmlqBytes, type HtmlLimits } from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();

async function* source(input: string, width: number) {
  const bytes = encoder.encode(input);
  for (let offset = 0; offset < bytes.length; offset += width)
    yield bytes.subarray(offset, offset + width);
}

async function command(input: AsyncIterable<Uint8Array>, argv: readonly string[], limits?: Partial<HtmlLimits>) {
  const fs = createMemoryFuseFileSystem();
  let output = "";
  const result = await htmlq({
    command: "htmlq", args: [], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: input,
    stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
    stderr: { async write() {} }
  } as unknown as CommandContext, { argv, ...(limits ? { limits } : {}) });
  assert.deepEqual(await readFuseDirectory(fs, "/"), [], "release temporary storage");
  return { ...result, output };
}

// html5ever 0.26.0 InTable inserts and pops hidden inputs; other inputs
// use foster parenting. Attribute values match ASCII case-insensitively.
const cases = [
  ['<table><input type=hidden><tr><td>A</table>', '<table><input type="hidden"><tbody><tr><td>A</td></tr></tbody></table>'],
  ['<table><input TYPE=HiDdEn><tr><td>A</table>', '<table><input type="HiDdEn"><tbody><tr><td>A</td></tr></tbody></table>'],
  ['<table><input type=text><tr><td>A</table>', '<input type="text"><table><tbody><tr><td>A</td></tr></tbody></table>'],
  ['<table><input><tr><td>A</table>', '<input><table><tbody><tr><td>A</td></tr></tbody></table>'],
  ['<table><input type=" hidden"><tr><td>A</table>', '<input type=" hidden"><table><tbody><tr><td>A</td></tr></tbody></table>'],
  ['<table><tbody><input type=hidden><tr><input type=hidden><td>A</table>', '<table><tbody><input type="hidden"><tr><input type="hidden"><td>A</td></tr></tbody></table>'],
  ['<table><tr><td><input type=hidden>A</table>', '<table><tbody><tr><td><input type="hidden">A</td></tr></tbody></table>'],
  ['<table><input type=text type=hidden><tr><td>A</table>', '<input type="text"><table><tbody><tr><td>A</td></tr></tbody></table>']
] as const;

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} table inputs retain only hidden types`, async () => {
    for (const [input, body] of cases) {
      const expected = `<body>${body}</body>\n`;
      if (implementation === "sync") {
        assert.equal(evalSyncHtmlq(encoder.encode(input), ["body"]), expected, input);
        continue;
      }
      for (const width of [1, input.length]) {
        let output = "";
        if (implementation === "async") {
          for await (const bytes of htmlqBytes(source(input, width), ["body"], { signal: new AbortController().signal }))
            output += decoder.decode(bytes);
        } else {
          const result = await command(source(input, width), ["body"]);
          assert.equal(result.exitCode, 0);
          output = result.output;
        }
        assert.equal(output, expected, input);
      }
    }
  });
}

for (const width of [1, 40]) {
  test(`table hidden input and resource boundaries with chunk width ${width}`, async t => {
    const input = "<table><input type=hidden><tr><td>A</table>";
    const argv = ["table"];
    assert.equal(evalSyncHtmlq(encoder.encode(input), argv), '<table><input type="hidden"><tbody><tr><td>A</td></tr></tbody></table>\n');
    let projected = "";
    for await (const bytes of htmlqBytes(source(input, width), argv, { signal: new AbortController().signal }))
      projected += decoder.decode(bytes);
    assert.equal(projected, '<table><input type="hidden"><tbody><tr><td>A</td></tr></tbody></table>\n');
    const measured = await command(source(input, width), argv);
    assert.equal(measured.exitCode, 0);
    assert.equal(measured.output, '<table><input type="hidden"><tbody><tr><td>A</td></tr></tbody></table>\n');
    t.diagnostic(JSON.stringify(measured.accounting));
    for (const resource of Object.keys(measured.accounting) as (keyof HtmlLimits)[]) {
      const amount = measured.accounting[resource];
      const exact = await command(source(input, width), argv, { [resource]: amount });
      assert.equal(exact.exitCode, 0, `${resource} exact`);
      assert.equal(exact.output, measured.output);
      if (!amount) continue;
      let closed = false;
      async function* tracked() {
        try { yield* source(input, width); }
        finally { closed = true; }
      }
      const below = await command(tracked(), argv, { [resource]: amount - 1 });
      assert.equal(below.exitCode, 1, `${resource} below`);
      assert.equal(below.error?.code, "E_LIMIT", resource);
      assert.equal(closed, true, `${resource} producer released`);
    }
  });
}

test("hidden input attribute limit stops input and releases storage", async () => {
  let closed = false;
  async function* input() {
    try {
      yield encoder.encode('<table><input type=hidden>');
      assert.fail("read beyond the failing attribute");
    } finally { closed = true; }
  }
  const failed = await command(input(), ["table"], { attributes: 0 });
  assert.equal(failed.error?.code, "E_LIMIT");
  assert.equal(failed.exitCode, 1);
  assert.equal(closed, true);
});
