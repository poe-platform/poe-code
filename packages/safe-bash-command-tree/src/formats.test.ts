import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTreeCommand, type TreeCommandsOptions } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/sub/deep", { recursive: true });
  for (const name of ["a.txt", "sub/b.txt"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
  return fs;
}

async function run(args: string[], overrides: Partial<CommandContext> = {}, options: TreeCommandsOptions = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: "tree", args, cwd: "/", env: { LC_ALL: "C" }, fs: await fixture(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...overrides };
  const result = await createTreeCommand(options).execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), bytes: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString(), fs: context.fs };
}

// Compact output recorded with tree 2.2.1; no native processes run in these tests.
test("tree XML preserves nesting, reports and compact formatting", async () => {
  const result = await run(["-Xi", "work"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '<?xml version="1.0" encoding="ASCII"?><tree><directory name="work">\n<file name="a.txt"></file><directory name="sub">\n<file name="b.txt"></file><directory name="deep"></directory></directory></directory><report><directories>3</directories><files>2</files></report></tree>\n');
  const pretty = await run(["-X", "-L1", "--noreport", "work"]);
  assert.equal(pretty.stdout, '<?xml version="1.0" encoding="ASCII"?>\n<tree>\n  <directory name="work">\n    <file name="a.txt"></file>\n    <directory name="sub"></directory>\n  </directory>\n</tree>\n');
});

test("tree reads path lists and tab lists without looking up listed paths", async () => {
  for (const [option, input] of [["--fromfile", "a/b\na/c\nempty/\n"], ["--fromtabfile", "a\n\tb\n\tc\nempty\n"]]) {
    const result = await run([option!, "-Ji"], { stdin: toByteSource(input!) });
    assert.equal(result.exitCode, 0, result.stderr);
    const entries = JSON.parse(result.stdout)[0].contents;
    assert.deepEqual(entries[0], { type: "directory", name: "a", contents: [{ type: "file", name: "b" }, { type: "file", name: "c" }] });
    assert.equal(entries[1].type, option === "--fromfile" ? "directory" : "file");
  }
  const fs = await fixture();
  await writeFuseFile(fs, "/list", Buffer.from("a/b\na/c\nlink -> a -> b\n"));
  const result = await run(["--fromfile", "--fflinks", "-Ji", "list"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout)[0].contents[1], { type: "link", name: "link", target: "a -> b" });
  const filtered = await run(["--fromfile", "-L1", "-P", "*.txt", "--noreport"], { stdin: toByteSource("a/b\nkeep.txt\nno.md\n.hidden\n") });
  assert.equal(filtered.stdout, ".\n|-- a\n`-- keep.txt\n");
});

test("tree writes output through the virtual filesystem", async () => {
  const result = await run(["-Ji", "-o", "/result", "work"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(JSON.parse(Buffer.from(await readFuseFile(result.fs, "/result")).toString())[0].name, "work");
  const failed = await run(["-o", "/absent/result", "work"]);
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /tree:/);
});

test("tree path-list filters also match basenames with literal globstar slashes", async () => {
  for (const [flag, stdout] of [
    ["-P", ".\nsub\n"],
    ["-I", ".\na.txt\nb.js\nsub\nc.txt\n"],
  ] as const) {
    const result = await run(["--fromfile", "-i", "--noreport", flag, "**/*.txt"], {
      stdin: toByteSource("a.txt\nb.js\nsub/c.txt\n"),
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  }
});

test("tree HTML supports escaped titles, links, custom intro/outro and no links", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, '/work/a&".txt', new Uint8Array());
  await writeFuseFile(fs, "/intro", Buffer.from("<main>\n"));
  await writeFuseFile(fs, "/outro", Buffer.from("</main>\n"));
  const result = await run(["-H", "https://example.test/", "-T", "A & <B>", "work"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /<title>A &amp; &lt;B&gt;<\/title>/);
  assert.match(result.stdout, /href="https:\/\/example.test\/work\/a%26%22.txt">a&amp;&quot;.txt<\/a>/);
  const custom = await run(["-H", "-https://example.test/", "--hintro=/intro", "--houtro", "/outro", "--noreport", "work"], { fs });
  assert.ok(custom.stdout.startsWith("<main>\n"));
  assert.ok(custom.stdout.endsWith("</main>\n"));
  assert.match(custom.stdout, /href="https:\/\/example.test\/a.txt"/);
  const plain = await run(["-H", "/", "--nolinks", "work"]);
  assert.equal(plain.exitCode, 0, plain.stderr);
  assert.ok(!plain.stdout.includes("<a "));
  assert.match(plain.stdout, /3 directories, 2 files/);
});

test("tree recursive pages are virtual files with depth-relative links", async () => {
  const result = await run(["-H", "https://example.test/", "-L1", "-R", "--noreport", "work"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /href="https:\/\/example.test\/work\/sub\/00Tree.html"/);
  const page = Buffer.from(await readFuseFile(result.fs, "/work/sub/00Tree.html")).toString();
  assert.match(page, /b.txt/);
  assert.match(page, /href="https:\/\/example.test\/work\/sub\/deep\/00Tree.html"/);
  assert.ok(!page.includes('>00Tree.html<'));
  assert.match(Buffer.from(await readFuseFile(result.fs, "/work/sub/deep/00Tree.html")).toString(), /<html>/);
});

test("tree quotes, classifies and selects printable filename behavior", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, '/work/quote"name', new Uint8Array());
  await writeFuseFile(fs, "/work/control\x01", new Uint8Array());
  await writeFuseFile(fs, "/work/exec", new Uint8Array());
  await setattrFusePath(fs, "/work/exec", { mode: 0o755 });
  await symlinkFusePath(fs, "sub", "/work/link");
  const quoted = await run(["-QF", "-L1", "--noreport", "work"], { fs });
  assert.equal(quoted.exitCode, 0, quoted.stderr);
  assert.ok(quoted.stdout.startsWith('"work"/\n'));
  assert.ok(quoted.stdout.includes('"exec"*'));
  assert.ok(quoted.stdout.includes('"link" -> "sub"/'));
  assert.ok(quoted.stdout.includes('"quote\\"name"'));
  assert.ok((await run(["-q", "work"], { fs })).stdout.includes("control?"));
  assert.ok((await run(["-N", "work"], { fs })).stdout.includes("control\x01"));
});

test("tree colors and ANSI/CP437 branch bytes match small reference cases", async () => {
  const colored = await run(["-Cn", "-L1", "--noreport", "work"]);
  assert.equal(colored.exitCode, 0, colored.stderr);
  assert.equal(colored.stdout, "\x1b[01;34mwork\x1b[0m\n|-- \x1b[00ma.txt\x1b[0m\n`-- \x1b[01;34msub\x1b[0m\n");
  const ansi = await run(["-A", "-L1", "--noreport", "work"]);
  assert.equal(ansi.stdout, "work\n\x1b(0tqq \x1b(Ba.txt\n\x1b(0mqq \x1b(Bsub\n");
  const cp437 = await run(["-S", "-L1", "--noreport", "work"]);
  assert.deepEqual(cp437.bytes, Buffer.concat([Buffer.from("work\n"), Buffer.from([0xc3, 0xc4, 0xc4]), Buffer.from(" a.txt\n"), Buffer.from([0xc0, 0xc4, 0xc4]), Buffer.from(" sub\n")]));
  const env = await run(["-C", "-L1", "work"], { env: { TREE_COLORS: "di=35:*.txt=31" } });
  assert.ok(env.stdout.includes("\x1b[35mwork"));
  assert.ok(env.stdout.includes("\x1b[31ma.txt"));
});

test("tree OSC8 links use virtual absolute paths and supplied authority", async () => {
  const result = await run(["--hyperlink", "--scheme", "https", "--authority=example.test", "-L1", "--noreport", "work"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.startsWith("\x1b]8;;https://example.test/work/\x1b\\work\x1b]8;;\x1b\\\n"));
  assert.ok(result.stdout.includes("\x1b]8;;https://example.test/work/a.txt\x1b\\a.txt\x1b]8;;\x1b\\"));
});

test("alternate inputs and outputs retain resource limits and cancellation", async () => {
  await assert.rejects(run(["--fromfile"], { stdin: toByteSource("a/b/c\n") }, { limits: { maxEntries: 2 } }), /entry limit/);
  await assert.rejects(run(["--fromtabfile"], { stdin: toByteSource("a\n\tb\n\t\tc\n") }, { limits: { maxDepth: 1 } }), /depth limit/);
  await assert.rejects(run(["--fromfile"], { stdin: toByteSource("123456789\n") }, { limits: { maxPathBytes: 8 } }), /path\/name limit/);
  await assert.rejects(run(["-X", "-o", "/result", "work"], {}, { limits: { maxOutputBytes: 30 } }), /output limit/);
  const abort = new AbortController();
  abort.abort(new Error("stop tree"));
  await assert.rejects(run(["--fromfile"], { signal: abort.signal }), /stop tree/);
});

test("recursive pages preserve stripped URL roots and stop at ancestor links", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "..", "/work/sub/back");
  const result = await run(["-H", "-https://example.test/", "-lRL1", "work"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  const page = Buffer.from(await readFuseFile(fs, "/work/sub/00Tree.html")).toString();
  assert.match(page, /href="https:\/\/example.test\/sub\/b.txt"/);
  assert.match(page, /recursive, not followed/);
  await assert.rejects(run(["-RL1", "work"], {}, { limits: { maxDepth: 1 } }), /depth limit/);
});

test("path input is independent of filesystem lookups and handles UTF-8 chunk boundaries", async () => {
  const fs = await fixture();
  fs.lookup = async () => { throw new Error("listed paths must not be looked up"); };
  const source = Buffer.from("café/one\ncafé/two\n");
  const result = await run(["--fromfile", "-Ji"], { fs, stdin: (async function* () {
    for (const byte of source) yield Uint8Array.of(byte);
  })() });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout)[0].contents[0].name, "café");
  const missing = await run(["--fromfile", "missing"]);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /missing/);
});

