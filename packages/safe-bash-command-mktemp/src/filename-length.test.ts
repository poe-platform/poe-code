import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMktempCommand, type MktempCommandsOptions } from "./index.js";

async function run(args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, options: MktempCommandsOptions = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createMktempCommand(options).execute({
    command: "mktemp", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU coreutils 9.5 delegates pathname limits to filesystem operations:
// https://github.com/coreutils/coreutils/blob/v9.5/src/mktemp.c#L309-L329
for (const mode of [[], ["-d"], ["-u"]]) {
  test(`mktemp lets the filesystem accept long names (${mode.join(" ") || "file"})`, async () => {
    for (const [prefix, suffix] of [["a".repeat(252), ""], ["a".repeat(253), ""], ["é".repeat(126), ".txt"]] as const) {
      // Model a backend supporting long names by storing them under short keys.
      // The real memory backend deliberately enforces a 255-byte limit.
      const owner = createMemoryFuseFileSystem();
      const fs = new Proxy(owner, { get(target, key) {
        if (key === "lookup" || key === "create" || key === "mkdir") {
          const method = target[key]!.bind(target);
          return (parent: bigint, name: Uint8Array, ...args: unknown[]) => Reflect.apply(method, target, [
            parent, name.byteLength > 255 ? new TextEncoder().encode(createHash("sha256").update(name).digest("hex")) : name, ...args,
          ]);
        }
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      const result = await run([...mode, `--suffix=${suffix}`, `${prefix}XXX`], fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.ok(result.stdout.startsWith(prefix));
      assert.ok(result.stdout.endsWith(`${suffix}\n`));
      assert.equal(result.stdout.length, prefix.length + 3 + suffix.length + 1);
      const name = result.stdout.slice(0, -1);
      assert.match(name.slice(prefix.length, prefix.length + 3), /^[A-Za-z0-9]{3}$/);
      if (mode.includes("-u")) assert.deepEqual(await readFuseDirectory(fs, "/"), []);
      else {
        const stat = await statFusePath(fs, `/${name}`);
        assert.equal(stat.type, mode.includes("-d") ? "directory" : "file");
        assert.equal(stat.mode! & 0o777, mode.includes("-d") ? 0o700 : 0o600);
      }
    }
  });

  test(`mktemp preserves filesystem name limits (${mode.join(" ") || "file"})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const result = await run([...mode, `${"a".repeat(253)}XXX`], fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /name too long, (lookup|mkdir)/);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });

  test(`mktemp still enforces pathname output limits before creation (${mode.join(" ") || "file"})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const result = await run([...mode, `${"a".repeat(253)}XXX`], fs, { limits: { maxOutputBytes: 256 } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /temporary pathname output exceeds limit/);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}
