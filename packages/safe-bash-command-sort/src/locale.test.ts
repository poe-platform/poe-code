import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createSortCommand } from "./index.js";

function context(args: readonly string[], env: Record<string, string>, input = "b\na\n") {
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const ctx: CommandContext = {
    command: "sort", args, env, fs: createMemoryFuseFileSystem(), cwd: "/",
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write(bytes) { errors.push(bytes.slice()); } },
    onInternalError(error) { throw error; },
  };
  return { ctx, output, errors };
}

// These settings previously mixed C parsing with ICU ordering, silently losing
// distinct records under -u. Unsupported locales must fail before any I/O.
for (const [category, locale, args, input] of [
  ["LC_COLLATE", "en_US.UTF-8", ["-u"], "é\ne\u0301\n"],
  ["LC_CTYPE", "fr_FR.ISO-8859-1", ["-fu"], "é\nÉ\n"],
  ["LC_NUMERIC", "de_DE.UTF-8", ["-nu"], "1,2\n1,5\n"],
  ["LC_NUMERIC", "en_US.UTF-8", ["-hu"], "1,000K\n1K\n"],
  ["LC_TIME", "de_DE.UTF-8", ["-Mu"], "Mär\nMai\n"],
  ["LC_COLLATE", "de_DE.UTF-8@euro", [], "b\na\n"],
] as const) {
  test(`rejects unsupported ${category}=${locale} without consuming input or truncating output`, async () => {
    const ordinary = context(args, { [category]: locale }, input);
    assert.equal((await createSortCommand().execute(ordinary.ctx)).exitCode, 2);
    assert.equal(Buffer.concat(ordinary.output).length, 0);
    const { ctx, output, errors } = context([...args, "-o", "/output"], { [category]: locale }, input);
    await writeFuseFile(ctx.fs, "/output", new TextEncoder().encode("keep\n"));
    const stdin = (async function* () { assert.fail("must not read input"); yield new Uint8Array(); })();
    const result = await createSortCommand().execute({ ...ctx, stdin });
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.concat(output).length, 0);
    assert.equal(Buffer.concat(errors).toString(), `sort: unsupported ${category} locale '${locale}'; use LC_ALL=C\n`);
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/output")), "keep\n");
  });
}

for (const locale of ["C", "POSIX", "C.UTF-8", "C.utf8", "C.UTF8", "C.utf-8"]) {
  test(`LC_ALL=${locale} overrides unsupported category settings and LANG`, async () => {
    const { ctx, output, errors } = context(["-fu"], {
      LC_ALL: locale, LANG: "de_DE.UTF-8", LC_COLLATE: "en_US.UTF-8",
      LC_CTYPE: "tr_TR.UTF-8", LC_NUMERIC: "de_DE.UTF-8", LC_TIME: "de_DE.UTF-8",
    }, "é\nÉ\na\nA\n");
    assert.equal((await createSortCommand().execute(ctx)).exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), "a\nÉ\né\n");
    assert.equal(Buffer.concat(errors).length, 0);
  });
}

test("empty locale settings fall back to LANG and category settings override LANG", async () => {
  const rejected = context([], { LC_ALL: "", LC_COLLATE: "", LANG: "en_US.UTF-8" });
  assert.equal((await createSortCommand().execute(rejected.ctx)).exitCode, 2);
  assert.equal(Buffer.concat(rejected.output).length, 0);
  const accepted = context([], { LANG: "en_US.UTF-8", LC_COLLATE: "C", LC_CTYPE: "C", LC_NUMERIC: "C", LC_TIME: "C" });
  assert.equal((await createSortCommand().execute(accepted.ctx)).exitCode, 0);
  assert.equal(Buffer.concat(accepted.output).toString(), "a\nb\n");
  assert.equal(Buffer.concat(accepted.errors).length, 0);
});
