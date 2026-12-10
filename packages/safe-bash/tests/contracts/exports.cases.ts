import assert from "node:assert/strict";
import test from "node:test";
import {
  CommandRegistry, Shell, createMemoryFuseFileSystem,
  createStandardCommands,
  makeSafeJsShellModule, standardCommands,
  MockS3Client, createS3Transport, encodeCopySource,
  S3ServiceError, createWebDavFuseFileSystem,
  createTextProgramCommands, textProgramCommands,
} from "../../src/index.js";
import { openRealFuseFileSystem } from "../../src/node.js";

test("portable root and explicit Node entry expose shell, filesystem, command, and SafeJS APIs", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry(createStandardCommands()) });
  try {
    assert.equal((await shell.exec("printf root-exports")).stdout, "root-exports");
    for (const exported of [openRealFuseFileSystem, standardCommands,
      makeSafeJsShellModule, MockS3Client, createS3Transport, encodeCopySource, S3ServiceError,
      createWebDavFuseFileSystem, createTextProgramCommands, textProgramCommands]) assert.equal(typeof exported, "function");
  } finally { await shell.dispose(); await fs.destroy(); }
});
