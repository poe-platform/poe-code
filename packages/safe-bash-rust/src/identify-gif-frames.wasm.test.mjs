import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs";
import {RustWasmBash} from "./index.js";

// Native ImageMagick fixture: 3x3 red, then 1x1 blue at +1+1 on a 3x3 canvas.
const animation = Buffer.from("R0lGODlhAwADAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAwADAAACA4R/BQAh+QQAFAAAACwBAAEAAQABAIAAAP8AAAACAkQBADs=", "base64");
const still = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

test("native WASM identifies actual GIF scenes and preserves retained input", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/movie.gif", animation);
  await writeFuseFile(fs, "/still.gif", still);
  const bash = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const ping of ["", "-ping"]) {
      for (const [selection, expected] of [
        ["", "0:2:3x3;1:2:1x1;"], ["[0]", "0:1:3x3;"],
        ["[1]", "1:1:1x1;"], ["[-1]", "1:1:1x1;"],
        ["[1-0]", "1:2:1x1;0:2:3x3;"], ["[1,0,1]", "1:3:1x1;0:3:3x3;1:3:1x1;"],
      ]) {
        const result = await bash.exec(`magick identify ${ping} -format '%s:%n:%wx%h;' '/movie.gif${selection}'`, {fs});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], selection);
      }
      const summary = await bash.exec(`identify ${ping} /movie.gif`, {fs});
      assert.equal(summary.exitCode, 0, summary.stderr);
      assert.match(summary.stdout, /^\/movie.gif\[0\] GIF 3x3 3x3\+0\+0 /);
      assert.match(summary.stdout, /\n\/movie.gif\[1\] GIF 1x1 3x3\+1\+1 /);
      const single = await bash.exec(`identify ${ping} -format '%s:%n:%wx%h;' /still.gif`, {fs});
      assert.deepEqual([single.exitCode, single.stdout, single.stderr], [0, "0:1:1x1;", ""]);
      for (const operand of ["/movie.gif[2]", "/movie.gif[9]", "/movie.gif[-3]", "/still.gif[1]"]) {
        const result = await bash.exec(`identify ${ping} -format '%s:%n;' '${operand}'`, {fs});
        assert.equal(result.exitCode, 1, operand);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /invalid image index/);
      }
    }
    const stdin = await bash.exec("cat /movie.gif | identify -format '%s:%n:%wx%h;' '-[1]'", {fs});
    assert.deepEqual([stdin.exitCode, stdin.stdout, stdin.stderr], [0, "1:1:1x1;", ""]);
    const verbose = await bash.exec("identify -verbose '/movie.gif[1]'", {fs});
    assert.equal(verbose.exitCode, 0, verbose.stderr);
    assert.match(verbose.stdout, /Geometry: 1x1\+0\+0/);
    assert.match(verbose.stdout, /Entropy: 0\.0000/);
    assert.equal(bash._companion, null);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/movie.gif")), animation);
  } finally {await bash.dispose();}
});

test("GIF ping enumerates metadata without allocating or decoding frame pixels", async () => {
  const fs = createMemoryFuseFileSystem();
  // The original compressed pixels cannot decode at these declared dimensions.
  const huge = Buffer.from(animation);
  huge.writeUInt16LE(65535, 6);
  huge.writeUInt16LE(65535, 8);
  huge.writeUInt16LE(65535, 51);
  huge.writeUInt16LE(65535, 53);
  await writeFuseFile(fs, "/huge.gif", huge);
  const bash = new RustWasmBash({cwd: "/", forceNative: true,
    limits: {maxInputBytes: 1024, maxMemoryBytes: 64 * 1024}});
  try {
    const result = await bash.exec("identify -ping -format '%s:%n:%wx%h;' /huge.gif", {fs});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "0:2:65535x65535;1:2:1x1;", ""]);
    assert.equal(bash._companion, null);
  } finally {await bash.dispose();}
});

test("GIF enumeration respects output and selector work budgets", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/movie.gif", animation);
  const bash = new RustWasmBash({cwd: "/", forceNative: true,
    limits: {maxOutputBytes: 1024, maxInputBytes: 1024}});
  try {
    const result = await bash.exec("identify -ping " + Array(10).fill("/movie.gif").join(" "), {fs});
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /output byte limit exceeded/);
    const repeated = Array(300).fill("1").join(",");
    const selected = await bash.exec(`identify -ping '/movie.gif[${repeated}]'`, {fs});
    assert.equal(selected.exitCode, 1);
    assert.equal(selected.stdout, "");
    assert.match(selected.stderr, /frame index exceeds memory budget/);
  } finally {await bash.dispose();}
});

test("GIF ping releases retained handles on success, input limits, and cancellation", async () => {
  for (const mode of ["success", "input-limit", "cancel"]) {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/movie.gif", animation);
    const handles = new Set();
    const controller = new AbortController();
    const reason = new Error("stop GIF metadata read");
    let opens = 0;
    const fs = new Proxy(backing, {get(target, key) {
      if (["open", "openSnapshot", "openReadRange"].includes(key) && target[key]) return async (...args) => {
        const fh = await target[key](...args);
        handles.add(fh);
        opens++;
        return fh;
      };
      if (key === "read") return async (...args) => {
        const data = await target.read(...args);
        if (mode === "cancel") controller.abort(reason);
        return data;
      };
      if (key === "release") return async (ino, fh, options) => {
        await target.release(ino, fh, options);
        handles.delete(fh);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    const bash = new RustWasmBash({cwd: "/", forceNative: true,
      limits: {maxInputBytes: mode === "input-limit" ? animation.length - 1 : 1024}});
    try {
      const run = bash.exec("identify -ping -format '%n;' /movie.gif", {fs, signal: controller.signal});
      if (mode === "success") {
        const result = await run;
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "2;2;", ""]);
      } else {
        await assert.rejects(run, error => mode === "cancel" ? error === reason : error.limit === "maxInputBytes");
      }
      assert.equal(opens, 1);
      assert.equal(handles.size, 0);
      assert.equal(bash._companion, null);
    } finally {await bash.dispose();}
  }
});
