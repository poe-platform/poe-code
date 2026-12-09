import type { CommandContext } from "../src/cli/context.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { type CommandRunner } from "../src/utils/command-checks.js";

export function createTestCommandContext(fs: FuseFileSystem): CommandContext {
  const runner: CommandRunner = async () => ({
    stdout: "",
    stderr: "",
    exitCode: 0
  });

  return {
    dryRun: false,
    fs,
    runCommand: runner,
    runCommandWithEnv(command, args, options) {
      return runner(command, args, options);
    },
    flushDryRun() {},
    complete: () => {},
    finalize: () => {}
  };
}
