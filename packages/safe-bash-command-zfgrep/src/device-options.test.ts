import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZfgrepCommand } from "./index.js";

async function run(options: string[], pattern = "a.b") {
  const fs = createMemoryFuseFileSystem();
  const plain = new TextEncoder().encode("axb\na.b\n");
  const compressed = gzipSync(plain);
  await writeFuseFile(fs, "/plain", plain);
  await writeFuseFile(fs, "/compressed.gz", compressed);
  const args = createCommandArguments([...options, pattern, "plain", "compressed.gz"]);
  let stdout = "", stderr = "";
  const result = await createZfgrepCommand().execute({
    command: "zfgrep", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/plain"), plain);
  assert.deepEqual(await readFuseFile(fs, "/compressed.gz"), new Uint8Array(compressed));
  return { exitCode: result.exitCode, stdout, stderr };
}

// GNU gzip 1.12 zfgrep forwards device actions to grep and keeps fixed matching.
for (const option of [["-D", "read"], ["-Dskip"], ["--devices=read"], ["--devices=skip"]]) {
  test(`zfgrep accepts ${option.join(" ")} for plain and gzip files`, async () => {
    assert.deepEqual(await run(option), {
      exitCode: 0, stdout: "plain:a.b\ncompressed.gz:a.b\n", stderr: "",
    });
  });
}

test("zfgrep preserves no-match status with device skipping", async () => {
  assert.deepEqual(await run(["--devices=skip"], "absent"), {
    exitCode: 1, stdout: "", stderr: "",
  });
});

test("zfgrep preserves line numbering without device options", async () => {
  assert.deepEqual(await run(["-n"]), {
    exitCode: 0, stdout: "plain:2:a.b\ncompressed.gz:2:a.b\n", stderr: "",
  });
});
