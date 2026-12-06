import { evalSyncCompression } from "safe-bash-compression-engine/sync";
import { createZgrepCommands } from "safe-bash-command-zgrep";
import { createZegrepCommands } from "safe-bash-command-zegrep";
import { createZfgrepCommands } from "safe-bash-command-zfgrep";
import { createZdiffCommands } from "safe-bash-command-zdiff";
import { createZcmpCommands } from "safe-bash-command-zcmp";
import { createZlessCommands } from "safe-bash-command-zless";
import { createZmoreCommands } from "safe-bash-command-zmore";
import { createZstdCommands } from "safe-bash-command-zstd";
import { createGzipCommands } from "safe-bash-command-gzip";
import { type CommandDefinition } from "../../../contracts/index.js";
import { builtInDirectContextExecutors, syncCommandEvaluators } from "../../internal.js";
import { createBzip2Commands } from "safe-bash-command-bzip2";
import { createXzCommands } from "safe-bash-command-xz";
import { type CompressionCommandOptions } from "./stream.js";

export { evalSyncCompression };

export function createCompressionCommands(config: CompressionCommandOptions = {}): readonly CommandDefinition[] {
  const maxDecodedBytes = config.maxDecodedBytes;
  if (maxDecodedBytes !== undefined && maxDecodedBytes !== Infinity && (!Number.isSafeInteger(maxDecodedBytes) || maxDecodedBytes < 0)) {
    throw new RangeError("maxDecodedBytes must be a nonnegative safe integer or Infinity");
  }
  const commands = [
    ...createGzipCommands(config),
    ...createZgrepCommands(config),
    ...createZegrepCommands(config),
    ...createZfgrepCommands(config),
    ...createZdiffCommands(config),
    ...createZcmpCommands(config),
    ...createZlessCommands(config),
    ...createZmoreCommands(config),
    ...createBzip2Commands(config),
    ...createXzCommands(config),
    ...createZstdCommands(config),
  ];
  if (maxDecodedBytes === undefined || maxDecodedBytes === Infinity) {
    for (const command of commands) builtInDirectContextExecutors.add(command.execute);
  }
  return commands;
}

syncCommandEvaluators.evalSyncCompression = evalSyncCompression;
