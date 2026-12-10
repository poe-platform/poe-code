import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/index.js";
import { FsError } from "../../src/contracts/index.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import {pandocCommands} from "../../src/commands/pandoc/index.js";
import {fixture} from "./pandoc-fixture.js";
import {convert} from "safe-bash-command-pandoc";

function override(fs: FuseFileSystem, changes: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(fs, {get(target, key) {
    const value: unknown = Object.hasOwn(changes, key) ? Reflect.get(changes, key) : Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  }});
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {resolve = yes;});
  return {promise, resolve};
}

test("pandoc actual command matches SDK bytes with seeded chunks and a reused buffer", async () => {
  const {shell} = await fixture();
  const bytes = new TextEncoder().encode("é😀\r\n" + "**original** [dangling] < & ".repeat(16));
  const expected = await convert([{bytes}], {from: "commonmark", to: "html"}, {yield: async () => {}});
  assert.equal(expected.kind, "text");
  try {
    for (const initialSeed of [1, 0x12345678]) {
      let seed = initialSeed;
      const buffer = new Uint8Array(13);
      const stdin = {async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length;) {
          seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
          const count = Math.min(1 + (seed >>> 0) % buffer.length, bytes.length - offset);
          buffer.set(bytes.subarray(offset, offset + count));
          yield buffer.subarray(0, count);
          offset += count;
        }
        buffer.fill(255);
      }};
      const result = await shell.exec("pandoc -f commonmark -t html", {stdin});
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected.kind === "text" ? expected.text : "binary unexpectedly returned");
    }
  } finally {await shell.dispose();}
});

test("pandoc closes stdout before its first write without acquiring input", async () => {
  const {shell} = await fixture();
  const consumer = new AbortController();
  consumer.abort(new FsError("EPIPE"));
  let acquired = 0, writes = 0;
  const write = async () => {writes++; assert.fail("closed stdout written");};
  try {
    const result = await shell.exec("pandoc -f commonmark -t plain", {
      stdin: {async *[Symbol.asyncIterator]() {acquired++; yield Uint8Array.of(65);}},
      stdout: {write, ownedOutput: {consumerClosed: consumer.signal, write}}
    });
    assert.equal(result.exitCode, 141, result.stderr);
    assert.equal(acquired, 0);
    assert.equal(writes, 0);
  } finally {await shell.dispose();}
});

test("pandoc actual command waits for a gated sink and never succeeds after rejection", async () => {
  const {shell} = await fixture();
  const entered = deferred<void>(), release = deferred<void>();
  let writes = 0, settled = false;
  const execution = shell.exec("pandoc -f commonmark -t plain b.md", {stdout: {async write() {
    writes++; entered.resolve(); await release.promise; throw new FsError("EIO");
  }}}).then(value => {settled = true; return value;}, error => {settled = true; throw error;});
  // Attach observation before opening a rejecting gate.
  const outcome = execution.then(result => result.exitCode, () => -1);
  try {
    await entered.promise;
    assert.equal(settled, false);
    release.resolve();
    assert.notEqual(await outcome, 0);
    assert.equal(writes, 1);
  } finally {release.resolve(); await outcome; await shell.dispose();}
});

test("pandoc rejects capped adversarial declarations before output publication", async () => {
  const {fs, volume, shell: initial} = await fixture();
  const shell = new Shell({fs, cwd: "/work"}).use(pandocCommands({limits: {work: 512, depth: 4}}));
  const cases = [
    ["commonmark", "[".repeat(1024) + "missing" + "]".repeat(1024)],
    ["html", '<p title="' + "&amp;".repeat(512) + '">x</p>'],
    ["json", "[".repeat(16) + "0" + "]".repeat(16)],
    ["latex", String.raw`\newcommand{\a}{\a}\a`],
    ["rst", "|a|\n\n.. |a| replace:: |a|"],
    ["rtf", String.raw`{\rtf1\bin2147483647 x}`]
  ];
  try {
    for (const [from, source] of cases) {
      await writeFuseFile(volume, "/work/adversarial", Buffer.from(source!));
      const result = await shell.exec(`pandoc -f ${from} -t plain adversarial -o out`);
      assert.notEqual(result.exitCode, 0, from);
      assert.equal(result.stdout, "");
      assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
    }
  } finally {await shell.dispose(); await initial.dispose();}
});

