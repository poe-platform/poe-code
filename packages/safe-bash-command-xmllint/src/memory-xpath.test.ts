import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { StoredXmlDocument } from "safe-bash-xml-engine/stored-document";
import { createXmllintCommand, type XmllintCommandsOptions } from "./index.js";

async function run(input: string | Uint8Array, query: string, options: XmllintCommandsOptions = {},
  overrides: Partial<CommandContext> = {}, file = false) {
  const fs = createMemoryFuseFileSystem();
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (file) await writeFuseFile(fs, "/input", bytes);
  let output = "", errors = "", live = 0, peak = 0;
  const result = await createXmllintCommand(options).execute({
    command: "xmllint", ...createCommandArguments(["--xpath", query, ...(file ? ["/input"] : [])]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(bytes),
    memoryBudget: { reserve(size) {
      assert.ok(size >= 0 && Number.isSafeInteger(size));
      live += size; peak = Math.max(peak, live);
      return () => { live -= size; assert.ok(live >= 0); };
    } },
    stdout: { async write(part) { output += new TextDecoder().decode(part); } },
    stderr: { async write(part) { errors += new TextDecoder().decode(part); } },
    ...overrides
  });
  assert.equal(live, 0, "all working memory must retire");
  return { ...result, output, errors, peak };
}

for (const [query, expected] of [
  ["string(/r)", "alice".repeat(4096) + "\n"],
  ["count(/r/a)", "4096\n"],
  ["/r/a/text()", "alice\n".repeat(4096)],
  ["boolean(/r/b)", "false\n"]
]) test(`small XPath avoids stored documents: ${query}`, async t => {
  const stored = t.mock.method(StoredXmlDocument, "parse");
  const result = await run("<r>" + "<a>alice</a>".repeat(4096) + "</r>", query!);
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, expected);
  assert.equal(stored.mock.callCount(), 0);
  assert.ok(result.peak > 0 && result.peak < 48 * 1024 * 1024);
});

test("196 KiB file uses the bounded XPath tree", async t => {
  const stored = t.mock.method(StoredXmlDocument, "parse");
  const result = await run("<r>" + "<a>alice</a>".repeat(16384) + "</r>", "string(/r)", {}, {}, true);
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, "alice".repeat(16384) + "\n");
  assert.equal(stored.mock.callCount(), 0);
});

for (const [location, note] of [
  ["text", "<note>MARKER</note>"],
  ["attribute", '<note value="MARKER"/>'],
  ["comment", "<!--MARKER-->"],
  ["CDATA", "<note><![CDATA[MARKER]]></note>"],
  ["processing instruction", "<?note MARKER?>"]
] as const) test(`literal xmlns in ${location} keeps the bounded XPath tree`, async t => {
  const stored = t.mock.method(StoredXmlDocument, "parse");
  for (const marker of ["abcde", "xmlns", " xmlns='urn:literal' xmlns:p=", ' xmlns="urn:literal"']) {
    if (location === "attribute" && marker.includes('"')) continue;
    const input = "<r>" + note.replace("MARKER", marker) + '<i n="0">café</i>'.repeat(128) + "</r>";
    const result = await run(input, "count(/r/i)");
    assert.equal(result.exitCode, 0, result.errors);
    assert.equal(result.errors, "");
    assert.equal(result.output, "128\n");
    assert.equal(stored.mock.callCount(), 0);
    assert.ok(result.peak > 0 && result.peak < 48 * 1024 * 1024);
  }
});

