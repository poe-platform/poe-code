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

// html5ever 0.26.0 generates implied end tags for ruby annotation openers,
// except rtc when opening rt/rp, and only with an HTML ruby in scope.
const cases = [
  ["<ruby>A<rt>B<rt>C</ruby>", "<ruby>A<rt>B</rt><rt>C</rt></ruby>"],
  ["<ruby>A<rp>(<rt>B<rp>)</ruby>", "<ruby>A<rp>(</rp><rt>B</rt><rp>)</rp></ruby>"],
  ["<ruby><rb>A<rb>B<rtc><rt>C<rt>D<rtc>E<rb>F</ruby>",
    "<ruby><rb>A</rb><rb>B</rb><rtc><rt>C</rt><rt>D</rt></rtc><rtc>E</rtc><rb>F</rb></ruby>"],
  ["<ruby><rtc><rp>(<rt>A<rp>)</ruby>", "<ruby><rtc><rp>(</rp><rt>A</rt><rp>)</rp></rtc></ruby>"],
  ["<ruby><p>A<rt>B</ruby>", "<ruby><p>A</p><rt>B</rt></ruby>"],
  ["<ruby><rt>A<span>B<rt>C</ruby>", "<ruby><rt>A<span>B<rt>C</rt></span></rt></ruby>"],
  ["<rt>A<rt>B<rp>C<rb>D<rtc>E", "<rt>A<rt>B<rp>C<rb>D<rtc>E</rtc></rb></rp></rt></rt>"],
  ["<ruby><object><rt>A<rt>B</object></ruby>", "<ruby><object><rt>A<rt>B</rt></rt></object></ruby>"],
  ["<ruby><svg><rt>A<rt>B</rt></rt></svg></ruby>", "<ruby><svg><rt>A<rt>B</rt></rt></svg></ruby>"],
  ["<ruby>A<rt>B</rt><rt>C</rt></ruby>", "<ruby>A<rt>B</rt><rt>C</rt></ruby>"]
] as const;

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} ruby annotation openers generate scoped implied end tags`, async () => {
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

for (const width of [1, 24]) {
  test(`ruby text and resource boundaries with chunk width ${width}`, async t => {
    const input = "<ruby>A<rt>B<rt>C</ruby>";
    const argv = ["rt", "-t"];
    assert.equal(evalSyncHtmlq(encoder.encode(input), argv), "B\nC\n");
    let projected = "";
    for await (const bytes of htmlqBytes(source(input, width), argv, { signal: new AbortController().signal }))
      projected += decoder.decode(bytes);
    assert.equal(projected, "B\nC\n");
    const measured = await command(source(input, width), argv);
    assert.equal(measured.exitCode, 0);
    assert.equal(measured.output, "B\nC\n");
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

test("ruby attribute limit stops the producer and releases storage", async () => {
  let closed = false;
  async function* input() {
    try {
      yield encoder.encode('<ruby><rt title="x">');
      assert.fail("read beyond the failing attribute");
    } finally { closed = true; }
  }
  const failed = await command(input(), ["rt", "-t"], { attributes: 0 });
  assert.equal(failed.error?.code, "E_LIMIT");
  assert.equal(failed.exitCode, 1);
  assert.equal(closed, true);
  const exact = await command(source('<ruby><rt title="x">B<rt>C</ruby>', 1), ["rt", "-t"], { attributes: 1 });
  assert.equal(exact.exitCode, 0);
  assert.equal(exact.output, "B\nC\n");
});
