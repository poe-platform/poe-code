import { cooperationCases } from "./command-cooperation.fixture.js";
import { createSha512sumCommand } from "safe-bash-command-sha512sum";
cooperationCases([
  ["sha512sum", createSha512sumCommand, ["/a", "/b", "/c"], "", { "/a": "one", "/b": "two", "/c": "three" }]
]);
