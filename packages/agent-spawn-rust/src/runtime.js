import { registerExecutionEnvFactory } from "./harness/execution-env.js";
import { hostExecutionEnvFactory } from "./process/index.js";

registerExecutionEnvFactory(hostExecutionEnvFactory);

export {
  resolvePoeCommandExecution as resolveSpawnExecution,
  UnsupportedRuntimeCapabilityError
} from "./harness/poe-command-execution.js";
