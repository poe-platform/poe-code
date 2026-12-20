import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 pngdec.c and csp.c: D65 + BT.709 cHRM coordinates identify
// primaries independently of gAMA. The unknown control changes white x to 0.4.
const inputs = {
  plain: "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a730000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082",
  bt709: "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a73000000206348524d00007a26000080840000fa00000080e8000075300000ea6000003a98000017709cba513c0000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082",
  bt709Gamma: "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a73000000206348524d00007a26000080840000fa00000080e8000075300000ea6000003a98000017709cba513c0000000467414d410000b18f0bfc61050000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082",
  gammaOnly: "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a730000000467414d410000b18f0bfc61050000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082",
  unknown: "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a73000000206348524d00009c40000080840000fa00000080e8000075300000ea6000003a9800001770ec528bd60000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082",
  unknownGamma: "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a73000000206348524d00009c40000080840000fa00000080e8000075300000ea6000003a9800001770ec528bd60000000467414d410000b18f0bfc61050000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082"
};

for (const [name, color] of [
  ["plain", {}],
  ["bt709", { color_primaries: "bt709" }],
  ["bt709Gamma", { color_primaries: "bt709", color_transfer: "bt470m" }],
  ["gammaOnly", { color_transfer: "bt470m" }],
  ["unknown", {}],
  ["unknownGamma", { color_transfer: "bt470m" }]
] as const) {
  test(`bundled ffprobe reports PNG ${name} stream and frame color metadata`, async () => {
    const bytes = Buffer.from(inputs[name], "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.png", bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 8192
      } }).execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries",
          "stream=width,color_primaries,color_transfer:frame=width,color_primaries,color_transfer", "-of", "json", "/in.png"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = JSON.parse(stdout);
      assert.deepEqual(output.streams, [{ width: 2, ...color }]);
      assert.deepEqual(output.frames, [{ width: 2, ...color }]);
    } finally {
      await fs.destroy();
    }
  });
}
