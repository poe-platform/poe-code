import { mkdirFusePath, readFuseFile, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { CommandRegistry, FsError, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFileCommand, createFileCommands, fileCommands } from "./index.js";
import { fixtures } from "./fixtures.js";
import { proxyFs, run } from "./helpers.js";

test("Office ZIP recognition crosses descriptors and ZIP64 entries within the sniff cap", async () => {
  // APPNOTE local entries: readme.txt (abc), then word/document.xml.
  for (const hex of [
    "504b0304140008000000000000000000000000000000000000000a000000726561646d652e747874616263504b0708000000000300000003000000504b03041400000000000000000000000000000000000000000011000000776f72642f646f63756d656e742e786d6c",
    "504b03042d00000000000000000000000000ffffffffffffffff0a001400726561646d652e7478740100100003000000000000000300000000000000616263504b03041400000000000000000000000000000000000000000011000000776f72642f646f63756d656e742e786d6c",
  ]) {
    const bytes = Buffer.from(hex, "hex");
    for (const [length, expected] of [
      [bytes.length, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      [bytes.length - 1, "application/zip"],
    ] as const) {
      let closed = false;
      const stdin = (async function* () {
        try { yield bytes; assert.fail("must not read beyond the sniff cap"); }
        finally { closed = true; }
      })();
      const result = await run(["-bi", "-"], { limits: { maxSniffBytes: length } }, { stdin });
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${expected}; charset=binary\n`);
      assert.equal(closed, true);
    }
  }
});

test("Latin-1 fallback decodes JSON and rejects controls without overriding Unicode", async () => {
  const cases = [
    [Uint8Array.from([123, 34, 233, 34, 58, 49, 125]), "application/json; charset=iso-8859-1"],
    [Uint8Array.from([192, 175]), "text/plain; charset=iso-8859-1"],
    [Uint8Array.from([160, 255]), "text/plain; charset=iso-8859-1"],
    [Uint8Array.from([233, 0]), "application/octet-stream; charset=binary"],
    [Uint8Array.from([233, 1]), "application/octet-stream; charset=binary"],
    [Uint8Array.from([233, 127]), "application/octet-stream; charset=binary"],
    [Uint8Array.from([233, 128]), "application/octet-stream; charset=binary"],
    [Uint8Array.from([233, 159]), "application/octet-stream; charset=binary"],
    [Uint8Array.from([239, 187, 191, 233]), "application/octet-stream; charset=binary"],
    [new TextEncoder().encode("café\n"), "text/plain; charset=utf-8"],
    [new TextEncoder().encode("cafe\n"), "text/plain; charset=us-ascii"],
  ] as const;
  for (const [bytes, expected] of cases) {
    const result = await run(["-bi", "-"], {}, { stdin: toByteSource(bytes) });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${expected}\n`, Buffer.from(bytes).toString("hex"));
  }
});

for (const specimen of fixtures) {
  test(`byte fixture: ${specimen.name} (MIME exact; human semantic)`, async () => {
    const backing = createMemoryFuseFileSystem(); const fs = backing;
    await writeFuseFile(backing, "/misleading.exe", specimen.bytes);
    const mime = await run(["-bi", "misleading.exe"], {}, { fs });
    assert.equal(mime.exitCode, 0); assert.equal(mime.stderr, "");
    assert.equal(mime.stdout, `${specimen.mime}; charset=${specimen.encoding}\n`);
    const human = await run(["-b", "-"], {}, { stdin: toByteSource(specimen.bytes) });
    assert.equal(human.exitCode, 0); assert.equal(human.stderr, "");
    assert.match(human.stdout, new RegExp(specimen.semantic, "iu"));
    assert.deepEqual(await readFuseFile(backing, "/misleading.exe"), new Uint8Array(specimen.bytes));
  });
}

test("binary content recognition preserves sniff caps and closes stdin", async () => {
  for (const [hex, mime] of [
    ["664c6143", "audio/flac"],
    ["fff15080011ffc0000", "audio/aac"],
    ["464f524d0000000441494646", "audio/aiff"],
    ["464f524d0000000441494643", "audio/aiff"],
    ["524946460400000041564920", "video/x-msvideo"],
    ["1a45dfa3874282847765626d", "video/webm"],
    ["1a45dfa38b4282886d6174726f736b61", "video/x-matroska"],
    ["cafebabe000000", "application/octet-stream"],
    ["cafebabe0000003d", "application/x-java-applet"],
    ["4944330400007f7f7f7f", "application/octet-stream"],
  ] as const) {
    const bytes = Buffer.from(hex, "hex");
    let closed = false;
    const stdin = (async function* () {
      try {
        yield bytes;
        assert.fail("file must not read past its sniff cap");
      } finally { closed = true; }
    })();
    const result = await run(["-bi", "-"], { limits: { maxSniffBytes: bytes.length } }, { stdin });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${mime}; charset=binary\n`);
    assert.equal(closed, true);
  }
});

// MIME expectations checked with file 5.45, LC_ALL=C and TZ=UTC, using these text bytes.
const textFormats = [
  { name: "csv", text: "k,v\nA,1\nB,2\n", mime: "text/csv", description: "CSV text" },
  { name: "html", text: "<!DOCTYPE html><html><body>Audit</body></html>\n", mime: "text/html", description: "HTML document" },
  { name: "xml", text: '<?xml version="1.0"?><audit/>\n', mime: "text/xml", description: "XML document" },
  { name: "shell", text: "#!/bin/sh\necho audit\n", mime: "text/x-shellscript", description: "shell script" },
  { name: "python", text: '#!/usr/bin/env python3\nprint("audit")\n', mime: "text/x-script.python", description: "Python script" },
];

for (const [name, text, mime] of [
  ["two CSV records", "a,b\n1,2\n", "text/csv"],
  ["quoted CSV", 'a,b\n"one,two","three"\n"four","five"\n', "text/csv"],
  ["multiline CSV with escaped quotes", 'a,b\n"one\ntwo","say ""hello"""\nfour,five\n', "text/csv"],
  ["CSV CRLF and missing final newline", "a,b\r\n1,2\r\n3,4", "text/csv"],
  ["empty CSV fields", "a,b\n,\n,\n", "text/csv"],
  ["UTF-8 CSV", "k,v\nA,café\nB,☕\n", "text/csv"],
  ["HTML with leading whitespace and attributes", ' \t\n<HTML lang="en"><body>café</body></HTML>\n', "text/html"],
  ["HTML after a comment", "<!-- audit -->\n<html></html>\n", "text/html"],
  ["UTF-8 XML", '<?xml version="1.0"?><audit>café</audit>\n', "text/xml"],
  ["UTF-8 shell with arguments", "#! /bin/sh -e\necho café\n", "text/x-shellscript"],
  ["bash through env", "#!/usr/bin/env bash\necho audit\n", "text/x-shellscript"],
  ["versioned Python", '#!/usr/bin/python3.12\nprint("café")\n', "text/x-script.python"],
  ["one CSV record", "a,b\n", "text/plain"],
  ["uneven CSV records", "a,b\n1,2,3\n4,5\n", "text/plain"],
  ["unclosed CSV quote", 'a,b\n1,2\n"three,four\n', "text/plain"],
  ["quote in unquoted CSV field", 'a,b\none"two,three\nfour,five\n', "text/plain"],
  ["trailing text after CSV quote", 'a,b\n"one"tail,two\nthree,four\n', "text/plain"],
  ["lookalike HTML tag", "<htmlish>Hello</htmlish>\n", "text/plain"],
  ["undeclared XML element", "<audit/>\n", "text/plain"],
  ["unknown shebang", "#!/usr/bin/custom\nvalue\n", "text/plain"],
  ["lookalike shell name", "#!/bin/shell\necho audit\n", "text/plain"],
  ["ASCII prose", "ordinary text\n", "text/plain"],
  ["UTF-8 prose", "café ☕\n", "text/plain"],
  ["JSON priority", '{\n"a":1,\n"b":2,\n"c":3\n}\n', "application/json"],
] as const) {
  test(`text recognition: ${name}`, async () => {
    const encoding = Buffer.byteLength(text) === text.length ? "us-ascii" : "utf-8";
    const result = await run(["-bi", "-"], {}, { stdin: toByteSource(text) });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${mime}; charset=${encoding}\n`);
  });
}

test("text format signatures never override binary validation", async () => {
  for (const specimen of textFormats) {
    for (const tail of [Buffer.from([0]), Buffer.from([128])]) {
      const result = await run(["-bi", "-"], {}, { stdin: toByteSource(Buffer.concat([Buffer.from(specimen.text), tail])) });
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      assert.equal(result.stdout, "application/octet-stream; charset=binary\n");
    }
  }
});

test("bounded text recognition requires complete signatures and CSV records", async () => {
  for (const [prefix, mime] of [
    ["a,b\n1,2", "text/plain"],
    ["a,b\n1,2\n\"three,", "text/csv"],
    ["a,b\r\n1,2\r\n3,4\r", "text/csv"],
    ["<html", "text/plain"],
    ["<html>", "text/html"],
    ["<?xml", "text/plain"],
    ['<?xml version="1.0"?>', "text/xml"],
    ["#!/bin/sh", "text/plain"],
    ["#!/bin/sh\n", "text/x-shellscript"],
  ] as const) {
    let closed = false;
    const stdin = (async function* () {
      try {
        yield Buffer.from(prefix);
        assert.fail("file must not read beyond its sniff cap");
      } finally { closed = true; }
    })();
    const result = await run(["-bi", "-"], { limits: { maxSniffBytes: Buffer.byteLength(prefix) } }, { stdin });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${mime}; charset=us-ascii\n`, prefix);
    assert.equal(closed, true);
  }
});

test("stable factories, collision preflight and replacement are explicit", async () => {
  assert.equal(createFileCommand().name, "file");
  assert.deepEqual(createFileCommands().map(command => command.name), ["file"]);
  const commands = new CommandRegistry([{ name: "file", execute: () => ({ exitCode: 42 }) }]);
  const host = { commands, use() {}, registerFileSystem() {} };
  assert.throws(() => fileCommands().setup(host), /already registered/);
  assert.equal((await commands.get("file")!.execute({} as never)).exitCode, 42);
  await fileCommands({ replace: true }).setup(host);
  assert.match(commands.get("file")!.description!, /virtual-bash-file-v1/);
  for (const value of [0, -1, 1.5, NaN, undefined]) {
    assert.throws(() => createFileCommand({ limits: { maxSniffBytes: value } } as never), /Invalid file limit/);
  }
});

test("options, missing operands, terminator, MIME accumulation and version profile", async () => {
  for (const args of [[], ["-z", "-"], ["--mime-type=no", "-"], ["--magic-file", "magic", "-"]]) {
    const result = await run(args);
    assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); assert.match(result.stderr, /file:/);
  }
  assert.match((await run(["--version"])).stdout, /virtual-bash-file-v1/);
  assert.match((await run(["--help"])).stdout, /Usage: file/);
  const backing = createMemoryFuseFileSystem(); const fs = backing; await writeFuseFile(backing, "/-x", Buffer.from("hello\n"));
  assert.equal((await run(["-b", "--mime-type", "--mime-encoding", "--", "-x"], {}, { fs })).stdout, "text/plain; charset=us-ascii\n");
  assert.equal((await run(["--mime-encoding", "-"], {}, { stdin: toByteSource("hello") })).stdout, "/dev/stdin: us-ascii\n");
});

test("filename lists and output separators accept short and long options", async () => {
  const backing = createMemoryFuseFileSystem(); const fs = backing;
  await writeFuseFile(backing, "/input", Buffer.from("hello\n"));
  await writeFuseFile(backing, "/names", Buffer.from("input\n"));
  for (const args of [["--separator=:", "input"], ["-F:", "input"], ["-F", ":", "input"], ["--separator", ":", "input"]]) {
    assert.equal((await run(args, {}, { fs })).stdout, "input: ASCII text\n");
  }
  for (const args of [["--files-from=names"], ["-fnames"], ["-f", "names"], ["--files-from", "names"]]) {
    const result = await run(args, {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, "input: ASCII text\n");
  }
  assert.equal((await run(["--print0", "input"], {}, { fs })).stdout, "input\0: ASCII text\n");
  assert.equal((await run(["-00", "input"], {}, { fs })).stdout, "input\0ASCII text\0");
  assert.equal((await run(["-b00", "input"], {}, { fs })).stdout, "ASCII text\0");
  assert.equal((await run(["-F", "=", "-0", "input"], {}, { fs })).stdout, "input\0= ASCII text\n");
});

test("filename lists preserve lines, option order, stdin consumption and entry bounds", async () => {
  const backing = createMemoryFuseFileSystem(); const fs = backing;
  await writeFuseFile(backing, "/input", Buffer.from("hello\n"));
  await writeFuseFile(backing, "/two words", Buffer.from("hello\n"));
  await writeFuseFile(backing, "/names", Buffer.from("two words\ninput"));
  assert.equal((await run(["-f", "names", "-F", "=", "input"], {}, { fs })).stdout,
    "two words: ASCII text\ninput:     ASCII text\ninput= ASCII text\n");
  assert.equal((await run(["-f", "-", "-"], {}, { fs, stdin: toByteSource("input\n") })).stdout,
    "input: ASCII text\n/dev/stdin: empty\n");
  await writeFuseFile(backing, "/names", Buffer.from(""));
  assert.equal((await run(["-f", "names"], {}, { fs })).exitCode, 0);
  await writeFuseFile(backing, "/names", Buffer.from("input\ninput\n"));
  const limited = await run(["-f", "names"], { limits: { maxEntries: 1 } }, { fs });
  assert.equal(limited.exitCode, 1); assert.match(limited.stderr, /entry limit/);
  for (const args of [["-f"], ["-F"], ["--files-from"], ["--separator"]]) {
    assert.equal((await run(args)).exitCode, 2);
  }
  assert.equal((await run(["-f", "missing"], {}, { fs })).exitCode, 1);
  const oversized = await run(["-f", "names"], { limits: { maxArgumentBytes: 10 } }, { fs });
  assert.equal(oversized.exitCode, 1); assert.match(oversized.stderr, /argument limit/);
  assert.equal((await run(["-f", "names"], {}, { fs: fs })).stdout,
    "input: ASCII text\ninput: ASCII text\n");
  const reusable = { async *[Symbol.asyncIterator]() { yield Buffer.from("input\n"); } };
  assert.equal((await run(["-f", "-", "-f", "-"], {}, { fs, stdin: reusable })).stdout,
    "input: ASCII text\n");
});

test("directories, empty files, links, dangling links, errors and multiple operands", async () => {
  const backing = createMemoryFuseFileSystem(); const fs = backing; await mkdirFusePath(backing, "/dir"); await writeFuseFile(backing, "/empty", new Uint8Array());
  await writeFuseFile(backing, "/text", Buffer.from("hello\n")); await symlinkFusePath(backing, "text", "/link"); await symlinkFusePath(backing, "missing", "/dangling");
  const mixed = await run(["dir", "empty", "missing", "text"], {}, { fs });
  assert.equal(mixed.exitCode, 0); assert.equal(mixed.stdout, "dir:     directory\nempty:   empty\nmissing: cannot open `missing' (No such file or directory)\ntext:    ASCII text\n");
  assert.equal(mixed.stderr, "");
  assert.equal((await run(["-bi", "link", "dangling", "dir"], {}, { fs })).stdout,
    "inode/symlink; charset=binary\ninode/symlink; charset=binary\ninode/directory; charset=binary\n");
  assert.equal((await run(["-bL", "link"], {}, { fs })).stdout, "ASCII text\n");
  assert.equal((await run(["-bLh", "link"], {}, { fs })).stdout, "symbolic link to text\n");
  const dangling = await run(["-bL", "dangling"], {}, { fs });
  assert.equal(dangling.exitCode, 0); assert.equal(dangling.stderr, "");
  assert.equal(dangling.stdout, "cannot open `dangling' (No such file or directory)\n");
  assert.equal((await run(["-b", "-", "-"], {}, { stdin: toByteSource("hello") })).stdout, "ASCII text, with no line terminators\nempty\n");
});

test("POSIXLY_CORRECT follows links by default and explicit flags override it", async () => {
  // file(1): POSIXLY_CORRECT sets the default to -L; otherwise -h is used.
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/text", Buffer.from("hello\n"));
  await symlinkFusePath(fs, "text", "/link");
  await writeFuseFile(fs, "/names", Buffer.from("link\n"));
  for (const env of [{}, { POSIXLY_CORRECT: "1" }, { POSIXLY_CORRECT: "" }]) {
    for (const [flags, follows] of [
      [[], env.POSIXLY_CORRECT !== undefined],
      [["-h"], false], [["--no-dereference"], false],
      [["-L"], true], [["--dereference"], true],
      [["-Lh"], false], [["-hL"], true],
    ] as const) {
      for (const operands of [["link"], ["-f", "names"]]) {
        const result = await run(["-bi", ...flags, ...operands], {}, { fs, env });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, follows ? "text/plain; charset=us-ascii\n" : "inode/symlink; charset=binary\n");
      }
    }
  }
  assert.equal(Buffer.from(await readFuseFile(fs, "/text")).toString(), "hello\n");
});

test("missing diagnostics retain MIME-independent text and configured record formatting", async () => {
  const diagnostic = "cannot open `absent' (No such file or directory)";
  for (const [args, stdout] of [
    [["absent"], `absent: ${diagnostic}\n`],
    [["-bi", "absent"], `${diagnostic}\n`],
    [["--mime-type", "absent"], `absent: ${diagnostic}\n`],
    [["-b", "--mime-encoding", "absent"], `${diagnostic}\n`],
    [["-0", "-F=", "absent"], `absent\0= ${diagnostic}\n`],
    [["-00", "absent"], `absent\0${diagnostic}\0`],
    [["-b00", "absent"], `${diagnostic}\0`],
    [[""], "cannot open `' (No such file or directory)\n"],
    [["-00", ""], "cannot open `' (No such file or directory)\0"],
    [["-b", "bad\nname"], "cannot open `bad\\012name' (No such file or directory)\n"],
  ] as const) {
    const result = await run(args);
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  }
  const backing = createMemoryFuseFileSystem(); const fs = backing;
  await writeFuseFile(backing, "/names", Buffer.from("absent\n"));
  const listed = await run(["-f", "names", "-b", "absent"], {}, { fs });
  assert.equal(listed.exitCode, 0); assert.equal(listed.stderr, "");
  assert.equal(listed.stdout, `absent: ${diagnostic}\n${diagnostic}\n`);
});

test("missing-file handling does not turn host faults or stdin failures into success", async () => {
  const fault = Object.assign(new Error("host fault"), { code: "ENOENT" });
  const fs = proxyFs(createMemoryFuseFileSystem(), { async lookup() { throw fault; } });
  await assert.rejects(run(["absent"], {}, { fs }), error => error === fault);
  const stdin = { async *[Symbol.asyncIterator]() { yield Buffer.from("hello"); throw new FsError("ENOENT", { message: "input failed" }); } };
  const result = await run(["-b", "-"], {}, { stdin });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
  assert.match(result.stderr, /input failed/);
});

test("terminal-dangerous filenames and link targets are escaped without mutating VFS paths", async () => {
  const backing = createMemoryFuseFileSystem(); const fs = backing; const name = "bad\n\u001b\u202e";
  await writeFuseFile(backing, "/" + name, Buffer.from("hello\n")); await symlinkFusePath(backing, name, "/link");
  const result = await run([name, "link"], {}, { fs });
  assert.equal(result.stdout, "bad\\012\\033\\342\\200\\256: ASCII text\nlink:                    symbolic link to bad\\012\\033\\342\\200\\256\n");
});

// Recorded with file 5.45, LC_ALL=C: unreadable operands are successful results.
test("permission diagnostics retain formatting and later operand processing", async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/ok", Buffer.from("hello\n")); await writeFuseFile(memory, "/denied", Buffer.from("secret"));
  await setattrFusePath(memory, "/denied", { mode: 0 });
  const fs = memory;
  const diagnostic = "regular file, no read permission";
  for (const [args, stdout] of [
    [["denied", "ok"], `denied: ${diagnostic}\nok:     ASCII text\n`],
    [["-bi", "denied"], `${diagnostic}\n`],
    [["--mime-type", "denied"], `denied: ${diagnostic}\n`],
    [["--mime-encoding", "denied"], `denied: ${diagnostic}\n`],
    [["-0", "-F=", "denied"], `denied\0= ${diagnostic}\n`],
    [["-00", "denied"], `denied\0${diagnostic}\0`],
  ] as const) {
    const result = await run(args, {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  }
  for (const [mode, prefix] of [[0o200, "writable, "], [0o111, "executable, "], [0o311, "writable, executable, "]] as const) {
    await setattrFusePath(memory, "/denied", { mode });
    const result = await run(["-b", "denied"], {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${prefix}${diagnostic}\n`);
  }
  await setattrFusePath(memory, "/denied", { mode: 0o600 });
  assert.equal(Buffer.from(await readFuseFile(memory, "/denied")).toString(), "secret");
});

test("permission-denied path lookup is a result without opening the file", async () => {
  const fs = proxyFs(createMemoryFuseFileSystem(), {
    async lookup() { throw new FsError("EACCES"); },
    async open() { assert.fail("denied lookup must not open a file"); },
  });
  const result = await run(["-bi", "blocked/child"], {}, { fs });
  assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
  assert.equal(result.stdout, "cannot open `blocked/child' (Permission denied)\n");
});

test("permission errors from stdin or filename lists remain command failures", async () => {
  const fs = proxyFs(createMemoryFuseFileSystem(), { async lookup() { throw new FsError("EACCES"); } });
  const stdin = { async *[Symbol.asyncIterator]() { yield Buffer.from("hello"); throw new FsError("EACCES"); } };
  for (const args of [["-"], ["-f", "names"]]) {
    const result = await run(args, {}, { fs, stdin });
    assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
    assert.match(result.stderr, /EACCES/);
  }
});
