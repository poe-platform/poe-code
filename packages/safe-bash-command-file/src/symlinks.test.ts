import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { deferred, proxyFs, run } from "./helpers.js";

// Recorded file/libmagic 5.45 descriptions; CI does not invoke a host file binary.
for (const flags of [[], ["-h"], ["--no-dereference"], ["-Lh"]]) {
  for (const target of ["missing", "a"]) {
    test(`file ${flags.join(" ")} describes a link to ${target} without reading content`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/a", Buffer.from("hello\n"));
        await symlinkFusePath(fs, target, "/link");
        const metadataOnly = proxyFs(fs, {
          async open() { throw new Error("must not open link target"); },
          async read() { throw new Error("must not read link target"); },
        });
        const result = await run(["-b", ...flags, "link"], {}, { fs: metadataOnly });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, target === "missing" ? "broken symbolic link to missing\n" : "symbolic link to a\n");
        assert.equal(result.stderr, "");
      } finally { await fs.destroy(); }
    });
  }
}

test("file resolves link targets relative to the link and through link chains", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/a", Buffer.from("hello\n"));
    await symlinkFusePath(fs, "a", "/dir/relative");
    await symlinkFusePath(fs, "/dir/a", "/absolute");
    await symlinkFusePath(fs, "dir/relative", "/chain");
    await symlinkFusePath(fs, "missing", "/dir/broken");
    await symlinkFusePath(fs, "dir/broken", "/broken-chain");
    const result = await run(["-b", "dir/relative", "absolute", "chain", "dir/broken", "broken-chain"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "symbolic link to a\nsymbolic link to /dir/a\nsymbolic link to dir/relative\nbroken symbolic link to missing\nbroken symbolic link to dir/broken\n");
    assert.equal(result.stderr, "");
  } finally { await fs.destroy(); }
});

test("file retains MIME and dereferenced missing-target output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await symlinkFusePath(fs, "missing", "/link");
    for (const [flags, stdout, exitCode] of [
      [["-bi"], "inode/symlink; charset=binary\n", 0],
      [["-bL"], "cannot open `link' (No such file or directory)\n", 0],
      [["-bLE"], "ERROR: cannot stat `link' (No such file or directory)\n", 1],
    ] as const) {
      const result = await run([...flags, "link"], {}, { fs });
      assert.equal(result.exitCode, exitCode, result.stderr);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
    }
  } finally { await fs.destroy(); }
});

for (const code of ["EACCES", "EIO"] as const) {
  test(`file does not mistake ${code} during target lookup for a broken link`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await symlinkFusePath(fs, "target", "/link");
      const failing = proxyFs(fs, {
        async lookup(...args: Parameters<typeof fs.lookup>) {
          if (Buffer.from(args[1]).toString() === "target") throw new FsError(code, { path: "/target" });
          return fs.lookup(...args);
        },
      });
      const result = await run(["-b", "link"], {}, { fs: failing });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, new RegExp(code));
    } finally { await fs.destroy(); }
  });
}

test("cancelling target lookup does not render an ENOENT abort as a broken link", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await symlinkFusePath(fs, "target", "/link");
    const started = deferred(), controller = new AbortController();
    const reason = new FsError("ENOENT", { message: "cancel target lookup" });
    const pending = proxyFs(fs, {
      async lookup(...args: Parameters<typeof fs.lookup>) {
        if (Buffer.from(args[1]).toString() !== "target") return fs.lookup(...args);
        const signal = args[2]!.signal!;
        started.resolve();
        return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      },
    });
    const running = run(["-b", "link"], {}, { fs: pending, signal: controller.signal });
    const rejected = assert.rejects(running, error => error === reason);
    await started.promise;
    controller.abort(reason);
    await rejected;
  } finally { await fs.destroy(); }
});
