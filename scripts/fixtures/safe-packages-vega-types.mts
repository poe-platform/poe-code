import { createVegaCommand, createVegaCommands, vegaCommands, type VegaCommandsOptions, type VegaLimits } from "@poe-platform/safe-bash/commands/vega";
import { createVegaCommand as lazyCommand, vegaCommands as lazyPlugin } from "@poe-platform/safe-bash";
import type { CommandDefinition } from "@poe-platform/safe-bash/contracts/command";

const limits: Partial<VegaLimits> = { maxOperations: 1000 };
const options: VegaCommandsOptions = { limits };
const command: CommandDefinition = createVegaCommand(options);
const commands: readonly CommandDefinition[] = createVegaCommands(options);
const lazy: typeof createVegaCommand = lazyCommand;
const plugin: typeof vegaCommands = lazyPlugin;
void [command, commands, lazy(options), plugin(options)];
