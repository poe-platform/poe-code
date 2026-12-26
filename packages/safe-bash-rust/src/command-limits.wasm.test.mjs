import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

for (const route of ["constructor", "exec"]) {
  test(`Rust: ${route} admits nested command limits for an unrelated builtin`, async () => {
    for (const commandLimits of [
      undefined, {}, { split: undefined }, { split: {} }, { split: { maxFiles: 10 } },
      { split: { maxFiles: Infinity } }, { htmlToMarkdown: { maxInputBytes: 10 } },
      { archive: { maxMembers: 10, maxEntryBytes: undefined, chunkSize: Infinity } },
      { split: { maxFiles: 10 }, htmlToMarkdown: { maxInputBytes: 10 } },
    ]) {
      const limits = { commandLimits };
      const shell = await createRustWasmBash({ forceNative: true, ...(route === "constructor" ? { limits } : {}) });
      try {
        const result = await shell.exec(":", route === "exec" ? { limits } : {});
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
        assert.equal(shell._companion, null);
      } finally { await shell.dispose(); }
    }
  });

  test(`Rust: ${route} rejects invalid shell and nested command limits`, async () => {
    const invalid = [-1, 0, 0.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1, "10", null, undefined];
    const limits = [
      ...invalid.filter(value => value !== 0 && value !== undefined).map(maxCommands => ({ maxCommands })),
      ...["split", "htmlToMarkdown", "archive"].flatMap(family =>
        invalid.filter(value => family !== "archive" || value !== undefined).map(value => ({
          commandLimits: { [family]: { [family === "split" ? "maxFiles" : family === "archive" ? "maxMembers" : "maxInputBytes"]: value } },
        }))),
      ...[null, [], 10, "10", { unknown: {} }, { split: null }, { split: [] }, { split: 10 }].map(commandLimits => ({ commandLimits })),
      ...[{ unknown: 1 }, { unknown: undefined }, { chunkSize: 511 }, { chunkSize: 1048577 }].map(archive => ({ commandLimits: { archive } })),
    ];
    for (const limit of limits) {
      if (route === "constructor") {
        await assert.rejects(async () => {
          const shell = await createRustWasmBash({ forceNative: true, limits: limit });
          await shell.dispose();
        }, RangeError);
      } else {
        const shell = await createRustWasmBash({ forceNative: true });
        try {
          await assert.rejects(shell.exec(":", { limits: limit }), RangeError);
          assert.equal((await shell.exec(":")).exitCode, 0);
        } finally { await shell.dispose(); }
      }
    }
  });

  test(`Rust: ${route} enforces split maxFiles in the command`, { skip: !WebAssembly.Suspending }, async () => {
    for (const maxFiles of [1, 10, Infinity]) {
      const limits = { commandLimits: { split: { maxFiles } } };
      const shell = await createRustWasmBash({ forceNative: true, cwd: "/", ...(route === "constructor" ? { limits } : {}) });
      try {
        const result = await shell.exec("split -l1 - part", { stdin: "a\nb\n", ...(route === "exec" ? { limits } : {}) });
        assert.equal(result.exitCode, maxFiles === 1 ? 1 : 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, maxFiles === 1 ? "split: maxFiles limit exceeded\n" : "");
        const names = (await readFuseDirectory(shell.fs, "/")).map(entry => new TextDecoder().decode(entry.name)).filter(name => name.startsWith("part"));
        assert.deepEqual(names.sort(), maxFiles === 1 ? ["partaa"] : ["partaa", "partab"]);
        assert.equal(Buffer.from(await readFuseFile(shell.fs, "/partaa")).toString(), "a\n");
        if (maxFiles !== 1) assert.equal(Buffer.from(await readFuseFile(shell.fs, "/partab")).toString(), "b\n");
        assert.equal(shell._companion, null);
      } finally { await shell.dispose(); }
    }
  });

  test(`Rust: ${route} enforces html-to-markdown maxInputBytes`, async () => {
    const limits = { commandLimits: { htmlToMarkdown: { maxInputBytes: 1 } } };
    const shell = await createRustWasmBash({ forceNative: true, ...(route === "constructor" ? { limits } : {}) });
    try {
      const result = await shell.exec("html-to-markdown", { stdin: "<p>text</p>", ...(route === "exec" ? { limits } : {}) });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "html-to-markdown: maxInputBytes limit exceeded\n");
    } finally { await shell.dispose(); }
  });
}

test("Rust: exec command limits override only that call and retain other constructor limits", async () => {
  const shell = await createRustWasmBash({ forceNative: true, limits: { commandLimits: {
    split: { maxFiles: 1 }, htmlToMarkdown: { maxInputBytes: 1 },
  } } });
  try {
    for (const maxFiles of [10, Infinity]) {
      const result = await shell.exec("split -l1", { stdin: "a\nb\n", limits: { commandLimits: { split: { maxFiles } } } });
      assert.equal(result.exitCode, 0, result.stderr);
    }
    for (const commandLimits of [undefined, {}, { split: {} }]) {
      const result = await shell.exec("split -l1", { stdin: "a\nb\n", limits: { commandLimits } });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "split: maxFiles limit exceeded\n");
    }
    const html = await shell.exec("html-to-markdown", {
      stdin: "<p>text</p>", limits: { commandLimits: { split: { maxFiles: 10 } } },
    });
    assert.equal(html.exitCode, 1);
    assert.equal(html.stderr, "html-to-markdown: maxInputBytes limit exceeded\n");
  } finally { await shell.dispose(); }
});
