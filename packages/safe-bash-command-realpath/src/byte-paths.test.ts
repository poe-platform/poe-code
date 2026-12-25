import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import { createRealpathCommand } from "./index.js";

const encoder = new TextEncoder();
const raw = (...bytes: number[]) => shellValueFromBytes(Uint8Array.from(bytes));

async function fixture() {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  await mkdirFusePath(backing, "/work/raw-dir");
  await writeFuseFile(backing, "/work/raw-dir/raw-file", encoder.encode("unchanged"));
  await writeFuseFile(backing, "/work/�", encoder.encode("neighbor"));
  await symlinkFusePath(backing, "raw-target", "/work/link");
  await symlinkFusePath(backing, "missing-target", "/work/dangling");
  const fs = {
    ...backing,
    async lookup(parent: Parameters<typeof backing.lookup>[0], name: Uint8Array, options?: Parameters<typeof backing.lookup>[2]) {
      const translated = name.length === 1 && name[0] === 0xff ? "raw-dir"
        : name.length === 1 && name[0] === 0xfe ? "raw-file"
        : name.length === 1 && name[0] === 0xfd ? "absent" : undefined;
      return backing.lookup(parent, translated === undefined ? name : encoder.encode(translated), options);
    },
    async readlink(ino: Parameters<typeof backing.readlink>[0], options?: Parameters<typeof backing.readlink>[1]) {
      const target = await backing.readlink(ino, options);
      const text = new TextDecoder().decode(target);
      return text === "raw-target" ? Uint8Array.of(0xff, 47, 0xfe)
        : text === "missing-target" ? Uint8Array.of(0xff, 47, 0xfd) : target;
    },
  };
  return { fs, backing };
}

async function run(fs: FuseFileSystem, args: readonly ShellValue[], maxArgumentBytes?: number) {
  const values = createCommandArguments(args);
  const stdout: number[] = [], stderr: number[] = [];
  const result = await createRealpathCommand(maxArgumentBytes === undefined ? {} : { limits: { maxArgumentBytes } }).execute({
    command: "realpath", args: values.args, argumentValues: values, cwd: "/work", env: { LC_ALL: "C" },
    fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(...bytes); } },
    stderr: { async write(bytes) { stderr.push(...bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// GNU coreutils 9.7 realpath preserves pathname bytes across canonicalization.
for (const mode of ["-E", "-e", "-m", "-L", "-s", "-ms"]) {
  test(`realpath ${mode} preserves byte operands and symlink targets`, async () => {
    const { fs, backing } = await fixture();
    try {
      for (const operand of [raw(0xff, 47, 0xfe), "link", "�"]) {
        const name = operand === "�" ? [...encoder.encode("�")]
          : operand === "link" && mode.includes("s") ? [...encoder.encode("link")] : [0xff, 47, 0xfe];
        assert.deepEqual(await run(fs, [mode, "-z", "--", operand]), {
          exitCode: 0, stdout: [...encoder.encode("/work/"), ...name, 0], stderr: [],
        });
      }
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/raw-dir/raw-file")), "unchanged");
    } finally { await backing.destroy(); }
  });
}

test("realpath retains raw relative option values, missing targets and dot traversal", async () => {
  const { fs, backing } = await fixture();
  try {
    for (const relative of [["--relative-to", raw(0xff)], [raw(...encoder.encode("--relative-t="), 0xff)], ["--relative-base", raw(0xff)]]) {
      assert.deepEqual(await run(fs, ["-e", ...relative, "link"]), { exitCode: 0, stdout: [0xfe, 10], stderr: [] });
    }
    for (const mode of ["-E", "-m"]) {
      assert.deepEqual(await run(fs, [mode, "dangling"]), {
        exitCode: 0, stdout: [...encoder.encode("/work/"), 0xff, 47, 0xfd, 10], stderr: [],
      });
    }
    assert.deepEqual(await run(fs, ["-m", "--relative-base", raw(0xff), "--relative-to", raw(0xff), "�", "link"]), {
      exitCode: 0, stdout: [...encoder.encode("/work/�\n"), 0xfe, 10], stderr: [],
    });
    assert.deepEqual(await run(fs, ["-qe", "dangling"]), { exitCode: 1, stdout: [], stderr: [] });
    assert.deepEqual(await run(fs, ["-m", raw(0xff, 47, 46, 46), "--relative-to=/work"]), {
      exitCode: 0, stdout: [46, 10], stderr: [],
    });
    assert.deepEqual(await run(fs, ["-ms", raw(0xff, 47, 46, 46, 47, 0xfe)]), {
      exitCode: 0, stdout: [...encoder.encode("/work/"), 0xfe, 10], stderr: [],
    });
  } finally { await backing.destroy(); }
});

test("realpath counts original argument bytes before filesystem access", async () => {
  const { fs, backing } = await fixture();
  let lookups = 0;
  const counted = { ...fs, async lookup(...args: Parameters<typeof fs.lookup>) { lookups++; return fs.lookup(...args); } };
  try {
    assert.equal((await run(counted, [raw(0xff, 47, 0xfe)], 2)).exitCode, 1);
    assert.equal(lookups, 0);
    assert.deepEqual(await run(counted, [raw(0xff, 47, 0xfe)], 3), {
      exitCode: 0, stdout: [...encoder.encode("/work/"), 0xff, 47, 0xfe, 10], stderr: [],
    });
  } finally { await backing.destroy(); }
});

for (const flag of ["-qm", "-qs"]) for (const code of ["EACCES", "ENOTSUP", "EFBIG"] as const) {
  test(`realpath ${flag} preserves ${code} filesystem refusals`, async () => {
    const { fs, backing } = await fixture();
    try {
      const denied = { ...fs, async lookup() { throw new FsError(code); } };
      assert.deepEqual(await run(denied, [flag, raw(0xff, 47, 0xfe)]), { exitCode: 1, stdout: [], stderr: [] });
    } finally { await backing.destroy(); }
  });
}

test("realpath byte operands retain path limits, NUL rejection and cancellation", async () => {
  const { fs, backing } = await fixture();
  try {
    assert.deepEqual(await run({ ...fs, pathLimits: { maxPathBytes: 8 } }, ["-qm", raw(0xff, 47, 0xfe)]), {
      exitCode: 1, stdout: [], stderr: [],
    });
    assert.deepEqual(await run(fs, ["-qms", raw(0xff, 0, 0xfe)]), { exitCode: 1, stdout: [], stderr: [] });
    const controller = new AbortController();
    const reason = new Error("stop byte traversal");
    const cancelled = { ...fs, async lookup(...args: Parameters<typeof fs.lookup>) {
      controller.abort(reason);
      return fs.lookup(...args);
    } };
    const values = createCommandArguments(["-m", raw(0xff, 47, 0xfe)]);
    await assert.rejects(async () => createRealpathCommand().execute({
      command: "realpath", args: values.args, argumentValues: values, cwd: "/work", env: {},
      fs: cancelled, stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write() { assert.fail("output after cancellation"); } },
      stderr: { async write() { assert.fail("diagnostic after cancellation"); } },
    }), error => error === reason);
  } finally { await backing.destroy(); }
});
