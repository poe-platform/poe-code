import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, removeFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

for (const [expression, expected, metadata] of [
  [["-type", "f", "-printf", "%f\\n"], "names", false],
  [["-name", "no-match*"], "", false],
  [["-printf", "%f\\n\\c%s"], "names", false],
  [["-type", "f", "-printf", "%y %P %d\\n"], "types", false],
  [["-size", "+0c", "-printf", "%f\\n"], "names", true],
  [["-printf", "%f %s\\n"], "sizes", true],
] as const) {
  test(`find directory metadata: ${expression.join(" ")}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/input");
    const names = Array.from({ length: 100 }, (_, index) => `file-${String(index).padStart(3, "0")}.txt`);
    for (const [index, name] of names.entries()) await writeFuseFile(fs, `/input/${name}`, new Uint8Array(index + 1));
    assert.equal(fs.statChildren, undefined, "exercise the per-path fallback");
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    let stdout = "", stderr = "";
    const result = await createFindCommand().execute({
      command: "find", args: ["/input", "-mindepth", "1", "-maxdepth", "1", ...expression],
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(stdout, expected === "" ? "" : names.map((name, index) =>
      expected === "types" ? `f ${name} 1\n` : expected === "sizes" ? `${name} ${index + 1}\n` : `${name}\n`).join(""));
    const leafLookups = lookup.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]).startsWith("file-"));
    assert.equal(leafLookups.length, metadata ? names.length : 0, "regular-file leaves require lookup only for real metadata");
    assert.equal(forget.mock.callCount(), lookup.mock.callCount(), "all lookup references are released");
  });
}

async function run(fs: FuseFileSystem, args: string[], options: Partial<CommandContext> = {}, maxDirectoryEntries?: number) {
  let stdout = "", stderr = "";
  const result = await createFindCommand(maxDirectoryEntries === undefined ? {} : { limits: { maxDirectoryEntries } }).execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...options,
  });
  return { ...result, stdout, stderr };
}

for (const follow of ["-P", "-H", "-L"]) {
  test(`find retains mixed-directory and symlink metadata with ${follow}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/input/dir", { recursive: true });
    await writeFuseFile(fs, "/input/file", new Uint8Array(7));
    await symlinkFusePath(fs, "file", "/input/link");
    await symlinkFusePath(fs, "missing", "/input/dangling");
    await symlinkFusePath(fs, "input", "/root-link");
    const lookup = context.mock.method(fs, "lookup");
    const result = await run(fs, [follow, "/input", "-mindepth", "1", "-printf", "%f %y\n"]);
    assert.deepEqual(result, { exitCode: 0, stdout: `dangling l\ndir d\nfile f\nlink ${follow === "-L" ? "f" : "l"}\n`, stderr: "" });
    const names = lookup.mock.calls.map(call => new TextDecoder().decode(call.arguments[1]));
    assert.equal(names.filter(name => name === "file").length, follow === "-L" ? 1 : 0, "only following the link requires the file metadata");
    assert.ok(names.includes("dir"));
    assert.ok(names.includes("link"));
    assert.ok(names.includes("dangling"));
    assert.deepEqual(await run(fs, [follow, "/root-link", "-maxdepth", "0", "-printf", "%y"]),
      { exitCode: 0, stdout: follow === "-P" ? "l" : "d", stderr: "" });
    assert.deepEqual(await run(fs, [follow, "/input", "-name", "link", "-printf", "%s"]),
      { exitCode: 0, stdout: follow === "-L" ? "7" : "4", stderr: "" });
  });
}

