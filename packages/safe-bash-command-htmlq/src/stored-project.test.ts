import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { DocumentStore } from "./document-store.js";
import { parseHtmlqArguments } from "./arguments.js";
import { HtmlBudget, invocationOptions } from "./contracts.js";
import { projectStoredHtmlq } from "./stored-project.js";

for (const ignoreWhitespace of [false, true]) {
  test(`text projection reuses descendant records across siblings and ancestors (${ignoreWhitespace})`, async t => {
    const signal = new AbortController().signal;
    const storage = new PagedStorage({ fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal });
    const options = invocationOptions({ signal });
    const args = parseHtmlqArguments(["-t", ...(ignoreWhitespace ? ["-w"] : []), "main"], options);
    const source = (async function* () {
      yield new TextEncoder().encode("<main>A<i>B<b>C</b>D</i> <em></em>E<!--hidden--><template>hidden</template></main><p>outside</p>");
    })();
    const output = projectStoredHtmlq(source, args, options, storage);
    try {
      assert.equal(new TextDecoder().decode((await output.next()).value), "A");
      const read = DocumentStore.prototype.read;
      let reads = 0;
      t.mock.method(DocumentStore.prototype, "read", function (this: DocumentStore, id: number) {
        reads++;
        assert.ok(this.residentNodes <= 512);
        return read.call(this, id);
      });
      let text = "A";
      // Stop at the selected root's final newline, before selector traversal resumes.
      const expected = ignoreWhitespace ? "A\nB\nC\nD\nE\n\n" : "ABCD E\n";
      while (text.length < expected.length) {
        const next = await output.next();
        assert.equal(next.done, false);
        text += new TextDecoder().decode(next.value);
      }
      assert.equal(text, expected);
      assert.ok(reads <= 14, `Projection reread descendant metadata: ${reads} reads`);
      assert.equal((await output.next()).done, true);
      assert.equal(new HtmlBudget(options).snapshot().outputBytes, expected.length);
    } finally {
      await output.return(undefined);
      await storage.close();
    }
  });
}

for (const limits of [undefined, { work: 100000, retainedBytes: 100000, outputBytes: 1000 }]) {
  test(`short output chunks batch admitted accounting (${limits ? "finite" : "unlimited"})`, async t => {
    const signal = new AbortController().signal;
    const storage = new PagedStorage({ fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal });
    const options = invocationOptions({ signal, ...(limits ? { limits } : {}) });
    const args = parseHtmlqArguments(["-t", "main"], options);
    const value = "é😀".repeat(100);
    const source = (async function* () { yield new TextEncoder().encode(`<main>A<b>${value}</b></main>`); })();
    const output = projectStoredHtmlq(source, args, options, storage);
    try {
      assert.equal(new TextDecoder().decode((await output.next()).value), "A");
      const budget = new HtmlBudget(options), before = budget.snapshot();
      const charge = HtmlBudget.prototype.charge;
      let charges = 0;
      t.mock.method(HtmlBudget.prototype, "charge", function (this: HtmlBudget, ...args: Parameters<typeof charge>) {
        charges++;
        return charge.apply(this, args);
      });
      assert.equal(new TextDecoder().decode((await output.next()).value), value);
      const after = budget.snapshot();
      assert.equal(after.work - before.work, 502);
      assert.equal(after.retainedBytes - before.retainedBytes, 1500);
      assert.equal(after.outputBytes - before.outputBytes, 600);
      assert.ok(charges <= 8, `Short projection made ${charges} accounting calls`);
    } finally {
      await output.return(undefined);
      await storage.close();
    }
  });
}
