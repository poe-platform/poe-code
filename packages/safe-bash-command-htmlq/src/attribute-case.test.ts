import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { TextStore } from "safe-bash-command-html-to-markdown/stored-text";
import { HtmlBudget, type HtmlOptions } from "./contracts.js";
import { DocumentStore } from "./document-store.js";
import { createHtmlqCommand, evalSyncHtmlq, htmlqBytes } from "./index.js";
import { SelectorParser, selectHtml } from "./selectors.js";
import { parseStoredHtml } from "./stored-parser.js";
import { selectStoredHtml } from "./stored-selectors.js";
import { parseHtmlSync } from "./tree.js";

const options = (): HtmlOptions => ({ signal: new AbortController().signal });
const input = '<p lang="EN"></p><svg lang="EN"></svg><math lang="EN"></math>';
async function* source() { yield new TextEncoder().encode(input); }
// selectors 0.22.0 defaults apply only to HTML elements; explicit flags override them.
const cases = [
  ["[lang=en]", 1], ["[lang=en i]", 3], ["[lang=en s]", 0],
  ["svg[lang=en]", 0], ["svg[lang=en i]", 1], ["svg[lang=en s]", 0],
  ["math[lang=en]", 0], ["math[lang=en i]", 1], ["math[lang=en s]", 0],
  ["[lang=EN s]", 3], ["[lang|=en]", 1], ["[lang~=en]", 1],
  ["[lang^=e]", 1], ["[lang$=n]", 1], ["[lang*=e]", 1],
  ["[lang^=e i]", 3], ["[lang$=n i]", 3], ["[lang*=e i]", 3],
  ["[lang|=en i]", 3], ["[lang~=en i]", 3], ["[lang]", 3],
  ["[LANG=en]", 1], ["[*|lang=en]", 1], ["[*|lang=en i]", 3]
] as const;

test("in-memory attribute case defaults depend on the element namespace", () => {
  const root = parseHtmlSync(input, options());
  for (const [selector, count] of cases)
    assert.equal([...selectHtml(root, selector, options())].length, count, selector);
});

test("stored attribute case defaults depend on the element namespace", async () => {
  const fs = createMemoryFuseFileSystem(), settings = options();
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, ...settings }, 2);
  const tree = new DocumentStore(storage), text = new TextStore(storage);
  try {
    const root = await parseStoredHtml(source(), tree, text, storage, settings);
    for (const [selector, expected] of cases) {
      let count = 0;
      for await (const ignored of selectStoredHtml(root, selector, tree, text, storage, options())) count++;
      assert.equal(count, expected, selector);
    }
  } finally { await storage.close(); }
});

test("public htmlq entry points retain HTML defaults and explicit foreign case flags", async () => {
  for (const [selector, expected] of [
    ["svg[lang=en]", ""], ["math[lang=en]", ""],
    ["svg[lang=en i]", '<svg lang="EN"></svg>\n'],
    ["[lang=en]", '<p lang="EN"></p>\n']
  ] as const) {
    const args = [selector];
    assert.equal(evalSyncHtmlq(new TextEncoder().encode(input), args), expected);
    let output = "";
    for await (const bytes of htmlqBytes(source(), args, options())) output += new TextDecoder().decode(bytes);
    assert.equal(output, expected);
    output = "";
    const fs = createMemoryFuseFileSystem(), carrier = createCommandArguments(args);
    const result = await createHtmlqCommand().execute({
      command: "htmlq", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs,
      ...options(), stdin: source(),
      stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
    } as unknown as CommandContext);
    assert.equal(result.exitCode, 0);
    assert.equal(output, expected);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
});

for (const implementation of ["memory", "stored"] as const) {
  test(`${implementation} case matching retains budget boundaries and cancellation`, async () => {
    const fs = createMemoryFuseFileSystem(), settings = options();
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, ...settings }, 2);
    const tree = new DocumentStore(storage), text = new TextStore(storage);
    try {
      const root = parseHtmlSync(input, options());
      const stored = await parseStoredHtml(source(), tree, text, storage, settings);
      const select = (selector: string, opts: HtmlOptions) => implementation === "memory"
        ? selectHtml(root, selector, opts)
        : selectStoredHtml(stored, selector, tree, text, storage, opts);
      const selector = "[lang=en i]", measuredOptions = options(), budget = new HtmlBudget(measuredOptions);
      for await (const ignored of select(selector, measuredOptions)) { /* measure the full traversal */ }
      const measured = budget.snapshot();
      for (const resource of ["work", "tokenBytes", "retainedBytes", "depth"] as const) {
        let count = 0;
        for await (const ignored of select(selector, { ...options(), limits: { [resource]: measured[resource] } })) count++;
        assert.equal(count, 3, resource);
        await assert.rejects(async () => {
          for await (const ignored of select(selector, { ...options(), limits: { [resource]: measured[resource] - 1 } })) { /* exhaust traversal */ }
        }, { code: "E_LIMIT", resource });
      }
      const controller = new AbortController(), iterator = select(selector, { signal: controller.signal });
      assert.equal((await iterator.next()).done, false);
      controller.abort();
      await assert.rejects(async () => iterator.next(), { code: "E_CANCELLED" });
      const partial = "p, svg[lang=en i]", compiled = new HtmlBudget(options());
      new SelectorParser(partial, compiled).list();
      assert.throws(() => select(partial, { ...options(), limits: { work: compiled.snapshot().work - 1 } }), { code: "E_LIMIT", resource: "work" });
      assert.throws(() => select(selector, { signal: AbortSignal.abort() }), { code: "E_CANCELLED" });
    } finally { await storage.close(); }
  });
}
