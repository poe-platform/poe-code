import { describe, it, expect } from "vitest";
import {
  agentSupportsCapability,
  formatAgentCapabilityError,
  listAgentsWithCapability,
  type AgentCapability
} from "./index.js";

describe("agent capability matrix", () => {
  it("lists canonical ids for a capability", () => {
    expect(listAgentsWithCapability("skill")).toEqual([
      "claude-code",
      "codex",
      "cursor",
      "gemini-cli",
      "opencode",
      "goose"
    ]);
  });

  it("includes aliases when asked so help text matches what users may type", () => {
    expect(listAgentsWithCapability("skill", { includeAliases: true })).toContain("claude");
    expect(listAgentsWithCapability("skill", { includeAliases: true })).toContain("cursor-agent");
    expect(listAgentsWithCapability("skill", { includeAliases: true })).toContain("gemini");
  });

  it("resolves aliases when checking a capability", () => {
    expect(agentSupportsCapability("claude", "skill")).toBe(true);
    expect(agentSupportsCapability("pi-agent", "spawn")).toBe(true);
    expect(agentSupportsCapability("pi", "install")).toBe(true);
    expect(agentSupportsCapability("nope", "spawn")).toBe(false);
  });

  it("supports Pi setup and execution", () => {
    expect(listAgentsWithCapability("spawn")).toContain("pi");
    for (const capability of ["configure", "install", "test"] as AgentCapability[]) {
      expect(agentSupportsCapability("pi", capability)).toBe(true);
    }
  });
});

describe("formatAgentCapabilityError", () => {
  it("names the agent noun and lists the agents supporting the command", () => {
    const message = formatAgentCapabilityError({ agent: "notanagent", capability: "install" });
    expect(message).toContain('Unknown agent "notanagent".');
    expect(message).toContain("Agents supporting install:");
    expect(message).toContain("claude-code");
    expect(message).not.toContain("service");
  });

  it("suggests the nearest match for a typo", () => {
    expect(formatAgentCapabilityError({ agent: "claude-cod", capability: "install" })).toContain(
      "Did you mean: claude-code?"
    );
  });

  it("reports a known agent as lacking the capability instead of unknown", () => {
    const message = formatAgentCapabilityError({ agent: "pi", capability: "mcp" });
    expect(message).toContain('Agent "pi" does not support mcp.');
    expect(message).toContain("pi supports: spawn, configure, install, test.");
    expect(message).not.toContain("Unknown agent");
  });

  it("resolves an alias to its canonical id before reporting", () => {
    const message = formatAgentCapabilityError({ agent: "pi-agent", capability: "skill" });
    expect(message).toContain('Agent "pi" does not support skill.');
  });

  it.each(["kimi", "kimi-cli"])("rejects removed agent %s", (agent) => {
    const message = formatAgentCapabilityError({ agent, capability: "skill" });
    expect(message).toContain(`Unknown agent "${agent}"`);
  });
});
