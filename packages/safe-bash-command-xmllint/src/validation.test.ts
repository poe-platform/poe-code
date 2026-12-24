import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand, type XmllintCommandsOptions } from "./index.js";

const schemas = {
  schema: '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="root"><xs:complexType><xs:attribute name="ok" use="required"/></xs:complexType></xs:element></xs:schema>',
  relaxng: '<element xmlns="http://relaxng.org/ns/structure/1.0" name="root"><attribute name="ok"><text/></attribute></element>',
  schematron: '<schema xmlns="http://purl.oclc.org/dsdl/schematron"><pattern id="required"><rule context="root"><assert test="@ok">Need ok</assert></rule></pattern></schema>'
};

async function run(args: string[], files: Record<string, string | Uint8Array>, options: XmllintCommandsOptions = {}, stdin = "", overrides: Partial<CommandContext> = {}) {
  const fs = overrides.fs ?? createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries(files)) {
    await mkdirFusePath(fs, path.slice(0, path.lastIndexOf("/")) || "/", { recursive: true });
    await writeFuseFile(fs, path, typeof text === "string" ? new TextEncoder().encode(text) : text);
  }
  let stdout = "", stderr = "";
  const context: CommandContext = {
    ...createCommandArguments(args), command: "xmllint", cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(stdin),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides
  };
  return { ...await createXmllintCommand(options).execute(context), stdout, stderr };
}

// libxml2's documented schema-validation status: 0 valid, 3 invalid, 5 bad schema.
for (const [mode, schema] of Object.entries(schemas)) {
  for (const valid of [true, false]) test(`${mode} ${valid ? "accepts" : "rejects"} well-formed XML`, async () => {
    const result = await run(["--noout", `--${mode}`, "/rules.xml", "/input.xml"], {
      "/rules.xml": schema, "/input.xml": valid ? '<root ok="yes"/>' : "<root/>"
    });
    assert.equal(result.exitCode, valid ? 0 : 3, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(valid ? "validates" : "validat"), result.stderr);
  });
  test(`${mode} rejects a malformed schema`, async () => {
    const result = await run(["--noout", `--${mode}`, "/rules.xml", "-"], { "/rules.xml": "<broken/>" }, {}, "<root/>");
    assert.equal(result.exitCode, 5, result.stderr);
    assert.equal(result.stdout, "");
  });
}