for (const [expression, expected] of [
  [["-name", "dir", "-prune", "-o", "-print"], "/input\n/input/a\n/input/z\n"],
  [["-depth", "-print"], "/input/a\n/input/dir/child\n/input/dir\n/input/z\n/input\n"],
  [["-type", "f", "-print", "-quit"], "/input/a\n"],
] as const) {
  test(`find directory observations preserve ${expression.join(" ")}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/input/dir", { recursive: true });
    for (const name of ["z", "a", "dir/child"]) await writeFuseFile(fs, `/input/${name}`, new Uint8Array());
    const lookup = context.mock.method(fs, "lookup");
    assert.deepEqual(await run(fs, ["/input", ...expression]), { exitCode: 0, stdout: expected, stderr: "" });
    const names = lookup.mock.calls.map(call => new TextDecoder().decode(call.arguments[1]));
    assert.ok(names.every(name => !["a", "z", "child"].includes(name)));
    if (expression.at(-1) === "-quit") assert.ok(!names.includes("dir"), "quit stops before visiting the later directory");
  });
}

test("find keeps optional metadata batching for size queries only", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input");
  await writeFuseFile(fs, "/input/file", new Uint8Array(3));
  const stat = await statFusePath(fs, "/input/file");
  const batch = context.mock.fn<NonNullable<FuseFileSystem["statChildren"]>>(async (_parent, names) => {
    assert.deepEqual(names.map(name => new TextDecoder().decode(name)), ["file"]);
    return [stat];
  });
  fs.statChildren = batch;
  const lookup = context.mock.method(fs, "lookup");
  assert.deepEqual(await run(fs, ["/input", "-mindepth", "1", "-printf", "%f"]), { exitCode: 0, stdout: "file", stderr: "" });
  assert.equal(batch.mock.callCount(), 0);
  assert.deepEqual(await run(fs, ["/input", "-mindepth", "1", "-printf", "%s"]), { exitCode: 0, stdout: "3", stderr: "" });
  assert.equal(batch.mock.callCount(), 1);
  assert.ok(lookup.mock.calls.every(call => new TextDecoder().decode(call.arguments[1]) !== "file"));
});

for (const batched of [false, true]) {
  for (const replacement of [false, true]) {
    test(`find observes earlier exec mutations: batched=${batched}, replacement=${replacement}`, async context => {
      const backing = createMemoryFuseFileSystem();
      const fs: FuseFileSystem = { ...backing };
      await mkdirFusePath(fs, "/input");
      for (const name of ["a", "b"]) await writeFuseFile(fs, `/input/${name}`, new Uint8Array());
      const batch = context.mock.fn<NonNullable<FuseFileSystem["statChildren"]>>(async (parent, names) => {
        const stats = [];
        for (const name of names) {
          const entry = await fs.lookup(parent, name);
          try { stats.push({ ...await fs.getattr(entry.ino) }); }
          finally { await fs.forget(entry.ino, 1); }
        }
        return stats;
      });
      if (batched) fs.statChildren = batch;
      let acquired = 0;
      const originalLookup = fs.lookup.bind(fs);
      const lookup = context.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
        const entry = await originalLookup(...args);
        acquired++;
        return entry;
      });
      const forget = context.mock.method(fs, "forget");
      const result = await run(fs, ["/input", "-mindepth", "1", "-exec", "mutate", "{}", ";", "-printf", "%P %y\n"], {
        async invoke(_command, args) {
          if (args[0] === "/input/a") {
            await removeFusePath(backing, "/input/b");
            if (replacement) {
              await mkdirFusePath(backing, "/input/b");
              await writeFuseFile(backing, "/input/b/child", new Uint8Array());
            }
          }
          return { exitCode: 0 };
        },
      });
      if (replacement) assert.deepEqual(result, { exitCode: 0, stdout: "a f\nb d\nb/child f\n", stderr: "" });
      else {
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "a f\n");
        assert.ok(result.stderr.includes("ENOENT"), result.stderr);
        assert.ok(result.stderr.includes("/input/b"), result.stderr);
      }
      assert.equal(batch.mock.callCount(), batched ? replacement ? 2 : 1 : 0);
      assert.equal(lookup.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === "a").length, 1,
        "the first entry's metadata has not been invalidated");
      assert.equal(forget.mock.callCount(), acquired, "all successful lookups are released");
    });
  }
}

for (const action of ["skipped", "queued"] as const) {
  test(`find retains snapshots while exec is ${action}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/input");
    const names = ["a", "b", "c"];
    for (const name of names) await writeFuseFile(fs, `/input/${name}`, new Uint8Array());
    const stats = await Promise.all(names.map(name => statFusePath(fs, `/input/${name}`)));
    const batch = context.mock.fn<NonNullable<FuseFileSystem["statChildren"]>>(async () => stats);
    fs.statChildren = batch;
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const invoke = context.mock.fn(async () => ({ exitCode: 0 }));
    const expression = action === "skipped" ? ["-false", "-exec", "mutate", "{}", ";"] : ["-exec", "mutate", "{}", "+"];
    assert.deepEqual(await run(fs, ["/input", "-mindepth", "1", ...expression, ",", "-printf", "%P %y\n"], { invoke }), {
      exitCode: 0, stdout: "a f\nb f\nc f\n", stderr: "",
    });
    assert.equal(invoke.mock.callCount(), action === "skipped" ? 0 : 1);
    assert.equal(batch.mock.callCount(), 1);
    assert.ok(lookup.mock.calls.every(call => !names.includes(new TextDecoder().decode(call.arguments[1]))),
      "unmodified snapshots need no leaf lookups");
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  });
}

