import { cooperationCases } from "./command-cooperation.fixture.js";
import { createHtmlqCommand } from "safe-bash-command-htmlq";
cooperationCases([
  ["htmlq", createHtmlqCommand, ["p"], "<p>hello</p>".repeat(2000), {}]
]);
