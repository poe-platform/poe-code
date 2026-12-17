import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, createCommandArguments, toByteSource } from "safe-bash-contracts";
import { evalSyncSsconvert, ssconvertCommands } from "./command.js";
import { ssconvertCommands as selectedCommands } from "./commands.js";
import { csvFormat } from "./formats/csv.js";

it.each([false, true])("preserves GTK module messages through the command plugin (selected formats: %s)", async selected => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.csv", new TextEncoder().encode("a,b\n1,2\n"));
  const commands = new CommandRegistry();
  (selected ? selectedCommands({ formats: [csvFormat] }) : ssconvertCommands())
    .setup({ commands, use() {}, registerFileSystem() {} });
  const command = commands.get("ssconvert")!;
  const args = ["--display=:999", "--gt-class=sheet", "--g-name=convert", "--g-fatal-warnings",
    "--gtk-module=/native/module.so:missing", "/in.csv", "/out.csv"];
  let touched = false;
  expect(evalSyncSsconvert(command.execute, args, undefined,
    () => { touched = true; return undefined; }, () => { touched = true; return true; })).toBeUndefined();
  expect(touched).toBe(false);
  let stdout = "", stderr = "";
  const argumentValues = createCommandArguments(args);
  expect(await command.execute({ command: "ssconvert", cwd: "/", fs, env: {}, args: argumentValues.args, argumentValues,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  })).toMatchObject({ exitCode: 0 });
  expect(stdout).toBe("");
  expect(stderr).toBe('Gtk-Message: Failed to load module "/native/module.so"\nGtk-Message: Failed to load module "missing"\n');
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out.csv"))).toBe("a,b\n1,2\n");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/in.csv"))).toBe("a,b\n1,2\n");
});
