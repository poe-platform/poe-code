import { cooperationCases } from "./command-cooperation.fixture.js";
import { createFoldCommand } from "safe-bash-command-fold";
cooperationCases([
  ["fold", createFoldCommand, ["-w", "20", "/a", "/b", "/c"], "", { "/a": "a".repeat(100), "/b": "b".repeat(100), "/c": "c".repeat(100) }]
]);
