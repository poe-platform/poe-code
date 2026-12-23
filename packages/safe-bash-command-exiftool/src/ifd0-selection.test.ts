import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";

const recorded = JSON.parse(await readFile(new URL("./fixtures/ifd0-selection.json", import.meta.url), "utf8"));
const input = new Uint8Array(Buffer.from(recorded.files["image.jpg"], "hex"));
const signal = new AbortController().signal;

test("IFD0:All matches recorded ExifTool output without ExifIFD or unknown tags", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/image.jpg", input);
    let stdout = "", stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args: recorded.args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, recorded.expected);
    assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
    await assert.rejects(readFuseFile(fs, "/image.jpg_original"));
    const { args } = createExiftoolArguments({ files: ["image.jpg"], tags: ["IFD0:All"], style: "short" }, { signal });
    assert.equal(evalSyncExiftool(undefined, args, () => input), recorded.expected.stdout);
    assert.equal(evalSyncExiftool(undefined, ["-s3", "-n", "-IFD0:All", "image.jpg"], () => input), "1\n1\n1\n1\n");
    assert.equal(evalSyncExiftool(undefined, ["-s3", "-ExifIFD:ISO", "image.jpg"], () => input), "100\n");
  } finally { await fs.destroy(); }
});

test("YCbCrPositioning retains numeric values and converts known and unknown display values", () => {
  // The recorded big-endian IFD0 entry 0x0213 stores its SHORT inline at byte 96.
  for (const [value, display] of [[1, "Centered"], [2, "Co-sited"], [0, "Unknown (0)"], [65535, "Unknown (65535)"]] as const) {
    const bytes = input.slice();
    const view = new DataView(bytes.buffer);
    assert.equal(view.getUint16(88), 0x0213);
    view.setUint16(96, value);
    assert.equal(evalSyncExiftool(undefined, ["-s3", "-IFD0:YCbCrPositioning", "image.jpg"], () => bytes), display + "\n");
    assert.equal(evalSyncExiftool(undefined, ["-s3", "-YCbCrPositioning#", "image.jpg"], () => bytes), value + "\n");
  }
});

test("IFD0 group reads reject exhausted budgets before publishing or changing files", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/image.jpg", input);
    for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
      let writes = 0;
      await assert.rejects(async () => createExiftoolCommand({ limits }).execute({ command: "exiftool", args: recorded.args,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
      }), /budget exceeded|output bytes exceeded/);
      assert.equal(writes, 0);
      assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
      await assert.rejects(readFuseFile(fs, "/image.jpg_original"));
    }
  } finally { await fs.destroy(); }
});
