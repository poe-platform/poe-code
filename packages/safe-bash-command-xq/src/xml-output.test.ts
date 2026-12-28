import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, parseXml } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createXqCommand } from "./index.js";

// kislyuk/yq 3.4.3: xmltodict.unparse(full_document=False, pretty=True, indent="  ").
const input = '<root id="a&amp;b"><item>one</item><item>two</item><empty/></root>';
const output = '<root id="a&amp;b">\n  <item>one</item>\n  <item>two</item>\n  <empty></empty>\n</root>\n';
async function run(args: string[], stdin = input, fs = createMemoryFuseFileSystem(), limits = {}) {
  let stdout = "", stderr = "";
  const result = await createXqCommand({ limits }).execute({
    command: "xq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    stdin: toByteSource(stdin), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}
for (const flag of ["-x", "--xml-output", "-cx", "-Cx"]) test(`xq ${flag} round trips attributes, arrays and empty elements`, async () => {
  assert.deepEqual(await run([flag, "."]), { exitCode: 0, stdout: output, stderr: "" });
});
for (const root of [["--xml-root", "result"], ["--xml-root=result"]]) test(`xq envelopes scalar output with ${root.join(" ")}`, async () => {
  assert.deepEqual(await run(["-x", ...root, ".root.item[0]"]), { exitCode: 0, stdout: "<result>one</result>\n", stderr: "" });
});
test("xq retains JSON and raw output without -x", async () => {
  assert.deepEqual(await run(["-r", ".root.item[0]"]), { exitCode: 0, stdout: "one\n", stderr: "" });
});
for (const flag of ["-i", "--in-place"]) test(`xq ${flag} updates each file and emits no stdout`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const file of ["/a.xml", "/b.xml"]) await writeFuseFile(fs, file, new TextEncoder().encode("<root>old</root>"));
  assert.deepEqual(await run(["-x", flag, '.root = "new"', "/a.xml", "/b.xml"], "", fs), { exitCode: 0, stdout: "", stderr: "" });
  for (const file of ["/a.xml", "/b.xml"]) assert.equal(new TextDecoder().decode(await readFuseFile(fs, file)), "<root>new</root>\n");
});
for (const args of [["-i", ".", "/a.xml"], ["-xi", "."], ["-xi", ".", "-"]]) test(`xq rejects invalid in-place invocation: ${args.join(" ")}`, async () => {
  const result = await run(args);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("in-place"), result.stderr);
});
for (const [filter, limits] of [["error(\"failed\")", {}], [".root", {}], [".", { maxOutputBytes: 8 }]] as const) test(`xq preserves files on failed edit: ${filter} ${JSON.stringify(limits)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.xml", new TextEncoder().encode(input));
  const result = await run(["-xi", filter, "/a.xml"], "", fs, limits);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.xml")), input);
});

test("xq accepts an empty result stream, including in-place deletion", async () => {
  assert.deepEqual(await run(["-x", "empty"]), { exitCode: 0, stdout: "", stderr: "" });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.xml", new TextEncoder().encode(input));
  assert.deepEqual(await run(["-xi", "empty", "/a.xml"], "", fs), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await readFuseFile(fs, "/a.xml")).length, 0);
});

test("xq preserves jq operands that look like XML flags and respects --", async () => {
  assert.deepEqual(await run(["-x", "--xml-root", "value", "--arg", "value", "-xi", "$value"]),
    { exitCode: 0, stdout: "<value>-xi</value>\n", stderr: "" });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/-xi", new TextEncoder().encode("<r>old</r>"));
  assert.deepEqual(await run(["-xi", ".", "--", "-xi"], "", fs), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/-xi")), "<r>old</r>\n");
});

test("xq retains negative scalar filters when wrapping XML output", async () => {
  assert.deepEqual(await run(["-x", "--xml-root", "number", "-1"]), { exitCode: 0, stdout: "<number>-1</number>\n", stderr: "" });
});

test("xq emits multiple results with escaped text and namespaces", async () => {
  assert.deepEqual(await run(["-x", "., ."], '<r xmlns="urn:r"><x a="&quot;">&lt;&amp;&gt;é</x></r>'), {
    exitCode: 0, stderr: "", stdout: '<r xmlns="urn:r">\n  <x a="&quot;">&lt;&amp;&gt;é</x>\n</r>\n'.repeat(2),
  });
});

// Recorded xq 3.4.3 / xmltodict namespace declarations and expanded names.
for (const [namespaces, child, declarations, rootUri, childUri] of [
  [{ "": "urn:r" }, "value", 'xmlns="urn:r"', "urn:r", "urn:r"],
  [{ p: "urn:p" }, "p:value", 'xmlns:p="urn:p"', "", "urn:p"],
  [{ "": "urn:r", p: "urn:p" }, "p:value", 'xmlns="urn:r" xmlns:p="urn:p"', "urn:r", "urn:p"],
  [{ π: "urn:pi" }, "π:value", 'xmlns:π="urn:pi"', "", "urn:pi"],
  [{ p: "urn:p?a=1&b=2" }, "p:value", 'xmlns:p="urn:p?a=1&amp;b=2"', "", "urn:p?a=1&b=2"],
] as const) for (const map of [true, false]) for (const flag of ["-x", "-xi"]) {
  test(`xq ${flag} expands ${JSON.stringify(namespaces)} (${map ? "map" : "string attributes"})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/a.xml", new TextEncoder().encode("<r/>"));
      const attributes = map ? { "@xmlns": namespaces } : Object.fromEntries(
        Object.entries(namespaces).map(([prefix, uri]) => [prefix ? `@xmlns:${prefix}` : "@xmlns", uri]),
      );
      const result = await run([flag, JSON.stringify({ r: { ...attributes, [child]: "ok" } }), "/a.xml"], "", fs);
      const expected = `<r ${declarations}>\n  <${child}>ok</${child}>\n</r>\n`;
      const file = new TextDecoder().decode(await readFuseFile(fs, "/a.xml"));
      assert.deepEqual(result, { exitCode: 0, stdout: flag === "-xi" ? "" : expected, stderr: "" });
      assert.equal(file, flag === "-xi" ? expected : "<r/>");
      const root = parseXml(flag === "-xi" ? file : result.stdout);
      assert.equal(root.namespace, rootUri);
      assert.equal(root.localName, "r");
      const element = root.children.find(node => node.kind === "element");
      assert.ok(element?.kind === "element");
      assert.equal(element.namespace, childUri);
      assert.equal(element.localName, "value");
    } finally { await fs.destroy(); }
  });
}

