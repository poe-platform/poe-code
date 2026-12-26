import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

test("native WASM node writes across the QuickJS argument limit", async (t) => {
  const source = await readFile(new URL("../tests/fixtures/node-write-chunks.cjs", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/write.cjs", source);
  const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
  try {
    for (const size of [0, 1, 65535, 65536, 65537, 131073]) {
      await t.test(`${size} bytes`, async () => {
        const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 37 + 11) & 255);
        const input = new Uint8Array(size + 20).fill(0xee);
        input.set(bytes, 10);
        await writeFuseFile(fs, "/input", input);
        const positioned = new Uint8Array(size + 4).fill(0x7e);
        positioned.set(bytes, 2);
        const append = new Uint8Array(size + 2);
        append.set([0x41, 0x42]);
        append.set(bytes, 2);
        for (const [path, expected] of [["/whole", bytes], ["/positioned", positioned], ["/append", append]]) {
          const result = await shell.exec(`node /write.cjs ${size} ${path}`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${size}\n`, ""], path);
          assert.deepEqual(await readFuseFile(fs, path), expected, path);
        }
        assert.equal(shell._companion, null);
      });
    }
  } finally {
    await shell.dispose();
  }
});

test("native WASM binary writes submit once and preserve short counts and descriptor positions", async () => {
  for (const append of [false, true]) {
    const memory = createMemoryFuseFileSystem(), writes = [], reads = [];
    await writeFuseFile(memory, "/output", Uint8Array.of(65, 66));
    const fs = new Proxy(memory, { get(target, key) {
      if (key === "write" || key === "append") return async (...args) => {
        const dataIndex = key === "append" ? 2 : 3, data = args[dataIndex];
        writes.push([key, data.length, key === "write" ? args[2] : null]);
        if (data.length > 37) args[dataIndex] = data.subarray(0, 37);
        return target[key](...args);
      };
      if (key === "read") return (...args) => {
        reads.push(args[2]);
        return target.read(...args);
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
    try {
      const result = await shell.exec(`node -e '
        const fs=require("fs"), fd=fs.openSync("/output","${append ? "a+" : "r+"}");
        const backing=Buffer.alloc(131080,97), view=new DataView(backing.buffer,3,131075);
        console.log(fs.writeSync(fd,view,1,131073),fs.writeSync(fd,Buffer.from([90])),
          fs.writeSync(fd,Buffer.from([91]),0,1,9));
        fs.readSync(fd,Buffer.alloc(1),0,1,null);fs.closeSync(fd);
      '`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "37 1 1\n", ""]);
      assert.deepEqual(writes, append
        ? [["append",131073,null],["append",1,null],["append",1,null]]
        : [["write",131073,0n],["write",1,37n],["write",1,9n]]);
      assert.equal(reads.at(-1), append ? 40n : 38n);
      const expected = append ? new Uint8Array(41).fill(97) : new Uint8Array(38).fill(97);
      if (append) { expected.set([65,66]); expected.set([90,91],39); }
      else { expected[9]=91; expected[37]=90; }
      assert.deepEqual(await readFuseFile(memory,"/output"),expected);
      assert.equal(shell._companion,null);
    } finally { await shell.dispose(); }
  }
});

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
