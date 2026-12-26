import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem, type FuseTreeEntry } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createTreeCommand, type TreeCommandsOptions } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], options: TreeCommandsOptions = {}, env: CommandContext["env"] = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTreeCommand(options).execute({ command: "tree", args, cwd: "/", env, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

async function fixture(nativeName = Uint8Array.of(255)) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/raw", { recursive: true });
  for (const name of ["raw/child", "normal", "�", "\ufeffbom"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
  const raw = new TextEncoder().encode("raw");
  const lookup = fs.lookup.bind(fs), readdir = fs.readdir.bind(fs);
  fs.lookup = (parent, name, options) => lookup(parent, name.length === nativeName.length && name.every((byte, index) => byte === nativeName[index]) ? raw : name, options);
  fs.readdir = async (...args) => {
    const page = await readdir(...args);
    return { ...page, entries: page.entries.map(entry => ({ ...entry, name: new TextDecoder().decode(entry.name) === "raw" ? nativeName : entry.name })) };
  };
  return fs;
}

// tree 2.2.1's documented default escapes nonprintable filename bytes in octal.
for (const scan of [false, true]) test(`tree lists byte names without losing UTF-8 siblings (scan=${scan})`, async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  if (scan) {
    const rows: FuseTreeEntry[] = [];
    for (const name of ["normal", "�", "\ufeffbom", "raw", "raw/child"]) {
      const attr = await statFusePath(fs, `/work/${name}`, { followFinal: false });
      const path = name.startsWith("raw") ? Uint8Array.from([255, ...new TextEncoder().encode(name.slice(3))]) : new TextEncoder().encode(name);
      rows.push({ path, type: attr.type, attr });
    }
    fs.scanTree = async () => rows;
  }
  assert.deepEqual(await run(fs, ["--charset=ASCII", "/work"]), {
    exitCode: 0, stderr: "", stdout: Buffer.from("/work\n|-- normal\n|-- \\357\\273\\277bom\n|-- \\357\\277\\275\n`-- \\377\n    `-- child\n\n2 directories, 4 files\n"),
  });
});

test("tree preserves raw full paths and -N output; -q replaces invalid bytes", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const literal = await run(fs, ["-Nfi", "--noreport", "/work"]);
  assert.equal(literal.exitCode, 0, literal.stderr);
  assert.equal(literal.stderr, "");
  assert.deepEqual(literal.stdout, Buffer.concat([Buffer.from("/work\n/work/normal\n/work/\ufeffbom\n/work/�\n/work/"), Buffer.from([255]), Buffer.from("\n/work/"), Buffer.from([255]), Buffer.from("/child\n")]));
  const question = await run(fs, ["-qi", "--noreport", "-I", "normal|*bom|�", "/work"], {}, { LC_ALL: "C.UTF-8" });
  assert.deepEqual(question, { exitCode: 0, stdout: Buffer.from("/work\n?\nchild\n"), stderr: "" });
});

test("tree byte names retain traversal and output limits", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  await assert.rejects(run(fs, ["/work"], { limits: { maxEntries: 2 } }), /entry limit exceeded/);
  await assert.rejects(run(fs, ["/work"], { limits: { maxOutputBytes: 12 } }), /output limit exceeded/);
});

test("tree -q replaces each C-locale byte and preserves UTF-8 names", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/r");
  for (const name of ["é", "界"]) await writeFuseFile(fs, `/r/${name}`, Buffer.from("a"));
  // Recorded tree 2.2.1 unicode-C--qi output and C.UTF8 control.
  for (const [locale, expected] of [["C", "r\n??\n???\n"], ["C.UTF8", "r\né\n界\n"]] as const) {
    assert.deepEqual(await run(fs, ["-qi", "--noreport", "r"], {}, { LC_ALL: locale, TZ: "UTC0" }),
      { exitCode: 0, stderr: "", stdout: Buffer.from(expected) });
  }
  assert.deepEqual(await run(fs, ["-qQi", "--noreport", "r"], {}, { LC_ALL: "C" }),
    { exitCode: 0, stderr: "", stdout: Buffer.from('"r"\n"??"\n"???"\n') });
  assert.deepEqual(await run(fs, ["-qNi", "--noreport", "r"], {}, { LC_ALL: "C" }),
    { exitCode: 0, stderr: "", stdout: Buffer.from("r\né\n界\n") });
  await assert.rejects(run(fs, ["-qi", "--noreport", "r"], { limits: { maxOutputBytes: 8 } }, { LC_ALL: "C" }),
    /output limit exceeded/);
  assert.deepEqual(await readFuseFile(fs, "/r/é"), Uint8Array.of(97));
  assert.deepEqual(await readFuseFile(fs, "/r/界"), Uint8Array.of(97));
});

