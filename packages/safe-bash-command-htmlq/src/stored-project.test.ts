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
