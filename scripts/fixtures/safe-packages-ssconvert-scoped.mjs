import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { createSsconvertCommand, createSsconvertCommands, ssconvertCommands } from "@poe-platform/safe-bash/commands/ssconvert/commands";
import { csvFormat } from "@poe-platform/safe-bash/commands/ssconvert/formats/csv";

import { verifySelectedSpreadsheet } from "./safe-packages-ssconvert-verify.mjs";

export const verification = verifySelectedSpreadsheet({
  createSsconvertCommand, createSsconvertCommands, ssconvertCommands, csvFormat, createMemoryFuseFileSystem,
});
