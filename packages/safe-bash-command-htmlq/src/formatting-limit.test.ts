import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import type { CommandContext } from "safe-bash-contracts/command";
import { htmlq } from "./command.js";
import { htmlqBytes } from "./behavior.js";
import { evalSyncHtmlq } from "./sync.js";
import { HtmlBudget, type HtmlLimits, type HtmlOptions } from "./contracts.js";
import { parseHtml } from "./tree.js";
import { serializeHtml } from "./serializer.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
async function* chunks(input: string, size: number) {
  const bytes = encoder.encode(input);
  for (let offset = 0; offset < bytes.length; offset += size)
    yield bytes.subarray(offset, offset + size);
}

// html5ever 0.26.0's active-formatting rule removes the oldest of three
// equivalent entries after the last marker, without removing its DOM node.
const cases = [
  ...[3, 4, 5].map(count => ({
    input: `<p>${"<b>".repeat(count)}X</p>Y`,
    body: `<p>${"<b>".repeat(count)}X${"</b>".repeat(count)}</p><b><b><b>Y</b></b></b>`
  })),
  {
    input: '<p><b title="a"><b title="b"><b title="c"><b title="d">X</p>Y',
    body: '<p><b title="a"><b title="b"><b title="c"><b title="d">X</b></b></b></b></p><b title="a"><b title="b"><b title="c"><b title="d">Y</b></b></b></b>'
  },
  {
    input: '<p><b title="x"><b lang="x"><b title="x"><b title="x">X</p>Y',
    body: '<p><b title="x"><b lang="x"><b title="x"><b title="x">X</b></b></b></b></p><b title="x"><b lang="x"><b title="x"><b title="x">Y</b></b></b></b>'
  },
  {
    input: '<p><b title="x" lang="en"><b lang="en" title="x"><b lang="en" title="x"><b lang="en" title="x">X</p>Y',
    body: '<p><b title="x" lang="en"><b lang="en" title="x"><b lang="en" title="x"><b lang="en" title="x">X</b></b></b></b></p><b lang="en" title="x"><b lang="en" title="x"><b lang="en" title="x">Y</b></b></b>'
  },
  {
    input: '<p><b><i><b><b><b>X</p>Y',
    body: '<p><b><i><b><b><b>X</b></b></b></i></b></p><i><b><b><b>Y</b></b></b></i>'
  },
  {
    input: '<div><b><b><b><table><tr><td><p><b><b><b><b>X</p>Y</td></tr></table></div>Z',
    body: '<div><b><b><b><table><tbody><tr><td><p><b><b><b><b>X</b></b></b></b></p><b><b><b>Y</b></b></b></td></tr></tbody></table></b></b></b></div><b><b><b>Z</b></b></b>'
  }
];

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} retains three equivalent formatting entries per marker`, async () => {
    for (const fixture of cases) {
      const expected = `<body>${fixture.body}</body>\n`;
      if (implementation === "sync") {
        assert.equal(evalSyncHtmlq(encoder.encode(fixture.input), ["body"]), expected, fixture.input);
        continue;
      }
      for (const size of [1, fixture.input.length]) {
        let output = "";
        const signal = new AbortController().signal;
        if (implementation === "async") {
          for await (const bytes of htmlqBytes(chunks(fixture.input, size), ["body"], { signal }))
            output += decoder.decode(bytes);
        } else {
          const fs = createMemoryFuseFileSystem();
          const result = await htmlq({
            command: "htmlq", args: [], cwd: "/", env: {}, fs, signal,
            stdin: chunks(fixture.input, size),
            stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
            stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
          } as unknown as CommandContext, { argv: ["body"] });
          assert.equal(result.exitCode, 0);
          assert.deepEqual(await readFuseDirectory(fs, "/"), []);
        }
        assert.equal(output, expected, fixture.input);
      }
    }
  });
}

for (const implementation of ["memory", "stored"] as const) {
  test(`${implementation} formatting comparisons and reconstruction honor budgets and cleanup`, async t => {
    let closed = 0;
    const close = PagedStorage.prototype.close;
    t.mock.method(PagedStorage.prototype, "close", async function (this: PagedStorage) {
      await close.call(this);
      closed++;
    });
    const run = async (input: string, limits: Partial<HtmlLimits> = {}, abort = false) => {
      const closedBefore = closed, controller = new AbortController();
      const options: HtmlOptions = { signal: controller.signal, limits };
      const budget = new HtmlBudget(options);
      const fs = createMemoryFuseFileSystem();
      let returned = 0, consumed = 0, opened = 0, released = 0;
      const guarded = { ...fs,
        async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
          opened++;
          return fs.createAnonymous!(...args);
        },
        async release(...args: Parameters<typeof fs.release>) {
          released++;
          return fs.release(...args);
        }
      };
      const source = (async function* () {
        try {
          for await (const bytes of chunks(input, 1)) {
            consumed++;
            if (abort && consumed === input.indexOf("X")) controller.abort(new Error("cancel formatting"));
            yield bytes;
          }
        } finally { returned++; }
      })();
      let output = "", error: unknown, accounting;
      try {
        if (implementation === "memory") {
          const root = await parseHtml(source, options);
          output = serializeHtml(root, options);
          accounting = budget.snapshot();
        } else {
          const result = await htmlq({
            command: "htmlq", args: [], cwd: "/", env: {}, fs: guarded,
            signal: controller.signal, stdin: source,
            stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
            stderr: { async write() {} }
          } as unknown as CommandContext, { argv: ["body"], limits });
          error = result.error;
          accounting = result.accounting;
          assert.equal(result.exitCode, error ? 1 : 0);
        }
      } catch (caught) { error = caught; }
      assert.equal(returned, 1);
      assert.equal(released, opened);
      assert.equal(closed - closedBefore, implementation === "stored" ? 1 : 0);
      assert.deepEqual(await readFuseDirectory(fs, "/"), []);
      return { output, error, accounting, consumed };
    };
    for (const count of [4, 5]) {
      const input = `<p>${'<b title="x">'.repeat(count)}X</p>Y`;
      const measured = await run(input);
      assert.equal(measured.error, undefined);
      assert.equal(measured.accounting!.nodes, count + 10); // document/html/head/body/p, X/Y, three clones
      assert.equal(measured.accounting!.attributes, count + 3);
      for (const resource of ["nodes", "attributes", "retainedBytes", "work"] as const) {
        const limit = measured.accounting![resource];
        const exact = await run(input, { [resource]: limit });
        assert.equal(exact.error, undefined, resource);
        assert.equal(exact.output, measured.output, resource);
        const below = await run(input, { [resource]: limit - 1 });
        assert.equal((below.error as { code: string }).code, "E_LIMIT", resource);
        assert.equal((below.error as { resource: string }).resource, resource);
      }
      const cancelled = await run(input, {}, true);
      assert.ok(cancelled.error);
      assert.ok(cancelled.consumed < input.length);
    }
    // Same token/node sizes: matching the first attribute requires comparing
    // the second too, and must consume more work than an early mismatch.
    const equal = await run('<p><b a="x" z="v"><b a="x" z="v">X');
    const unequal = await run('<p><b a="x" z="v"><b a="y" z="v">X');
    assert.equal(equal.error, undefined);
    assert.equal(unequal.error, undefined);
    assert.ok(equal.accounting!.work > unequal.accounting!.work);
  });
}
