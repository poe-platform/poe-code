import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import reference from "./fixtures/template-missing.json" with { type: "json" };

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(reference.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", input);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } catch (error) {
    assert.equal(stdout, "", "budget failure must precede output");
    assert.equal(stderr, "", "budget failure must precede diagnostics");
    throw error;
  } finally {
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), input);
    await fs.destroy();
  }
}

test("missing template tags match recorded ExifTool output and force controls", async () => {
  for (const { name, args, ...expected } of reference.cases) {
    assert.deepEqual(await invoke(args), expected, name);
  }
});

test("quiet warnings do not restore a missing template line", async () => {
  const { args, ...base } = reference.cases[0]!;
  assert.deepEqual(await invoke(["-q", ...args]), { exitCode: base.exitCode, stdout: base.stdout, stderr: base.stderr });
  assert.deepEqual(await invoke(["-q", "-q", ...args]), { exitCode: 0, stdout: "", stderr: "" });
});

test("synchronous templates fall back when a missing tag needs stderr", () => {
  const read = () => Buffer.from(reference.files["image.jpg"], "hex");
  assert.equal(evalSyncExiftool(undefined, reference.cases[0]!.args, read), undefined);
  assert.equal(evalSyncExiftool(undefined, reference.cases[2]!.args, read), reference.cases[2]!.stdout);
  assert.equal(evalSyncExiftool(undefined, ["-p", "$ISO", "image.jpg"], read), "100\n");
  assert.equal(evalSyncExiftool(undefined, ["-m", "-p", "$ISO | $LensModel | end", "image.jpg"], read), "100 |  | end\n");
});

test("template warnings and force output retain resource limits", async () => {
  for (const { args } of reference.cases.filter(item => item.args.includes("-p"))) {
    for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
      await assert.rejects(invoke(args, { limits }), /budget exceeded/);
    }
  }
  const warningBytes = Buffer.byteLength(reference.cases[0]!.stderr);
  await assert.rejects(invoke(reference.cases[0]!.args, { limits: { maxOutputBytes: warningBytes - 1 } }), /output budget exceeded/);
  assert.equal((await invoke(reference.cases[0]!.args, { limits: { maxOutputBytes: warningBytes } })).stderr, reference.cases[0]!.stderr);
});

test("ignored missing template values admit the exact output before writing", async () => {
  const args = ["-m", "-p", "$ISO | $LensModel | end", "image.jpg"];
  const expected = "100 |  | end\n";
  await assert.rejects(invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(expected) - 1 } }), /output budget exceeded/);
  assert.deepEqual(await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(expected) } }), { exitCode: 0, stdout: expected, stderr: "" });
});

test("typed SDK exposes ignored missing template values", async () => {
  const { args } = createExiftoolArguments({ files: ["image.jpg"], template: "$ISO | $LensModel | end", ignoreMinorErrors: true }, { signal: new AbortController().signal });
  assert.deepEqual(await invoke(args), { exitCode: 0, stdout: "100 |  | end\n", stderr: "" });
});
