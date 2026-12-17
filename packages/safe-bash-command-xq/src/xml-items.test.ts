import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createXqCommand } from "./index.js";

// Recorded xmltodict mapping used by kislyuk/yq 3.4.3's xq.
for (const [args, input, expected] of [
  [["--xml-force-list", "item", "-c", "."], "<r><item>one</item><other>two</other></r>", '{"r":{"item":["one"],"other":"two"}}\n'],
  [["--xml-force-list=item", "--xml-force-list", "r", "-c", "."], "<r><item/><item>two</item></r>", '{"r":[{"item":[null,"two"]}]}\n'],
  [["--xml-item-depth", "2", "-c", "."], '<r><item id="1"><name>one</name></item><item><name>two</name></item></r>', '{"@id":"1","name":"one"}\n{"name":"two"}\n'],
  [["--xml-item-depth=1", "--xml-force-list", "item", "-c", "."], "<r><item>one</item></r>", '{"item":["one"]}\n'],
  [["--xml-item-depth", "0", "-c", "."], "<r><item>one</item></r>", '{"r":{"item":"one"}}\n'],
  [["--xml-item-depth", "3", "-c", "."], "<r><item/></r>", ""],
  [["--arg", "flag", "--xml-force-list", "-r", "$flag"], "<r/>", "--xml-force-list\n"],
] as const) test(`xq XML options ${args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let output = "", diagnostics = "";
  const result = await createXqCommand().execute({
    command: "xq", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, output, diagnostics }, { exitCode: 0, output: expected, diagnostics: "" });
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const scenario of ["success", "malformed", "halt", "cancel", "sink"] as const) test(`xq emits XML items before requesting more input (${scenario})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("consumer stopped");
  let output = "", diagnostics = "", closed = false;
  const stdin: ByteSource = { async *[Symbol.asyncIterator]() {
    try {
      yield new TextEncoder().encode('<r><item><name>one</name></item>');
      if (scenario === "halt" || scenario === "cancel" || scenario === "sink") assert.fail("must stop before reading the next item");
      assert.equal(output, '{"name":"one"}\n', "first item must be observable before the next read");
      yield new TextEncoder().encode(scenario === "malformed" ? '</wrong>' : '<item><name>two</name></item></r>');
    } finally { closed = true; }
  } };
  const operation = Promise.resolve(createXqCommand().execute({
    command: "xq", args: ["--xml-item-depth", "2", "--unbuffered", "-c", scenario === "halt" ? "halt" : "."],
    cwd: "/", env: {}, fs, signal: controller.signal, stdin,
    stdout: { async write(bytes) {
      output += new TextDecoder().decode(bytes);
      if (scenario === "cancel") controller.abort(failure);
      if (scenario === "sink") throw failure;
    } },
    stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
  }));
  if (scenario === "cancel" || scenario === "sink") await assert.rejects(operation, error => error === failure);
  else {
    const result = await operation;
    assert.equal(result.exitCode, scenario === "malformed" ? 1 : 0, diagnostics);
    assert.equal(output, scenario === "halt" ? "" : scenario === "malformed" ? '{"name":"one"}\n' : '{"name":"one"}\n{"name":"two"}\n');
  }
  assert.equal(closed, true);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const args of [["--xml-force-list"], ["--xml-item-depth"], ["--xml-item-depth", "1.5"], ["--xml-item-depth", "-1"], ["--xml-item-depth", "Infinity"]]) {
  test(`xq rejects invalid XML options before reading input: ${args.join(" ")}`, async () => {
    let reads = 0, diagnostics = "";
    const result = await createXqCommand().execute({
      command: "xq", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: (async function* () { reads++; yield new TextEncoder().encode("<r/>"); })(),
      stdout: { async write() { assert.fail("invalid options must not emit output"); } },
      stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 2, diagnostics);
    assert.equal(reads, 0);
    assert.ok(diagnostics.startsWith("xq: --xml-"), diagnostics);
  });
}


test("xq streams file items through jq slurp and skips missing operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/items.xml", new TextEncoder().encode("<r><item>one</item><item>two</item></r>"));
  const before = await readFuseDirectory(fs, "/");
  let output = "", diagnostics = "";
  const result = await createXqCommand().execute({
    command: "xq", args: ["--xml-item-depth", "2", "-cs", ".", "/missing.xml", "/items.xml"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 2);
  assert.equal(output, '["one","two"]\n');
  assert.ok(diagnostics.includes("Could not open file /missing.xml"), diagnostics);
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
});
