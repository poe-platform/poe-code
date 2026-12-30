import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createMoreCommand, createMoreCommands, moreCommands } from "./index.js";

for (const locale of ["C", "POSIX", "C.UTF-8"]) {
  for (const literal of ["é", "Ω", "資料", "😀", "heading"]) {
    for (const file of [false, true]) {
      test(`more finds literal ${literal} in ${locale} from ${file ? "file" : "stdin"} through each entry point`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.from(`skip\n${literal}\ntail\n`);
        await writeFuseFile(fs, "/input", input);
        const commands = [createMoreCommand(), ...createMoreCommands()];
        moreCommands().setup({ commands: {
          has: () => false,
          register(command: CommandDefinition) { commands.push(command); },
        } } as never);
        for (const command of commands) {
          const stdout: Uint8Array[] = [];
          let stderr = "";
          let live = 0;
          const result = await command.execute({
            command: "more", args: [`+/^${literal}$`, ...(file ? ["/input"] : [])],
            cwd: "/", env: { LC_ALL: locale }, fs, signal: new AbortController().signal,
            stdin: toByteSource(input),
            stdout: { async write(bytes) { await Promise.resolve(); stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.deepEqual(Buffer.concat(stdout), Buffer.concat([
            Buffer.from(file ? "::::::::::::::\n/input\n::::::::::::::\n" : ""), input.subarray(5),
          ]));
          assert.equal(live, 0);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
        }
      });
    }
  }
}
