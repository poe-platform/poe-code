import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";

it("reports MXF KLV positions and hashes only the essence payload", async () => {
  const bytes = gunzipSync(readFileSync(new URL("../../mp4-ast/src/fixtures/mxf-packet-position.mxf.gz", import.meta.url)));
  const reference = JSON.parse(readFileSync(new URL("../../mp4-ast/src/fixtures/mxf-packet-position.json", import.meta.url), "utf8")) as {
    packets: { pos: string; size: string }[];
  };
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.mxf", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-f", "mxf", "-show_packets", "-show_data_hash", "sha256",
        "-show_entries", "packet=pos,size,data_hash", "-of", "json", "/input.mxf"
      ]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ packets: reference.packets.map(({ pos, size }) => ({
      pos, size, data_hash: `SHA256:${createHash("sha256").update(
        bytes.subarray(Number(pos) + 20, Number(pos) + 20 + Number(size))
      ).digest("hex")}`
    })) });
  } finally { await fs.destroy(); }
});
