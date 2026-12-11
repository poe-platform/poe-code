import { cooperationCases } from "./command-cooperation.fixture.js";
import { createMmdcCommand } from "safe-bash-command-mmdc";
cooperationCases([
  ["mmdc", createMmdcCommand, ["-i", "-", "-o", "-", "-e", "svg"], "flowchart TD\n" + Array.from({ length: 50 }, (_, i) => `N${i} --> N${i + 1}`).join("\n"), {}]
]);
