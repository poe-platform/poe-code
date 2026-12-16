import { cooperationCases } from "./command-cooperation.fixture.js";
import { createEnvsubstCommand } from "../packages/safe-bash-command-envsubst/src/index.js";
cooperationCases([
  ["envsubst", createEnvsubstCommand, [], "$NAME\n".repeat(10000), {}]
]);
