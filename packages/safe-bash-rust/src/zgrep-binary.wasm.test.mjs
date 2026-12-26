import assert from "node:assert/strict";
import test from "node:test";
import {gzipSync} from "node:zlib";
import {RustWasmBash} from "./index.js";

// Recorded Safe Bash 1.0.914 outputs; no live references. NUL classifies the
// input chunk, while invalid UTF-8 retains completed records and valid -o spans.
test("Rust zgrep binary batches, text overrides and early exits", async t => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  const binaryMatch = "zgrep: (standard input): binary file matches\n";
  async function check(args, input, code, stdout = "", error = "", stdoutBytes) {
    const result = await shell.exec(`zgrep ${args}`, {stdin: input});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [code, stdout, error], args);
    if (stdoutBytes) assert.deepEqual(Buffer.from(result.stdoutBytes), stdoutBytes, args);
  }
  try {
    for (const compressed of [false, true]) {
      const encode = bytes => compressed ? gzipSync(bytes) : Buffer.from(bytes);
      await t.test(`${compressed ? "gzip" : "plain"} fixed binary modes`, async () => {
        const bytes = Buffer.from("686974006d6973730a68697420320a", "hex");
        const input = encode(bytes);
        for (const flags of ["-F", "-F --binary-files=binary", "-Fa --binary-files=binary", "-Fn", "-Fo", "-FA1"]) {
          await check(`${flags} hit`, input, 0, "", binaryMatch, Buffer.alloc(0));
        }
        for (const flags of ["-FI", "-F --binary-files=without-match", "-FaI"]) {
          await check(`${flags} hit`, input, 1);
        }
        for (const flags of ["-Fa", "-FIa", "-F --binary-files=text"]) {
          await check(`${flags} hit`, input, 0, bytes.toString(), "", bytes);
        }
        await check("-Fv hit", input, 1);
        await check("-Fv absent", input, 0, "", binaryMatch);
        await check("-Fq hit", input, 0);
        await check("-Fc hit", input, 0, "2\n");
        await check("-Fcm1 hit", input, 0, "1\n");
        await check("-Fl hit", input, 0, "-\n");
        await check("-FL hit", input, 0);
        await check("-F --label=data hit", input, 0, "", "zgrep: data: binary file matches\n");
        await check("-F hit", encode(Buffer.from("hit café 😀\nmiss\n")), 0, "hit café 😀\n");
        await check("-F hit", encode(Buffer.from("miss\0\n" + "miss\n".repeat(128) + "hit\n")), 0, "", binaryMatch);
        await check("-F hit", encode(Buffer.from("miss\0\nhit")), 0, "", binaryMatch);
      });
      for (const binary of [0, 255]) {
        for (const rows of [`hit${String.fromCharCode(binary)}miss\nhit 2\n`, `hit\n${String.fromCharCode(binary)}miss\nhit\n`]) {
          const bytes = Buffer.from(rows, "latin1");
          await t.test(`${compressed ? "gzip" : "plain"} byte ${binary} ${bytes.toString("hex")}`, async () => {
            const input = encode(bytes);
            const prior = binary === 255 && bytes[3] === 10 ? "hit\n" : "";
            for (const flags of ["-I", "--binary-files=without-match", "-F -I", "-a -I"]) {
              await check(`${flags} hit`, input, prior ? 0 : 1, prior);
            }
            for (const flags of ["", "--binary-files=binary", "-E", "-i", "-Hn", "-o", "-a --binary-files=binary", "-F", "-F --binary-files=binary", "-Fa --binary-files=binary"]) {
              const matched = binary === 255 && flags === "-o";
              const output = matched ? "hit\nhit\n" : prior && flags === "-Hn" ? "(standard input):1:hit\n" : prior;
              await check(`${flags} hit`, input, 0, output, matched ? "" : binaryMatch);
              await check(`${flags} absent`, input, 1);
            }
            await check("-E 'h.t'", input, 0, prior, binaryMatch);
            await check("-c hit", input, 0, "2\n");
            await check("-cm1 hit", input, 0, "1\n");
            await check("-Ic hit", input, prior ? 0 : 1, prior ? "1\n" : "0\n");
            for (const flags of ["-a", "--text", "-I -a", "--binary-files=text", "-I --binary-files=text", "-Fa"]) {
              const output = bytes[3] !== 10 ? bytes : Buffer.from("hit\nhit\n");
              await check(`${flags} hit`, input, 0, output.toString("utf8"), "", output);
            }
          });
        }
        await t.test(`${compressed ? "gzip" : "plain"} byte ${binary} one-record batches`, async () => {
          const first = encode(Buffer.from(`hit\n${String.fromCharCode(binary)}miss\nhit\n`, "latin1"));
          await check("-m1 hit", first, 0, binary === 255 ? "hit\n" : "", binary === 255 ? "" : binaryMatch);
          await check("-Im1 hit", first, binary === 255 ? 0 : 1, binary === 255 ? "hit\n" : "");
          await check("-q hit", first, 0);
          await check("-l hit", first, 0, "-\n");
          await check("-L hit", first, 0);
          const badFirst = encode(Buffer.from(`${String.fromCharCode(binary)}miss\nhit\n`, "latin1"));
          await check("-m1 hit", badFirst, 0, "", binaryMatch);
          await check("-q hit", badFirst, 0);
          await check("-l hit", badFirst, 0, "-\n");
          await check("-I hit", badFirst, 1);
          await check("-v hit", badFirst, 0, "", binaryMatch);
          await check("-L hit", badFirst, 0);
          await check("-L absent", badFirst, 1, "-\n");
        });
      }
      await t.test(`${compressed ? "gzip" : "plain"} NUL classification precedes row batch limits`, async () => {
        for (const prefix of ["hit\n".repeat(128), `hit${"x".repeat(65533)}\n`]) {
          const input = encode(Buffer.from(`${prefix}\0miss\nhit\n`));
          await check("hit", input, 0, "", binaryMatch);
          await check("-I hit", input, 1);
          await check("-Ic hit", input, 1, "0\n");
        }
        await check("hit", encode(Buffer.from("hit\n\0miss")), 0, "", binaryMatch);
      });
    }
    await t.test("gzip members split valid and invalid UTF-8 records", async () => {
      for (const tail of [[0xa9], [0xff]]) {
        const input = Buffer.concat([gzipSync(Buffer.from([104, 105, 116, 32, 0xc3])), gzipSync(Buffer.from([...tail, 10, 104, 105, 116, 10]))]);
        await check("hit", input, 0, tail[0] === 0xa9 ? "hit é\nhit\n" : "", tail[0] === 0xa9 ? "" : binaryMatch);
      }
      const input = Buffer.concat([gzipSync(Buffer.from("hit\n")), gzipSync(Buffer.from("\0miss\nhit\n"))]);
      await check("-Ic hit", input, 0, "1\n");
    });
    await t.test("plain sniffing and gzip output chunk boundaries", async () => {
      await check("h", Buffer.from("h\nhit\0miss\n"), 0, "h\n", binaryMatch);
      // The decoder yields 64 KiB chunks independently of the 64 KiB row budget.
      const prefix = "x\n".repeat(32766) + "hit\n";
      await check("hit", gzipSync(Buffer.from(`${prefix}\0miss\nhit\n`)), 0, "hit\n", binaryMatch);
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
        await check("hit", input, 0, last === 0xa9 ? "hit é\n" : "", last === 0xa9 ? "" : binaryMatch);
      }
    });
    await t.test("binary state survives batches and stops reading at a match", {skip: !WebAssembly.Suspending}, async () => {
      let closed = false;
      const input = {async *[Symbol.asyncIterator]() {
        try {
          yield Buffer.from("miss\0\n");
          yield Buffer.from("hit\n");
          assert.fail("binary match pulled another chunk");
        } finally {closed = true;}
      }};
      await check("hit", input, 0, "", binaryMatch);
      assert.equal(closed, true);
    });
    await t.test("fixed binary reporting closes input and charges examined records", {skip: !WebAssembly.Suspending}, async () => {
      for (const flags of ["-F", "-Fq", "-Fm1"]) {
        let closed = false;
        const input = {async *[Symbol.asyncIterator]() {
          try {
            yield Buffer.from("miss\0\n");
            yield Buffer.from("hit\n");
            assert.fail("fixed binary match pulled another chunk");
          } finally {closed = true;}
        }};
        await check(`${flags} hit`, input, 0, "", flags === "-Fq" ? "" : binaryMatch);
        assert.equal(closed, true);
      }
      for (const encode of [Buffer.from, gzipSync]) {
        for (const flags of ["-F", "-Fq", "-Fc"]) {
          await assert.rejects(shell.exec(`zgrep ${flags} absent`, {
            stdin: encode(Buffer.from("miss\0\n".repeat(4))), limits: {maxLoopIterations: 1},
          }), {name: "ShellLimitError", limit: "maxLoopIterations"});
        }
      }
    });
    await t.test("ordinary UTF-8 text remains printable", async () => {
      for (const input of [Buffer.from("hit café 😀\n"), gzipSync(Buffer.from("hit café 😀\n"))]) {
        await check("hit", input, 0, "hit café 😀\n");
      }
    });
    await t.test("binary policy applies to files and rejects NUL-delimited records", async () => {
      const bytes = Buffer.from("hit\0miss\nhit\n");
      for (const input of [bytes, gzipSync(bytes)]) {
        await shell.exec("cat > /binary", {stdin: input});
        await check("hit /binary", "", 0, "", "zgrep: /binary: binary file matches\n");
        await check("-F hit /binary", "", 0, "", "zgrep: /binary: binary file matches\n");
        await check("-F -I hit /binary", "", 1);
        await check("-a hit /binary", "", 0, bytes.toString());
        await check("-z hit /binary", "", 2, "", "zgrep: option -z is not supported by zgrep\n");
      }
    });
    await t.test("input and decoded memory budgets remain bounded", async () => {
      await assert.rejects(shell.exec("zgrep hit", {stdin: Buffer.from("hit\n".repeat(100)), limits: {maxInputBytes: 16}}), {name: "ShellLimitError", limit: "maxInputBytes"});
      await assert.rejects(shell.exec("zgrep hit", {stdin: gzipSync(Buffer.from("hit\n".repeat(32768))), limits: {maxMemoryBytes: 65536}}), {name: "ShellLimitError", limit: "maxMemoryBytes"});
    });
    await t.test("binary matching charges examined records", async () => {
      for (const input of [Buffer.from("miss\0\n".repeat(4)), gzipSync(Buffer.from("miss\0\n".repeat(4)))]) {
        for (const flags of ["", "-q", "-l", "-L"]) {
          await assert.rejects(shell.exec(`zgrep ${flags} hit`, {stdin: input, limits: {maxLoopIterations: 3}}),
            {name: "ShellLimitError", limit: "maxLoopIterations"});
        }
      }
      const input = Buffer.from("hit\0\n".repeat(4));
      const result = await shell.exec("zgrep hit", {stdin: input, limits: {maxLoopIterations: 3}});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", binaryMatch]);
      await assert.rejects(shell.exec("zgrep -c hit", {stdin: input, limits: {maxLoopIterations: 3}}),
        {name: "ShellLimitError", limit: "maxLoopIterations"});
    });
    await t.test("binary context never emits raw binary rows", async () => {
      for (const flags of ["-A2", "-B2", "-C2", "-o", "-v"]) {
        await check(`${flags} hit`, Buffer.from("miss\0\nhit\n"), 0, "", binaryMatch);
      }
      await check("--label=custom hit", Buffer.from("hit\0\n"), 0, "", "zgrep: custom: binary file matches\n");
    });
    await t.test("binary matches stop before gzip trailer validation", async () => {
      const input = gzipSync(Buffer.from("hit\0miss\nhit\n"));
      input[input.length - 8] ^= 1;
      await check("hit", input, 0, "", binaryMatch);
      await check("-q hit", input, 0);
      await check("-c hit", input, 2, "", "zgrep: incorrect data check (CRC)\n");
    });
    await t.test("gzip errors and early termination", async () => {
      const input = gzipSync(Buffer.from("hit\nmiss\n"));
      input[input.length - 8] ^= 1;
      await check("hit", input, 2, "hit\n", "zgrep: incorrect data check (CRC)\n");
      await check("-q hit", input, 0);
      await check("-m1 hit", input, 0, "hit\n");
      await check("-l hit", input, 0, "-\n");
    });
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
