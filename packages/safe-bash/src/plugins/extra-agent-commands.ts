import type { CommandDefinition } from "../contracts/index.js";
import { createBcCommands, type BcCommandsOptions } from "../commands/bc/index.js";
import { createSpongeCommands, type SpongeCommandsOptions } from "../commands/sponge/index.js";
import { createOpensslCommands } from "../commands/openssl/index.js";
import { createSshCommands } from "../commands/ssh/index.js";
import { createGpgCommands } from "../commands/gpg/index.js";
import { createFdCommands, type FdCommandsOptions } from "../commands/fd/index.js";
import { createLessCommands, type LessCommandsOptions } from "../commands/less/index.js";
import { createIdCommands } from "../commands/id/index.js";
import { createWhoamiCommands } from "../commands/whoami/index.js";
import { createUnameCommands } from "../commands/uname/index.js";
import { createHostnameCommands } from "../commands/hostname/index.js";
import { createNprocCommands } from "../commands/nproc/index.js";
import { createShufCommands } from "../shuf.js";
import { createYesCommands } from "../yes.js";
import { createNumfmtCommands } from "../commands/numfmt/index.js";
import { createEnvsubstCommands } from "../commands/envsubst/index.js";
import { createCalCommands } from "../commands/cal/index.js";
import { createPathchkCommands } from "../commands/pathchk/index.js";
import { createGetconfCommands } from "../commands/getconf/index.js";
import { createLocaleCommands } from "../commands/locale/index.js";
import { createDfCommands } from "../commands/df/index.js";

export function createExtraAgentCommands(options?: { bc?: Omit<BcCommandsOptions, "replace">; sponge?: Omit<SpongeCommandsOptions, "replace">; fd?: Omit<FdCommandsOptions, "replace">; less?: Omit<LessCommandsOptions, "replace"> }): readonly CommandDefinition[] {
  return [...createBcCommands(options?.bc), ...createSpongeCommands(options?.sponge), ...createOpensslCommands(), ...createSshCommands(), ...createGpgCommands(), ...createFdCommands(options?.fd), ...createLessCommands(options?.less), ...createIdCommands(), ...createWhoamiCommands(), ...createUnameCommands(), ...createHostnameCommands(), ...createNprocCommands(), ...createShufCommands(), ...createYesCommands(), ...createNumfmtCommands(), ...createEnvsubstCommands(), ...createCalCommands(), ...createPathchkCommands(), ...createGetconfCommands(), ...createLocaleCommands(), ...createDfCommands()];
}
