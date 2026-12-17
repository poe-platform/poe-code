import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createRgrepCommand } from "./index.js";

// Recorded GNU grep -r output and statuses; native commands never run in tests.
test("default rgrep selects Unicode matching from the command locale", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree/nested", { recursive: true });
  const input = new TextEncoder().encode("É\né\néa\na\nASCII\n123\n");
  await writeFuseFile(fs, "/tree/nested/input", input);
  const command = createRgrepCommand();
  for (const [env, args, expected] of [
    [{ LC_ALL: "C.UTF-8", LC_CTYPE: "C" }, ["-i", "^é$"], "É\né\n"],
    [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8" }, ["-i", "^é$"], "é\n"],
    [{ LC_ALL: "", LC_CTYPE: "C.UTF-8", LANG: "C" }, ["-x", "[[:alpha:]]"], "É\né\na\n"],
    [{ LC_CTYPE: "POSIX", LANG: "C.UTF-8" }, ["-x", "[[:alpha:]]"], "a\n"],
    [{ LANG: "C.utf8" }, ["-w", "a"], "a\n"],
    [{}, ["-w", "a"], "a\n"],
    [{ LC_ALL: "C.UTF-8" }, ["-i", "ascii"], "ASCII\n"],
    [{ LC_ALL: "C.UTF-8" }, ["-i", "à"], ""],
  ] as const) {
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "rgrep", args: [...args, "/tree"], cwd: "/", env, fs,
      stdin: toByteSource(""), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    const lines = expected ? expected.trimEnd().split("\n").map(line => `/tree/nested/input:${line}\n`).join("") : "";
    assert.deepEqual({ ...result, stdout, stderr }, {
      exitCode: expected ? 0 : 1, stdout: lines, stderr: "",
    }, JSON.stringify({ env, args }));
  }
  assert.deepEqual(await readFuseFile(fs, "/tree/nested/input"), input);
});
