// Bun can synchronously load ESM on demand, including in compiled executables.
// Keep this edge out of Node and browser builds, which use the static module.
export const createExtraAgentCommands: typeof import("./extra-agent-commands.js").createExtraAgentCommands = options => {
  const commands: typeof import("./extra-agent-commands.js") = require("./extra-agent-commands.js");
  return commands.createExtraAgentCommands(options);
};