test("find still enforces directory admission and releases its handle", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input");
  for (const name of ["a", "b"]) await writeFuseFile(fs, `/input/${name}`, new Uint8Array());
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  const result = await run(fs, ["/input", "-mindepth", "1", "-type", "f"], {}, 1);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  assert.equal(opendir.mock.callCount(), 1);
  assert.equal(releasedir.mock.callCount(), 1);
});

test("find retains directory lookup errors during name-only selection", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input/denied", { recursive: true });
  await writeFuseFile(fs, "/input/file", new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
    if (new TextDecoder().decode(args[1]) === "denied") throw new FsError("EACCES", { path: "/input/denied" });
    return lookup(...args);
  });
  const result = await run(fs, ["/input", "-mindepth", "1", "-printf", "%f\n"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "file\n");
  assert.ok(result.stderr.includes("denied"));
});

test("find checks cancellation between directory-observed leaves", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input");
  for (const name of ["a", "b"]) await writeFuseFile(fs, `/input/${name}`, new Uint8Array());
  const controller = new AbortController();
  const releasedir = context.mock.method(fs, "releasedir");
  const writes: string[] = [];
  await assert.rejects(run(fs, ["/input", "-mindepth", "1", "-print"], {
    signal: controller.signal,
    stdout: { async write(bytes) {
      writes.push(new TextDecoder().decode(bytes));
      controller.abort();
    } },
  }), { name: "AbortError" });
  assert.deepEqual(writes, ["/input/a\n"]);
  assert.equal(releasedir.mock.callCount(), 1);
});

test("find still diagnoses loops when following directory symlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input");
  await symlinkFusePath(fs, ".", "/input/loop");
  const result = await run(fs, ["-L", "/input", "-type", "f"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("ELOOP"), result.stderr);
});

test("find avoids repeated ancestor lookups during name and type traversal", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input/one/two/three", { recursive: true });
  await writeFuseFile(fs, "/input/one/two/three/match", new Uint8Array());
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const result = await run(fs, ["/input", "-name", "match", "-type", "f", "-print"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "/input/one/two/three/match\n", stderr: "" });
  assert.deepEqual(lookup.mock.calls.map(call => new TextDecoder().decode(call.arguments[1])), ["input", "input", "one", "one", "two", "two", "three", "three"]);
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
});

for (const pathLimits of [{ maxPathBytes: 12 }, { maxPathComponents: 2 }]) {
  test(`find retains full path limits when resolving children: ${JSON.stringify(pathLimits)}`, async context => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/input/one/two", { recursive: true });
    const fs: FuseFileSystem = { ...backing, pathLimits };
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const result = await run(fs, ["/input", "-type", "f"]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("ENAMETOOLONG"), result.stderr);
    assert.ok(result.stderr.includes("/input/one/two"), result.stderr);
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  });
}

