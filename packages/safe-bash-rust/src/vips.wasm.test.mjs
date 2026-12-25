import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs";
import {RustWasmBash} from "./index.js";

const source = readFileSync(new URL("../tests/fixtures/vips-rgb.png", import.meta.url));
const command = "vips invert /input.png /output.png";

test("forceNative vips matches recorded libvips RGB pixels through caller SafeFS", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.png", source);
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec(command, {fs});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    const output = await readFuseFile(fs, "/output.png");
    assert.deepEqual([...output.subarray(24, 26)], [8, 2]);
    const png = decodePng(output);
    assert.deepEqual([png.width, png.height], [256, 256]);
    assert.equal(createHash("sha256").update(png.data).digest("hex"), "7f19d384850c6c501a2bcbd508ac450471a9b222fbc93a289fa00b1e2139d257");
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("forceNative vips cancellation during input reads preserves the destination", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input.png", source);
  await writeFuseFile(backing, "/output.png", Buffer.from("KEEP"));
  const controller = new AbortController();
  const cancelled = new Error("cancel vips read");
  const fs = {...backing, async read(...args) {
    controller.abort(cancelled);
    return backing.read(...args);
  }};
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    await assert.rejects(shell.exec(command, {fs, signal: controller.signal}), error => error === cancelled);
    assert.equal(Buffer.from(await readFuseFile(backing, "/output.png")).toString(), "KEEP");
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("forceNative vips respects caller memory and conditional publication", async () => {
  for (const profile of ["memory", "conflict", "unsupported"]) {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input.png", source);
    await writeFuseFile(backing, "/output.png", Buffer.from("KEEP"));
    let publications = 0;
    const fs = {...backing, publish: profile === "unsupported" ? undefined : async (...args) => {
      publications++;
      if (profile === "conflict") {
        assert.ok(args[3].expected);
        await writeFuseFile(backing, "/output.png", Buffer.from("concurrent edit"));
      }
      return backing.publish(...args);
    }};
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    try {
      const result = await shell.exec(command, {fs, ...(profile === "memory" ? {limits: {maxMemoryBytes: 100_000}} : {})});
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.startsWith("vips:"), result.stderr);
      assert.equal(Buffer.from(await readFuseFile(backing, "/output.png")).toString(), profile === "conflict" ? "concurrent edit" : "KEEP");
      assert.equal(publications, profile === "conflict" ? 1 : 0);
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  }
});
