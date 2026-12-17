import assert from "node:assert/strict";
import test from "node:test";
import reference from "./fixtures/compression-reference.json" with { type: "json" };
import { collectBytes, toByteSource, createCommandArguments } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createTarCommand, DEFAULT_ARCHIVE_LIMITS } from "./index.js";
import { compressed, autodetected } from "./stream.js";

const signal = new AbortController().signal;
const collect = (source: Parameters<typeof collectBytes>[0]) => collectBytes(source, { signal, maxBytes: 1024 * 1024 });
const payload = new TextEncoder().encode("abc123".repeat(100));

for (const format of ["compress", "lzma", "lzip", "lzop"] as const) {
  test(`tar detects recorded ${format} with split headers`, async () => {
    const bytes = Buffer.from(reference[format], "hex");
    const source = (async function* () { for (const byte of bytes) yield Uint8Array.of(byte); })();
    assert.deepEqual(await collect(autodetected(source, signal, DEFAULT_ARCHIVE_LIMITS)), payload);
  });
  test(`tar ${format} bounds output and preserves cancellation`, async () => {
    const bytes = Buffer.from(reference[format], "hex");
    await assert.rejects(collect(compressed(toByteSource(bytes), true, signal, { ...DEFAULT_ARCHIVE_LIMITS, maxArchiveBytes: 500 }, format)), /byte limit/);
    const controller = new AbortController(), reason = new Error("stop decoding");
    controller.abort(reason);
    await assert.rejects(collect(compressed(toByteSource(bytes), true, controller.signal, DEFAULT_ARCHIVE_LIMITS, format)), error => error === reason);
  });
  test(`tar ${format} round trips dictionary growth and incompressible blocks`, async () => {
    const bytes = new Uint8Array(150000);
    let state = 1;
    for (let i = 0; i < bytes.length; i++) { state = Math.imul(state, 1664525) + 1013904223; bytes[i] = state >>> 24; }
    const packed = await collect(compressed(toByteSource(bytes), false, signal, DEFAULT_ARCHIVE_LIMITS, format));
    assert.deepEqual(await collect(autodetected(toByteSource(packed), signal, DEFAULT_ARCHIVE_LIMITS)), bytes);
  });
}

for (const format of ["lzma", "lzip", "lzop"] as const) test(`tar rejects truncated ${format}`, async () => {
  const bytes = Buffer.from(reference[format], "hex");
  await assert.rejects(collect(compressed(toByteSource(bytes.subarray(0, bytes.length - 3)), true, signal, DEFAULT_ARCHIVE_LIMITS, format)));
});
for (const format of ["lzip", "lzop"] as const) test(`tar validates ${format} integrity`, async () => {
  const bytes = Buffer.from(reference[format], "hex");
  bytes[format === "lzip" ? bytes.length - 20 : 46]! ^= 1;
  await assert.rejects(collect(compressed(toByteSource(bytes), true, signal, DEFAULT_ARCHIVE_LIMITS, format)));
});

for (const [suffix, magic] of [["Z", "1f9d"], ["taz", "1f9d"], ["lz", "4c5a4950"], ["lzma", "5d0000"], ["tlz", "5d0000"], ["lzo", "894c5a4f"], ["gz", "1f8b"]] as const) {
  test(`tar -a chooses .${suffix}, lists and extracts without explicit compression`, async () => {
    const fs = createMemoryFuseFileSystem();
    const run = async (args: string[]) => {
      const values = createCommandArguments(args); let stdout = "", stderr = "";
      const result = await createTarCommand().execute({ command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs, signal,
        stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      return { ...result, stdout, stderr };
    };
    try {
      await writeFuseFile(fs, "/a", payload);
      assert.deepEqual(await run(["-caf", `archive.${suffix}`, "a"]), { exitCode: 0, stdout: "", stderr: "" });
      assert.equal(Buffer.from(await readFuseFile(fs, `/archive.${suffix}`)).toString("hex").slice(0, magic.length), magic);
      assert.deepEqual(await run(["-tf", `archive.${suffix}`]), { exitCode: 0, stdout: "a\n", stderr: "" });
      assert.deepEqual(await run(["-xOf", `archive.${suffix}`]), { exitCode: 0, stdout: new TextDecoder().decode(payload), stderr: "" });
      await writeFuseFile(fs, "/archive", new TextEncoder().encode("keep"));
      assert.equal((await run(["-cf", "archive", "-I", "gzip -9 extra", "a"])).exitCode, 2);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/archive")), "keep");
    } finally { await fs.destroy(); }
  });
}