test("output errors and cancellation retire file handles and enforce shared input/output budgets", async () => {
  const fs = await fixture();
  const abort = new AbortController();
  const cause = new Error("cancel tree write");
  const write = fs.write!.bind(fs);
  fs.write = async (...args) => { const result = await write(...args); abort.abort(cause); return result; };
  await assert.rejects(run(["-o", "/result", "work"], { fs, signal: abort.signal }), error => error === cause);
  fs.write = write;
  await writeFuseFile(fs, "/result", Buffer.from("reusable"));
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "reusable");
  await assert.rejects(run(["--fromfile"], { stdin: toByteSource("a/b/c\n"), inputBudget: { maxBytes: 2, check(total) {
    if (total > 2) throw new Error("input budget");
  } } }), /input budget/);
  const invalid = await run(["-o", "/result", "--unknown"], { fs });
  assert.equal(invalid.exitCode, 2);
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "reusable");
});

test("XML attributes encode Unicode under ASCII and preserve names without markup injection", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, '/work/café&"<>', new Uint8Array());
  const result = await run(["-Xi", "--charset=ASCII", "--noreport", "work"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes('name="caf&#233;&amp;&quot;&lt;&gt;"'));
  assert.ok([...result.bytes].every(byte => byte < 128));
  const utf8 = await run(["-Xi", "--charset=UTF-8", "--noreport", "work"], { fs });
  assert.ok(utf8.stdout.includes('name="café&amp;&quot;&lt;&gt;"'));
});

