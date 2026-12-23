import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { type ResourceLimits } from "./resources.js";
import recording from "./fixtures/jpeg-unknown.json" with { type: "json" };

function unknown(text: string): string {
  return text.split("\n").filter(line => line.startsWith("Exif_0x")).map(line => line + "\n").join("");
}
async function run(args: readonly string[], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(recording.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    for (const [name, hex] of Object.entries(recording.files)) assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(Buffer.from(hex, "hex")));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), Object.keys(recording.files).sort());
    await fs.destroy();
  }
}

for (const row of recording.cases) test("unknown JPEG ASCII tags match recorded " + row.name, async () => {
  const result = await run(row.args);
  assert.deepEqual({ ...result, stdout: unknown(result.stdout) }, { exitCode: row.exitCode, stdout: row.unknown, stderr: row.stderr });
});

test("unknown JPEG tags respect output, work and retained-memory limits without changing files", async () => {
  const args = ["-u", "-s", "image.jpg"];
  const control = await run(args);
  assert.equal(control.exitCode, 0);
  const size = Buffer.byteLength(control.stdout);
  assert.deepEqual(await run(args, { maxOutputBytes: size }), control);
  await assert.rejects(run(args, { maxOutputBytes: size - 1 }), /output budget/);
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxDecodedBytes: 1 }]) {
    await assert.rejects(run(args, limits), /budget/);
  }
});

test("unknown ASCII tags are available through the SDK and synchronous reader", () => {
  const signal = new AbortController().signal;
  for (const enabled of [false, true]) {
    const carrier = createExiftoolArguments({ files: ["image.jpg"], style: "short", unknown: enabled }, { signal });
    const output = evalSyncExiftool(undefined, carrier.args, () => Buffer.from(recording.files["image.jpg"], "hex"));
    assert.equal(unknown(output!), recording.cases[enabled ? 1 : 0]!.unknown);
  }
});
