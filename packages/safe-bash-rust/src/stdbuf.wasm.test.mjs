import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) {
  test(`${runtime} stdbuf preserves external invocation and inherited streams`, async () => {
    let shell;
    if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
    else {
      const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
      shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
    }
    try {
      for (const [script, stdout, stderr, exitCode] of [
        ["printf 'a\\n' | stdbuf -oL cat", "a\n", "", 0],
        ["stdbuf --out=L --in=0 printf '%s\\n' 'a; echo injected' --help", "a; echo injected\n--help\n", "", 0],
        ["stdbuf -o0 sh -c 'printf x; printf y >&2; printf z' 2>&1", "xyz", "", 0],
        ["printf abc | { stdbuf -o0 head -c1; cat; }", "abc", "", 0],
        ["stdbuf -o0 sh -c 'printf error >&2; exit 7'", "", "error", 7],
        ["stdbuf -o0 stdbuf -oL echo nested", "nested\n", "", 0],
        ["echo() { printf hidden; }; stdbuf -o0 echo expected; echo; unset -f echo", "expected\nhidden", "", 0],
        ["f() { printf inherited; }; export -f f; stdbuf -o0 sh -c f", "inherited", "", 0],
      ]) {
        const result = await shell.exec(script);
        assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, stderr, exitCode], script);
      }
      for (const [script, exitCode] of [
        ["stdbuf -iL echo hidden", 125],
        ["stdbuf -o18446744073709551615Q echo hidden", 125],
        ["stdbuf -o0 missing-command", 127],
        ["stdbuf -o0 f", 127],
      ]) {
        const result = await shell.exec(script);
        assert.equal(result.stdout, "", script);
        assert.equal(result.exitCode, exitCode, `${script}: ${result.stderr}`);
      }
      for (const option of ["--h", "--he", "--v", "--ver"]) {
        const result = await shell.exec(`stdbuf ${option}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout.startsWith("Usage:"), "--help".startsWith(option));
      }
      for (const option of ["é", "😀", "𐐀"]) {
        const result = await shell.exec(`stdbuf '-${option}suffix' echo hidden`);
        const help = runtime === "Rust" ? "" : "Try 'stdbuf --help' for more information.\n";
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [125, "", `stdbuf: invalid option -- '${option}'\n${help}`]);
      }
      if (runtime === "Rust") assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });
}
