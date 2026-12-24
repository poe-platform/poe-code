import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand, type XmllintCommandsOptions } from "./index.js";

async function run(xml: string, args = ["--valid", "--noout", "-"], files: Record<string, string> = {}, options: XmllintCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(content));
  let stdout = "", stderr = "";
  const result = await createXmllintCommand(options).execute({
    command: "xmllint", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(xml),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides
  });
  return { ...result, stdout, stderr };
}

// The first two cases reproduce recorded libxml2 2.13.8 results. No reference executable runs here.
for (const [xml, exitCode] of [
  ['<!DOCTYPE r [<!ELEMENT r (#PCDATA)>]><r>ok</r>', 0],
  ['<!DOCTYPE r [<!ELEMENT r EMPTY>]><r>text</r>', 3],
  ['<!DOCTYPE r [<!ELEMENT r EMPTY>]><r/>', 0],
  ['<!DOCTYPE r [<!ELEMENT r EMPTY>]><r> </r>', 3],
  ['<!DOCTYPE r [<!ELEMENT r EMPTY>]><r><!--ok--><?pi ok?></r>', 3],
  ['<!DOCTYPE r [<!ELEMENT r (#PCDATA)><!ELEMENT a EMPTY>]><r><a/></r>', 3],
  ['<!DOCTYPE r [<!ELEMENT r ANY><!ELEMENT a EMPTY>]><r><a/></r>', 0],
  ['<!DOCTYPE r [<!ELEMENT r ANY>]><r><a/></r>', 3],
  ['<!DOCTYPE r [<!ELEMENT r EMPTY><!ELEMENT a EMPTY>]><a/>', 3],
  ['<r/>', 3],
  ['<r>', 4],
  ['<!DOCTYPE r [<!ELEMENT r (a,b*)><!ELEMENT a EMPTY><!ELEMENT b EMPTY>]><r><a/><b/><b/></r>', 0],
  ['<!DOCTYPE r [<!ELEMENT r (a,b*)><!ELEMENT a EMPTY><!ELEMENT b EMPTY>]><r><b/><a/></r>', 3],
  ['<!DOCTYPE r [<!ELEMENT r (#PCDATA|a)*><!ELEMENT a EMPTY>]><r>text<a/>more</r>', 0],
] as const) test(`DTD validation status ${exitCode}: ${xml}`, async () => {
  const result = await run(xml);
  assert.equal(result.exitCode, exitCode, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.length === 0, exitCode === 0, result.stderr);
});

test("DTD validation applies before XPath and continues through multiple operands", async () => {
  const good = '<!DOCTYPE r [<!ELEMENT r (#PCDATA)>]><r>ok</r>';
  assert.deepEqual(await run(good, ["--valid", "--xpath", "string(/r)", "-"]), { exitCode: 0, stdout: "ok\n", stderr: "" });
  const result = await run(good, ["--valid", "--noout", "/bad", "-"], { "/bad": '<!DOCTYPE r [<!ELEMENT r EMPTY>]><r>text</r>' });
  assert.equal(result.exitCode, 3, result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(await run('<!DOCTYPE r [<!ELEMENT r (#PCDATA)><!ENTITY text "ok">]><r>&text;</r>', ["--valid", "--noent", "--xpath", "string(/r)", "-"]), { exitCode: 0, stdout: "ok\n", stderr: "" });
});

test("DTD serialization retains the prolog and canonicalization omits it", async () => {
  const xml = '<?xml version="1.0"?><!--before--><!DOCTYPE r [<!ELEMENT r (#PCDATA)><!-- ] > -->]><r>ok</r>';
  const result = await run(xml, ["--valid", "-"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.indexOf("<!--before-->") < result.stdout.indexOf("<!DOCTYPE r"), result.stdout);
  assert.ok(result.stdout.includes("<!ELEMENT r (#PCDATA)>"), result.stdout);
  assert.ok(result.stdout.endsWith("<r>ok</r>\n"), result.stdout);
  assert.deepEqual(await run(xml, ["--valid", "--c14n", "-"]), { exitCode: 0, stdout: "<!--before-->\n<r>ok</r>", stderr: "" });
});

test("DTD validation yields for cancellation and releases memory", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel DTD validation");
  const Instance = WebAssembly.Instance;
  let live = 0;
  t.mock.method(WebAssembly, "Instance", function(module: WebAssembly.Module, imports: WebAssembly.Imports) {
    const instance = new Instance(module, imports);
    setTimeout(() => controller.abort(reason), 0);
    return instance;
  });
  await assert.rejects(run('<!DOCTYPE r [<!ELEMENT r (#PCDATA)>]><r>' + "a".repeat(10000) + '</r>', undefined, {}, {}, {
    signal: controller.signal,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } }
  }), error => error === reason);
  assert.equal(live, 0);
});

test("external DTDs load only from the virtual filesystem", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { assert.fail("network access"); });
  const xml = '<!DOCTYPE r SYSTEM "rules.dtd"><r>ok</r>';
  assert.equal((await run(xml, undefined, { "/rules.dtd": '<!ELEMENT r (#PCDATA)>' })).exitCode, 0);
  assert.equal((await run(xml, undefined, { "/rules.dtd": '<!ELEMENT r EMPTY>' })).exitCode, 3);
  for (const uri of ["https://example.com/rules.dtd", "file:///etc/passwd", "file:///dev/random"]) {
    const result = await run(`<!DOCTYPE r SYSTEM "${uri}"><r/>`);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("DTD validation retains quotas and releases memory", async () => {
  for (const limits of [{}, { maxInputBytes: 10 }, { maxSteps: 100 }, { maxNodes: 1 }, { maxDepth: 1 }]) {
    let live = 0;
    const result = await run('<!DOCTYPE r [<!ELEMENT r ANY><!ELEMENT a EMPTY>]><r><a/></r>', undefined, {}, { limits }, {
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } }
    });
    assert.equal(result.exitCode, Object.keys(limits).length ? 5 : 0, result.stderr);
    assert.equal(live, 0);
  }
});
