import { Shell, createMemoryFuseFileSystem, standardCommands } from "@poe-platform/safe-bash";
new Shell({ fs: createMemoryFuseFileSystem(), clock: () => 0 });
standardCommands({ execute: () => "wrong result" });