// Recorded tree 2.2.1 output: named ASCII escapes survive -q only in C locales.
for (const [byte, cName, utf8Name] of [
  [0x01, "a?z", "a?z"],
  [0x08, "a\\bz", "a?z"],
  [0x09, "a\\tz", "a?z"],
  [0x0a, "a\\nz", "a?z"],
  [0x0c, "a\\fz", "a?z"],
  [0x0d, "a\\rz", "a?z"],
  [0x1b, "a?z", "a?z"],
  [0x7f, "a?z", "a?z"],
  [0x20, "a z", "a z"],
  [0x41, "aAz", "aAz"],
] as const) {
  for (const locale of ["C", "C.UTF-8"]) for (const quote of [false, true]) {
    // The separate native C-locale convention for unquoted spaces is excluded.
    if (byte === 0x20 && locale === "C" && !quote) continue;
    test(`tree -q ASCII ${byte.toString(16)} (${locale}, quote=${quote})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/d");
      await writeFuseFile(fs, `/d/a${String.fromCharCode(byte)}z`, Uint8Array.of(120));
      const name = locale === "C" ? cName : utf8Name;
      assert.deepEqual(await run(fs, [quote ? "-qQi" : "-qi", "--charset=ASCII", "--noreport", "d"], {}, { LC_ALL: locale }),
        { exitCode: 0, stderr: "", stdout: Buffer.from(quote ? `"d"\n"${name}"\n` : `d\n${name}\n`) });
    });
  }
}

test("tree -q preserves mixed valid and malformed filename bytes", async t => {
  const fs = await fixture(Uint8Array.of(0xc3, 0xa9, 0xff, 0xc3, 0x28));
  t.after(() => fs.destroy());
  for (const [locale, name] of [["C", "????("], ["C.UTF8", "é??("]] as const) {
    assert.deepEqual(await run(fs, ["-qi", "--noreport", "-I", "normal|*bom|�", "/work"], {}, { LC_ALL: locale }),
      { exitCode: 0, stderr: "", stdout: Buffer.from(`/work\n${name}\nchild\n`) });
  }
});

test("tree -x lists a foreign device without opening it and resets for each operand", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/work/mount", { recursive: true });
  await mkdirFusePath(fs, "/work/local");
  await writeFuseFile(fs, "/work/mount/foreign", new Uint8Array());
  await writeFuseFile(fs, "/work/local/child", new Uint8Array());
  const mount = await fs.lookup((await fs.lookup(fs.root, new TextEncoder().encode("work"))).ino, new TextEncoder().encode("mount"));
  const lookup = fs.lookup.bind(fs), getattr = fs.getattr.bind(fs), opendir = fs.opendir.bind(fs);
  fs.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: { ...entry.attr, dev: entry.ino === mount.ino ? 2n : 1n } }; };
  fs.getattr = async (...args) => ({ ...await getattr(...args), dev: args[0] === mount.ino ? 2n : 1n });
  let opened = 0, scanned = 0;
  fs.opendir = (...args) => { if (args[0] === mount.ino) opened++; return opendir(...args); };
  fs.scanTree = async () => { scanned++; throw new Error("-x must not scan across devices"); };
  const result = await run(fs, ["-x", "/work"]);
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.from("/work\n|-- local\n|   `-- child\n`-- mount\n\n3 directories, 1 file\n") });
  assert.equal(opened, 0);
  assert.equal(scanned, 0);
  const roots = await run(fs, ["-xi", "--noreport", "/work", "/work/mount"]);
  assert.equal(roots.exitCode, 0, roots.stderr);
  assert.ok(roots.stdout.toString().endsWith("/work/mount\nforeign\n"));
  assert.equal(opened, 1);
  const pages = await run(fs, ["-xRL1", "-H", "/", "--noreport", "/work"]);
  assert.equal(pages.exitCode, 0, pages.stderr);
  assert.equal(opened, 1);
  await assert.rejects(readFuseFile(fs, "/work/mount/00Tree.html"), { code: "ENOENT" });
  assert.ok((await readFuseFile(fs, "/work/local/00Tree.html")).length > 0);
});


test("tree escapes byte names in structured formats and percent-encodes link bytes", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const json = await run(fs, ["-Ji", "--noreport", "/work"]);
  assert.equal(json.exitCode, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout.toString())[0].contents.at(-1), {
    type: "directory", name: "\\377", contents: [{ type: "file", name: "child" }],
  });
  const xml = await run(fs, ["-Xi", "--noreport", "/work"]);
  assert.equal(xml.exitCode, 0, xml.stderr);
  assert.ok(xml.stdout.toString().includes('<directory name="\\377">'));
  const html = await run(fs, ["-H", "https://example.test", "-RL1", "--noreport", "/work"]);
  assert.equal(html.exitCode, 0, html.stderr);
  assert.ok(html.stdout.toString().includes('href="https://example.test/work/%FF/00Tree.html">\\377</a>'));
  assert.ok(Buffer.from(await readFuseFile(fs, "/work/raw/00Tree.html")).toString().includes('href="https://example.test/work/%FF/child">child</a>'));
});

test("tree reads scoped filters and follows byte link targets without changing their identity", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/work/raw/.gitignore", Buffer.from("child\n"));
  await symlinkFusePath(fs, "raw", "/work/link");
  const readlink = fs.readlink.bind(fs);
  fs.readlink = async (...args) => {
    const target = await readlink(...args);
    return new TextDecoder().decode(target) === "raw" ? Uint8Array.of(255) : target;
  };
  const result = await run(fs, ["-li", "--gitignore", "--noreport", "/work"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.toString().includes("link -> \\377\n"));
  assert.ok(!result.stdout.toString().includes("child"));
  assert.deepEqual(await readFuseFile(fs, "/work/raw/.gitignore"), new TextEncoder().encode("child\n"));
});


test("tree keeps valid UTF-8 beside malformed sequences within one filename", async t => {
  const fs = await fixture(Uint8Array.of(0xc3, 0xa9, 0xff, 0xc3, 0x28));
  t.after(() => fs.destroy());
  const result = await run(fs, ["-i", "--noreport", "/work"], {}, { LC_ALL: "C.UTF-8" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.toString().includes("é\\377\\303(\nchild\n"));
});

test("tree keeps scoped filter paths relative to roots with trailing slashes", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/work/.gitignore", Buffer.from("/normal\n"));
  const result = await run(fs, ["--gitignore", "-i", "--noreport", "/work//"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(!result.stdout.toString().includes("normal"));
});
