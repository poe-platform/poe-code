import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recorded from "./fixtures/tag-out.json" with { type: "json" };

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, hooks: Partial<CommandContext> | ((fs: CommandContext["fs"]) => Partial<CommandContext>) = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", exitCode: number | undefined, error: unknown;
  try {
    for (const [name, hex] of Object.entries(recorded.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
    try {
      ({ exitCode } = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        ...(typeof hooks === "function" ? hooks(fs) : hooks),
      }));
    } catch (reason) { error = reason; }
    for (const [name, hex] of Object.entries(recorded.files)) {
      if (name.endsWith(".jpg")) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), Buffer.from(hex, "hex"));
    }
    const outputs: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (!name.endsWith(".jpg")) outputs[name] = new TextDecoder().decode(await readFuseFile(fs, "/" + name));
    }
    return { exitCode, stdout, stderr, outputs, error };
  } finally { await fs.destroy(); }
}

for (const { name, args, exitCode, stdout, stderr, outputs } of recorded.cases) {
  test(`tag reports match recorded ${recorded.reference}: ${name}`, async () => {
    assert.deepEqual(await invoke(args), { exitCode, stdout, stderr, outputs, error: undefined });
  });
}

test("tag output SDK exposes create, overwrite and append", async () => {
  for (const [index, mode] of [[0, "create"], [2, "overwrite"], [3, "append"]] as const) {
    const args = createExiftoolArguments({ files: ["image.jpg"], tags: ["ISO", "Artist"], style: "values", tagOut: { format: "%f-%t.%s", mode } }, { signal: new AbortController().signal });
    const { exitCode, stdout, stderr, outputs } = recorded.cases[index]!;
    assert.deepEqual(await invoke(args.args), { exitCode, stdout, stderr, outputs, error: undefined });
  }
});

test("tag output budgets stop before publishing and include existing bytes when appending", async () => {
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 3 }]) {
    const result = await invoke(["-W!", "%f-%t.%s", "-q", "-s3", "-ISO", "image.jpg"], { limits });
    assert.ok(result.error instanceof RangeError);
    assert.deepEqual(result.outputs, { "image-ISO.txt": "previous\n" });
  }
  const args = ["-W+", "%f-%t.%s", "-q", "-s3", "-ISO", "image.jpg"];
  const refused = await invoke(args, { limits: { maxOutputBytes: 12 } });
  assert.ok(refused.error instanceof RangeError);
  assert.deepEqual(refused.outputs, { "image-ISO.txt": "previous\n" });
  const allowed = await invoke(args, { limits: { maxOutputBytes: 13 } });
  assert.equal(allowed.error, undefined);
  assert.deepEqual(allowed.outputs, { "image-ISO.txt": "previous\n100\n" });
});

test("tag output checks cancellation between input files", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel tag reports");
  const result = await invoke(["-W!", "%f-%t.%s", "-s3", "-ISO", "image.jpg", "other.jpg"], undefined, fs => {
    const publish = fs.publish!.bind(fs);
    fs.publish = async (...args) => {
      const entry = await publish(...args);
      controller.abort(reason);
      return entry;
    };
    return { signal: controller.signal };
  });
  assert.equal(result.error, reason);
  assert.deepEqual(result.outputs, { "image-ISO.txt": "100\n" });
});

test("tag reports cannot overwrite source images", async () => {
  for (const flag of ["-W!", "-W+"]) {
    for (const format of ["%f.jpg", "other.jpg"]) {
      const result = await invoke([flag, format, "-s3", "-ISO", "image.jpg", "other.jpg"]);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /input file/);
    }
  }
});

test("tag output retains earlier tags when the cumulative output limit refuses the next", async () => {
  const result = await invoke(["-W!", "%f-%t.%s", "-q", "-s3", "-ISO", "-Artist", "image.jpg"], { limits: { maxOutputBytes: 4 } });
  assert.ok(result.error instanceof RangeError);
  assert.deepEqual(result.outputs, { "image-ISO.txt": "100\n" });
});

test("tag append reserves owner memory before publication and releases it on refusal", async () => {
  const args = ["-W+", "%f-%t.%s", "-q", "-s3", "-ISO", "image.jpg"];
  let total = 0, live = 0;
  const accepted = await invoke(args, undefined, { memoryBudget: { reserve(bytes) {
    total += bytes; live += bytes;
    return () => { live -= bytes; };
  } } });
  assert.equal(accepted.error, undefined);
  assert.equal(live, 0);
  const reason = new Error("tag output memory refused");
  const refused = await invoke(args, undefined, { memoryBudget: { reserve(bytes) {
    if (live + bytes >= total) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } } });
  assert.equal(refused.error, reason);
  assert.equal(live, 0);
  assert.deepEqual(refused.outputs, { "image-ISO.txt": "previous\n" });
});
