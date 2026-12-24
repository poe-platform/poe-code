import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const count of [1, 16, 65536]) {
  test(`read -N ${count} bounds backend transfer across distinct files`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    const data = new Uint8Array(65536).fill(65);
    for (let i = 1; i <= 100; i++) await writeFuseFile(fs, `/f${i}`, data);
    const read = fs.read.bind(fs);
    let calls = 0;
    let bytes = 0;
    context.mock.method(fs, "read", async (...args: Parameters<typeof fs.read>) => {
      const chunk = await read(...args);
      calls++;
      bytes += chunk.byteLength;
      return chunk;
    });
    const result = await shell.exec(
      `for i in {1..100}; do read -r -N ${count} x < /f$i || exit 1; done; args "$i" "\${#x}"`,
      { env: { LC_ALL: "C" } },
    );
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify(["100", String(count)]), ""]);
    assert.deepEqual({ calls, bytes }, { calls: 100, bytes: 100 * count });
  });
}

for (const { name, input, flags, locale, value, tail, status, short } of [
  { name: "NUL skipping", input: "\0A\0Btail", flags: "-r -N2", locale: "C", value: "AB", tail: "tail", status: "0" },
  { name: "UTF-8 continuation", input: "é😀tail", flags: "-r -N2", locale: "C.UTF-8", value: "é😀", tail: "tail", status: "0" },
  { name: "escaped newline", input: "A\\\nBtail", flags: "-N2", locale: "C", value: "AB", tail: "tail", status: "0" },
  { name: "delimiter", input: "A\ntail", flags: "-r -n16", locale: "C", value: "A", tail: "tail", status: "0" },
  { name: "short reads", input: "ABCDEFGHtail", flags: "-r -N8", locale: "C", value: "ABCDEFGH", tail: "tail", status: "0", short: 3 },
  { name: "partial EOF", input: "ABC", flags: "-r -N8", locale: "C", value: "ABC", tail: "", status: "1", short: 2 },
  { name: "empty EOF", input: "", flags: "-r -N1", locale: "C", value: "", tail: "", status: "1" },
]) {
  test(`bounded file read preserves ${name} and shared offsets`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/header", new TextEncoder().encode(input));
    if (short) {
      const read = fs.read.bind(fs);
      context.mock.method(fs, "read", (...[ino, fh, offset, size, options]: Parameters<typeof read>) => read(ino, fh, offset, Math.min(size, short), options));
    }
    const result = await shell.exec(
      `exec 3</header 4<&3; read ${flags} value <&3; args "$?" "$value"; pass <&4`,
      { env: { LC_ALL: locale } },
    );
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify([status, value]) + tail, ""]);
  });
}
