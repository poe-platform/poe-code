import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";

test("tar coalesces tiny archive parts into bounded publication writes without changing bytes", async () => {
  const backing = createMemoryFuseFileSystem();
  const names = Array.from({ length: 10 }, (_, index) => `file${index}`);
  for (const name of names) await writeFuseFile(backing, `/${name}`, new TextEncoder().encode("hello world\n"));
  const sizes: number[] = [], stdout: Uint8Array[] = [];
  let stderr = "";
  const fs = { ...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    const [parent, name, source, options] = args;
    const counted = async function* (): ByteSource {
      for await (const chunk of source) { sizes.push(chunk.byteLength); yield chunk; }
    };
    return backing.publish!(parent, name, counted(), options);
  } };
  const command = createTarCommand({ limits: { chunkSize: 4096 } });
  const run = (archive: string) => command.execute({
    command: "tar", args: ["cf", archive, "--mtime=0", "--format=ustar", ...names], fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  try {
    assert.equal((await run("-")).exitCode, 0, stderr);
    assert.equal((await run("archive.tar")).exitCode, 0, stderr);
    const archive = await readFuseFile(backing, "/archive.tar");
    assert.ok(Buffer.from(archive).equals(Buffer.concat(stdout)), "published archive must match stdout bytes");
    assert.ok(sizes.length > 1);
    assert.ok(sizes.slice(0, -1).every(size => size === 4096), `publication chunk sizes: ${sizes}`);
    assert.ok(sizes.at(-1)! <= 4096);
    assert.equal(sizes.length, Math.ceil(archive.byteLength / 4096));
  } finally { await backing.destroy(); }
});
