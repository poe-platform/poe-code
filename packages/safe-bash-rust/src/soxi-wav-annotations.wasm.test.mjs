import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const { cases } = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-wav-annotations.json", import.meta.url), "utf8"));
const files = Object.fromEntries(cases.map(c => [`/${c.name}`, Buffer.from(c.input, "base64")]));

for (const c of cases) {
  test(`soxi WAV annotations match recorded native SoX: ${c.name}`, async () => {
    const input = files[`/${c.name}`];
    assert.equal(createHash("sha256").update(input).digest("hex"), c.sha256);
    const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files });
    try {
      for (const command of [`soxi -a ${c.name}`, `soxi -a - < ${c.name}`, `sox --i -a ${c.name}`]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [c.exitCode, c.stdout, c.stderr], command);
        assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, `/${c.name}`)), input);
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

test("WAV annotation inspection preserves normalized ffprobe tags and validates inputs", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { ...files, "/bad.wav": files["/tagged.wav"].subarray(0, 40) } });
  try {
    const probe = await shell.exec("ffprobe -v error -show_format -of json tagged.wav");
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout).format.tags, {
      title: "Audit title", artist: "A Tester", album: "Album one", comment: "hello",
    });
    const multiple = await shell.exec("soxi -a in.wav tagged.wav");
    assert.deepEqual([multiple.exitCode, multiple.stdout, multiple.stderr], [0, "", ""]);
    const invalid = await shell.exec("soxi -a bad.wav");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /^soxi: Truncated binary input\n$/);
    await assert.rejects(shell.exec("soxi -a tagged.wav", { limits: { maxInputBytes: files["/tagged.wav"].length - 1 } }),
      { name: "ShellLimitError", limit: "maxInputBytes" });
    for (const [name, input] of Object.entries(files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, name)), input);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
