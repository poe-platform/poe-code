import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zfgrepCommands } from "../../src/commands/zfgrep/index.js";

// GNU grep fixed-string locale behavior, exercised through the bundled wrapper.
test("bundled zfgrep preserves locale case folding, word boundaries and byte offsets", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LANG: "C.UTF-8" } }).use(zfgrepCommands());
  t.after(() => shell.dispose());
  const compressed = gzipSync("É\né\nÀ\néa\naé\na\nASCII\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  for (const [options, stdout] of [
    ["-i é", "É\né\néa\naé\n"],
    ["-w a", "a\n"],
    ["-iob é", "0:É\n3:é\n9:é\n14:é\n"],
    ["-i ascii", "ASCII\n"],
    ["-i ç", ""],
    ["'[é]'", ""],
  ] as const) {
    const result = await shell.exec(`zfgrep ${options} /input.gz`);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: stdout ? 0 : 1, stdout, stderr: "",
    }, options);
  }
  for (const [env, stdout] of [
    ["LC_ALL=C LC_CTYPE=C.UTF-8", "éa\naé\na\n"],
    ["LC_ALL=POSIX", "éa\naé\na\n"],
    ["LC_ALL= LC_CTYPE=C.UTF-8 LANG=C", "a\n"],
  ] as const) {
    const result = await shell.exec(`${env} zfgrep -w a /input.gz > /matches`);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: 0, stdout: "", stderr: "",
    }, env);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), stdout, env);
  }
  const result = await shell.exec("LC_ALL=C zfgrep -ix é /input.gz");
  assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
    exitCode: 0, stdout: "é\n", stderr: "",
  });
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
