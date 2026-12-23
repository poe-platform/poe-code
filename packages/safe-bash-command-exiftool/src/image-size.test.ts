import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { inspectPng } from "./png.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import recordings from "./fixtures/image-size.json" with { type: "json" };

const signal = new AbortController().signal;

async function run(recording: typeof recordings[number], args: readonly string[], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const files = Object.entries(recording.files) as [string, string][];
  for (const [name, hex] of files) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "", retained = 0;
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.equal(retained, 0);
    for (const [name, hex] of files) assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(Buffer.from(hex, "hex")));
    assert.equal((await readFuseDirectory(fs, "/")).length, files.length);
    await fs.destroy();
  }
}

// ExifTool 13.59 recordings for RGB PNG, grayscale PNG and JPEG.
for (const recording of recordings) {
  for (const row of recording.cases) test("ImageSize matches recorded " + row.name, async () => {
    assert.deepEqual(await run(recording, row.args), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
  });

  test(recording.name + " ImageSize preserves dimensions and SDK numeric selection", () => {
    const input = Buffer.from(Object.values(recording.files)[0]!, "hex");
    const [width, height] = recording.cases[3]!.stdout.trim().split(" ").map(Number);
    for (const numeric of [false, true]) {
      const carrier = createExiftoolArguments({ files: ["-"], format: "json", tags: ["ImageSize", "ImageWidth", "ImageHeight"], numeric }, { signal });
      assert.deepEqual(JSON.parse(evalSyncExiftool(input, carrier.args)!), [{ SourceFile: "-",
        ImageSize: `${width}${numeric ? " " : "x"}${height}`, ImageWidth: width, ImageHeight: height }]);
    }
  });

  test(recording.name + " ImageSize respects resource limits and cancellation", async () => {
    const input = Buffer.from(Object.values(recording.files)[0]!, "hex");
    const inspect = recording.name === "jpeg" ? inspectJpeg : inspectPng;
    const resources = new Resources({ signal });
    inspect(input, resources);
    for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
      assert.doesNotThrow(() => inspect(input, { signal, [limit]: resources.usage[kind] }));
      assert.throws(() => inspect(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget/);
    }
    const reason = new Error("cancel ImageSize read");
    assert.throws(() => inspect(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
    const row = recording.cases[1]!;
    await assert.rejects(run(recording, row.args, { maxOutputBytes: 1 }), /output/i);
  });
}
