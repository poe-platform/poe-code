import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { createXqCommands, xqCommands } from "../../src/commands/xq/index.js";
import assert from "node:assert/strict";
import test from "node:test";
import * as api from "../../src/index.js";
import { MockS3Client, createS3FuseFileSystem } from "@poe-code/safe-fs";
import { createXmlCommands, createXmllintCommands, xmlCommands, type XmlQueryLimits } from "../../src/commands/xml/index.js";

for (const [name, xml, diagnostic] of [
  ["empty children", "<r>" + "<a/>".repeat(10_000) + "</r>", "XML resource limit exceeded"],
  ["depth", "<a>".repeat(65) + "</a>".repeat(65), "XML resource limit exceeded"],
  ["content", "<r>" + "<!--x-->".repeat(10_000) + "</r>", "XML content node limit exceeded"],
] as const) test(`xmllint --noout bounds configured parsed ${name} independently of output`, async () => {
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()), limits: api.cloudflareWorkerLimits })
    .use(xmlCommands({ limits: { maxOutputBytes: 1024, maxNodes: 10_000, maxDepth: 64 } }));
  try {
    const result = await shell.exec("xmllint --noout", { stdin: Buffer.from(xml) });
    assert.equal(result.exitCode, 5, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `xmllint: ${diagnostic}\n`);
  } finally { await shell.dispose(); }
});

