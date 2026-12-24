import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { StoredXmlDocument } from "safe-bash-xml-engine/stored-document";
import { createXmllintCommand, type XmllintCommandsOptions } from "./index.js";

async function run(xml: string, query = "count(//item)", options: XmllintCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  let output = "", errors = "";
  const result = await createXmllintCommand(options).execute({
    ...createCommandArguments(["--xpath", query]), command: "xmllint", cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, stdin: toByteSource(xml),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    ...overrides
  });
  return { ...result, output, errors };
}

for (const stored of [false, true]) {
  const prefix = stored ? `<!--${"x".repeat(256 * 1024)}-->` : "";
  test(`descendant count validates without storing a query tree (large=${stored})`, async t => {
    const parse = t.mock.method(StoredXmlDocument, "parse");
    const result = await run(prefix + '<item><item id="1">text</item><group><item/></group></item>');
    assert.deepEqual(result, { exitCode: 0, output: "3\n", errors: "" });
    assert.equal(parse.mock.callCount(), 0);
  });
  test(`descendant count rejects malformed trailing XML before output (large=${stored})`, async () => {
    const result = await run(prefix + "<r><item/></r><extra/>");
    assert.equal(result.exitCode, 4);
    assert.equal(result.output, "");
  });
  for (const limits of [{ maxResults: 1 }, { maxNodes: 2 }, { maxDepth: 1 }, { maxOutputBytes: 1 }, { maxInputBytes: 16 }])
    test(`descendant count preserves ${JSON.stringify(limits)} (large=${stored})`, async () => {
      assert.equal((await run(prefix + "<r><item/><item/></r>", "count(//item)", { limits })).exitCode, 5);
    });
}

for (const [query, output] of [
  ["count(//item)", "2\n"], ["count(//*)", "5\n"],
  ["count(//p:item)", ""], ["count(//item[1])", "1\n"],
  ["count(//item | //p:item)", ""], ["count(//item) + 1", "3\n"],
] as const) test(`descendant count keeps namespace and expression semantics: ${query}`, async () => {
  const result = await run('<r xmlns:p="urn:p"><item/><p:item/><group xmlns="urn:default"/><item/></r>', query);
  assert.equal(result.exitCode, query.includes("p:item") ? 10 : 0, result.errors);
  assert.equal(result.output, output);
});

test("descendant count cancels streamed input and releases memory", async () => {
  const controller = new AbortController(), reason = new Error("cancel count");
  let live = 0, closed = false;
  await assert.rejects(run("", "count(//item)", {}, {
    signal: controller.signal,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        yield new TextEncoder().encode(`<r><!--${"x".repeat(256 * 1024)}-->`);
        yield new TextEncoder().encode("<item/>");
        controller.abort(reason);
        yield new TextEncoder().encode("</r>");
      } finally { closed = true; }
    } }
  }), error => error === reason);
  assert.equal(closed, true);
  assert.equal(live, 0);
});

for (const maxSteps of [1, 10000]) test(`descendant count preserves finite work limits (${maxSteps})`, async () => {
  const result = await run("<r><item/><item/></r>", "count(//item)", { limits: { maxSteps } });
  assert.equal(result.exitCode, maxSteps === 1 ? 5 : 0, result.errors);
  assert.equal(result.output, maxSteps === 1 ? "" : "2\n");
});

test("descendant count handles fragmented names and namespace URIs", async () => {
  const name = "item".repeat(1024);
  const result = await run(`<r xmlns="urn:${"x".repeat(4096)}"><item/><${name}/><item xmlns=""/></r>`);
  assert.deepEqual(result, { exitCode: 0, output: "1\n", errors: "" });
});
