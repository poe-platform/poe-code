import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

const reads = [
  ['IFS= read -r -N 1 a; IFS= read -r -N 1 b; printf "%s%s" "$a" "$b"', "ab", 0],
  ['IFS= read -r -N 1 a; cat', "bc", 0],
  ['cat; IFS= read -r -N 1 a', "abc", 1],
  ['IFS= read -r -N 1 a; printf "%s" "$a"', "a", 0],
  ['exec 3<&0; IFS= read -r -N 1 -u 3 a; cat', "bc", 0],
  ['exec 3<&0; cat <&3; IFS= read -r -N 1 a', "abc", 1],
];

for (const carrier of ["string", "Uint8Array"]) {
  for (const [name, inherited, override, accepted] of [
    ["constructor limit", 1, undefined, false],
    ["per-call limit", undefined, 1, false],
    ["lower override", 3, 1, false],
    ["higher override", 1, 3, true],
    ["exact boundary", 3, undefined, true],
    ["default allowance", undefined, undefined, true],
    ["generous allowance", 8, undefined, true],
  ]) {
    test(`scalar stdin shares bounded admission: ${carrier}, ${name}`, async t => {
      const shell = await createRustWasmBash({forceNative: true, limits: {maxInputBytes: inherited}});
      try {
        for (const [script, stdout, exitCode] of reads) {
          await t.test(script, async () => {
            const stdin = carrier === "string" ? "abc" : Uint8Array.of(97, 98, 99);
            const run = shell.exec(script, {stdin, limits: {maxInputBytes: override}});
            if (accepted) {
              const result = await run;
              assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, ""]);
            } else {
              await assert.rejects(run, {name: "ShellLimitError", limit: "maxInputBytes"});
            }
          });
        }
        if (inherited === 1 && override === 3) {
          await assert.rejects(shell.exec(reads[0][0], {stdin: "abc"}),
            {name: "ShellLimitError", limit: "maxInputBytes"});
        }
        assert.equal((await shell.exec("echo usable")).stdout, "usable\n");
      } finally { await shell.dispose(); }
    });
  }

  test(`scalar stdin keeps iterator-only and unread input behavior: ${carrier}`, async () => {
    const shell = await createRustWasmBash({forceNative: true});
    const input = text => carrier === "string" ? text : new TextEncoder().encode(text);
    try {
      for (const [script, maximum, stdin, stdout, exitCode] of [
        [":", 0, "abc", "", 0],
        ["cat", 1, "abc", "abc", 0],
        ["cat; cat", 1, "abc", "abc", 0],
        ['IFS= read -r a; printf "%s" "$a"', 3, "π\n", "π", 0],
        ["IFS= read -r a", 0, "", "", 1],
      ]) {
        const result = await shell.exec(script, {stdin: input(stdin), limits: {maxInputBytes: maximum}});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, ""], script);
      }
      await assert.rejects(shell.exec("IFS= read -r a", {stdin: input("π\n"), limits: {maxInputBytes: 2}}),
        {name: "ShellLimitError", limit: "maxInputBytes"});
    } finally { await shell.dispose(); }
  });
}

test("scalar cursor retains binary remainders without charging them twice", async () => {
  const shell = await createRustWasmBash({forceNative: true, limits: {maxInputBytes: 4}});
  const stdin = Uint8Array.of(0, 97, 0, 128, 255, 0).subarray(1, 5);
  try {
    const result = await shell.exec('IFS= read -r -N 1 a; printf "%s" "$a"; cat', {stdin});
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, stdin);
  } finally { await shell.dispose(); }
});

for (const carrier of ["string", "Uint8Array", "async"]) {
  test(`find children inherit the shared input cursor: ${carrier}`, {skip: carrier === "async" && !WebAssembly.Suspending}, async () => {
    const shell = await createRustWasmBash({forceNative: true, files: {"/x": "", "/y": "", "/roots": "/x\0/y\0"}});
    try {
      for (const [script, text, stdout] of [
        ["find /x /y -exec sh -c 'head -c1' \\;; echo; cat", "abc", "ab\nc"],
        ["find /x /y -exec sh -c 'head -c1' {} +; echo; cat", "abc", "a\nbc"],
        ["find -files0-from /roots -exec sh -c 'head -c1' \\;; echo; cat", "abc", "ab\nc"],
        ["find -files0-from - -exec sh -c 'cat' \\;; echo; cat", "/x\0/y\0", "\n"],
      ]) {
        const bytes = new TextEncoder().encode(text);
        const stdin = carrier === "string" ? text : carrier === "Uint8Array" ? bytes
          : {async *[Symbol.asyncIterator]() { yield bytes; }};
        const result = await shell.exec(script, {stdin, limits: {maxInputBytes: 6}});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], script);
      }
    } finally { await shell.dispose(); }
  });
}

test("bounded input keeps async cursor admission, cleanup and laziness", {skip: !WebAssembly.Suspending}, async t => {
  const shell = await createRustWasmBash({forceNative: true, limits: {maxInputBytes: 1}});
  try {
    for (const [script] of reads) {
      for (const wholeChunk of [false, true]) {
        await t.test(`${script}, ${wholeChunk ? "whole chunk" : "byte chunks"}`, async () => {
          let pulls = 0, closed = 0;
          const stdin = {async *[Symbol.asyncIterator]() {
            try {
              for (const bytes of wholeChunk ? [Uint8Array.of(97, 98, 99)] : [Uint8Array.of(97), Uint8Array.of(98), Uint8Array.of(99)]) {
                pulls++;
                yield bytes;
              }
            } finally { closed++; }
          }};
          if (!wholeChunk && script === reads[3][0]) {
            assert.equal((await shell.exec(script, {stdin})).stdout, "a");
            assert.equal(pulls, 1);
          } else {
            await assert.rejects(shell.exec(script, {stdin}), {name: "ShellLimitError", limit: "maxInputBytes"});
            assert.equal(pulls, wholeChunk ? 1 : script.includes("cat;") || script.includes("cat <&3;") ? 3 : 2);
          }
          assert.equal(closed, 1);
        });
      }
    }
    let pulls = 0;
    const stdin = {async *[Symbol.asyncIterator]() { pulls++; yield Uint8Array.of(97); }};
    assert.equal((await shell.exec(":", {stdin, limits: {maxInputBytes: 0}})).exitCode, 0);
    assert.equal(pulls, 0);
  } finally { await shell.dispose(); }
});