test("XInclude expands local XML and text before XPath", async () => {
  const result = await run(["--xinclude", "--xpath", "string(/root)", "/input.xml"], {
    "/input.xml": '<root xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="child.xml"/><xi:include href="text.txt" parse="text"/></root>',
    "/child.xml": "<child>hello</child>", "/text.txt": " & goodbye"
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "hello & goodbye\n");
  assert.equal(result.stderr, "");
});

// Recorded libxml2 serialization: the transport encoding is not an output option.
for (const declaration of ["", '<?xml version="1.0"?>', '<?xml version="1.0" standalone="yes"?>', '<?xml version="1.0" encoding="UTF-8"?>']) {
  test(`XInclude preserves the declaration: ${declaration || "absent"}`, async () => {
    const result = await run(["--xinclude", "-"], { "/part.xml": "<child>ok</child>" }, {},
      declaration + '<r xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="part.xml"/></r>');
    assert.deepEqual(result, {
      exitCode: 0, stderr: "",
      stdout: (declaration || '<?xml version="1.0"?>') + '\n<r xmlns:xi="http://www.w3.org/2001/XInclude"><child>ok</child></r>\n'
    });
  });
}

for (const encoding of ["ISO-8859-1", "UTF-16"] as const) {
  for (const override of [false, true]) test(`XInclude preserves ${encoding} bytes with encode override ${override}`, async () => {
    const declaration = `<?xml version="1.0" encoding="${encoding}"?>`;
    const input = declaration + '<r xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="part.xml"/></r>';
    const bytes = Buffer.from(encoding === "UTF-16" ? "\ufeff" + input : input, encoding === "UTF-16" ? "utf16le" : "latin1");
    const stdout: number[] = [];
    const result = await run(["--xinclude", ...(override ? ["--encode", "UTF-8"] : []), "/input.xml"], {
      "/input.xml": bytes, "/part.xml": '<?xml version="1.0" encoding="UTF-8"?><child>é</child>'
    }, {}, "", { stdout: { async write(bytes) { stdout.push(...bytes); } } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const expected = `<?xml version="1.0" encoding="${override ? "UTF-8" : encoding}"?>\n<r xmlns:xi="http://www.w3.org/2001/XInclude"><child>é</child></r>\n`;
    assert.deepEqual(Buffer.from(stdout), override ? Buffer.from(expected)
      : Buffer.from(encoding === "UTF-16" ? "\ufeff" + expected : expected, encoding === "UTF-16" ? "utf16le" : "latin1"));
  });
}

test("XInclude still rejects a declaration that disagrees with the input bytes", async () => {
  const result = await run(["--xinclude", "-"], {}, {}, '<?xml version="1.0" encoding="UTF-16"?><r/>');
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
});

test("XInclude uses fallback for a missing virtual file", async () => {
  const result = await run(["--xinclude", "--xpath", "string(/root)", "-"], {}, {},
    '<root xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="missing.xml"><xi:fallback>fallback</xi:fallback></xi:include></root>');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "fallback\n");
});

test("plain well-formedness validation still succeeds", async () => {
  assert.deepEqual(await run(["--noout", "-"], {}, {}, "<root/>"), { exitCode: 0, stdout: "", stderr: "" });
});

test("XSD includes resolve relative to the schema and validate datatypes", async () => {
  const result = await run(["--noout", "--schema", "/schemas/root.xsd", "/input.xml"], {
    "/schemas/root.xsd": '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:include schemaLocation="type.xsd"/><xs:element name="root" type="positive"/></xs:schema>',
    "/schemas/type.xsd": '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:simpleType name="positive"><xs:restriction base="xs:integer"><xs:minInclusive value="1"/></xs:restriction></xs:simpleType></xs:schema>',
    "/input.xml": "<root>0</root>"
  });
  assert.equal(result.exitCode, 3, result.stderr);
  assert.ok(result.stderr.includes("minInclusive"), result.stderr);
  assert.equal(result.stdout, "");
});

test("Relax NG externalRef loads from the virtual filesystem", async () => {
  const result = await run(["--noout", "--relaxng", "/rules.rng", "-"], {
    "/rules.rng": '<externalRef xmlns="http://relaxng.org/ns/structure/1.0" href="element.rng"/>',
    "/element.rng": schemas.relaxng
  }, {}, '<root ok="yes"/>');
  assert.equal(result.exitCode, 0, result.stderr);
});

test("XInclude expansion precedes schema validation", async () => {
  const result = await run(["--xinclude", "--noout", "--schema", "/rules.xsd", "/input.xml"], {
    "/input.xml": '<xi:include xmlns:xi="http://www.w3.org/2001/XInclude" href="child.xml"/>',
    "/child.xml": '<root ok="yes"/>', "/rules.xsd": schemas.schema
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
});

test("XInclude honors text encoding, xml:base and nested relative paths", async () => {
  const result = await run(["--xinclude", "--xpath", "string(/root)", "/input.xml"], {
    "/input.xml": '<root xmlns:xi="http://www.w3.org/2001/XInclude" xml:base="sub/"><xi:include href="child.xml"/></root>',
    "/sub/child.xml": '<child xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="text.txt" parse="text" encoding="ISO-8859-1"/></child>',
    "/sub/text.txt": Uint8Array.of(99, 97, 102, 233)
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "café\n");
});

test("XInclude reports missing resources and include cycles", async () => {
  for (const href of ["missing.xml", "input.xml"]) {
    const result = await run(["--xinclude", "--noout", "/input.xml"], {
      "/input.xml": `<root xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="${href}"/></root>`
    });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.length > 0);
  }
});

test("XInclude cannot fetch network resources or read ambient host files", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { assert.fail("network access"); });
  for (const href of ["https://example.com/private.xml", "file:///etc/passwd", "file:///dev/random"]) {
    const result = await run(["--xinclude", "--xpath", "string(/root)", "-"], {}, {},
      `<root xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="${href}" parse="text"><xi:fallback>safe</xi:fallback></xi:include></root>`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "safe\n");
  }
  assert.equal(fetch.mock.callCount(), 0);
});

for (const limits of [{ maxInputBytes: 180 }, { maxDepth: 1 }, { maxNodes: 2 }, { maxOutputBytes: 1 }, { maxSteps: 3000 }])
  test(`validation retains quotas: ${JSON.stringify(limits)}`, async () => {
    const result = await run(["--schema", "/rules.xsd", "-"], { "/rules.xsd": schemas.schema }, { limits }, '<root ok="yes"/>');
    assert.equal(result.exitCode, 5, result.stderr);
  });

test("validation releases memory on success and quota failure", async () => {
  for (const limits of [{}, { maxSteps: 3000 }]) {
    let live = 0, peak = 0;
    const result = await run(["--noout", "--schema", "/rules.xsd", "-"], { "/rules.xsd": schemas.schema }, { limits }, '<root ok="yes"/>', {
      memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } }
    });
    assert.equal(result.exitCode, "maxSteps" in limits ? 5 : 0, result.stderr);
    assert.equal(live, 0);
    assert.ok(peak >= 32 * 1024 * 1024);
  }
});