test("find retains full path diagnostics and releases ancestors after child lookup fails", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input/one/denied", { recursive: true });
  const lookup = fs.lookup.bind(fs);
  let acquired = 0;
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
    if (new TextDecoder().decode(args[1]) === "denied") throw new FsError("EACCES");
    const entry = await lookup(...args);
    acquired++;
    return entry;
  });
  const forget = context.mock.method(fs, "forget");
  const result = await run(fs, ["/input", "-type", "f"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("/input/one/denied"), result.stderr);
  assert.equal(forget.mock.callCount(), acquired);
});

test("find preserves directory search permissions when listing from a retained parent", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input/dir", { recursive: true });
  await writeFuseFile(fs, "/input/dir/file", new Uint8Array());
  // Listing a directory does not itself request search permission on it.
  // Ordinary child lookups enforce the parent's search authority instead.
  context.mock.method(fs, "access", async () => { throw new FsError("EACCES"); });
  assert.deepEqual(await run(fs, ["/input", "-type", "f"]), {
    exitCode: 0, stdout: "/input/dir/file\n", stderr: "",
  });
});

test("find keeps full resolver follow confirmations beneath a starting-path symlink", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input/dir/sub", { recursive: true });
  await writeFuseFile(fs, "/input/dir/sub/file", new Uint8Array());
  await symlinkFusePath(fs, "/input", "/alias");
  const confirm = context.mock.fn(async () => {});
  fs.confirmFollow = confirm;
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  assert.deepEqual(await run(fs, ["/alias/dir", "-type", "f"]), {
    exitCode: 0, stdout: "/alias/dir/sub/file\n", stderr: "",
  });
  assert.ok(confirm.mock.callCount() > 1);
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
});

for (const supported of [false, true]) {
  test(`find uses child listings and preserves their fallback: supported=${supported}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/input/dir", { recursive: true });
    await writeFuseFile(fs, "/input/dir/file", new Uint8Array());
    const listing = context.mock.fn<NonNullable<FuseFileSystem["readdirChild"]>>(async (_parent, name) => {
      if (!supported || name === undefined || new TextDecoder().decode(name) !== "dir") throw new FsError("ENOTSUP");
      return [{ name: new TextEncoder().encode("file"), type: "file", nextOffset: 1n }];
    });
    fs.readdirChild = listing;
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    assert.deepEqual(await run(fs, ["/input", "-type", "f"]), {
      exitCode: 0, stdout: "/input/dir/file\n", stderr: "",
    });
    assert.ok(listing.mock.callCount() >= 1);
    assert.equal(lookup.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === "dir").length, supported ? 1 : 2);
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  });
}

test("find releases every retained ancestor when cancelled in a deep directory", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input/one/two", { recursive: true });
  for (const name of ["a", "b"]) await writeFuseFile(fs, `/input/one/two/${name}`, new Uint8Array());
  const controller = new AbortController();
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  await assert.rejects(run(fs, ["/input", "-type", "f", "-print"], {
    signal: controller.signal,
    stdout: { async write() { controller.abort(); } },
  }), { name: "AbortError" });
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
});

test("find keeps statChild at maxdepth instead of retaining unvisited directories", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input/dir", { recursive: true });
  const stat = await statFusePath(fs, "/input/dir");
  fs.statChild = async (_parent, name) => {
    if (new TextDecoder().decode(name) !== "dir") throw new FsError("ENOTSUP");
    return stat;
  };
  const lookup = context.mock.method(fs, "lookup");
  assert.deepEqual(await run(fs, ["/input", "-maxdepth", "1", "-type", "f", "-print"]), {
    exitCode: 0, stdout: "", stderr: "",
  });
  assert.ok(lookup.mock.calls.every(call => new TextDecoder().decode(call.arguments[1]) !== "dir"));
});