for (const [command, xml, expected] of [
  ["xq . /input", "<a>text</a>", '{\n  "a": "text"\n}\n'],
  ["xq -r '.root.item[]' /input", "<root><item>one</item><item>two</item></root>", "one\ntwo\n"],
  ["xq -c . /input", '<root id="7"><empty/><value>  hi &amp; bye </value>tail</root>', '{"root":{"@id":"7","empty":null,"value":"hi & bye","#text":"tail"}}\n'],
  ["xq -r --arg key a '.[$key]' /input", "<a>text</a>", "text\n"],
  ["xq -sc . /input /other", "<a>text</a>", '[{"a":"text"},{"b":null}]\n'],
  ["xq -c .", '<r xmlns:p="urn:p"><p:a p:id="1"><![CDATA[ hi ]]><!--ignore--></p:a></r>', '{"r":{"@xmlns:p":"urn:p","p:a":{"@p:id":"1","#text":"hi"}}}\n'],
  ["xq --null-input -c '42'", "<a/>", "42\n"],
  ["xq -cS .", '<r b="2" a="1"><i>3</i><i>4</i></r>', '{"r":{"@a":"1","@b":"2","i":["3","4"]}}\n'],
  ["xq -c .", '<r xmlns="urn:r"><a xmlns="">ok</a><b xmlns="urn:r"/></r>', '{"r":{"@xmlns":"urn:r","a":{"@xmlns":"","#text":"ok"},"b":{"@xmlns":"urn:r"}}}\n'],
  ["xq -c .", '<__proto__ constructor="safe"><__proto__>value</__proto__></__proto__>', '{"__proto__":{"@constructor":"safe","__proto__":"value"}}\n'],
  ["xq -r -f /filter /input", "<a>text</a>", "text\n"],
] as const) test(`xq applies jq filters to converted XML: ${command}`, async () => {
  const fs = api.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from(xml));
  await writeFuseFile(fs, "/other", Buffer.from("<b/>"));
  await writeFuseFile(fs, "/filter", Buffer.from(".a"));
  const shell = new api.Shell({ fs: fs }).use(xqCommands());
  try {
    const result = await shell.exec(command, { stdin: Buffer.from(xml) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

for (const [command, xml, limits, status, diagnostic] of [
  ["xq .", "<a/>", { maxInputBytes: 3 }, 5, "maxInputBytes"],
  ["xq .", "<a><b/></a>", { maxNodes: 1 }, 5, "resource limit"],
  ["xq -r .a", "<a>long</a>", { maxOutputBytes: 2 }, 5, "maxOutputBytes"],
  ["xq .a", "<a/>", { maxSourceBytes: 1 }, 5, "maxSourceBytes"],
  ["xq '.r.i[]'", "<r><i>1</i><i>2</i></r>", { maxResults: 1 }, 5, "maxResults"],
  ["xq .", "<!DOCTYPE a><a/>", {}, 1, "DTD"],
  ["xq -e .a", "<a/>", {}, 1, ""],
  ["xq '/a'", "<a/>", {}, 3, ""],
  ["xq --unsupported .", "<a/>", {}, 2, "unsupported option"],
  ["xq --null-input -c '42'", "not XML", {}, 1, "Invalid XML"],
] as const) test(`xq preserves bounded failures and jq statuses: ${command} ${JSON.stringify(limits)}`, async () => {
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xqCommands({ limits }));
  try {
    const result = await shell.exec(command, { stdin: Buffer.from(xml) });
    assert.equal(result.exitCode, status, result.stderr);
    if (diagnostic) assert.ok(result.stderr.includes(diagnostic), result.stderr);
  } finally { await shell.dispose(); }
});

test("xq rejects mismatched closing tags before emitting JSON", async () => {
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xqCommands());
  try {
    const result = await shell.exec("xq .", { stdin: Buffer.from("<a><broken></a>") });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "xq: Invalid XML: mismatched closing tag\n");
  } finally { await shell.dispose(); }
});

test("xq counts original XML bytes across files rather than JSON expansion", async () => {
  const fs = api.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", Buffer.from("<a/>"));
  await writeFuseFile(fs, "/b", Buffer.from("<b/>"));
  const shell = new api.Shell({ fs: fs }).use(xqCommands({ limits: { maxInputBytes: 4 } }));
  try {
    const single = await shell.exec("xq -c . /a");
    assert.equal(single.exitCode, 0, single.stderr);
    assert.equal(single.stdout, '{"a":null}\n');
    const multiple = await shell.exec("xq -c . /a /b");
    assert.equal(multiple.exitCode, 5, multiple.stderr);
    assert.ok(multiple.stderr.includes("maxInputBytes"));
  } finally { await shell.dispose(); }
});

test("xq observes cancellation and closes its XML input", async () => {
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "xq XML input" });
  let closed = false;
  const stdin = (async function* () {
    try { yield Buffer.from("<a>"); controller.abort(reason); yield Buffer.from("text</a>"); }
    finally { closed = true; }
  })();
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xqCommands());
  try {
    await assert.rejects(shell.exec("xq .", { stdin, signal: controller.signal }), error => error === reason);
    assert.equal(closed, true);
  } finally { await shell.dispose(); }
});

test("XML querying exposes an explicit command family", () => {
  assert.equal(Object.hasOwn(api, "xmlCommands"), true);
  assert.equal(Object.hasOwn(api, "createXmlCommands"), true);
});

for (const backend of ["memory", "s3"] as const) {
  test(`XML querying reads only the supplied ${backend} filesystem`, async () => {
    const fs = backend === "memory" ? api.createMemoryFuseFileSystem()
      : createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["bucket"] }), bucket: "bucket" });
    await writeFuseFile(fs, "/document.xml", new TextEncoder().encode("<root><value>virtual</value></root>"));
    const shell = new api.Shell({ fs: fs }).use(api.agentCommands());
    try {
      const result = await shell.exec("xmllint --xpath 'string(/root/value)' /document.xml");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "virtual\n");
      const filtered = await shell.exec("xq -r .root.value /document.xml");
      assert.equal(filtered.exitCode, 0, filtered.stderr);
      assert.equal(filtered.stdout, "virtual\n");
    } finally { await shell.dispose(); }
  });
}

