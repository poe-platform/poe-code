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
const input = "<nobr>A<nobr>B</nobr>C";

async function* chunks(value: string, size: number) {
  const bytes = encoder.encode(value);
  for (let offset = 0; offset < bytes.length; offset += size)
    yield bytes.subarray(offset, offset + size);
}

for (const implementation of ["memory", "stored"] as const) {
  test(`${implementation} nobr recovery preserves exact limits and releases input and storage`, async t => {
    let storageClosed = 0;
    const close = PagedStorage.prototype.close;
    t.mock.method(PagedStorage.prototype, "close", async function (this: PagedStorage) {
      await close.call(this);
      storageClosed++;
    });
    for (const fixture of [cases[0]!, cases[3]!]) {
      for (const size of [1, fixture.input.length]) {
        const run = async (limits: Partial<HtmlLimits> = {}, abort = false) => {
          const closedBefore = storageClosed;
          const controller = new AbortController();
          const options: HtmlOptions = { signal: controller.signal, limits };
          const budget = new HtmlBudget(options);
          let returned = 0, consumed = 0, released = 0, opened = 0;
          const fs = createMemoryFuseFileSystem();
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
              for await (const bytes of chunks(fixture.input, size)) {
                consumed += bytes.length;
                if (abort && consumed >= fixture.input.indexOf("<nobr>", 1) + 6)
                  controller.abort(new Error("cancel nobr recovery"));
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
              } as unknown as CommandContext, { argv: ["nobr", "-t"], limits });
              error = result.error;
              assert.equal(result.exitCode, error ? 1 : 0);
              accounting = result.accounting;
            }
          } catch (caught) { error = caught; }
          assert.equal(returned, consumed > 0 ? 1 : 0);
          assert.equal(released, opened);
          assert.equal(storageClosed - closedBefore, implementation === "stored" ? 1 : 0);
          assert.deepEqual(await readFuseDirectory(fs, "/"), []);
          return { output, error, accounting, consumed };
        };
        const measured = await run();
        assert.equal(measured.error, undefined);
        assert.equal(measured.output, implementation === "memory"
          ? `<html><head></head><body>${fixture.body}</body></html>` : fixture.text);
        t.diagnostic(`${fixture.input}, chunk=${size}: ${JSON.stringify(measured.accounting)}`);
        for (const resource of Object.keys(measured.accounting!) as (keyof HtmlLimits)[]) {
          const limit = measured.accounting![resource];
          const exact = await run({ [resource]: limit });
          assert.equal(exact.error, undefined, resource);
          assert.equal(exact.output, measured.output, resource);
          if (limit === 0) continue;
          const below = await run({ [resource]: limit - 1 });
          assert.ok(below.error, resource);
          assert.equal((below.error as { code: string }).code, "E_LIMIT", resource);
          assert.equal((below.error as { resource: string }).resource, resource);
        }
        const early = await run({ nodes: 5 });
        assert.equal((early.error as { code: string }).code, "E_LIMIT");
        if (size === 1) assert.ok(early.consumed < fixture.input.length);
        const cancelled = await run({}, true);
        assert.ok(cancelled.error);
        if (size === 1) assert.ok(cancelled.consumed < fixture.input.length);
        assert.equal((cancelled.error as { code?: string; message: string })[implementation === "memory" ? "code" : "message"],
          implementation === "memory" ? "E_CANCELLED" : "cancel nobr recovery");
      }
    }
  });
}

// html5ever 0.26.0 reconstructs formatting, adopts an in-scope nobr, then
// reconstructs again before inserting the new nobr.
const cases = [
  { input, selector: "nobr", text: "A\nB\n", body: "<nobr>A</nobr><nobr>B</nobr>C" },
  { input: "<nobr>A</nobr>C", selector: "nobr", text: "A\n", body: "<nobr>A</nobr>C" },
  { input: "<b>A<b>B</b>C", selector: "b", text: "ABC\nB\n", body: "<b>A<b>B</b>C</b>" },
  {
    input: '<nobr>A<b title="x">B<nobr>C</nobr>D', selector: "nobr", text: "AB\nC\n",
    body: '<nobr>A<b title="x">B</b></nobr><b title="x"><nobr>C</nobr>D</b>'
  },
  {
    input: "<nobr>A<table><tr><td><nobr>B</nobr>C</td></tr></table>D", selector: "nobr", text: "ABCD\nB\n",
    body: "<nobr>A<table><tbody><tr><td><nobr>B</nobr>C</td></tr></tbody></table>D</nobr>"
  }
];

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} nobr openers close only an in-scope nobr and reconstruct formatting`, async () => {
    for (const fixture of cases) {
      for (const [argv, expected] of [
        [[fixture.selector, "-t"], fixture.text],
        [["body"], `<body>${fixture.body}</body>\n`]
      ] as const) {
        if (implementation === "sync") {
          assert.equal(evalSyncHtmlq(encoder.encode(fixture.input), argv), expected, fixture.input);
          continue;
        }
        for (const size of [1, fixture.input.length]) {
          let output = "";
          const signal = new AbortController().signal;
          if (implementation === "async") {
            for await (const bytes of htmlqBytes(chunks(fixture.input, size), argv, { signal }))
              output += decoder.decode(bytes);
          } else {
            const fs = createMemoryFuseFileSystem();
            const result = await htmlq({
              command: "htmlq", args: [], cwd: "/", env: {}, fs, signal,
              stdin: chunks(fixture.input, size),
              stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
              stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
            } as unknown as CommandContext, { argv });
            assert.equal(result.exitCode, 0);
            assert.deepEqual(await readFuseDirectory(fs, "/"), []);
          }
          assert.equal(output, expected, fixture.input);
        }
      }
    }
  });
}
