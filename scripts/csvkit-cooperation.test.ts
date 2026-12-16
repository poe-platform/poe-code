import { cooperationCases } from "./command-cooperation.fixture.js";
import { createCsvkitCommands } from "../packages/safe-bash-command-csvkit/src/index.js";
cooperationCases([
  ["csvcut", () => createCsvkitCommands().find(command => command.name === "csvcut")!, ["-c", "1,3"], "a,b,c\n" + "1,2,3\n".repeat(5000), {}]
]);
