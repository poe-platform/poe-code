import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { evalSyncHtmlq, htmlq, htmlqBytes, HtmlBudget, parseHtml, serializeHtml, type HtmlLimits } from "./index.js";

async function* source(input: string, width: number) {
  const bytes = new TextEncoder().encode(input);
  for (let offset = 0; offset < bytes.length; offset += width)
    yield bytes.subarray(offset, offset + width);
}

async function command(input: AsyncIterable<Uint8Array>, argv: readonly string[], limits?: Partial<HtmlLimits>) {
  const fs = createMemoryFuseFileSystem();
  let output = "";
  const result = await htmlq({
    command: "htmlq", args: [], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: input,
    stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write() {} }
  } as unknown as CommandContext, { argv, ...(limits ? { limits } : {}) });
  assert.deepEqual(await readFuseDirectory(fs, "/"), [], "release temporary storage");
  return { ...result, output };
}

// html5ever 0.26.0: only unqualified color, face and size break out of foreign content.
for (const foreign of ["svg", "math"]) {
  for (const [attribute, normalized, breakout] of [
    ["color=red", ' color="red"', true],
    ["face=serif", ' face="serif"', true],
    ["size=3", ' size="3"', true],
    ["COLOR", ' color=""', true],
    ["", "", false],
    ["xml:color=red", ' xml:color="red"', false],
    ["data-size=3", ' data-size="3"', false]
  ] as const) {
    test(`${foreign} font ${attribute || "without attributes"}`, async () => {
      const input = `<${foreign}><font ${attribute}>X</font></${foreign}>`;
      const font = `<font${normalized}>X</font>`;
      const body = breakout ? `<body><${foreign}></${foreign}>${font}</body>\n`
        : `<body><${foreign}>${font}</${foreign}></body>\n`;
      for (const [argv, expected] of [[ ["body"], body ], [ ["-t", "body > font"], breakout ? "X\n" : "" ]] as const) {
        assert.equal(evalSyncHtmlq(new TextEncoder().encode(input), argv), expected, "sync");
        for (const width of [1, input.length]) {
          let output = "";
          for await (const bytes of htmlqBytes(source(input, width), argv, { signal: new AbortController().signal }))
            output += new TextDecoder().decode(bytes);
          assert.equal(output, expected, `projection, width ${width}`);
          const result = await command(source(input, width), argv);
          assert.equal(result.exitCode, 0);
          assert.equal(result.output, expected, `stored command, width ${width}`);
        }
      }
    });
  }
}

for (const width of [1, Infinity]) {
  test(`foreign font command preserves every resource boundary with chunk width ${width}`, async t => {
    const input = "<svg><font color=red>X</font></svg>";
    const argv = ["body"];
    const measured = await command(source(input, width), argv);
    assert.equal(measured.exitCode, 0);
    assert.equal(measured.output, '<body><svg></svg><font color="red">X</font></body>\n');
    t.diagnostic(JSON.stringify(measured.accounting));
    for (const resource of Object.keys(measured.accounting) as (keyof HtmlLimits)[]) {
      const amount = measured.accounting[resource];
      assert.ok(amount > 0, resource);
      const exact = await command(source(input, width), argv, { [resource]: amount });
      assert.equal(exact.exitCode, 0, `${resource} exact`);
      assert.equal(exact.output, measured.output);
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

for (const width of [1, Infinity]) {
  test(`foreign font streaming parser retains resource limits with chunk width ${width}`, async t => {
    const input = "<svg><font color=red>X</font></svg>";
    const options = { signal: new AbortController().signal };
    const document = await parseHtml(source(input, width), options);
    const expected = serializeHtml(document, options);
    assert.equal(document.children[0]!.children[1]!.children[1]!.namespace, "html");
    const measured = new HtmlBudget(options).snapshot();
    t.diagnostic(JSON.stringify(measured));
    for (const resource of Object.keys(measured) as (keyof HtmlLimits)[]) {
      const exact = { ...options, limits: { [resource]: measured[resource] } };
      assert.equal(serializeHtml(await parseHtml(source(input, width), exact), exact), expected);
      const below = { ...options, limits: { [resource]: measured[resource] - 1 } };
      let closed = false;
      async function* tracked() {
        try { yield* source(input, width); }
        finally { closed = true; }
      }
      await assert.rejects(async () => serializeHtml(await parseHtml(tracked(), below), below),
        { code: "E_LIMIT", resource });
      assert.equal(closed, true, resource);
    }
  });

  test(`foreign font node limit stops input with chunk width ${width}`, async () => {
    for (const implementation of ["projection", "stored"]) {
      let closed = false, extraPulls = 0;
      async function* tracked() {
        try {
          yield* source("<svg><font color=red>", width);
          extraPulls++;
          yield new TextEncoder().encode("X</font></svg>");
        } finally { closed = true; }
      }
      const limits = { nodes: 5 };
      if (implementation === "stored") {
        const result = await command(tracked(), ["body"], limits);
        assert.equal(result.error?.code, "E_LIMIT");
      } else {
        await assert.rejects(async () => {
          for await (const ignored of htmlqBytes(tracked(), ["body"], { signal: new AbortController().signal, limits })) { /* exhaust output */ }
        }, { code: "E_LIMIT", resource: "nodes" });
      }
      assert.equal(extraPulls, 0, implementation);
      assert.equal(closed, true, implementation);
    }
  });
}