test("pandoc refuses existing output without a publication revision before reading or writing", async () => {
  const {fs, volume, shell: initial} = await fixture();
  let reads = 0;
  const lookup: FuseFileSystem["lookup"] = async (...args) => {
    const entry = await fs.lookup(...args);
    if (new TextDecoder().decode(args[1]) !== "out") return entry;
    const { revision: ignoredRevision, ...attr } = entry.attr;
    return { ...entry, attr };
  };
  const shell = new Shell({fs: override(fs, {lookup, async open() {reads++; throw new Error("must not read");}}), cwd: "/work"}).use(pandocCommands());
  try {
    const result = await shell.exec("pandoc -f commonmark -t plain b.md -o out");
    assert.equal(result.exitCode, 3, result.stderr);
    assert.match(result.stderr, /E_CAPABILITY:/);
    assert.equal(reads, 0);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
  } finally {await shell.dispose(); await initial.dispose();}
});

test("pandoc refuses -o on providers lacking atomic publication without acquiring input", async () => {
  const {fs, volume, shell: initial} = await fixture();
  delete fs.publish;
  const shell = new Shell({fs, cwd: "/work"}).use(pandocCommands());
  try {
    const result = await shell.exec("pandoc -f commonmark -t plain -o out", {stdin: {async *[Symbol.asyncIterator]() {assert.fail("input acquired"); yield new Uint8Array();}}});
    assert.equal(result.exitCode, 3, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
  } finally {await shell.dispose(); await initial.dispose();}
});

test("pandoc rejects command output aliasing redirected stdin", async () => {
  const {shell, volume} = await fixture();
  try {
    const result = await shell.exec("pandoc -f commonmark -t plain -o b.md < b.md");
    assert.equal(result.exitCode, 9, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/b.md")).toString("utf8"), "Beta");
  } finally {await shell.dispose();}
});

test("pandoc distinguishes filename stdin from stdin provenance", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/stdin", Buffer.from("Named"));
  try {
    const result = await shell.exec("pandoc -f commonmark -t plain stdin -o stdin");
    assert.equal(result.exitCode, 9, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/stdin")).toString("utf8"), "Named");
  } finally {await shell.dispose();}
});

test("pandoc preserves shell redirection truncation separately from -o validation", async () => {
  const {shell, volume} = await fixture();
  try {
    const result = await shell.exec("pandoc --invalid > out");
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "");
  } finally {await shell.dispose();}
});

test("pandoc reports filesystem errors without changing destination", async () => {
  const {fs, volume, shell: initial} = await fixture();
  for (const changes of [
    {read: async () => {throw new FsError("EACCES", {path: "/work/b.md"});}},
    {publish: async () => {throw new FsError("EIO", {path: "/work/out"});}}
  ]) {
    const shell = new Shell({fs: override(fs, changes), cwd: "/work"}).use(pandocCommands());
    try {
      const result = await shell.exec("pandoc -f commonmark -t plain b.md -o out");
      assert.equal(result.exitCode, 9, result.stderr);
      assert.match(result.stderr, /E_IO:/);
      assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
    } finally {await shell.dispose();}
  }
  await initial.dispose();
});

test("pandoc rejects malformed retained byte argv instead of decoding replacement paths", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/�", Buffer.from("Wrong"));
  try {
    const result = await shell.exec("pandoc -f commonmark -t plain \"$(printf '\\377')\" -o out");
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /E_OPTION:/);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
  } finally {await shell.dispose();}
});