// Character references preserve attribute whitespace under XML 1.0 normalization.
// These attribute values round-trip through Python ElementTree; native tree loses it.
for (const charset of ["ASCII", "UTF-8"]) for (const format of ["-X", "-Xi"]) {
  test(`XML preserves filename and target whitespace (${charset}, ${format})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    const names = [
      ["a\tb", "a&#9;b"], ["a\nb", "a&#10;b"], ["a\rb", "a&#13;b"], ["a b", "a b"],
      ['café&"<>', charset === "ASCII" ? "caf&#233;&amp;&quot;&lt;&gt;" : "café&amp;&quot;&lt;&gt;"],
      ["entity&#9;", "entity&amp;#9;"],
    ];
    for (const [name] of names) {
      await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
      await symlinkFusePath(fs, name!, `/work/link-${name}`);
    }
    await writeFuseFile(fs, "/work/.info", Buffer.from("*\n\tfirst\tcolumn\n\tsecond line\n"));
    const result = await run([format, `--charset=${charset}`, "--info", "--noreport", "work"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const attributes = [...result.stdout.matchAll(/<(?:file|link) name="([^"]*)" info="([^"]*)"(?: target="([^"]*)")?>/g)]
      .map(([, name, info, target]) => ({ name, info, ...(target === undefined ? {} : { target }) }));
    assert.deepEqual(attributes, [
      ...names.map(([, name]) => ({ name, info: "first&#9;column&#10;second line" })),
      ...names.map(([, name]) => ({ name: `link-${name}`, info: "first&#9;column&#10;second line", target: name })),
    ]);
    if (charset === "ASCII") assert.ok([...result.bytes].every(byte => byte < 128));

    const json = await run(["-Ji", `--charset=${charset}`, "--noreport", "work"], { fs });
    assert.equal(json.exitCode, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout)[0].contents, [
      ...names.map(([name]) => ({ type: "file", name })),
      ...names.map(([name]) => ({ type: "link", name: `link-${name}`, target: name })),
    ]);
  });
}

test("XML whitespace escaping preserves text, HTML labels and invalid XML character handling", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const name = "a\tb\nc\rd";
  await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
  const text = await run(["-Ni", "--noreport", "work"], { fs });
  assert.equal(text.stdout, `work\n${name}\n`);
  const html = await run(["-H", "/", "--nolinks", "--noreport", "work"], { fs });
  assert.ok(html.stdout.includes(`${name}<br>`));
  await writeFuseFile(fs, "/work/control\x01\ufffe\uffff", new Uint8Array());
  for (const charset of ["ASCII", "UTF-8"]) {
    const xml = await run(["-Xi", `--charset=${charset}`, "--noreport", "work"], { fs });
    assert.equal(xml.exitCode, 0, xml.stderr);
    assert.ok(xml.stdout.includes(`name="control${charset === "ASCII" ? "&#65533;".repeat(3) : "���"}"`));
  }
});

// tree 2.2.1 json_printfile/json_error place directory errors inside contents.
test("JSON directory read errors are contents entries and preserve diagnostics", async () => {
  const fs = await fixture();
  const opendir = fs.opendir.bind(fs);
  fs.opendir = async () => { throw new FsError("EACCES"); };
  for (const flags of [["-Ji"], ["-J"], ["-Ji", "--du"], ["-Ji", "--prune"]]) {
    const result = await run([...flags, "--noreport", "work"], { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, 'tree: work: permission denied\n');
    const entry = JSON.parse(result.stdout)[0];
    assert.equal(entry.type, "directory");
    assert.equal(entry.name, "work");
    assert.equal(Object.hasOwn(entry, "error"), false);
    assert.deepEqual(entry.contents, [{ error: 'permission denied' }]);
  }
  fs.opendir = opendir;
  const result = await run(["-Ji", "--noreport", "work/sub/deep"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ type: "directory", name: "work/sub/deep" }]);
});
