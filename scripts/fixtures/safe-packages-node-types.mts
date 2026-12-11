import { Shell, createMemoryFuseFileSystem } from '@poe-platform/safe-bash';
import { nodeCommands, createNodeCommand, type NodeLimits, type NodeRuntimeProvider } from '@poe-platform/safe-bash/commands/node';
import { createNodeWorkerProvider } from '@poe-platform/safe-bash/commands/node/host';
const provider: NodeRuntimeProvider = createNodeWorkerProvider({ entry: 'file:///adapter.mjs', identity: 'adapter' });
const limits: Partial<NodeLimits> = { outputBytes: 1024, cpuTimeMs: 250, timeoutMs: 5000 };
new Shell({ fs: createMemoryFuseFileSystem() }).use(nodeCommands({ provider, limits }));
createNodeCommand();
