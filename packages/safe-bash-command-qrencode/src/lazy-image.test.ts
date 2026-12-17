import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";

test("loads image codecs only for admitted PNG output and reuses them", async () => {
  let imageUrl: string | undefined;
  let loads = 0;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (specifier === "@poe-code/image-ast/portable") imageUrl = result.url;
      return result;
    },
    load(url, context, nextLoad) {
      if (url === imageUrl) loads++;
      return nextLoad(url, context);
    }
  });
  try {
    const { createQrencodeCommand } = await import("./index.js");
    const command = createQrencodeCommand();
    const fs = createMemoryFuseFileSystem();
    async function run(args: string[]) {
      const output: Uint8Array[] = [], errors: Uint8Array[] = [];
      const result = await command.execute({
        command: "qrencode", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      return { ...result, stdout: Buffer.concat(output), stderr: Buffer.concat(errors).toString() };
    }
    assert.equal(loads, 0, "registration must not load image codecs");
    for (const args of [
      ["--help"], ["--version"],
      ...["ASCII", "ASCIIi", "UTF8", "UTF8i", "ANSI", "ANSI256", "ANSIUTF8", "ANSIUTF8i", "ANSI256UTF8", "SVG", "EPS", "XPM"].map(type => ["-t", type, "hello"])
    ]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.length);
      assert.equal(loads, 0, args.join(" "));
    }
    const oversized = await run(["-o", "-", "-s", "1000000", "hello"]);
    assert.equal(oversized.exitCode, 1);
    assert.equal(oversized.stderr, "qrencode: QR output exceeds memory budget\n");
    assert.equal(loads, 0);
    for (const type of ["PNG", "PNG32", "PNG", "PNG32"]) {
      const result = await run(["-t", type, "-o", "-", "hello"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(loads, 1, "the image module is loaded once across PNG formats");
      const { decodeImage } = await import("@poe-code/image-ast/portable");
      const png = decodeImage(result.stdout);
      assert.equal(png.width, 87);
      assert.equal(png.height, 87);
      assert.deepEqual([...png.data.slice(0, 4)], [255, 255, 255, 255]);
      assert.deepEqual([...png.data.slice((12 * 87 + 12) * 4, (12 * 87 + 12) * 4 + 4)], [0, 0, 0, 255]);
    }
  } finally {
    hooks.deregister();
  }
});
