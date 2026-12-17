import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createDeviceFuseFileSystem, readFuseFile, writeFuseFile, type FuseDescriptorSource } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZgrepCommand, type ZgrepCommandsOptions } from "./index.js";

async function run(args: string[], patterns: string[], options: ZgrepCommandsOptions = {}, stdin = "hit\n") {
  const backing = createMemoryFuseFileSystem();
  const compressed = gzipSync("hit\nmiss\na\0b\n");
  await writeFuseFile(backing, "/a.gz", compressed);
  await writeFuseFile(backing, "/b", Buffer.from("hit again\nmiss\na\0b\n"));
  await writeFuseFile(backing, "/regular", Buffer.from("miss\n"));
  const opened = patterns.map(() => 0), released = patterns.map(() => 0);
  const sources = new Map<number, FuseDescriptorSource>(patterns.map((pattern, index) => {
    let remaining = Buffer.from(pattern);
    const stat = { type: "character" as const, size: 0n };
    return [index + 3, {
      identity: {}, async getattr() { return stat; }, async access() {},
      async open() {
        opened[index]!++;
        return {
          async getattr() { return stat; },
          async read(_offset, size) {
            const bytes = remaining.subarray(0, size);
            remaining = remaining.subarray(size);
            return bytes;
          },
          async release() { released[index]!++; },
        };
      },
    }];
  }));
  const fs = createDeviceFuseFileSystem(backing, sources);
  let stdout = "", stderr = "";
  try {
    const result = await createZgrepCommand(options).execute({
      command: "zgrep", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      stdin: toByteSource(stdin), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual(await readFuseFile(backing, "/a.gz"), new Uint8Array(compressed));
    assert.deepEqual(released, opened);
    return { ...result, stdout, stderr, opened };
  } finally { await fs.destroy(); }
}

// GNU gzip 1.12 zgrep copies nonregular -f sources once and reuses their bytes.
for (const flags of [["-f", "/dev/fd/3"], ["-f/dev/fd/3"], ["-Ff/dev/fd/3"], ["--file=/dev/fd/3"], ["--file", "/dev/fd/3"]]) {
  test(`zgrep caches ${flags.join(" ")} across compressed and plain files`, async () => {
    assert.deepEqual(await run(["-a", ...flags, "/a.gz", "/b"], ["hit\n"]), {
      exitCode: 0, stdout: "/a.gz:hit\n/b:hit again\n", stderr: "", opened: [1],
    });
  });
}

test("zgrep concatenates raw nonregular patterns and retains regular pattern files", async () => {
  assert.deepEqual(await run(["-aF", "-f/dev/fd/3", "-f/regular", "-f/dev/fd/4", "/a.gz", "/b"], ["a\0", "b\n"]), {
    exitCode: 0, stdout: "/a.gz:miss\n/a.gz:a\0b\n/b:miss\n/b:a\0b\n", stderr: "", opened: [1, 1],
  });
});

test("zgrep keeps search stdin available after nonregular pattern collection", async () => {
  assert.deepEqual(await run(["-f/dev/fd/3", "-"], ["hit\n"]), {
    exitCode: 0, stdout: "hit\n", stderr: "", opened: [1],
  });
});

test("zgrep combines nonregular patterns with original stdin patterns", async () => {
  assert.deepEqual(await run(["-a", "-f/dev/fd/3", "-f-", "/a.gz"], ["miss\n"]), {
    exitCode: 0, stdout: "hit\nmiss\n", stderr: "", opened: [1],
  });
});

test("zgrep retains an empty nonregular pattern source", async () => {
  assert.deepEqual(await run(["-f/dev/fd/3", "/a.gz", "/b"], [""]), {
    exitCode: 1, stdout: "", stderr: "", opened: [1],
  });
});

test("zgrep bounds combined cached pattern bytes and releases sources", async () => {
  const result = await run(["-f/dev/fd/3", "-f/dev/fd/4", "/a.gz"], ["hit\n", "miss\n"], {maxPatternBytes: 8});
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /limit/u);
  assert.deepEqual(result.opened, [1, 1]);
});

test("zgrep counts cached patterns with regular file patterns", async () => {
  const result = await run(["-f/dev/fd/3", "-f/regular", "/a.gz"], ["hit\n"], {maxPatterns: 1});
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /pattern count limit/u);
  assert.deepEqual(result.opened, [1]);
});

test("zgrep preserves nonregular pattern cleanup status before version", async () => {
  assert.deepEqual(await run(["-f/dev/fd/3", "--version"], ["hit\n"]), {
    exitCode: 2, stdout: "zgrep (safe-bash)\n", stderr: "", opened: [1],
  });
  assert.deepEqual(await run(["--version", "-f/dev/fd/3"], ["hit\n"]), {
    exitCode: 0, stdout: "zgrep (safe-bash)\n", stderr: "", opened: [0],
  });
});
