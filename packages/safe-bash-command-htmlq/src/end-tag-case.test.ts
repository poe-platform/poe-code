import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { evalSyncHtmlq, htmlq, htmlqBytes, type HtmlLimits } from "./index.js";
import { HtmlBudget, type HtmlOptions } from "./contracts.js";
import { parseHtml } from "./tree.js";
import { selectHtml } from "./selectors.js";
import { serializeHtml } from "./serializer.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();

async function* source(input: string, width: number) {
  const bytes = encoder.encode(input);
  for (let offset = 0; offset < bytes.length; offset += width)
    yield bytes.subarray(offset, offset + width);
}

async function command(input: AsyncIterable<Uint8Array>, argv: readonly string[], options: HtmlOptions) {
  const fs = createMemoryFuseFileSystem();
  let output = "", opened = 0, released = 0;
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
    stderr: { async write() {} }
  } as unknown as CommandContext, { argv, ...(options.limits ? { limits: options.limits } : {}) });
  assert.equal(released, opened, "release temporary handles");
  assert.deepEqual(await readFuseDirectory(fs, "/"), [], "release temporary storage");
  return { ...result, output };
}

// html5ever 0.26.0 folds only ASCII tag-name characters and compares exact
// local names for generic HTML end tags, including final sigma and dotted I.
const cases = [
  ["xΣ", "xΣ", true], ["xΣ", "xσ", false], ["xΣ", "xς", false],
  ["xς", "xς", true], ["xς", "xσ", false],
  ["xİ", "xİ", true], ["xİ", "xi\u0307", false],
  ["xI", "Xi", true]
] as const;

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} HTML end tags fold ASCII only`, async () => {
    for (const [start, end, closes] of cases) {
      const input = `<${start}>A</${end}>B`;
      const name = start === "xI" ? "xi" : start;
      for (const [argv, expected] of [
        [[name, "-t"], closes ? "A\n" : "AB\n"],
        [["body"], `<body><${name}>${closes ? "A" : "AB"}</${name}>${closes ? "B" : ""}</body>\n`]
      ] as const) {
        if (implementation === "sync") {
          assert.equal(evalSyncHtmlq(encoder.encode(input), argv), expected, input);
          continue;
        }
        for (const width of [1, encoder.encode(input).length]) {
          const options = { signal: new AbortController().signal };
          let output = "";
          if (implementation === "async") {
            for await (const bytes of htmlqBytes(source(input, width), argv, options)) output += decoder.decode(bytes);
          } else {
            const result = await command(source(input, width), argv, options);
            assert.equal(result.exitCode, 0);
            output = result.output;
          }
          assert.equal(output, expected, input);
        }
      }
    }
  });

  test(`${implementation} SVG end tags preserve adjusted local names`, async () => {
    const input = '<svg><foreignobject><p>A</p></FOREIGNOBJECT><lineargradient></LINEARGRADIENT></svg>B';
    const expected = '<body><svg><foreignObject><p>A</p></foreignObject><linearGradient></linearGradient></svg>B</body>\n';
    const options = { signal: new AbortController().signal };
    if (implementation === "sync") {
      assert.equal(evalSyncHtmlq(encoder.encode(input), ["body"]), expected);
    } else if (implementation === "async") {
      let output = "";
      for await (const bytes of htmlqBytes(source(input, 1), ["body"], options)) output += decoder.decode(bytes);
      assert.equal(output, expected);
    } else {
      const result = await command(source(input, 1), ["body"], options);
      assert.equal(result.exitCode, 0);
      assert.equal(result.output, expected);
    }
  });
}

for (const implementation of ["memory", "stored"] as const) {
  test(`${implementation} Unicode end-tag limits, cancellation and cleanup`, async t => {
    const input = '<xΣ id=a>A</xΣ>B';
    for (const width of [1, encoder.encode(input).length]) {
      const run = async (limits: Partial<HtmlLimits> = {}, abort = false) => {
        const controller = new AbortController();
        const options: HtmlOptions = { signal: controller.signal, limits };
        const budget = new HtmlBudget(options);
        let consumed = 0, closed = false, output = "", error: unknown, accounting;
        async function* tracked() {
          try {
            for await (const chunk of source(input, width)) {
              consumed += chunk.length;
              if (abort && consumed >= 12) controller.abort(new Error("cancel Unicode end tag"));
              yield chunk;
            }
          } finally { closed = true; }
        }
        try {
          if (implementation === "memory") {
            const root = await parseHtml(tracked(), options);
            output = serializeHtml([...selectHtml(root, "body", options)][0]!, options) + "\n";
            accounting = budget.snapshot();
          } else {
            const result = await command(tracked(), ["body"], options);
            output = result.output;
            error = result.error;
            accounting = result.accounting;
            assert.equal(result.exitCode, error ? 1 : 0);
          }
        } catch (caught) { error = caught; }
        assert.equal(closed, consumed > 0, "release input producer");
        return { output, error, accounting, consumed };
      };
      const measured = await run();
      assert.equal(measured.error, undefined);
      assert.equal(measured.output, '<body><xΣ id="a">A</xΣ>B</body>\n');
      t.diagnostic(`${implementation}, chunk=${width}: ${JSON.stringify(measured.accounting)}`);
      for (const resource of Object.keys(measured.accounting!) as (keyof HtmlLimits)[]) {
        const amount = measured.accounting![resource];
        const exact = await run({ [resource]: amount });
        assert.equal(exact.error, undefined, `${resource} exact`);
        assert.equal(exact.output, measured.output);
        if (!amount) continue;
        const below = await run({ [resource]: amount - 1 });
        assert.equal((below.error as { code: string })?.code, "E_LIMIT", resource);
        assert.equal((below.error as { resource: string })?.resource, resource);
      }
      const early = await run({ attributes: 0 });
      assert.equal((early.error as { code: string }).code, "E_LIMIT");
      if (width === 1) assert.ok(early.consumed < encoder.encode(input).length, "stop reading at failure");
      const cancelled = await run({}, true);
      assert.ok(cancelled.error);
      if (width === 1) assert.ok(cancelled.consumed < encoder.encode(input).length, "stop reading at cancellation");
      assert.equal((cancelled.error as { code?: string; message: string })[implementation === "memory" ? "code" : "message"],
        implementation === "memory" ? "E_CANCELLED" : "cancel Unicode end tag");
    }
  });
}
