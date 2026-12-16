import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { command, evalSyncChecksum } from "./index.js";

const emptySha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

for (const options of [[], ["-"], ["--status"], ["--strict"]]) {
  test(`stdin manifests cannot verify stdin: ${JSON.stringify(options)}`, async () => {
    const manifest = `${emptySha256}  -\n`;
    const args = ["-c", ...options];
    let stdout = "";
    let stderr = "";
    const result = await command("sha256sum", "sha256", Infinity).execute({
      command: "sha256sum", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(manifest),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.equal(stderr, "sha256sum: 'standard input': no properly formatted checksum lines found\n");
    assert.equal(evalSyncChecksum("sha256sum", new TextEncoder().encode(manifest), args), undefined);
  });
}

for (const target of ["-", "/empty"]) {
  test(`file manifests can verify an empty ${target === "-" ? "stdin" : "file"}`, async () => {
    const manifest = new TextEncoder().encode(`${emptySha256}  ${target}\n`);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/sums", manifest);
    await writeFuseFile(fs, "/empty", new Uint8Array());
    const args = ["-c", "/sums"];
    let stdout = "";
    let stderr = "";
    const result = await command("sha256sum", "sha256", Infinity).execute({
      command: "sha256sum", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, `${target}: OK\n`);
    assert.equal(stderr, "");
    assert.equal(evalSyncChecksum("sha256sum", new Uint8Array(), args,
      name => name === "/sums" ? manifest : name === "/empty" ? new Uint8Array() : undefined), stdout);
  });
}