for (const [input, storedCalls] of [
  ['<xmlns xmlnsExtra="xmlns"><i/></xmlns>', 0],
  ['<r value=\' xmlns="urn:literal"\'><i/></r>', 0],
  ['<r><!--<a xmlns="urn:literal"/>--><![CDATA[<b xmlns="urn:literal"/>]]><i/></r>', 0],
  ['<r><!--' + 'x'.repeat(499) + '--><i xmlns:p="urn:p"/></r>', 1],
  ['<r value="xmlns"><![CDATA[xmlns]]><?note xmlns?><i xmlns=""/></r>', 1],
] as const) test(`namespace scan respects markup boundaries: ${input.slice(0, 80)}`, async t => {
  const stored = t.mock.method(StoredXmlDocument, "parse");
  const result = await run(input, "count(/*/i)");
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.errors, "");
  assert.equal(result.output, "1\n");
  assert.equal(stored.mock.callCount(), storedCalls);
});

for (const [input, query, output, status] of [
  ['<r xmlns="urn:r"><i/></r>', 'count(/r/i)', '0\n', 0],
  ["<r xmlns = 'urn:r'><i xmlns=''/></r>", 'count(/*/i)', '1\n', 0],
  ['<r xmlns:p="urn:p"><p:i/></r>', 'count(/r/p:i)', '', 10],
  ["<r><i\nxmlns:p = 'urn:p'><p:a/></i></r>", 'namespace-uri(/r/i/*)', 'urn:p\n', 0],
  ['<r xmlns:p="urn:p"><i xmlns:p="urn:q"><p:a/></i></r>', 'namespace-uri(/r/i/*)', 'urn:q\n', 0],
] as const) test(`namespace declarations retain stored XPath semantics: ${input}`, async t => {
  const stored = t.mock.method(StoredXmlDocument, "parse");
  const result = await run(input, query);
  assert.equal(result.exitCode, status, result.errors);
  assert.equal(result.output, output);
  if (status === 0) assert.equal(result.errors, "");
  else assert.match(result.errors, /undefined.*namespace prefix/);
  assert.equal(stored.mock.callCount(), 1);
});

for (const large of [false, true]) {
  const padding = large ? "<!--" + "x".repeat(256 * 1024) + "-->" : "";
  for (const [body, query, output, status] of [
    ["<r>a<![CDATA[b]]>c</r>", "count(/r/text())", "1\n", 0],
    ["<r>a<![CDATA[b]]>c</r>", "string(/r/text())", "abc\n", 0],
    ["<r>a&amp;<a>é</a><![CDATA[<b>]]>z</r>", "string(/r)", "a&é<b>z\n", 0],
    ["<r>a&amp;<a>é</a><![CDATA[<b>]]>z</r>", "/r/text()", "a&amp;\n&lt;b&gt;z\n", 0],
    ['<r xml:lang="en"/>', "/r/@xml:lang", ' xml:lang="en"\n', 0],
    ["<r><a></r>", "string(/r)", "", 4],
    ["<r/>", "/r/missing", "", 11]
  ] as const) test(`XPath semantics (stored=${large}): ${query}, ${body}`, async t => {
    const stored = t.mock.method(StoredXmlDocument, "parse");
    const result = await run(padding + body, query);
    assert.equal(result.exitCode, status, result.errors);
    assert.equal(result.output, output);
    assert.equal(stored.mock.callCount(), large ? 1 : 0);
  });
  for (const limits of [{ maxNodes: 2 }, { maxDepth: 1 }, { maxOutputBytes: 1 }, { maxResults: 1 }])
    test(`XPath preserves limits (stored=${large}): ${JSON.stringify(limits)}`, async () => {
      const result = await run(padding + "<r><a/><a/></r>", "/r/a", { limits });
      assert.equal(result.exitCode, 5, result.errors);
    });
}

test("fallback replays the buffered prefix and overflow chunk without reopening stdin", async t => {
  const stored = t.mock.method(StoredXmlDocument, "parse");
  const text = "a".repeat(256 * 1024 + 7);
  let opened = 0, closed = false, checked = 0;
  const result = await run("", "string(/r)", {}, {
    stdin: { async *[Symbol.asyncIterator]() {
      assert.equal(++opened, 1);
      const bytes = new TextEncoder().encode("<r>" + text + "</r>");
      try { for (let offset = 0; offset < bytes.length; offset += 4093) yield bytes.subarray(offset, offset + 4093); }
      finally { closed = true; }
    } },
    inputBudget: { maxBytes: text.length + 7, check(total) { assert.ok(total >= checked); checked = total; } }
  });
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, text + "\n");
  assert.equal(checked, text.length + 7);
  assert.equal(closed, true);
  assert.equal(stored.mock.callCount(), 1);
});

