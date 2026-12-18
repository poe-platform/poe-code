import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { evalSyncHtmlq, htmlq, htmlqBytes, type HtmlLimits } from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const input = "<table><tr><td><select><option>A<td>B</table>";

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

// html5ever 0.26.0 InSelectInTable closes select and reprocesses table tokens.
const cases = [
  [input, "td", "<td><select><option>A</option></select></td>\n<td>B</td>\n"],
  ["<table><tr><td><select><option>A</select><td>B</table>", "td",
    "<td><select><option>A</option></select></td>\n<td>B</td>\n"],
  ["<table><tr><td><select><option>A</table>B", "body",
    "<body><table><tbody><tr><td><select><option>A</option></select></td></tr></tbody></table>B</body>\n"],
  ["<table><tr><td><select><option>A</td><td>B</table>", "td",
    "<td><select><option>A</option></select></td>\n<td>B</td>\n"],
  ["<table><tr><td><select><option>A</th>B</select></table>", "select",
    "<select><option>AB</option></select>\n"],
  ["<select><option>A<td>B</table>C</select>D", "body",
    "<body><select><option>ABC</option></select>D</body>\n"],
  ...["table", "caption", "tbody", "tfoot", "thead", "tr", "td", "th"].map(name => [
    `<table><tbody><tr><td><select><option>A<${name}>B`, "select",
    "<select><option>A</option></select>\n"
  ] as const),
  ...["table", "tbody", "tr", "td"].map(name => [
    `<table><tbody><tr><td><select><option>A</${name}>B`, "select",
    "<select><option>A</option></select>\n"
  ] as const)
] as const;

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} select recovery preserves table structure and scope`, async () => {
    for (const [input, selector, expected] of cases) {
      if (implementation === "sync") {
        assert.equal(evalSyncHtmlq(encoder.encode(input), [selector]), expected, input);
        continue;
      }
      for (const width of [1, input.length]) {
        let output = "";
        if (implementation === "async") {
          for await (const bytes of htmlqBytes(source(input, width), [selector], { signal: new AbortController().signal }))
            output += decoder.decode(bytes);
        } else {
          const result = await command(source(input, width), [selector]);
          assert.equal(result.exitCode, 0);
          output = result.output;
        }
        assert.equal(output, expected, input);
      }
    }
  });
}

for (const width of [1, input.length]) {
  test(`select table recovery text and resource boundaries with chunk width ${width}`, async t => {
    const argv = ["td", "-t"];
    assert.equal(evalSyncHtmlq(encoder.encode(input), argv), "A\nB\n");
    let projected = "";
    for await (const bytes of htmlqBytes(source(input, width), argv, { signal: new AbortController().signal }))
      projected += decoder.decode(bytes);
    assert.equal(projected, "A\nB\n");
    const measured = await command(source(input, width), argv);
    assert.equal(measured.exitCode, 0);
    assert.equal(measured.output, "A\nB\n");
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

test("select table recovery stops input and releases storage at the attribute limit", async () => {
  let closed = false;
  async function* input() {
    try {
      yield encoder.encode('<table><tr><td><select><option>A<td title="x">');
      assert.fail("read beyond the failing attribute");
    } finally { closed = true; }
  }
  const failed = await command(input(), ["td", "-t"], { attributes: 0 });
  assert.equal(failed.error?.code, "E_LIMIT");
  assert.equal(failed.exitCode, 1);
  assert.equal(closed, true);
  const exact = await command(source('<table><tr><td><select><option>A<td title="x">B</table>', 1), ["td", "-t"], { attributes: 1 });
  assert.equal(exact.exitCode, 0);
  assert.equal(exact.output, "A\nB\n");
});
