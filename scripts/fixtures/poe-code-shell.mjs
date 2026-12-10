import assert from "node:assert/strict";
import { Shell as RootShell, baseAgentCommands, createBoundedRegexProvider } from "poe-code/safe-bash";
import { Shell, CommandRegistry } from "poe-code/safe-bash/shell";
import { Shell as FullShell } from "poe-code/safe-bash/full";
import { baseAgentCommands as registryBase, createBoundedRegexProvider as registryRegex } from "poe-code/safe-bash/registry";
import { CommandRegistry as ContractRegistry } from "poe-code/safe-bash/contracts";
import { CommandRegistry as PublicRegistry, createCommandArguments, getCommandArguments } from "@poe-platform/safe-bash/contracts/command";
import { getCommandArguments as poeArguments } from "poe-code/safe-bash/contracts/command";
import { BytePath, createMemoryFuseFileSystem } from "poe-code/safe-fs/core";
import { BytePath as PublicBytePath, createMemoryFuseFileSystem as publicMemory, readFuseFile } from "@poe-platform/safe-fs/core";
import { S, defineCommand, defineGroup } from "toolcraft";
import { toolcraftCommands } from "toolcraft/safe-bash";
assert.equal(BytePath, PublicBytePath);
assert.equal(createMemoryFuseFileSystem, publicMemory);
assert.equal(RootShell, Shell);
assert.equal(FullShell, RootShell);
assert.equal(baseAgentCommands, registryBase);
assert.equal(createBoundedRegexProvider, registryRegex);
assert.equal(CommandRegistry, ContractRegistry);
assert.equal(CommandRegistry, PublicRegistry);
const arguments_ = createCommandArguments(["shared"]);
assert.equal(poeArguments({ args: arguments_.args, argumentValues: arguments_ }), arguments_);
assert.equal(poeArguments, getCommandArguments);
const fs = publicMemory();
const shell = new Shell({ fs }).use(registryBase()).use(toolcraftCommands(defineGroup({
  name: "fixture",
  children: [defineCommand({ name: "write", params: S.Object({}), handler: async ({ fs }) => {
    await fs.writeFile("/shared.txt", "shared core");
    return "written";
  } })],
})));
try {
  assert.equal((await shell.exec("printf public")).stdout, "public");
  const result = await shell.exec("fixture write");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/shared.txt")), "shared core");
} finally {
  await shell.dispose();
  await fs.destroy();
}
