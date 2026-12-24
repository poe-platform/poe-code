import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, writeText } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

test("sequential redirects only query metadata required by existing-file acquisition", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const fileInfo = fs.fileInfo!;
  let probes = 0;
  fs.fileInfo = async (...args) => { probes++; return fileInfo(...args); };
  for (const expected of [0, 3]) {
    probes = 0;
    const result = await shell.exec("for i in 1 2 3; do say row >f$i; done");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(probes, expected);
    for (let i = 1; i <= 3; i++) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/f${i}`)), "row\n");
  }
});

for (const metadata of [true, false, "absent", "ENOTSUP"] as const) {
  test(`redirect seeks query ${metadata} metadata on demand and retain the shared cursor`, async t => {
    const { shell, fs, commands } = setup();
    t.after(() => shell.dispose());
    let probes = 0, closes = 0;
    const fileInfo = fs.fileInfo;
    const release = fs.release;
    fs.release = async (...args) => { closes++; return release(...args); };
    if (metadata === "absent") delete fs.fileInfo;
    else fs.fileInfo = async () => {
      probes++;
      if (metadata === "ENOTSUP") throw new FsError("ENOTSUP");
      return { seekable: metadata };
    };
    commands.register({ name: "position", async execute(context) {
      assert.equal(probes, 0);
      const output = context.stdoutFile;
      assert.ok(output?.seek);
      assert.equal(output.position, 0n);
      await writeText(context.stdout, "abc");
      if (metadata === true) await output.seek(1n);
      else await assert.rejects(output.seek(1n), { code: "ESPIPE" });
      assert.equal(probes, metadata === "absent" ? 0 : 1);
      assert.equal(output.position, metadata === true ? 1n : 3n);
      return { exitCode: 0 };
    } });
    const result = await shell.exec("{ position >&3; say X >&4; } 3>out 4>&3");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(closes, 1);
    if (fileInfo) fs.fileInfo = fileInfo;
    else delete fs.fileInfo;
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), metadata === true ? "aX\n" : "abcX\n");
  });
}

test("failed seek metadata releases the output descriptor once", async t => {
  const { shell, fs, commands } = setup();
  t.after(() => shell.dispose());
  let probes = 0, closes = 0, entered = false;
  const release = fs.release;
  fs.release = async (...args) => { closes++; return release(...args); };
  fs.fileInfo = async () => { probes++; throw new FsError("EACCES"); };
  commands.register({ name: "position", async execute(context) {
    entered = true;
    await context.stdoutFile!.seek!(0n);
    return { exitCode: 0 };
  } });
  const result = await shell.exec("position >out");
  assert.equal(entered, true);
  assert.equal(result.exitCode, 1);
  assert.equal(probes, 1);
  assert.equal(closes, 1);
});