for (const [axis, value, source, input] of [
  ["maxSourceBytes", 3, "/root", "<root/>"],
  ["maxInputBytes", 3, "/r", "<r/>"],
  ["maxOutputBytes", 2, "string(/r)", "<r>long</r>"],
  ["maxResults", 1, "/r/i", "<r><i/><i/></r>"],
  ["maxSteps", 3, "/r", "<r/>"],
] as const) {
  test(`XML independently enforces ${axis}`, async () => {
    const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xmlCommands({ limits: { [axis]: value } }));
    try {
      const result = await shell.exec(`xmllint --xpath '${source}'`, { stdin: new TextEncoder().encode(input) });
      assert.equal(result.exitCode, 5, result.stderr);
      assert.match(result.stderr, new RegExp(axis));
      if (axis === "maxOutputBytes") assert.ok(Buffer.byteLength(result.stdout) <= value);
    } finally { await shell.dispose(); }
  });
}

test("XML configuration is validated and captured before invocation", async () => {
  for (const value of [0, -1, 0.5, NaN]) assert.throws(() => createXmlCommands({ limits: { maxNodes: value } }), RangeError);
  assert.doesNotThrow(() => createXmlCommands({ limits: { maxDepth: 257 } }));
  assert.doesNotThrow(() => createXmlCommands({ limits: { maxNodes: Infinity } }));
  const limits: Partial<XmlQueryLimits> = { maxOutputBytes: 2 };
  const plugin = xmlCommands({ limits });
  Object.assign(limits, { maxOutputBytes: 1000 });
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(plugin);
  try {
    const result = await shell.exec("xmllint --xpath 'string(/r)'", { stdin: new TextEncoder().encode("<r>long</r>") });
    assert.equal(result.exitCode, 5);
  } finally { await shell.dispose(); }
});

test("XML command replacement preflights the whole family", async () => {
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) });
  shell.commands.register({ name: "xmllint", execute: async () => ({ exitCode: 0 }) });
  assert.throws(() => xmlCommands().setup(shell), /already registered/u);
  assert.equal(shell.commands.has("xq"), false);
  await xmlCommands({ replace: true }).setup(shell);
  assert.equal(shell.commands.has("xq"), true);
  await shell.dispose();
});

test("XML charges empty input chunks before exhausting a finite producer", async () => {
  let reads = 0;
  const stdin = { async *[Symbol.asyncIterator]() {
    for (let index = 0; index < 64; index++) { reads++; yield new Uint8Array(); }
  } };
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xmlCommands({ limits: { maxSteps: 8 } }));
  try {
    const result = await shell.exec("xmllint --xpath '/r'", { stdin });
    assert.equal(result.exitCode, 5, result.stderr);
    assert.ok(reads < 64, `producer exhausted after ${reads} reads`);
  } finally { await shell.dispose(); }
});

test("XML empty-chunk input yields to timer cancellation", async () => {
  let reads = 0;
  const stdin = { async *[Symbol.asyncIterator]() {
    for (let index = 0; index < 5000; index++) { reads++; yield new Uint8Array(); }
  } };
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "empty-chunk input" });
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xmlCommands());
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(shell.exec("xmllint --xpath '/r'", { stdin, signal: controller.signal }), error => error === reason);
    assert.ok(reads < 5000, `producer exhausted after ${reads} reads`);
  } finally { clearTimeout(timer); await shell.dispose(); }
});

test("XML result limits apply after predicates select the result set", async () => {
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xmlCommands({ limits: { maxResults: 1 } }));
  try {
    const result = await shell.exec("xmllint --xpath '/r/i[1]'", { stdin: new TextEncoder().encode("<r><i/><i/></r>") });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "<i/>\n");
  } finally { await shell.dispose(); }
});

test("XML native VFS admission reports the configured input limit", async () => {
  const backing = api.createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/d", new TextEncoder().encode("<r/>"));
  const shell = new api.Shell({ fs: backing }).use(xmlCommands({ limits: { maxInputBytes: 3 } }));
  try {
    const result = await shell.exec("xmllint --xpath '/r' /d");
    assert.equal(result.exitCode, 5, result.stderr);
    assert.match(result.stderr, /maxInputBytes/u);
    assert.equal(result.stdout, "");
  } finally { await shell.dispose(); }
});

