import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 -F behavior; no host commands run in these tests.
for (const [name, env, args, input, expected] of [
  ["Unicode case", { LC_ALL: "C.UTF-8" }, ["-i", "é"], "É\né\nÀ\n", "É\né\n"],
  ["Unicode word", { LC_ALL: "C.UTF-8" }, ["-w", "a"], "éa\naé\na\n", "a\n"],
  ["case nonmatch", { LC_ALL: "C.UTF-8" }, ["-i", "é"], "À\n", ""],
  ["ASCII case", { LC_ALL: "C.UTF-8" }, ["-i", "ascii"], "ASCII\nother\n", "ASCII\n"],
  ["literal metacharacters", { LC_ALL: "C.UTF-8" }, ["-i", "[é]"], "[É]\né\n", "[É]\n"],
  ["byte offsets across case widths", { LC_ALL: "C.UTF-8" }, ["-ibo", "k"], "KKk\n", "0:K\n3:K\n4:k\n"],
  ["C case", { LC_ALL: "C" }, ["-i", "é"], "É\né\n", "é\n"],
  ["LC_ALL precedence", { LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, ["-w", "a"], "éa\na\n", "éa\na\n"],
  ["POSIX word", { LC_ALL: "POSIX" }, ["-w", "a"], "éa\na\n", "éa\na\n"],
  ["LC_CTYPE precedence", { LC_ALL: "", LC_CTYPE: "C.UTF-8", LANG: "C" }, ["-w", "a"], "éa\na\n", "a\n"],
  ["LANG fallback", { LANG: "C.utf8" }, ["-w", "a"], "éa\na\n", "a\n"],
  ["default locale", {}, ["-w", "a"], "éa\na\n", "a\n"],
] as const) test(`fgrep locale: ${name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createFgrepCommand().execute({
    command: "fgrep", args: [...args], cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: expected ? 0 : 1, stdout: expected, stderr: "" });
});
