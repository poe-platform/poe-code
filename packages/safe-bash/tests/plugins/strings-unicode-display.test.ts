import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStringsCommand, stringsCommands } from "../../src/commands/strings/index.js";

test("published strings highlights terminal output through the command adapter", async () => {
  let stdout = "", stderr = "";
  const result = await createStringsCommand().execute({
    command: "strings", args: ["-U", "highlight"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () { yield new TextEncoder().encode("Aé€B\0"); })(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    shellPredicates: { terminal: fd => fd === 1, variable: () => false, reference: () => false, option: () => false },
  });
  assert.deepEqual({ ...result, stdout, stderr }, {
    exitCode: 0, stdout: "A\x1b[31;47m\\u00e9\x1b[0m\x1b[31;47m\\u20ac\x1b[0mB\n", stderr: "",
  });
});

test("strings shell capture and redirection keep plain escapes and locale bytes", async t => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(stringsCommands());
  t.after(() => shell.dispose());
  const captured = await shell.exec("strings -U highlight", { stdin: "Aé€B\0" });
  assert.equal(captured.exitCode, 0, captured.stderr);
  assert.equal(captured.stderr, "");
  assert.equal(captured.stdout, "A\\u00e9\\u20acB\n");
  const redirected = await shell.exec("strings -U highlight > /escapes", { stdin: "Aé€B\0" });
  assert.equal(redirected.exitCode, 0, redirected.stderr);
  assert.equal(redirected.stderr, "");
  assert.equal(redirected.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/escapes")), captured.stdout);
  const locale = await shell.exec("LC_ALL=C strings -U locale", { stdin: "Aé€B\0" });
  assert.equal(locale.exitCode, 0, locale.stderr);
  assert.equal(locale.stderr, "");
  assert.equal(locale.stdout, "Aé€B\n");
});
