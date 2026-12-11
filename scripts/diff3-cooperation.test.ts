import { cooperationCases } from "./command-cooperation.fixture.js";
import { createDiff3Command } from "safe-bash-command-diff3";
cooperationCases([
  ["diff3", createDiff3Command, ["-m", "/a", "/b", "/c"], "", { "/a": "same\n".repeat(1000), "/b": "same\n".repeat(1000), "/c": "same\n".repeat(1000) }]
]);