test("XML retains a leading BOM in a filename as part of its identity", async () => {
  const fs = api.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/\ufeffd", new TextEncoder().encode("<r>bom</r>"));
  await writeFuseFile(fs, "/d", new TextEncoder().encode("<r>wrong</r>"));
  const shell = new api.Shell({ fs: fs }).use(xmlCommands());
  try {
    const result = await shell.exec("xmllint --xpath 'string(/r)' '\ufeffd'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "bom\n");
  } finally { await shell.dispose(); }
});

test("XML serialization escapes decoded carriage returns while string values remain raw", async () => {
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xmlCommands());
  try {
    for (const [query, expected] of [["/r", "<r>&#13;</r>\n"], ["/r/text()", "&#13;\n"], ["string(/r)", "\r\n"]]) {
      const result = await shell.exec(`xmllint --xpath '${query}'`, { stdin: new TextEncoder().encode("<r>&#13;</r>") });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
    }
  } finally { await shell.dispose(); }
});

for (const [command, input, stdout] of [
  ["xmllint --xpath '/'", "<root/>", '<?xml version="1.0" encoding="UTF-8"?>\n<root/>\n\n'],
  ["xmllint --xpath 'count(/root/value)'", "<root><value/><value/></root>", "2\n"],
  ["xmllint --xpath 'boolean(/root/missing)' -", "<root/>", "false\n"],
  ["xmllint --xpath 'string(/root)'", "<root>before<child>inside</child>after</root>", "beforeinsideafter\n"],
  ["xmllint --xpath '/root/value'", '<root><value a="&amp;">hello</value><value/></root>', '<value a="&amp;">hello</value>\n<value/>\n'],
] as const) {
  test(`XML stdin query: ${command}`, async () => {
    const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(api.agentCommands());
    try {
      const result = await shell.exec(command, { stdin: new TextEncoder().encode(input) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, stdout);
    } finally { await shell.dispose(); }
  });
}

for (const [command, input, status] of [
  ["xmllint --xpath '/root/missing'", "<root/>", 11],
  ["xmllint --xpath '/root'", "<!DOCTYPE root><root/>", 4],
  ["xmllint --xpath '/root'", "<root><broken></root>", 4],
  ["xmllint --xpath '/root'", '<root a="&unknown;"/>', 4],
  ["xmllint '/root'", "<root/>", 4],
  ["xmllint --xpath '/root' /one /two", "<root/>", 4],
] as const) {
  test(`XML refuses unsupported input: ${command}: ${input}`, async () => {
    const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(api.agentCommands());
    try {
      const result = await shell.exec(command, { stdin: new TextEncoder().encode(input) });
      assert.equal(result.exitCode, status, result.stderr);
      assert.equal(result.stdout, "");
      assert.notEqual(result.stderr, "");
    } finally { await shell.dispose(); }
  });
}

for (const [flags, input, stdout] of [
  ["--noout", "<a/>", ""],
  ["--format", '<a x="é😀">é😀</a>', '<?xml version="1.0"?>\n<a x="&#xE9;&#x1F600;">&#xE9;&#x1F600;</a>\n'],
  ["--format", '<?xml version="1.0" encoding="utf-8"?><a>é</a>', '<?xml version="1.0" encoding="utf-8"?>\n<a>é</a>\n'],
  ["--format", '<a> <b/>after</a>', '<?xml version="1.0"?>\n<a><b/>after</a>\n'],
  ["--format", "<a><b/></a>", '<?xml version="1.0"?>\n<a>\n  <b/>\n</a>\n'],
  ["--c14n", "<a><b/></a>", "<a><b></b></a>"],
  ["--format --noout", "<a><b/></a>", ""],
  ["--format", "<a> </a>", '<?xml version="1.0"?>\n<a> </a>\n'],
  ["--format", '<a xml:space="preserve"><b/><c/></a>', '<?xml version="1.0"?>\n<a xml:space="preserve">\n  <b/>\n  <c/>\n</a>\n'],
  ["--format", '<a xml:space="preserve"> <b/> </a>', '<?xml version="1.0"?>\n<a xml:space="preserve"> <b/> </a>\n'],
  ["--format", '<a xmlns:z="urn:z" x="1" xmlns="urn:a" y="2"/>', '<?xml version="1.0"?>\n<a xmlns:z="urn:z" xmlns="urn:a" x="1" y="2"/>\n'],
  ["--format", "<a> \n <b/> \n</a>", '<?xml version="1.0"?>\n<a>\n  <b/>\n</a>\n'],
  ["--format", "<a>x<b/> </a>", '<?xml version="1.0"?>\n<a>x<b/> </a>\n'],
  ["--format --c14n", "<a> <b/> </a>", "<a><b></b></a>"],
  ["--c14n --format", "<a> <b/> </a>", "<a><b></b></a>"],
  ["--format", "<a>hi<b/>bye</a>", '<?xml version="1.0"?>\n<a>hi<b/>bye</a>\n'],
  ["--format", "<a><![CDATA[x]]><b/></a>", '<?xml version="1.0"?>\n<a><![CDATA[x]]><b/></a>\n'],
  ["--c14n", '<a z="&#9;&#10;&#13;&quot;" a="&amp;">&lt;&gt;&#13;<![CDATA[&]]></a>', '<a a="&amp;" z="&#x9;&#xA;&#xD;&quot;">&lt;&gt;&#xD;&amp;</a>'],
  ["--c14n", '<a xmlns="urn:a" xmlns:p="urn:p"><b xmlns="urn:a" xmlns:p="urn:p"/><c xmlns=""/></a>', '<a xmlns="urn:a" xmlns:p="urn:p"><b></b><c xmlns=""></c></a>'],
  ["--c14n", '<a xmlns:z="urn:z" xmlns:b="urn:b" z:a="1" b:z="2" c="3" b:a="4"/>', '<a xmlns:b="urn:b" xmlns:z="urn:z" c="3" b:a="4" b:z="2" z:a="1"></a>'],
  ["--c14n", '<a> \n <b/> \n</a>', '<a> \n <b></b> \n</a>'],
  ["--c14n", '<a xmlns=""/>', '<a></a>'],
  ["--c14n", '<?xml version="1.0"?><!--pre--><?go x?><a><!--inside--></a><!--post--><?after y?>', '<!--pre-->\n<?go x?>\n<a><!--inside--></a>\n<!--post-->\n<?after y?>'],
  ["--format", '<!--pre--><a><!--inside--><?go x?><b/></a><!--post-->', '<?xml version="1.0"?>\n<!--pre-->\n<a>\n  <!--inside-->\n  <?go x?>\n  <b/>\n</a>\n<!--post-->\n'],
] as const) {
  for (const file of [false, true]) test(`xmllint document mode ${flags} from ${file ? "VFS" : "stdin"}: ${input}`, async () => {
    const fs = api.createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
    const shell = new api.Shell({ fs: fs }).use(api.agentCommands());
    try {
      const result = await shell.exec(`xmllint ${flags} ${file ? "/input" : "-"}`, { stdin: new TextEncoder().encode(input) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
    } finally { await shell.dispose(); }
  });
}

for (const mode of ["--noout", "--format", "--c14n"]) {
  test(`xmllint ${mode} preserves XML refusals and resource limits`, async () => {
    const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xmlCommands({ limits: { maxDepth: 2, maxOutputBytes: 4 } }));
    try {
      for (const input of ["<a><b></a>", "<!DOCTYPE a><a/>", "<a>&external;</a>"]) {
        const result = await shell.exec(`xmllint ${mode} -`, { stdin: new TextEncoder().encode(input) });
        assert.equal(result.exitCode, 4, result.stderr);
        assert.equal(result.stdout, "");
      }
      const depth = await shell.exec(`xmllint ${mode} -`, { stdin: new TextEncoder().encode("<a><b><c/></b></a>") });
      assert.equal(depth.exitCode, 5, depth.stderr);
      const output = await shell.exec(`xmllint ${mode} -`, { stdin: new TextEncoder().encode("<a/>") });
      assert.equal(output.exitCode, mode === "--noout" ? 0 : 5, output.stderr);
      assert.ok(Buffer.byteLength(output.stdout) <= 4);
    } finally { await shell.dispose(); }
  });
}

test("xmllint canonicalization rejects relative namespace URIs", async () => {
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xmlCommands());
  try {
    for (const input of ['<a xmlns:p="relative"/>', '<!--pre--><a><b xmlns:p="relative"/></a>']) {
      const result = await shell.exec("xmllint --c14n -", { stdin: new TextEncoder().encode(input) });
      assert.equal(result.exitCode, 6, result.stderr);
      assert.equal(result.stdout, "");
    }
  } finally { await shell.dispose(); }
});

for (const mode of ["--noout", "--format", "--c14n"]) {
  test(`xmllint ${mode} yields to cancellation and closes input`, async () => {
    let closed = false;
    const stdin = { async *[Symbol.asyncIterator]() {
      try { while (true) yield new Uint8Array(); }
      finally { closed = true; }
    } };
    const controller = new AbortController();
    const reason = Object.freeze({ cancelled: mode });
    const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(xmlCommands());
    const timer = setTimeout(() => controller.abort(reason), 0);
    try {
      await assert.rejects(shell.exec(`xmllint ${mode} -`, { stdin, signal: controller.signal }), error => error === reason);
      assert.equal(closed, true);
    } finally { clearTimeout(timer); await shell.dispose(); }
  });
}

test("xmllint document arguments fail before consuming input and admit literal filenames", async () => {
  let reads = 0;
  const stdin = { async *[Symbol.asyncIterator]() { reads++; yield new TextEncoder().encode("<a/>"); } };
  const fs = api.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/--input", new TextEncoder().encode("<a/>"));
  const shell = new api.Shell({ fs: fs }).use(xmlCommands());
  try {
    for (const command of ["xmllint --format --huge -", "xmllint --c14n --schema"]) {
      const result = await shell.exec(command, { stdin });
      assert.equal(result.exitCode, 2, result.stderr);
    }
    await writeFuseFile(fs, "/one", new TextEncoder().encode("<one/>"));
    await writeFuseFile(fs, "/two", new TextEncoder().encode("<two/>"));
    const multiple = await shell.exec("xmllint --noout /one /two", { stdin });
    assert.equal(multiple.exitCode, 0, multiple.stderr);
    assert.equal(multiple.stdout, "");
    assert.equal(reads, 0);
    const result = await shell.exec("xmllint --noout -- --input");
    assert.equal(result.exitCode, 0, result.stderr);
  } finally { await shell.dispose(); }
});

test("xmllint supports --noout before or after --xpath and validates default document output", async () => {
  const fs = api.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/test.xml", Buffer.from("<root><item id=\"1\">hello</item><item id=\"2\">world</item></root>\n"));
  const shell = new api.Shell({ fs: fs, cwd: "/" }).use(xmlCommands());
  const defaultOut = await shell.exec("xmllint test.xml");
  assert.equal(defaultOut.exitCode, 0);
  assert.equal(defaultOut.stdout, "<?xml version=\"1.0\"?>\n<root><item id=\"1\">hello</item><item id=\"2\">world</item></root>\n");

  for (const command of [
    "xmllint --noout --xpath \"//item/text()\" test.xml",
    "xmllint --xpath \"//item/text()\" --noout test.xml",
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "hello\nworld\n");
  }
});

for (const factory of [createXmlCommands, createXmllintCommands, createXqCommands]) test(`${factory.name} captures one limits configuration`, () => {
  let reads = 0;
  factory({ get limits() { reads++; return { maxNodes: reads === 1 ? 100 : 1 }; } });
  assert.equal(reads, 1);
});
