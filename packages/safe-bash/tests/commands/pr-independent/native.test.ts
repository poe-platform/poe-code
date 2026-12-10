import { mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { prCommands } from "../../../src/commands/pr/index.js";
import { nativeCases } from "./native-cases.js";

for (const fixture of nativeCases) {
  const profileRejection = fixture.name === "header-TZ-east-half-hour" || fixture.name === "header-UTF8-in-CUTF8";
  test(`pr independent ${profileRejection ? "explicit unsupported profile" : "native bytes"}: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    for (const [name, file] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/work/${name}`, Buffer.from(file.hex, "hex"));
      await setattrFusePath(fs, `/work/${name}`, {atimeNs:BigInt(file.mtimeMs)*1000000n,mtimeNs:BigInt(file.mtimeMs)*1000000n});
      assert.equal((await statFusePath(fs, `/work/${name}`)).mtimeNs, BigInt(file.mtimeMs) * 1_000_000n);
    }
    const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C", TZ: "UTC", ...fixture.env } })
      .use(prCommands({ clock: () => fixture.clockMs }));
    try {
      const words = fixture.args.map(value => `'${value.split("'").join("'\\''")}'`);
      const result = await shell.exec(`pr ${words.join(" ")}`, { stdin: Buffer.from(fixture.inputHex, "hex") });
      if (profileRejection) {
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdoutBytes.length, 0);
        assert.notEqual(result.stderr, "");
      } else {
        assert.deepEqual({ stdoutHex: Buffer.from(result.stdoutBytes).toString("hex"), stderrHex: Buffer.from(result.stderrBytes).toString("hex"), status: result.exitCode }, {
          stdoutHex: fixture.stdoutHex, stderrHex: fixture.stderrHex, status: fixture.status,
        });
      }
      assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), Object.keys(fixture.files).sort());
      for (const [name, file] of Object.entries(fixture.files)) {
        assert.equal(Buffer.from(await readFuseFile(fs, `/work/${name}`)).toString("hex"), file.hex);
        assert.equal((await statFusePath(fs, `/work/${name}`)).mtimeNs, BigInt(file.mtimeMs) * 1_000_000n);
      }
    } finally { await shell.dispose(); }
  });
}

test("pr current header samples its injected clock once across pages", async () => {
  const fixture = nativeCases.find(candidate => candidate.name === "header-current-stdin")!;
  let calls = 0;
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { LC_ALL: "C", TZ: "UTC" } })
    .use(prCommands({ clock: () => fixture.clockMs + calls++ * 86_400_000 }));
  try {
    const result = await shell.exec("pr -l11 -", { stdin: Buffer.from(fixture.inputHex, "hex") });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), fixture.stdoutHex);
    assert.equal(calls, 1);
  } finally { await shell.dispose(); }
});

test("pr named headers use each mtime without consulting the clock", async () => {
  const fixture = nativeCases.find(candidate => candidate.name === "sequential-header-mtimes")!;
  const fs = createMemoryFuseFileSystem();
  for (const [name, file] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, `/${name}`, Buffer.from(file.hex, "hex"));
    await setattrFusePath(fs, `/${name}`, {atimeNs:BigInt(file.mtimeMs)*1000000n,mtimeNs:BigInt(file.mtimeMs)*1000000n});
  }
  const shell = new Shell({ fs: fs, env: { LC_ALL: "C", TZ: "UTC" } })
    .use(prCommands({ clock: () => { assert.fail("named file header must use its own mtime"); } }));
  try {
    const result = await shell.exec("pr -l11 left right");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), fixture.stdoutHex);
  } finally { await shell.dispose(); }
});

for (const [name, command, input, locale] of [
  ["omitted header", "pr -t input", "A\n", "C"],
  ["short page", "pr -l10 input", "A\n", "C"],
  ["empty named input", "pr input", "", "C"],
  ["empty standard input", "pr", "", "C"],
  ["omitted UTF-8 header", "pr -t -h 'é' input", "A\n", "C.UTF-8"],
  ["short UTF-8 header", "pr -l10 -h 'é' input", "A\n", "C.UTF-8"],
] as const) {
  test(`pr native no-header timezone independence: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from(input));
    const shell = new Shell({ fs: fs, env: { LC_ALL: locale, TZ: "EAST-5:30" } }).use(prCommands());
    try {
      const result = await shell.exec(command, { stdin: input });
      assert.deepEqual({ status: result.exitCode, stdoutHex: Buffer.from(result.stdoutBytes).toString("hex"), stderrHex: Buffer.from(result.stderrBytes).toString("hex") }, {
        status: 0, stdoutHex: Buffer.from(input).toString("hex"), stderrHex: "",
      });
      assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input"]);
    } finally { await shell.dispose(); }
  });
}
