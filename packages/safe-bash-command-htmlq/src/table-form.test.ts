import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { evalSyncHtmlq, htmlq, htmlqBytes, type HtmlLimits } from "./index.js";

import { PagedStorage } from "@poe-code/safe-fs/storage";
import { TextStore } from "safe-bash-command-html-to-markdown/stored-text";
import { DocumentStore } from "./document-store.js";
import { parseStoredHtml } from "./stored-parser.js";
import { serializeStoredHtml } from "./stored-serializer.js";
import { selectStoredHtml } from "./stored-selectors.js";
import { HtmlBudget, type HtmlOptions } from "./contracts.js";
import { parseHtml, parseHtmlSync } from "./tree.js";
import { selectHtml } from "./selectors.js";
import { serializeHtml } from "./serializer.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();

async function* source(input: string, width: number) {
  const bytes = encoder.encode(input);
  for (let offset = 0; offset < bytes.length; offset += width)
    yield bytes.subarray(offset, offset + width);
}

async function command(input: AsyncIterable<Uint8Array>, limits?: Partial<HtmlLimits>, signal = new AbortController().signal) {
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
    signal, stdin: input,
    stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
    stderr: { async write() {} }
  } as unknown as CommandContext, { argv: ["body"], ...(limits ? { limits } : {}) });
  assert.equal(released, opened, "release temporary handles");
  assert.deepEqual(await readFuseDirectory(fs, "/"), [], "release temporary storage");
  return { ...result, output };
}

// html5ever 0.26.0 InTable inserts/pops form but keeps the form pointer.
// A template or an existing form pointer makes this start tag a no-op.
const cases = [
  ['<table><form><tr><td>A</table>B', '<table><form></form><tbody><tr><td>A</td></tr></tbody></table>B'],
  ['<table><form id=a><form id=b><tr><td>A</table><form id=c>B', '<table><form id="a"></form><tbody><tr><td>A</td></tr></tbody></table>B'],
  ['<table><form id=a></form><form id=b><tr><td>A</table>B', '<table><form id="a"></form><form id="b"></form><tbody><tr><td>A</td></tr></tbody></table>B'],
  ['<form id=outer><table><form id=inner><tr><td>A</table>B</form>', '<form id="outer"><table><tbody><tr><td>A</td></tr></tbody></table>B</form>'],
  ['<table><tbody><form><tr><td>A</table>B', '<table><tbody><form></form><tr><td>A</td></tr></tbody></table>B'],
  ['<table><tr><form><td>A</table>B', '<table><tbody><tr><form></form><td>A</td></tr></tbody></table>B'],
  ['<body><template><table><form><tr><td>A</table></template>B', '<template></template>B'],
  ['<form><form>A</form>B', '<form>A</form>B'],
  ['<table><tr><td><form>A</form>B</table>', '<table><tbody><tr><td><form>A</form>B</td></tr></tbody></table>'],
  ['<body><template><form>A</form></template><form>B</form>', '<template></template><form>B</form>']
] as const;

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} table forms stay empty and preserve form pointers`, async () => {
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
          const result = await command(source(input, width));
          assert.equal(result.exitCode, 0);
          output = result.output;
        }
        assert.equal(output, expected, input);
      }
    }
  });
}

for (const [input, expected] of [
  ['<body><template><table><form><tr><td>A</table></template>', '<table><tbody><tr><td>A</td></tr></tbody></table>'],
  ['<body><template><form>A</form></template>', '<form>A</form>'],
  ['<body><form><template><table><form><tr><td>A</table></template></form>', '<table><tbody><tr><td>A</td></tr></tbody></table>']
] as const) {
  test(`template form context: ${input}`, async () => {
    const options = { signal: new AbortController().signal };
    const root = parseHtmlSync(input, options);
    const template = [...selectHtml(root, "template", options)][0]!;
    assert.equal(serializeHtml(template.templateContents!, options), expected);
    for (const width of [1, input.length]) {
      const fs = createMemoryFuseFileSystem();
      const storage = new PagedStorage({ fs, cwd: "/", env: {}, ...options });
      const tree = new DocumentStore(storage), text = new TextStore(storage);
      try {
        const document = await parseStoredHtml(source(input, width), tree, text, storage, options);
        let found = 0;
        for await (const selected of selectStoredHtml(document, "template", tree, text, storage, options)) {
          found++;
          let output = "";
          for await (const part of serializeStoredHtml((await tree.read(selected)).templateContents, tree, text, options)) output += part;
          assert.equal(output, expected);
        }
        assert.equal(found, 1);
      } finally { await storage.close(); }
      assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    }
  });
}

for (const implementation of ["memory", "stored"] as const) {
  test(`${implementation} table form limits, cancellation and cleanup`, async t => {
    const input = '<table><form id=f><tr><td>A</table>B';
    for (const width of [1, input.length]) {
      const run = async (limits: Partial<HtmlLimits> = {}, abort = false) => {
        const controller = new AbortController();
        const options: HtmlOptions = { signal: controller.signal, limits };
        const budget = new HtmlBudget(options);
        let consumed = 0, closed = false, output = "", error: unknown, accounting;
        async function* tracked() {
          try {
            for await (const chunk of source(input, width)) {
              consumed += chunk.length;
              if (abort && consumed >= input.indexOf('<tr>')) controller.abort(new Error("cancel table form"));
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
            const result = await command(tracked(), limits, controller.signal);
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
      assert.equal(measured.output, '<body><table><form id="f"></form><tbody><tr><td>A</td></tr></tbody></table>B</body>\n');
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
      const early = await run({ nodes: 5 });
      assert.equal((early.error as { code: string }).code, "E_LIMIT");
      if (width === 1) assert.ok(early.consumed < input.length, "stop reading at failure");
      const cancelled = await run({}, true);
      assert.ok(cancelled.error);
      if (width === 1) assert.ok(cancelled.consumed < input.length, "stop reading at cancellation");
      assert.equal((cancelled.error as { code?: string; message: string })[implementation === "memory" ? "code" : "message"],
        implementation === "memory" ? "E_CANCELLED" : "cancel table form");
    }
  });
}
