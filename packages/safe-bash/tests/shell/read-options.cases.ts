import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { ShellLimitError } from "../../src/shell/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

for (const [options, input, value, rest, tail, status] of [
  ["", "a\\\0b\nTAIL\n", "ab", "TAIL", "", "0"],
  ["-n2", "a\\\0b\nTAIL\n", "ab", "", "TAIL\n", "0"],
  ["-N2", "a\\\0b\nTAIL\n", "ab", "", "TAIL\n", "0"],
  ["-r", "a\\\0b\nTAIL\n", "a\\b", "TAIL", "", "0"],
  ["-rn2", "a\\\0b\nTAIL\n", "a\\", "b", "TAIL\n", "0"],
  ["-d ''", "a\0b\nTAIL\n", "a", "b", "TAIL\n", "0"],
  ["-rd ''", "a\\\0b\nTAIL\n", "a\\", "b", "TAIL\n", "0"],
  ["-d ''", "a\\\0b\n", "ab\n", "", "", "1"],
  ["-N2 -d ''", "a\\\0b\nTAIL\n", "ab", "", "TAIL\n", "0"],
  ["", "a\\\0\nb\n", "a", "b", "", "0"],
  ["", "a\0b\nTAIL\n", "ab", "TAIL", "", "0"],
  ["", "a\\b\nTAIL\n", "ab", "TAIL", "", "0"],
  ["", "a\\\x01b\nTAIL\n", "a\x01b", "TAIL", "", "0"],
  ["", "a\\\x7fb\nTAIL\n", "a\x7fb", "TAIL", "", "0"],
] as const) {
  for (const streamed of [false, true]) {
    test(`read NUL and escape handling: ${options}, ${JSON.stringify(input)}, streamed=${streamed}`, async context => {
      const { shell, fs } = setup();
      context.after(() => shell.dispose());
      const bytes = new TextEncoder().encode(input);
      await writeFuseFile(fs, "/record", bytes);
      const stdin = streamed ? { async *[Symbol.asyncIterator]() { for (const byte of bytes) yield Uint8Array.of(byte); } } : undefined;
      const result = await shell.exec(`{ IFS= read ${options} value; rc=$?; IFS= read -r rest; args "$rc" "$value" "$rest"; pass; }${streamed ? "" : " < /record"}`, { ...(stdin && { stdin }), env: { LC_ALL: "C" } });
      assert.equal(result.stdout, JSON.stringify([status, value, rest]) + tail);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    });
  }
}

test("read count uses Unicode characters across input chunks", async () => {
  const { shell } = setup();
  const stdin = { async *[Symbol.asyncIterator]() { for (const byte of new TextEncoder().encode("é😀z")) yield Uint8Array.of(byte); } };
  assert.equal((await shell.exec('IFS= read -rn2 value; args "$value" "$?"; pass', { stdin })).stdout, '["é😀","0"]z');
});

test("read rejects unsupported and invalid options without consuming input", async () => {
  for (const [option, status] of [["-u 3", 1], ["-n -1", 2], ["-n nope", 2], ["-n 1.5", 2], ["-n", 2], ["-d", 2], ["-rZ", 2], ["-n 9007199254740992", 1]] as const) {
    const { shell } = setup();
    const result = await shell.exec(`read ${option}; status=$?; say "$status"; pass`, { stdin: "untouched" });
    assert.equal(result.stdout, `${status}\nuntouched`, option);
    assert.match(result.stderr, /read:/u, option);
  }
});

test("read count zero avoids pulling input and preserves nondefault origin", async () => {
  const { shell, commands } = setup();
  let pulls = 0;
  commands.register({ name: "origin", execute(context) { assert.equal(context.stdinIsDefault, false); return { exitCode: 0 }; } });
  const stdin = { async *[Symbol.asyncIterator]() { pulls++; yield Uint8Array.of(97); } };
  assert.equal((await shell.exec("read -n0 value; origin", { stdin })).exitCode, 0);
  assert.equal(pulls, 0);
});

test("read count and delimiter enforce buffered input limits", async () => {
  for (const source of ["read -n100 value", "read -d : value"]) {
    const { shell } = setup({ limits: { maxOutputBytes: 4 } });
    await assert.rejects(shell.exec(source, { stdin: "abcdef" }), /maxOutputBytes/u);
  }
});

test("read delimiter waits are cancellable", async () => {
  const { shell } = setup();
  const controller = new AbortController();
  const reason = new Error("read delimiter stopped");
  const stdin = { [Symbol.asyncIterator]() { return { next: () => new Promise<IteratorResult<Uint8Array>>(() => {}), return: async () => ({ done: true as const, value: undefined }) }; } };
  const pending = shell.exec("read -d : value", { stdin, signal: controller.signal });
  setTimeout(() => controller.abort(reason), 20);
  await assert.rejects(pending, (error) => error === reason);
});

