import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {gzipSync} from "node:zlib";
import {RustWasmBash} from "./index.js";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

test("native zgrep binary filtering matches TypeScript batches", async () => {
  const ts = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  const rust = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const inputs = [
      Buffer.from("hit\0miss\nhit 2\n"),
      Buffer.from("hit\n\xffmiss\nhit\n", "latin1"),
      Buffer.from("\xffhit\nmiss\n", "latin1"),
      Buffer.from("miss\0\nhit\n"),
      Buffer.from("hit\nmiss\0"),
      Buffer.from("hit café 😀\n"),
      Buffer.from("hit é\nhit\n"),
      Buffer.from("hit\n".repeat(128) + "miss\0\nhit\n"),
      Buffer.from("miss\n".repeat(127) + "hit\nmiss\xff\nhit\n", "latin1"),
      Buffer.from("hit " + "x".repeat(65530) + "\nmiss\xff\nhit\n", "latin1"),
    ];
    for (const [index, input] of inputs.entries()) {
      for (const encoding of ["plain", "gzip", "members"]) {
        const stdin = encoding === "plain" ? input : encoding === "gzip" ? gzipSync(input)
          : Buffer.concat([gzipSync(input.subarray(0, 5)), gzipSync(input.subarray(5))]);
        for (const flags of ["", "-I", "--binary-files=without-match", "--binary-files=binary",
          "-a", "--binary-files=text", "-F", "-FI", "-Fa", "-aI", "-Ia",
          "-a --binary-files=binary", "-q", "-m 1", "-l", "-L", "-c", "-n", "-v", "-A 1"]) {
          const command = `zgrep ${flags} hit`;
          const expected = await ts.exec(command, {stdin});
          const actual = await rust.exec(command, {stdin});
          const result = r => [r.exitCode, r.stdout, Boolean(r.stderr)];
          assert.deepEqual(result(actual), result(expected), `${index} ${encoding} ${command}: ${actual.stderr}`);
          if (index === 0 && flags === "") assert.deepEqual(result(expected), [1, "", false]);
        }
      }
    }
    assert.equal(rust._companion, null);
  } finally {
    await ts.dispose();
    await rust.dispose();
  }
});

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} zgrep binary batches, text overrides and early exits`, async t => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  async function check(args, input, code, stdout = "", error = "", stdoutBytes) {
    const result = await shell.exec(`zgrep ${args}`, {stdin: input});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [code, stdout, error], args);
    if (stdoutBytes) assert.deepEqual(Buffer.from(result.stdoutBytes), stdoutBytes, args);
  }
  try {
    for (const compressed of [false, true]) {
      const encode = bytes => compressed ? gzipSync(bytes) : Buffer.from(bytes);
      for (const binary of [0, 255]) {
        for (const rows of [`hit${String.fromCharCode(binary)}miss\nhit 2\n`, `hit\n${String.fromCharCode(binary)}miss\nhit\n`]) {
          const bytes = Buffer.from(rows, "latin1");
          await t.test(`${compressed ? "gzip" : "plain"} byte ${binary} ${bytes.toString("hex")}`, async () => {
            const input = encode(bytes);
            for (const flags of ["", "-I", "--binary-files=without-match", "-F -I", "-E", "-i", "-v", "-Hn", "-o", "-a -I", "-a --binary-files=binary"]) {
              await check(`${flags} hit`, input, 1);
            }
            await check("-c hit", input, 1, "0\n");
            await check("-Ic hit", input, 1, "0\n");
            for (const flags of ["-a", "--text", "-I -a", "--binary-files=text", "-I --binary-files=text", "-F", "-F --binary-files=binary"]) {
              const output = bytes[3] !== 10 ? bytes : Buffer.from("hit\nhit\n");
              await check(`${flags} hit`, input, 0, output.toString("utf8"), "", output);
            }
          });
        }
        await t.test(`${compressed ? "gzip" : "plain"} byte ${binary} one-record batches`, async () => {
          const first = encode(Buffer.from(`hit\n${String.fromCharCode(binary)}miss\nhit\n`, "latin1"));
          for (const flags of ["-m1", "-Im1"]) await check(`${flags} hit`, first, 0, "hit\n");
          await check("-q hit", first, 0);
          await check("-l hit", first, 0, "-\n");
          await check("-L hit", first, 0);
          const badFirst = encode(Buffer.from(`${String.fromCharCode(binary)}miss\nhit\n`, "latin1"));
          for (const flags of ["-m1", "-q", "-l", "-I", "-v"]) await check(`${flags} hit`, badFirst, 1);
          await check("-L hit", badFirst, 1, "-\n");
        });
      }
      await t.test(`${compressed ? "gzip" : "plain"} batch limits preserve prior matches`, async () => {
        for (const prefix of ["hit\n".repeat(128), `hit${"x".repeat(65533)}\n`]) {
          const input = encode(Buffer.from(`${prefix}\0miss\nhit\n`));
          await check("hit", input, 0, prefix);
          await check("-I hit", input, 0, prefix);
          await check("-Ic hit", input, 0, prefix === "hit\n".repeat(128) ? "128\n" : "1\n");
        }
        await check("hit", encode(Buffer.from("hit\n\0miss")), 0, "hit\n");
      });
    }
    await t.test("gzip members split valid and invalid UTF-8 records", async () => {
      for (const tail of [[0xa9], [0xff]]) {
        const input = Buffer.concat([gzipSync(Buffer.from([104, 105, 116, 32, 0xc3])), gzipSync(Buffer.from([...tail, 10, 104, 105, 116, 10]))]);
        await check("hit", input, tail[0] === 0xa9 ? 0 : 1, tail[0] === 0xa9 ? "hit é\nhit\n" : "");
      }
      const input = Buffer.concat([gzipSync(Buffer.from("hit\n")), gzipSync(Buffer.from("\0miss\nhit\n"))]);
      await check("-Ic hit", input, 0, "1\n");
    });
    await t.test("plain sniffing and gzip output chunk boundaries", async () => {
      await check("h", Buffer.from("h\nhit\0miss\n"), 0, "h\n");
      // The decoder yields 64 KiB chunks independently of the 64 KiB row budget.
      const prefix = "x\n".repeat(32766) + "hit\n";
      await check("hit", gzipSync(Buffer.from(`${prefix}\0miss\nhit\n`)), 0, "hit\n");
      const utf8 = Buffer.concat([Buffer.from("x".repeat(65533) + "hi"), Buffer.from([0xc3, 0xa9]), Buffer.from("t\n")]);
      await check("hi", gzipSync(utf8), 0, utf8.toString("utf8"));
    });
    await t.test("plain input chunks retain batch boundaries and split UTF-8", {skip: !WebAssembly.Suspending}, async () => {
      for (const chunks of [
        [Buffer.from("hit\n"), Buffer.from("\0miss\nhit\n")],
        [Buffer.from("h"), Buffer.from("it\n"), Buffer.from("\0miss\nhit\n")],
        [Buffer.from("hit\n"), Buffer.from([255, 109, 105, 115, 115, 10])],
      ]) {
        const input = {async *[Symbol.asyncIterator]() {yield* chunks;}};
        await check("-Ic hit", input, 0, "1\n");
      }
      for (const [flags, output] of [["-q", ""], ["-m1", "hit\n"], ["-l", "-\n"]]) {
        const input = {async *[Symbol.asyncIterator]() {
          yield Buffer.from("hit\n");
          assert.fail("early exit pulled another input chunk");
        }};
        await check(`${flags} hit`, input, 0, output);
      }
      for (const size of [1, 17]) {
        const compressed = gzipSync(Buffer.from("hit\n\0miss\nhit\n"));
        const input = {async *[Symbol.asyncIterator]() {
          for (let start = 0; start < compressed.length; start += size) yield compressed.subarray(start, start + size);
        }};
        await check("-I hit", input, 1);
      }
      for (const last of [0xa9, 0xff]) {
        const input = {async *[Symbol.asyncIterator]() {
          yield Buffer.from([104, 105, 116, 32, 0xc3]);
          yield Buffer.from([last, 10]);
        }};
        await check("hit", input, last === 0xa9 ? 0 : 1, last === 0xa9 ? "hit é\n" : "");
      }
    });
    await t.test("binary policy applies to files and rejects NUL-delimited records", async () => {
      const bytes = Buffer.from("hit\0miss\nhit\n");
      for (const input of [bytes, gzipSync(bytes)]) {
        await shell.exec("cat > /binary", {stdin: input});
        await check("hit /binary", "", 1);
        await check("-F -I hit /binary", "", 1);
        await check("-a hit /binary", "", 0, bytes.toString());
        await check("-z hit /binary", "", 2, "", "zgrep: option -z is not supported by zgrep\n");
      }
    });
    await t.test("input and decoded memory budgets remain bounded", async () => {
      await assert.rejects(shell.exec("zgrep hit", {stdin: Buffer.from("hit\n".repeat(100)), limits: {maxInputBytes: 16}}), {name: "ShellLimitError", limit: "maxInputBytes"});
      if (runtime === "Rust") await assert.rejects(shell.exec("zgrep hit", {stdin: gzipSync(Buffer.from("hit\n".repeat(32768))), limits: {maxMemoryBytes: 65536}}), {name: "ShellLimitError", limit: "maxMemoryBytes"});
    });
    await t.test("gzip errors and early termination", async () => {
      const input = gzipSync(Buffer.from("hit\nmiss\n"));
      input[input.length - 8] ^= 1;
      await check("hit", input, 2, "hit\n", "zgrep: incorrect data check (CRC)\n");
      await check("-q hit", input, 0);
      await check("-m1 hit", input, 0, "hit\n");
      await check("-l hit", input, 0, "-\n");
    });
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