test("xq emits no attributes for an empty namespace map", async () => {
  assert.deepEqual(await run(["-x", '{r: {"@xmlns": {}, "@id": "ok"}}'], "<r/>", undefined,
    { maxAttributes: 1, maxAttributesPerElement: 1, maxNamespaces: 1 }),
  { exitCode: 0, stdout: '<r id="ok"></r>\n', stderr: "" });
});

for (const [filter, limits, expected] of [
  ['{r: {x: "a"}}', { maxDepth: 1 }, "maxDepth"],
  ['{r: {x: "a"}}', { maxNodes: 1 }, "maxNodes"],
  ['{r: {"@a": "1", "@b": "2"}}', { maxAttributes: 1 }, "maxAttributes"],
  ['{r: {"@a": "1", "@b": "2"}}', { maxAttributesPerElement: 1 }, "maxAttributesPerElement"],
  ['{r: {"@xmlns:a": "urn:a", "@xmlns:b": "urn:b"}}', { maxNamespaces: 2 }, "maxNamespaces"],
  ['{r: {"@xmlns": {a: "urn:a", b: "urn:b"}}}', { maxAttributes: 1 }, "maxAttributes"],
  ['{r: {"@xmlns": {a: "urn:a", b: "urn:b"}}}', { maxAttributesPerElement: 1 }, "maxAttributesPerElement"],
  ['{r: {"@xmlns": {a: "urn:a", b: "urn:b"}}}', { maxNamespaces: 2 }, "maxNamespaces"],
  ['{r: "&&&&&&&&&&"}', { maxOutputBytes: 30 }, "maxOutputBytes"],
] as const) test(`xq enforces ${expected} on generated XML`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.xml", new TextEncoder().encode("<r/>"));
  const result = await run(["-xi", filter, "/a.xml"], "", fs, limits);
  assert.equal(result.exitCode, 5, result.stderr);
  assert.ok(result.stderr.includes(expected), result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.xml")), "<r/>");
});

test("xq preserves a concurrent file edit instead of overwriting it", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.xml", new TextEncoder().encode(input));
  const changed = { ...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
    await writeFuseFile(fs, "/a.xml", new TextEncoder().encode("concurrent"));
    return fs.publish!(...args);
  } };
  const result = await run(["-xi", ".", "/a.xml"], "", changed);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.xml")), "concurrent");
});

test("xq cancellation during publication preserves the original and its reason", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancelled");
  await writeFuseFile(fs, "/a.xml", new TextEncoder().encode(input));
  const changed = { ...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
    controller.abort(reason);
    return fs.publish!(...args);
  } };
  await assert.rejects(Promise.resolve(createXqCommand().execute({
    command: "xq", ...createCommandArguments(["-xi", ".", "/a.xml"]), cwd: "/", env: {}, fs: changed,
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() { assert.fail("in-place stdout"); } },
    stderr: { async write() { assert.fail("cancellation diagnostic"); } },
  })), error => error === reason);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.xml")), input);
});
