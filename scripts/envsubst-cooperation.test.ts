import { cooperationCases } from "./command-cooperation.fixture.js";
import { createEnvsubstCommand } from "safe-bash-command-envsubst";
cooperationCases([
  ["envsubst", createEnvsubstCommand, [], "$NAME\n".repeat(10000), {}]
]);
