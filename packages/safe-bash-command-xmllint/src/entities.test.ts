import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand } from "./index.js";

async function run(xml: string, args = ["--noent", "-"], limits = {}, overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createXmllintCommand({ limits }).execute({
    command: "xmllint", ...createCommandArguments(args), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, stdin: toByteSource(xml),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides
  });
  return { ...result, stdout, stderr };
}

// Recorded libxml2 2.13.8 output; no host reference tool is run by this suite.
const input = "<!DOCTYPE r [<!ENTITY x 'hello'>]><r>&x;</r>";
test("noent expands an internal entity and preserves the serialized DOCTYPE", async () => {
  assert.deepEqual(await run(input), { exitCode: 0, stdout: '<?xml version="1.0"?>\n<!DOCTYPE r [\n<!ENTITY x "hello">\n]>\n<r>hello</r>\n', stderr: "" });
});

test("noent handles nested entities in attributes and markup, leaving literal contexts alone", async () => {
  const xml = `<!DOCTYPE r [<!ENTITY x 'hello'><!ENTITY y '&x; &amp; goodbye'><!ENTITY child '<b>&y;</b>'>]><r a="&y;">&child;<!--&x;--><![CDATA[&x;]]><?pi &x;?></r>`;
  const result = await run(xml, ["--noent", "--xpath", "string(/r/@a)", "-"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "hello & goodbye\n", stderr: "" });
  const output = await run(xml);
  assert.equal(output.exitCode, 0, output.stderr);
  assert.ok(output.stdout.includes('<r a="hello &amp; goodbye"><b>hello &amp; goodbye</b><!--&x;--><![CDATA[&x;]]><?pi &x;?></r>'));
});

test("noent works with noout and canonicalization", async () => {
  assert.deepEqual(await run(input, ["--noent", "--noout", "-"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await run(input, ["--noent", "--c14n", "-"]), { exitCode: 0, stdout: "<r>hello</r>", stderr: "" });
});

for (const xml of [
  '<!DOCTYPE r SYSTEM "file:///etc/passwd"><r/>',
  '<!DOCTYPE r [<!ENTITY x SYSTEM "https://example.com/secret">]><r>&x;</r>',
  '<!DOCTYPE r [<!ENTITY % x "external">%x;]><r/>',
  '<!DOCTYPE r [<!ENTITY x "&x;">]><r>&x;</r>',
  '<!DOCTYPE r [<!ENTITY x "&y;"><!ENTITY y "&x;">]><r>&x;</r>',
  '<!DOCTYPE r [<!ENTITY x "hello">]><r>&missing;</r>',
]) test(`noent fails closed: ${xml}`, async () => {
  const result = await run(xml);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.length > 0);
});

test("noent enforces work, input, output, depth, node and expansion limits", async () => {
  for (const limits of [{ maxSteps: 20 }, { maxInputBytes: 10 }, { maxOutputBytes: 5 }, { maxNodes: 1 }]) {
    const result = await run(input, ["--noent", "-"], limits);
    assert.equal(result.exitCode, 5, result.stderr);
  }
  const deep = '<!DOCTYPE r [<!ENTITY x "<a><b/></a>">]><r>&x;</r>';
  assert.equal((await run(deep, ["--noent", "--noout", "-"], { maxDepth: 2 })).exitCode, 5);
  const bomb = '<!DOCTYPE r [' + Array.from({ length: 12 }, (_, i) => `<!ENTITY e${i} "${i ? `&e${i - 1};`.repeat(10) : 'hello'}">`).join('') + ']><r>&e11;</r>';
  const result = await run(bomb);
  assert.equal(result.exitCode, 5, result.stderr);
  assert.equal(result.stdout, "");
});

test("noent releases admitted memory on success and failure", async () => {
  for (const xml of [input, '<!DOCTYPE r [<!ENTITY x "&x;">]><r>&x;</r>']) {
    let live = 0, peak = 0;
    await run(xml, ["--noent", "-"], {}, { memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } } });
    assert.equal(live, 0);
    assert.ok(peak > 0);
  }
});

test("entity declarations decode numeric references before parsing replacement markup", async () => {
  const result = await run('<!DOCTYPE r [<!ENTITY x "&#60;b/>"><!ENTITY q "&quot;">]><r a="&q;">&x;</r>', ["--noent", "--c14n", "-"]);
  assert.deepEqual(result, { exitCode: 0, stdout: '<r a="&quot;"><b></b></r>', stderr: "" });
});

test("DOCTYPE retains its position between prolog nodes", async () => {
  const result = await run('<!--?>-->' + input.replace('<r>', '<?after ok?><r>'));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes('<!--?>-->\n<!DOCTYPE r [\n<!ENTITY x "hello">\n]>\n<?after ok?>\n<r>hello</r>'));
});

for (const xml of [
  '<!DOCTYPE r [<!ENTITY 1bad "hello">]><r/>',
  '<!DOCTYPE r [<!ENTITY x "&#0;">]><r>&x;</r>',
  '<!DOCTYPE r [<!ENTITY x "<a>"><!ENTITY y "</a>">]><r>&x;&y;</r>',
]) test(`noent rejects malformed declarations or replacement text: ${xml}`, async () => {
  assert.equal((await run(xml)).exitCode, 4);
});

test("noent yields to cancellation during expansion and releases memory", async () => {
  const controller = new AbortController(), reason = new Error("cancel expansion");
  let live = 0;
  setTimeout(() => controller.abort(reason), 0);
  await assert.rejects(run('<!DOCTYPE r [<!ENTITY x "' + 'a'.repeat(100000) + '">]><r>&x;</r>', ["--noent", "-"], {}, {
    signal: controller.signal,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } }
  }), error => error === reason);
  assert.equal(live, 0);
});

test("noent never consults the VFS or network for rejected external declarations", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { assert.fail("unexpected network access"); });
  const fs = createMemoryFuseFileSystem();
  const lookup = t.mock.method(fs, "lookup", () => { assert.fail("unexpected VFS lookup"); });
  for (const xml of ['<!DOCTYPE r SYSTEM "file:///secret"><r/>', '<!DOCTYPE r [<!ENTITY x SYSTEM "https://example.com/secret">]><r>&x;</r>']) {
    const result = await run(xml, ["--noent", "-"], {}, { fs });
    assert.equal(result.exitCode, 4);
    assert.equal(result.stdout, "");
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(lookup.mock.callCount(), 0);
});

test("noent preserves caller memory failures and releases previous reservations", async () => {
  const reason = new Error("entity memory exhausted");
  let live = 0, reservations = 0;
  await assert.rejects(run(input, ["--noent", "-"], {}, {
    memoryBudget: { reserve(bytes) {
      if (++reservations === 2) throw reason;
      live += bytes; return () => { live -= bytes; };
    } }
  }), error => error === reason);
  assert.equal(live, 0);
});

for (const value of ["&missing", "&1bad;", "\0", "&#0;"]) test("noent validates unused declaration values: " + JSON.stringify(value), async () => {
  assert.equal((await run(`<!DOCTYPE r [<!ENTITY x '${value}'>]><r/>`)).exitCode, 4);
});

 test("noent expands before schema validation and preserves the declaration", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/rules.xsd", new TextEncoder().encode('<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="r" type="xs:string"/></xs:schema>'));
  const result = await run(input, ["--noent", "--schema", "/rules.xsd", "-"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '<?xml version="1.0"?>\n<!DOCTYPE r [\n<!ENTITY x "hello">\n]>\n<r>hello</r>\n');
});
