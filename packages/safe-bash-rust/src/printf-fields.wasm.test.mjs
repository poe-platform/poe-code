import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("native Wasm parameter and declaration quoting share printf byte rules", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const locale of ["C", "C.UTF-8"]) {
      for (const [script, byteExpected, utf8Expected] of [
        ['value="\'"; printf %s "${value@Q}"', "\\'", "\\'"],
        ['value=é; printf %s "${value@Q}"', "$'\\303\\251'", "'é'"],
        ['value="\u2028\u2029"; printf %s "${value@Q}"', "$'\\342\\200\\250\\342\\200\\251'", "$'\\342\\200\\250\\342\\200\\251'"],
        ['value="\u200b\u2060"; printf %s "${value@Q}"', "$'\\342\\200\\213\\342\\201\\240'", "'\u200b\u2060'"],
        ['value=$\'\\377\'; printf %s "${value@Q}"', "$'\\377'", "$'\\377'"],
        ['value="\ue0bf"; printf %s "${value@Q}"', "$'\\356\\202\\277'", "'\ue0bf'"],
        ['values=(é); printf %s "${values[@]@A}"', "declare -a values=([0]=$'\\303\\251')", 'declare -a values=([0]="é")'],
        ['export LC_ALL=C; value=é; declare -p value', "declare -- value=$'\\303\\251'\n", "declare -- value=$'\\303\\251'\n"],
        ['export LC_ALL=C.UTF-8; value=é; declare -p value', 'declare -- value="é"\n', 'declare -- value="é"\n'],
      ]) {
        const result = await shell.exec(script, {env: {LC_ALL: locale}});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr],
          [0, locale === "C" ? byteExpected : utf8Expected, ""], script);
      }
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native Wasm parameter escapes use the active locale", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const locale of ["C", "C.UTF-8"]) {
      for (const script of [
        'value=\'\\uE9|a\\U80000000tail\'; printf %s "${value@E}"',
        'values=(\'\\uE9\' \'a\\U80000000tail\'); printf "%s|%s" "${values[@]@E}"',
        'set -- \'\\uE9\' \'a\\U80000000tail\'; printf "%s|%s" "${@@E}"',
      ]) {
        const result = await shell.exec(script, {env: {LC_ALL: locale}});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr],
          [0, locale === "C" ? String.raw`\u00E9|atail` : "é|atail", ""], script);
      }
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native Wasm shares byte escape rules across printf, echo and ANSI-C quoting", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [script, expected] of [
      [String.raw`printf '%b' '\\cTAIL'`, Buffer.from(String.raw`\cTAIL`)],
      [String.raw`echo -e '\1|\01|\\cTAIL'`, Buffer.from("\\1|\x01|\\cTAIL\n")],
      [String.raw`printf '[%5.1b]after' 'ab\c'`, Buffer.from("[    a")],
      [String.raw`printf '%.1b' '\xc3\xa9'`, Buffer.from([195])],
      [String.raw`LC_ALL=C.UTF-8 printf '%b' '\ud800\U00110000'`, Buffer.from([237, 160, 128, 244, 144, 128, 128])],
      [String.raw`LC_ALL=C printf '\uE9|%b' '\U200000\U80000000'`, Buffer.from(String.raw`\u00E9|\U00200000`)],
      [String.raw`printf %s $'\cé'`, Buffer.from([3, 169])],
      ['value=\'\\c\\\\n\'; printf %s "${value@E}"', Buffer.from([28, 10])],
      ['value=\'\\c\\\\0tail\'; printf %s "${value@E}"', Buffer.from([28])],
      ['value=\'\\c\\\\x41\'; printf %s "${value@E}"', Buffer.from([28, 65])],
      [String.raw`printf %s $'\c\\n'`, Buffer.from([28, 110])],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, Buffer.from(result.stdoutBytes), result.stderr], [0, expected, ""], script);
    }
    const result = await shell.exec(String.raw`printf '%b' '\x|\u|\U'`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, String.raw`\x|\u|\U`,
      "printf: missing hex digit for \\x\nprintf: missing unicode digit for \\u\nprintf: missing unicode digit for \\U\n"]);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native Wasm printf preserves negative widths and locale-sensitive quoted numbers", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [script, expected] of [
      ["printf '%+0*.1f' -8 1.5", "+1.5    "],
      ["printf '%0*.1a' -12 1.5", "0xc.0p-3    "],
      [`LC_ALL=C printf '%d|%.0f' "'é" "'é"`, "195|195"],
      [`LC_ALL=C.UTF-8 printf '%d|%.0f' "'é" "'é"`, "233|233"],
      ["printf '%d' 0b10", "2"],
      ["printf '%+08d|%#08x|%#08.4X|%#.0o|%u|%d' 42 42 42 0 18446744073709551615 -9223372036854775808",
        "+0000042|0x00002a|  0X002A|0|18446744073709551615|-9223372036854775808"],
      [String.raw`LC_ALL=C printf '%d|%.0f' $'\x27\xff' $'\x27\xff'`, "255|255"],
      [String.raw`LC_ALL=C.UTF-8 printf '%d|%.0f' $'\x27\xc3' $'\x27\xc3'`, "195|195"],
      [String.raw`LC_ALL=C printf '%d' $'\x27\xee\x82\xbf'`, "238"],
      [String.raw`LC_ALL=C.UTF-8 printf '%d' $'\x27\xee\x82\xbf'`, "57535"],
      [String.raw`LC_ALL=C.UTF-8 printf '%d' $'\x27\xf0\x9f\xa6\x8a'`, "129418"],
      [String.raw`LC_ALL=C.UTF-8 printf '%d|%.0f' $'\x27\xfc\x84\x80\x80\x80\x80' $'\x27\xfc\x84\x80\x80\x80\x80'`, "67108864|67108864"],
      [String.raw`LC_ALL=C printf '%d' $'\x27\xfc\x84\x80\x80\x80\x80'`, "252"],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], script);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native Wasm printf rejects fields before 32-bit narrowing", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const script of [
      "printf 'prefix%*f' 4294967296 1",
      "printf 'prefix%.*d' 4294967296 1",
      "printf 'prefix%*d' -9223372036854775808 1",
      "printf 'prefix%9999999999999999999999999999999999999999d' 1",
      "printf 'prefix%.9999999999999999999999999999999999999999d' 1",
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [1, "prefix", "printf: format width or precision is too large\n"], script);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native Wasm printf distinguishes byte and wide-character precision", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [script, expected] of [
      ["LC_ALL=C.UTF-8 printf '%4.1ls' é🦊", Buffer.from("   é")],
      ["LC_ALL=C.UTF-8 printf '%4.1s' é🦊", Buffer.from([32, 32, 32, 195])],
      [String.raw`LC_ALL=C.UTF-8 printf '%3C' $'\xfc\x84\x80\x80\x80\x80'`, Buffer.from([32, 32, 252, 132, 128, 128, 128, 128])],
      [String.raw`LC_ALL=C.UTF-8 printf '%.1S' $'\xc3\xa9\xff'`, Buffer.alloc(0)],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, Buffer.from(result.stdoutBytes), result.stderr], [0, expected, ""], script);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native Wasm printf quotes raw bytes and applies byte precision", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [script, expected] of [
      [String.raw`LC_ALL=C printf '%8q' $'\xff'`, Buffer.from(" $'\\377'")],
      ["LC_ALL=C printf '%q' é", Buffer.from("$'\\303\\251'")],
      ["LC_ALL=C.UTF-8 printf '%.1Q' é", Buffer.from("$'\\303'")],
      ["LC_ALL=C.UTF-8 printf '%4.1q' é", Buffer.from([32, 32, 32, 195])],
      ["LC_ALL=C.UTF-8 printf '%8q' '\u{e0bf}'", Buffer.from("     \u{e0bf}")],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, Buffer.from(result.stdoutBytes), result.stderr], [0, expected, ""], script);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
