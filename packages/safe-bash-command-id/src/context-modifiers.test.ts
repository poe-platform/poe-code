import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createIdCommand } from "./index.js";

async function run(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  fs.open = async () => { throw new Error("context output must not read account files"); };
  let stdout = "", stderr = "";
  try {
    const result = await createIdCommand({ context: "test_context" }).execute({
      command: "id", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
      stdin: createBytePipe().readable, signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    await fs.destroy();
  }
}

// GNU coreutils v9.7 src/id.c permits name/real modifiers for every primary
// mode; print_stuff prints the context without consulting those modifiers.
for (const args of [
  ["-Z"], ["-Zn"], ["-Zr"], ["-Znr"],
  ["--context", "--name"], ["--context", "--real"],
  ["--context", "--name", "--real"],
]) {
  test(`context output ignores modifiers: ${args.join(" ")}`, async () => {
    for (const zero of [[], ["-z"], ["--zero"]]) {
      assert.deepEqual(await run([...args, ...zero]), {
        exitCode: 0, stdout: `test_context${zero.length ? "\0" : "\n"}`, stderr: "",
      });
    }
  });
}

test("context modifiers preserve conflicting-mode and user-operand errors", async () => {
  for (const args of [["-Zg"], ["-Zng"], ["--context", "--real", "--user"]]) {
    assert.deepEqual(await run(args), {
      exitCode: 1, stdout: "", stderr: 'id: cannot print "only" of more than one choice\n',
    });
  }
  for (const args of [["-Z", "root"], ["-Znr", "root"], ["--context", "--name", "root"]]) {
    assert.deepEqual(await run(args), {
      exitCode: 1, stdout: "", stderr: "id: cannot print security context when user specified\n",
    });
  }
  for (const args of [["-n"], ["-r"], ["-nr"]]) {
    assert.deepEqual(await run(args), {
      exitCode: 1, stdout: "", stderr: "id: cannot print only names or real IDs in default format\n",
    });
  }
});
