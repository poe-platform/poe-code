import { encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { writeBytes, type CommandDefinition } from "safe-bash-contracts";
import { createNodeCommand, NODE_HELP_TEXT } from "../../index.js";
import { DEFAULT_NODE_VERSION } from "../../safejs-runtime.js";

let cachedCommand: CommandDefinition | undefined;

export const defaultNodeCommand: CommandDefinition = Object.freeze<CommandDefinition>({
  name: "node",
  description: "Execute JavaScript with QuickJS-NG and virtual I/O",
  async execute(context) {
    context.signal.throwIfAborted();
    if (context.args.length === 1 && (context.args[0] === "-v" || context.args[0] === "--version")) {
      await writeBytes(context.stdout, encodeBytes(`${DEFAULT_NODE_VERSION}\n`), context.signal);
      return { exitCode: 0 };
    }
    if (context.args.length === 1 && (context.args[0] === "-h" || context.args[0] === "--help")) {
      await writeBytes(context.stdout, encodeBytes(NODE_HELP_TEXT), context.signal);
      return { exitCode: 0 };
    }
    if (cachedCommand === undefined) {
      cachedCommand = createNodeCommand();
    }
    context.signal.throwIfAborted();
    return cachedCommand.execute(context);
  },
});
