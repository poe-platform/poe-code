import { Shell, createMemoryFuseFileSystem, agentCommands, standardCommands, searchCommands, type RegexExecutionOptions } from "@poe-platform/safe-bash";

const regex: RegexExecutionOptions = { requestTimeoutMs: 40, startupTimeoutMs: 3000, maxWorkers: 2 };
const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands({ regex })).use(searchCommands({ regex }));
await shell.exec("grep -E '^a'", { stdin: "ab\n" });
await shell.dispose();
const aggregate = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
await aggregate.dispose();
