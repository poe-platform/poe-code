import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

test("native WASM node shares QuickJS and Fuse without a companion", async (t) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(
    fs,
    "/script.js",
    new TextEncoder().encode(
      'const fs=require("fs"); fs.writeFileSync("/answer",Buffer.from([0,255,42])); console.log(fs.readFileSync("/answer").toString("hex"));'
    )
  );
  const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
  try {
    for (const [command, stdout] of [
      ["node -e 'let s=0;for(let i=0;i<10000;i++)s+=i;console.log(s)'", "49995000\n"],
      ["node /script.js", "00ff2a\n"],
      ["node < /script.js", "00ff2a\n"],
      [
        'node -e \'const p=require("child_process").spawn("cat");p.stdout.on("data",b=>process.stdout.write(b));p.stdin.end("child\\n");\'',
        "child\n"
      ],
      [
        'node -e \'const z=require("zlib");console.log(z.brotliDecompressSync(z.brotliCompressSync("hello")).toString())\'',
        "hello\n"
      ],
      [
        'node -e \'console.log(new Intl.DateTimeFormat("en-US",{timeZone:"America/Los_Angeles",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hourCycle:"h23"}).format(new Date("2024-03-10T10:00:00Z")))\'',
        "03/10/2024, 03\n"
      ]
    ]) {
      await t.test(command, async () => {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
      });
    }
    assert.deepEqual([...(await readFuseFile(fs, "/answer"))], [0, 255, 42]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
