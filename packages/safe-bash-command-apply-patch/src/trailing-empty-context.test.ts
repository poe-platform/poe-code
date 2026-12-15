import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { fixture, run } from "./helpers.test-support.js";
import { createApplyPatchCommands } from "./index.js";
import { contents } from "./matcher.js";
import { settings } from "./options.js";
import { parse } from "./parser.js";
import { Work } from "./shared.js";
import { storedContents } from "./stored-matcher.js";

// Recorded contract: openai/codex c780fc5aa5358f44523dd1bad76a834718f46066,
// file_update.rs retries once without the final empty old/new line.
for (const [name, original, body, expected] of [
  ["trailing context sentinel", "old\n", "-old\n+new\n ", "new\n"],
  ["explicit EOF", "old\n", "-old\n+new\n \n*** End of File", "new\n"],
  ["ordinary replacement", "old\n", "-old\n+new", "new\n"],
  ["real blank context", "old\n\n", "-old\n+new\n ", "new\n\n"],
  ["full match priority", "old\nnext\nold\n\n", "-old\n+new\n ", "old\nnext\nnew\n\n"],
  ["separate old and new sentinels", "old\n", "-old\n-\n+new\n+", "new\n"],
  ["old sentinel with retained new blank", "old\n", "-old\n \n+new", "\nnew\n"],
  ["empty pattern after retry", "", " \n+new", "\nnew\n"],
  ["empty EOF pattern uses search start", "old\n", " \n+new\n*** End of File", "\nnew\nold\n"],
  ["CRLF", "old\r\n", "-old\n+new\n ", "new\r\n"],
  ["unterminated file", "old", "-old\n+new\n ", "new\n"],
  ["two missing blanks", "old\n", "-old\n+new\n \n ", undefined],
  ["nonempty whitespace context", "old\n", "-old\n+new\n  ", undefined],
  ["wrong old text", "other\n", "-old\n+new\n ", undefined],
] as const) {
  for (const matcher of [contents, storedContents]) test(`${matcher.name}: ${name}`, async () => {
    const fs = await fixture();
    const work = new Work({ command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal }, settings({}));
    const input = new TextEncoder().encode(original);
    const document = new IndexedDocument(work);
    let output: Uint8Array | IndexedDocument | undefined;
    try {
      const [file] = await parse(`*** Begin Patch\n*** Update File: file.txt\n@@\n${body}\n*** End Patch\n`, work);
      await document.load(toByteSource(input));
      const result = matcher === contents ? contents(file!, input, work) : storedContents(file!, document, work);
      if (expected === undefined) await assert.rejects(result, /expected context not found/);
      else {
        output = await result;
        const bytes = output instanceof IndexedDocument ? await collectBytes(output.range(0, output.size), {}) : output;
        assert.equal(new TextDecoder().decode(bytes), expected);
      }
    } finally {
      if (output instanceof IndexedDocument) await output.close();
      await document.close();
      work.close();
    }
  });
}

test("apply_patch retries trailing empty context through the stored parser", async () => {
  const fs = await fixture({ "file.txt": "old\n" });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: "*** Begin Patch\n*** Update File: file.txt\n@@\n-old\n+new\n \n*** End Patch\n" });
  assert.deepEqual(result, { exitCode: 0, stdout: "Success. Updated the following files:\nM file.txt\n", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file.txt")), "new\n");
});

test("unmatched retry leaves every target unchanged", async () => {
  const fs = await fixture({ "first.txt": "old\n", "second.txt": "other\n" });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: "*** Begin Patch\n*** Update File: first.txt\n@@\n-old\n+new\n \n*** Update File: second.txt\n@@\n-old\n+new\n \n*** End Patch\n" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /expected context not found/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/first.txt")), "old\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/second.txt")), "other\n");
});