test("GNU 5.3 zero-count closed-input failure assigns empty without consuming outer input", async () => {
  const result = await setup().shell.exec('value=old; read -n0 value <&-; say "<$value>:$?"; pass', { stdin: "untouched" });
  assert.equal(result.stdout, "<>:1\nuntouched");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("explicit C locale counts bytes while UTF-8 counts characters", async () => {
  for (const [locale, stdout] of [["C", '["é","0"]😀Z'], ["POSIX", '["é","0"]😀Z'], ["en_US.UTF-8", '["é😀","0"]Z']] as const) {
    const result = await setup().shell.exec('IFS= read -rn2 value; args "$value" "$?"; pass', { env: { LC_ALL: locale }, stdin: "é😀Z" });
    assert.equal(result.stdout, stdout, locale);
    assert.equal(result.stderr, "", locale);
  }
});

test("C byte counts preserve an incomplete UTF-8 byte with a lossy args display", async () => {
  const result = await setup().shell.exec('IFS= read -rn1 value; args "$value" "$?"; pass', { env: { LC_ALL: "C" }, stdin: "éZ" });
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdoutBytes, new Uint8Array([...new TextEncoder().encode('["�","0"]'), 0xa9, 90]));
});

test("GNU Bash 5.2.37 C read retains raw c3 independently of its display and unread a95a", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec('IFS= read -rn1 value; printf "%s\\0%s\\0" "$value" "$?"; pass', { env: { LC_ALL: "C" }, stdin: "éZ" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(0xc3, 0, 0x30, 0, 0xa9, 0x5a));
});

for (const [options, input, values, tail] of [
  ["-n2", "\\😀xTAIL", ["😀x", ""], "TAIL"],
  ["-N3 -d x", "x yTAIL", ["x y", ""], "TAIL"],
  ["-rN2", "a\0bTAIL", ["ab", ""], "TAIL"],
  ["-d ''", "a\0bTAIL", ["a", ""], "bTAIL"],
] as const) {
  test(`read bounded fragments preserve ${options}`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(`read ${options} first second; args "$?" "$first" "$second"; pass`, { stdin: input, env: { LC_ALL: "en_US.UTF-8" } });
      assert.equal(result.stdout, JSON.stringify(["0", ...values]) + tail);
      assert.equal(result.stderr, "");
    } finally { await shell.dispose(); }
  });
}

for (const [options, suffix] of [["-rn4097", ""], ["-rN4097", ""], ["-rd :", ":"]] as const) {
  test(`read bounded text spans several fragment batches: ${options}`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(`read ${options} value; args "$value"; pass`, { stdin: `${"😀".repeat(4097)}${suffix}TAIL`, env: { LC_ALL: "en_US.UTF-8" } });
      assert.equal(result.stdout, JSON.stringify(["😀".repeat(4097)]) + "TAIL");
      assert.equal(result.stderr, "");
    } finally { await shell.dispose(); }
  });
}

for (const [options, stdin] of [
  ["-n 50", "a".repeat(100) + "\n"],
  ["-N 50", "a".repeat(100) + "\n"],
  ["-r", "a".repeat(100)],
  ["", "\\a".repeat(50) + "\n"],
] as const) {
  for (const streamed of [false, true]) {
    test(`read enforces maxInputBytes on fallback: ${options}, streamed=${streamed}`, async context => {
      const { shell } = setup({ limits: { maxInputBytes: 10 } });
      context.after(() => shell.dispose());
      const input = streamed ? { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(stdin); } } : stdin;
      await assert.rejects(shell.exec(`read ${options} x; args "$x"`, { stdin: input }),
        error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
    });
  }
}

test("read admits exact input boundaries and unlimited fallback reads", async context => {
  for (const options of ["-n 50", "-N 50", "-r", ""]) {
    for (const maxInputBytes of [10, Infinity]) {
      const { shell } = setup({ limits: { maxInputBytes } });
      context.after(() => shell.dispose());
      const value = "a".repeat(maxInputBytes === 10 ? 10 : 100);
      const stdin = { async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode(value.slice(0, 5));
        yield new TextEncoder().encode(value.slice(5));
      } };
      const result = await shell.exec(`read ${options} x; args "$x"`, { stdin });
      assert.equal(result.stdout, JSON.stringify([options.includes("50") ? value.slice(0, 50) : value]));
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
  }
});

test("read enforces cumulative input admission across streamed fragments", async context => {
  const { shell } = setup({ limits: { maxInputBytes: 10 } });
  context.after(() => shell.dispose());
  const stdin = { async *[Symbol.asyncIterator]() {
    yield new TextEncoder().encode("abcdef");
    yield new TextEncoder().encode("ghijk");
  } };
  await assert.rejects(shell.exec("read -r x", { stdin }),
    error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
});

test("read delimiter expansion splits fields before selecting target names", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const prefix of ["", "for i in 1 2; do "]) {
    const source = `${prefix}{ delim="; y"; read -r -d $delim x; } <<< "hello:world;"; args "$x" "$y"${prefix ? "; done" : ""}`;
    const result = await shell.exec(source);
    assert.equal(result.stdout, '["","hello:world"]'.repeat(prefix ? 2 : 1));
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  }
});