test("native validation yields and preserves cancellation reasons", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel validation");
  const Instance = WebAssembly.Instance;
  let started = false;
  t.mock.method(WebAssembly, "Instance", function(module: WebAssembly.Module, imports: WebAssembly.Imports) {
    const instance = new Instance(module, imports);
    started = true;
    setTimeout(() => controller.abort(reason), 0);
    return instance;
  });
  await assert.rejects(run(["--noout", "--schema", "/rules.xsd", "-"], {
    "/rules.xsd": '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="root"><xs:simpleType><xs:restriction base="xs:string"><xs:pattern value="[a-z]+"/></xs:restriction></xs:simpleType></xs:element></xs:schema>'
  }, {}, "<root>" + "a".repeat(10000) + "</root>", { signal: controller.signal }), error => error === reason);
  assert.equal(started, true);
});

test("XInclude supports XPointer selection", async () => {
  const result = await run(["--xinclude", "--xpath", "string(/root)", "/input.xml"], {
    "/input.xml": '<root xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="child.xml" xpointer="xpointer(/items/item[2])"/></root>',
    "/child.xml": "<items><item>first</item><item>second</item></items>"
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "second\n");
});

test("schema validation writes only the requested output file", async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(["--schema", "/rules.xsd", "--output", "/output.xml", "/input.xml"], {
    "/rules.xsd": schemas.schema, "/input.xml": '<root ok="yes"/>', "/untouched": "keep"
  }, {}, "", { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.xml")), '<?xml version="1.0"?>\n<root ok="yes"/>\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.xml")), '<root ok="yes"/>');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/untouched")), "keep");
});

test("XInclude expansion remains subject to document node limits", async () => {
  const result = await run(["--xinclude", "--noout", "/input.xml"], {
    "/input.xml": '<root xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="child.xml"/></root>',
    "/child.xml": "<child><a/><b/><c/></child>"
  }, { limits: { maxNodes: 3 } });
  assert.equal(result.exitCode, 5, result.stderr);
  assert.equal(result.stdout, "");
});

test("native output preserves caller memory failures and releases reservations", async t => {
  const reason = new Error("caller memory exhausted");
  let live = 0, native = false;
  const Instance = WebAssembly.Instance;
  t.mock.method(WebAssembly, "Instance", function(module: WebAssembly.Module, imports: WebAssembly.Imports) {
    const instance = new Instance(module, imports);
    native = true;
    return instance;
  });
  await assert.rejects(run(["--schema", "/rules.xsd", "-"], { "/rules.xsd": schemas.schema }, {}, '<root ok="yes"/>', {
    memoryBudget: { reserve(bytes) {
      if (native) throw reason;
      live += bytes;
      return () => { live -= bytes; };
    } }
  }), error => error === reason);
  assert.equal(live, 0);
});
