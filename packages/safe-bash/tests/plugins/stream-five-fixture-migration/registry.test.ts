import assert from "node:assert/strict";
import test from "node:test";
import { agentCommands, CommandRegistry, createAgentCommands, type PluginHost } from "../../../src/index.js";

const approved = ["seq", "nl", "rev", "unexpand", "split"];

function host(commands = new CommandRegistry()): PluginHost {
  return { commands, use() { throw new Error("Unexpected middleware"); }, registerFileSystem() { throw new Error("Unexpected filesystem"); } };
}

test("stream formatting commands register once in family order", async () => {
  assert.deepEqual(createAgentCommands().map(command => command.name).filter(name => approved.includes(name)), approved);
  const target = host();
  await agentCommands().setup(target);
  assert.deepEqual(target.commands.list().map(command => command.name).filter(name => approved.includes(name)), approved);
});

for (const name of approved) test(`${name} aggregate collision is atomic and replacement remains explicit`, async () => {
  const original = { name, execute: () => ({ exitCode: 23 }) };
  const custom = { name: "custom", execute: () => ({ exitCode: 24 }) };
  const target = host(new CommandRegistry([original, custom]));
  const before = target.commands.list();
  assert.throws(() => agentCommands().setup(target), new RegExp(`already registered: ${name}`, "u"));
  assert.deepEqual(target.commands.list(), [original, custom]);
  await agentCommands({ replace: true }).setup(target);
  assert.equal(target.commands.get("custom"), before[1]);
  assert.notEqual(target.commands.get(name), before[0]);
});