for (const method of ["read", "publish"] as const) {
  test(`pandoc abort drains admitted deferred ${method} before shell settlement`, async () => {
    const {fs, volume, shell: initial} = await fixture();
    const entered = deferred<void>(), release = deferred<void>();
    let completed = false;
    const changes: Partial<FuseFileSystem> = method === "read" ? {
      async read(...args) {entered.resolve(); await release.promise; completed = true; return fs.read(...args);}
    } : {
      async publish(...args) {entered.resolve(); await release.promise; completed = true; return fs.publish!(...args);}
    };
    const shell = new Shell({fs: override(fs, changes), cwd: "/work"}).use(pandocCommands());
    const controller = new AbortController();
    let settled = false;
    const execution = shell.exec("pandoc -f commonmark -t plain b.md -o out", {signal: controller.signal});
    const observed = execution.then(() => {settled = true;}, () => {settled = true;});
    try {
      await entered.promise;
      controller.abort(new Error("cancel conversion"));
      await Promise.resolve();
      assert.equal(settled, false);
      release.resolve();
      await observed;
      assert.equal(completed, true);
      assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
    } finally {release.resolve(); await observed; await shell.dispose(); await initial.dispose();}
  });
}

test("pandoc obeys aggregate shell input budget and early downstream closure", async () => {
  const {shell} = await fixture();
  try {
    await assert.rejects(shell.exec("pandoc -f commonmark -t plain 'a b.md' b.md", {limits: {maxInputBytes: 7}}), /maxInputBytes/);
    const piped = await shell.exec("pandoc -f commonmark -t plain 'a b.md' b.md | head -c 1");
    assert.equal(piped.stdout, "A");
  } finally {await shell.dispose();}
});

test("pandoc information and usage paths never acquire files or publish output", async () => {
  const {fs, volume, shell: initial} = await fixture();
  let reads = 0, writes = 0;
  const shell = new Shell({fs: override(fs, {
    async open() {reads++; assert.fail("file acquired");},
    async publish() {writes++; assert.fail("output acquired");}
  }), cwd: "/work"}).use(pandocCommands());
  try {
    for (const command of ["pandoc --help", "pandoc --version", "pandoc --list-input-formats", "pandoc --help b.md -o out", "pandoc --version b.md -o out", "pandoc -f commonmark -t plain --invalid b.md -o out", "pandoc -f commonmark -t plain - - b.md -o out"])
      await shell.exec(command);
    assert.equal(reads, 0);
    assert.equal(writes, 0);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
  } finally {await shell.dispose(); await initial.dispose();}
});

test("pandoc warning failure preserves destination while accepted warnings stay on stderr", async () => {
  const {shell, volume} = await fixture();
  await writeFuseFile(volume, "/work/raw.md", Buffer.from("left <b>middle</b> right"));
  try {
    const args = "pandoc -f commonmark -t plain --raw-content=retain --lossy raw.md";
    const rejected = await shell.exec(`${args} --fail-if-warnings -o out`);
    assert.notEqual(rejected.exitCode, 0);
    assert.match(rejected.stderr, /E_WARNINGS:/);
    assert.equal(rejected.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
    const accepted = await shell.exec(args);
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.match(accepted.stderr, /W_RAW_CONTENT:/);
    assert.equal(accepted.stdout, "left <b>middle</b> right\n");
  } finally {await shell.dispose();}
});

test("pandoc denied media and invalid font or style requests never publish output", async () => {
  const {fs, volume, shell: initial} = await fixture();
  await writeFuseFile(volume, "/work/image.md", Buffer.from("![unsafe](../secret.png)"));
  let published = 0;
  const shell = new Shell({fs: override(fs, {async publish() {published++; assert.fail("output published");}}), cwd: "/work"}).use(pandocCommands());
  try {
    for (const command of [
      "pandoc -f commonmark -t html --extract-media media image.md -o out",
      "pandoc -f commonmark -t pdf --pdf-font ../missing.ttf b.md -o out",
      "pandoc -f commonmark -t html --css arbitrary.css b.md -o out"
    ]) {
      const result = await shell.exec(command);
      assert.notEqual(result.exitCode, 0, command);
      assert.equal(Buffer.from(await readFuseFile(volume, "/work/out")).toString("utf8"), "Keep");
    }
    assert.equal(published, 0);
  } finally {await shell.dispose(); await initial.dispose();}
});
