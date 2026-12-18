import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { TextStore } from "safe-bash-command-html-to-markdown/stored-text";
import type { CommandContext } from "safe-bash-contracts/command";
import { HtmlBudget } from "./contracts.js";
import { DocumentStore } from "./document-store.js";
import { StoredHtmlTokenizer } from "./stored-tokenizer.js";
import { htmlq } from "./command.js";

for (const value of ["&#65;", '"&#65;"', "'&#65;'"]) {
  for (const limit of [0, 1]) {
    test(`stored attribute ${value} is admitted before decoding with limit ${limit}`, async t => {
      const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
      const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 2);
      const tree = new DocumentStore(storage), text = new TextStore(storage);
      const budget = new HtmlBudget({ signal, limits: { attributes: limit } });
      const writes: number[] = [], builder = text.builder.bind(text);
      t.mock.method(text, "builder", () => {
        const result = builder(), write = result.write.bind(result);
        t.mock.method(result, "write", async (chunk: string) => {
          if (chunk === "A") writes.push(budget.snapshot().attributes);
          await write(chunk);
        });
        return result;
      });
      const attribute = t.mock.method(tree, "attribute");
      const tokenizer = new StoredHtmlTokenizer((async function* () { yield `<p a=${value}>`; })(), budget, tree, text, storage);
      try {
        if (!limit) {
          await assert.rejects(tokenizer.next(), { code: "E_LIMIT", resource: "attributes" });
          assert.deepEqual(writes, [], "rejected values must not be decoded into storage");
          assert.equal(attribute.mock.callCount(), 0);
        } else {
          assert.equal((await tokenizer.next())?.kind, "start");
          assert.deepEqual(writes, [1], "the attribute must already be charged when its value is written");
          assert.equal(attribute.mock.callCount(), 1);
        }
      } finally { await tokenizer.close(); await storage.close(); }
      assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    });
  }
}

test("stored attributes retain first values, exact names and entity rules", async () => {
  const fs = createMemoryFuseFileSystem();
  let output = "";
  const result = await htmlq({
    command: "htmlq", args: [], fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {
      // costarring and liquid collide in the stored name hash; names still differ.
      for (const c of '<p A=&#65; a="&#66;" costarring=&#x43; liquid=&#68; title="&amp;x &notit;" empty>')
        yield new TextEncoder().encode(c);
    })(),
    stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } }
  } as unknown as CommandContext, { selector: "p", limits: { attributes: 5 } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.accounting.attributes, 5);
  assert.equal(output, '<p a="A" costarring="C" liquid="D" title="&amp;x &amp;notit;" empty=""></p>\n');
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const failure of ["limit", "cancel"] as const) {
  test(`attribute ${failure} closes the source and stored command storage`, async t => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error("cancel at attribute name");
    let returned = false;
    if (failure === "cancel") {
      const builder = TextStore.prototype.builder;
      t.mock.method(TextStore.prototype, "builder", function (this: TextStore) {
        const result = builder.call(this), write = result.write.bind(result);
        t.mock.method(result, "write", async (chunk: string) => {
          await write(chunk);
          if (chunk === "a") controller.abort(reason);
        });
        return result;
      });
    }
    const pending = htmlq({
      command: "htmlq", args: [], fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {
        try { yield new TextEncoder().encode("<p a=&#65;>"); assert.fail("read past failed attribute"); }
        finally { returned = true; }
      })(),
      stdout: { async write() { assert.fail("output after attribute failure"); } },
      stderr: { async write() {} }
    } as unknown as CommandContext, { selector: "p", limits: { attributes: failure === "limit" ? 0 : 1 } });
    if (failure === "cancel") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, 1);
      assert.equal(result.error?.code, "E_LIMIT");
      assert.equal(result.error?.resource, "attributes");
    }
    assert.equal(returned, true);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}
