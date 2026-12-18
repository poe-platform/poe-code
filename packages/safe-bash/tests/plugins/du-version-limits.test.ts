import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { createDuCommand, duCommands } from "../../src/commands/du/index.js";

test("bundled du version output obeys configured limits", async () => {
  const banner = "du (safe-bash virtual implementation)\n";
  for (const limits of [{ maxOutputBytes: 1 }, { maxArgumentBytes: 1 }, { maxSteps: 1 }, { maxOutputBytes: Buffer.byteLength(banner) }]) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(duCommands({ limits }));
    try {
      const result = await shell.exec("du -0 --version");
      const sufficient = limits.maxOutputBytes === Buffer.byteLength(banner);
      assert.equal(result.exitCode, sufficient ? 0 : 1);
      assert.equal(result.stdout, sufficient ? banner : "");
      if (limits.maxOutputBytes !== undefined) assert.ok(Buffer.byteLength(result.stdout + result.stderr) <= limits.maxOutputBytes);
    } finally { await shell.dispose(); }
  }
});

for (const args of [
  ["--version"], ["-a", "--version"], ["-0", "--version"],
  ["--null", "--version"], ["-a0", "--version"], ["-0B1", "--version"],
  ["--null", "--exclude", "--version", "--version"],
]) {
  test(`bundled du ${args.join(" ")} returns its banner without filesystem access`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [];
    let calls = 0;
    try {
      const result = await createDuCommand().execute({
        command: "du", args, cwd: "/", env: {},
        fs: new Proxy(fs, { get(target, property) {
          const value = Reflect.get(target, property);
          if (typeof value !== "function") return value;
          return () => { calls++; assert.fail(`unexpected filesystem call: ${String(property)}`); };
        } }),
        signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { assert.fail("unexpected stdin read"); } }; } },
        stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(stdout).toString(), "du (safe-bash virtual implementation)\n");
      assert.equal(calls, 0);
    } finally { await fs.destroy(); }
  });
}

test("bundled du null flags preserve version option boundaries", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(duCommands());
  try {
    for (const args of ["-0 -- --version", "-0 --unknown --version", "-0q --version", "--null=yes --version", "-0 -B --version"]) {
      const result = await shell.exec(`du ${args}`);
      assert.equal(result.exitCode, 1, args);
      assert.equal(result.stdout, "", args);
      assert.notEqual(result.stderr, "", args);
    }
  } finally { await shell.dispose(); }
});
