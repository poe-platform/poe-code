import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { TextStore } from "safe-bash-command-html-to-markdown/stored-text";
import type { CommandContext } from "safe-bash-contracts/command";
import { htmlq } from "./command.js";
import { htmlqBytes } from "./behavior.js";
import { evalSyncHtmlq } from "./sync.js";
import { HtmlBudget, type HtmlLimits, type HtmlOptions } from "./contracts.js";
import { DocumentStore } from "./document-store.js";
import { parseHtml, parseHtmlSync } from "./tree.js";
import { serializeHtml } from "./serializer.js";
import { parseStoredHtml } from "./stored-parser.js";
import { serializeStoredHtml } from "./stored-serializer.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const input = "<html><head></head><body>A</body><!--B--></html><!--C-->";
const selected = "<html><head></head><body>A</body><!--B--></html>";

async function* chunks(value: string, size: number) {
  const bytes = encoder.encode(value);
  for (let offset = 0; offset < bytes.length; offset += size)
    yield bytes.subarray(offset, offset + size);
}

// Recorded HTML5 AfterBody / AfterAfterBody rules from html5ever 0.26.0.
const cases = [
  [input, `${selected}<!--C-->`],
  ["<!--before--><html><head><!--head--></head><body><!--inside-->A</body><!--after--></html><!--last-->",
    "<!--before--><html><head><!--head--></head><body><!--inside-->A</body><!--after--></html><!--last-->"],
  ["<body>A</body> \n<!--B--></html>\t<!--C-->",
    "<html><head></head><body>A \n\t</body><!--B--></html><!--C-->"],
  ["<body>A</body><!--B-->X<!--inside--></html><!--C-->",
    "<html><head></head><body>AX<!--inside--></body><!--B--></html><!--C-->"],
  ["<body>A</body></html><!--C-->X<!--inside--></body><!--B-->",
    "<html><head></head><body>AX<!--inside--></body><!--B--></html><!--C-->"],
  ["<body><div>A</body><!--B-->X<!--inside--></html><!--C-->",
    "<html><head></head><body><div>AX<!--inside--></div></body><!--B--></html><!--C-->"],
  ["<body>A</html><!--C--><p>B</p><!--inside-->",
    "<html><head></head><body>A<p>B</p><!--inside--></body></html><!--C-->"],
  ["<body>A</body><html lang=en><!--B--></html><!--C-->",
    '<html lang="en"><head></head><body>A</body><!--B--></html><!--C-->'],
  ["<body><table><tr><td>A</body><!--inside--></td></tr></table><!--body-->",
    "<html><head></head><body><table><tbody><tr><td>A<!--inside--></td></tr></tbody></table><!--body--></body></html>"],
  ["<body>A<!--inside-->", "<html><head></head><body>A<!--inside--></body></html>"]
] as const;

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} places comments at their HTML5 document parents`, async () => {
    for (const [source, expected] of cases) {
      for (const size of implementation === "sync" ? [source.length] : [1, source.length]) {
        const options = { signal: new AbortController().signal };
        if (implementation !== "stored") {
          const root = implementation === "sync" ? parseHtmlSync(source, options)
            : await parseHtml(chunks(source, size), options);
          assert.equal(serializeHtml(root, options), expected, source);
          continue;
        }
        const fs = createMemoryFuseFileSystem();
        const storage = new PagedStorage({ fs, cwd: "/", env: {}, ...options }, 2);
        try {
          const tree = new DocumentStore(storage), text = new TextStore(storage);
          const root = await parseStoredHtml(chunks(source, size), tree, text, storage, options);
          let output = "";
          for await (const piece of serializeStoredHtml(root, tree, text, options)) output += piece;
          assert.equal(output, expected, source);
        } finally { await storage.close(); }
        assert.deepEqual(await readFuseDirectory(fs, "/"), []);
      }
    }
  });
}

test("sync and async html selection excludes document-level comments", async () => {
  assert.equal(evalSyncHtmlq(encoder.encode(input), ["html"]), `${selected}\n`);
  for (const size of [1, input.length]) {
    let output = "";
    for await (const bytes of htmlqBytes(chunks(input, size), ["html"], { signal: new AbortController().signal }))
      output += decoder.decode(bytes);
    assert.equal(output, `${selected}\n`);
  }
});

for (const implementation of ["memory", "stored"] as const) {
  test(`${implementation} trailing comments preserve budgets, cancellation and cleanup`, async t => {
    let storageClosed = 0;
    const close = PagedStorage.prototype.close;
    t.mock.method(PagedStorage.prototype, "close", async function (this: PagedStorage) {
      await close.call(this);
      storageClosed++;
    });
    for (const size of [1, input.length]) {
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
            for await (const bytes of chunks(input, size)) {
              consumed += bytes.length;
              if (abort && consumed >= input.indexOf("<!--B-->") + 8)
                controller.abort(new Error("cancel trailing comment"));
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
            } as unknown as CommandContext, { argv: ["html"], limits });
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
      assert.equal(measured.output, implementation === "memory" ? `${selected}<!--C-->` : `${selected}\n`);
      t.diagnostic(`chunk=${size}: ${JSON.stringify(measured.accounting)}`);
      for (const resource of Object.keys(measured.accounting!) as (keyof HtmlLimits)[]) {
        const limit = measured.accounting![resource];
        const exact = await run({ [resource]: limit });
        assert.equal(exact.error, undefined, resource);
        assert.equal(exact.output, measured.output, resource);
        if (limit === 0) continue;
        const below = await run({ [resource]: limit - 1 });
        assert.equal((below.error as { code: string })?.code, "E_LIMIT", resource);
        assert.equal((below.error as { resource: string }).resource, resource);
      }
      const early = await run({ nodes: 5 });
      assert.equal((early.error as { code: string }).code, "E_LIMIT");
      if (size === 1) assert.ok(early.consumed < input.length);
      const cancelled = await run({}, true);
      assert.ok(cancelled.error);
      if (size === 1) assert.ok(cancelled.consumed < input.length);
      assert.equal((cancelled.error as { code?: string; message: string })[implementation === "memory" ? "code" : "message"],
        implementation === "memory" ? "E_CANCELLED" : "cancel trailing comment");
    }
  });
}