for (const encoding of ["UTF-8", "UTF-16LE", "ISO-8859-1"]) test(`small XPath decodes ${encoding} across byte boundaries`, async t => {
  const stored = t.mock.method(StoredXmlDocument, "parse");
  const xml = `<?xml version="1.0" encoding="${encoding}"?><r>é&amp;z</r>`;
  const bytes = encoding === "UTF-16LE" ? Buffer.concat([Buffer.from([255, 254]), Buffer.from(xml, "utf16le")])
    : encoding === "ISO-8859-1" ? Buffer.from(xml, "latin1") : Buffer.from(xml);
  const result = await run("", "string(/r)", {}, {
    stdin: { async *[Symbol.asyncIterator]() { for (const byte of bytes) yield Uint8Array.of(byte); } }
  });
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, "é&z\n");
  assert.equal(stored.mock.callCount(), 0);
});

test("XPath memory refusal precedes reading input and propagates the host reason", async () => {
  const failure = new Error("memory denied");
  await assert.rejects(run("", "string(/r)", {}, {
    memoryBudget: { reserve() { throw failure; } },
    stdin: { async *[Symbol.asyncIterator]() { assert.fail("input read before admission"); yield new Uint8Array(); } }
  }), error => error === failure);
});

for (const failureAt of ["source", "tree", "parser", "sink"] as const)
  test(`XPath releases admitted memory after ${failureAt} failure`, async () => {
    const controller = new AbortController(), failure = new Error(failureAt);
    let live = 0, reservations = 0, tree = false;
    await assert.rejects(run("<r>" + "<a/>".repeat(4096) + "</r>", "count(/r/a)", {}, {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        reservations++;
        if (failureAt === "source" && reservations === 2) throw failure;
        if (bytes > 1024 * 1024) {
          tree = true;
          if (failureAt === "tree") throw failure;
          if (failureAt === "parser") queueMicrotask(() => controller.abort(failure));
        }
        live += bytes;
        return () => { live -= bytes; };
      } },
      stdout: { async write() { assert.ok(tree); throw failure; } }
    }), error => error === failure);
    assert.equal(live, 0);
    assert.ok(reservations >= 2);
  });

test("too many tiny input chunks fall back without losing content", async t => {
  const stored = t.mock.method(StoredXmlDocument, "parse");
  const xml = "<r>" + "a".repeat(4096) + "</r>";
  const result = await run("", "string(/r)", {}, {
    stdin: { async *[Symbol.asyncIterator]() { for (const byte of new TextEncoder().encode(xml)) yield Uint8Array.of(byte); } }
  });
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, "a".repeat(4096) + "\n");
  assert.equal(stored.mock.callCount(), 1);
});

test("dense markup falls back before tree/index admission", async t => {
  let admittedTree = false;
  t.mock.method(StoredXmlDocument, "parse", async function (...args: Parameters<typeof StoredXmlDocument.parse>) {
    assert.equal(admittedTree, false);
    assert.equal(typeof args[0], "object");
    // Stop at path selection; large stored-tree behavior is covered separately.
    throw new SyntaxError("stored path selected");
  });
  const result = await run("<r>" + "<a/>".repeat(42000) + "</r>", "count(/r/a)", {}, {
    memoryBudget: { reserve(bytes) { if (bytes > 1024 * 1024) admittedTree = true; return () => {}; } }
  });
  assert.equal(result.exitCode, 4);
  assert.equal(result.errors, "xmllint: stored path selected\n");
});
