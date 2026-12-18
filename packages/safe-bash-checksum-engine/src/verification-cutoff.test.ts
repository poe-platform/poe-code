import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { command, evalSyncChecksum, RustHash } from "./index.js";

const emptySha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

for (const report of [[], ["--quiet"], ["--status"]]) {
  test(`oversized verification targets defer immediately with ignore-missing ${report}`, t => {
    const manifest = new TextEncoder().encode(`${emptySha256}  small\n${emptySha256}  large\n${emptySha256}  later\n`);
    const reads: string[] = [];
    const update = t.mock.method(RustHash.prototype, "update");
    assert.equal(evalSyncChecksum("sha256sum", manifest, ["-c", "--ignore-missing", ...report], name => {
      reads.push(name);
      return new Uint8Array(name === "large" ? 16385 : 0);
    }), undefined);
    assert.deepEqual(reads, ["small", "large"]);
    assert.deepEqual(update.mock.calls.map(call => call.arguments[0].byteLength), [0]);
  });
}

for (const report of [[], ["--quiet"], ["--status"]]) {
  for (const target of ["missing", "boundary-match", "boundary-mismatch", "oversized"] as const) {
    test(`ignore-missing verifies ${target} ${report}`, async () => {
      const bytes = target === "missing" ? undefined : new Uint8Array(target === "oversized" ? 16385 : 16384);
      const expectedHash = target === "boundary-match"
        ? "4fe7b59af6de3b665b67788cc2f99892ab827efae3a467342b3bb4e3bc8e5bfe" : emptySha256;
      const manifest = new TextEncoder().encode(`${emptySha256}  small\n${expectedHash}  target\n`);
      const args = ["-c", "--ignore-missing", ...report];
      const failed = target === "boundary-mismatch" || target === "oversized";
      const stdoutExpected = report.includes("--status") ? ""
        : (report.includes("--quiet") ? "" : "small: OK\n")
          + (failed ? "target: FAILED\n" : target === "boundary-match" && !report.includes("--quiet") ? "target: OK\n" : "");
      assert.equal(evalSyncChecksum("sha256sum", manifest, args,
        name => name === "small" ? new Uint8Array() : bytes), failed ? undefined : stdoutExpected);

      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/small", new Uint8Array());
      if (bytes) await writeFuseFile(fs, "/target", bytes);
      let stdout = "", stderr = "";
      const result = await command("sha256sum", "sha256", Infinity).execute({
        command: "sha256sum", args, cwd: "/", env: {}, fs, stdin: toByteSource(manifest),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, failed ? 1 : 0);
      assert.equal(stdout, stdoutExpected);
      assert.equal(stderr, failed && !report.includes("--status")
        ? "sha256sum: WARNING: 1 computed checksum did NOT match\n" : "");
    });
  }
}

test("oversized ordinary inputs and manifests still defer before hashing", t => {
  const update = t.mock.method(RustHash.prototype, "update");
  for (const args of [["large"], ["-c", "large"]]) {
    assert.equal(evalSyncChecksum("sha256sum", undefined, args, () => new Uint8Array(16385)), undefined);
  }
  assert.equal(update.mock.callCount(), 0);
});
