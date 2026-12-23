import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import cases from "./fixtures/jpeg-printim.json" with { type: "json" };
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";
import { inspectJpeg } from "./jpeg.js";

const signal = new AbortController().signal;

// JPEG inputs and exact output bytes recorded with ExifTool 13.59.
for (const recorded of cases) {
  test(`PrintIM ${recorded.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.from(recorded.files["print.jpg"], "hex");
      await writeFuseFile(fs, "/print.jpg", input);
      const stdout: Buffer[] = [], stderr: Buffer[] = [];
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: recorded.args,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
      });
      assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString("hex"), stderr: Buffer.concat(stderr).toString("hex") },
        { exitCode: recorded.exitCode, stdout: recorded.stdout, stderr: recorded.stderr });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/print.jpg")), input);
    } finally { await fs.destroy(); }
  });
}

test("typed PrintIMVersion selection preserves its leading zero with numeric JSON", () => {
  const input = Buffer.from(cases.find(recorded => recorded.name === "le0300-1")!.files["print.jpg"], "hex");
  const carrier = createExiftoolArguments({ files: ["print.jpg"], tags: ["PrintIMVersion"], format: "json", numeric: true }, { signal });
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => input)!),
    [{ SourceFile: "print.jpg", PrintIMVersion: "0300" }]);
});

test("PrintIM validates its header and count, including reversed count byte order", () => {
  const original = Buffer.from(cases.find(recorded => recorded.name === "le0300-1")!.files["print.jpg"], "hex");
  const offset = original.indexOf("PrintIM");
  for (const variant of ["short", "signature", "count", "reversed"] as const) {
    const input = Buffer.from(original);
    if (variant === "short") input.writeUInt32LE(12, offset - 22);
    else if (variant === "signature") input[offset] = 0;
    else input.writeUInt16LE(variant === "reversed" ? 256 : 65535, offset + 14);
    const tags = inspectJpeg(input, { signal }).tags;
    assert.equal(tags.find(tag => tag.name === "PrintIMVersion")?.value, variant === "reversed" ? "0300" : undefined);
    assert.equal(tags.find(tag => tag.name === "ImageWidth")?.value, "8");
  }
});

test("PrintIM extraction retains resource and cancellation checks before output", async () => {
  const input = Buffer.from(cases.find(recorded => recorded.name === "le0300-1")!.files["print.jpg"], "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/print.jpg", input);
    for (const limit of ["maxWork", "maxRetainedBytes", "maxOutputBytes", "cancelled"] as const) {
      const controller = new AbortController();
      if (limit === "cancelled") controller.abort(new Error("PrintIM cancelled"));
      const chunks: Uint8Array[] = [];
      const invocation = createExiftoolCommand({ limits: limit === "cancelled" ? {} : { [limit]: 1 } }).execute({
        command: "exiftool", args: ["-j", "-PrintIMVersion", "print.jpg"], fs, cwd: "/", env: {}, signal: controller.signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { chunks.push(bytes); } }, stderr: { async write() {} },
      });
      await assert.rejects(async () => await invocation, error => error instanceof Error && error.message.includes(limit === "cancelled" ? "cancelled" : "exceeded"));
      assert.deepEqual(chunks, []);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/print.jpg")), input);
  } finally { await fs.destroy(); }
});
