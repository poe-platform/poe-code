# Poe Code documentation

Choose the shortest route from an idea to a working agent task. Start with setup for a first run, choose a workflow for multi-step work, or go directly to a package guide when you want agent capabilities inside your own application.

The links below are organized by what you want to accomplish, so you do not need to learn the repository layout before finding the right entrypoint.

```mermaid
flowchart LR
    Goal["What are you building?"] --> CLI["Configure and run agents"]
    Goal --> SDK["Embed libraries and tools"]
    Goal --> Maintain["Maintain and validate the project"]
    CLI --> Start["Quickstart and command reference"]
    SDK --> Packages["Package landing pages"]
    Maintain --> Guides["Development and QA guides"]
```

| Start here                                       | What it covers                                                |
| ------------------------------------------------ | ------------------------------------------------------------- |
| [Poe Code quickstart](../README.md)              | Installation, configuration, agent execution, and the SDK     |
| [Command and SDK guide](README_FULL.md)          | Choose the right command or programming interface             |
| [Configuration utilities](../README_UTILS.md)    | Inspect settings, choose models, and share agent instructions |
| [Agent Spawn](../packages/agent-spawn/README.md) | Run installed coding agents from code                         |
| [Toolcraft](../packages/toolcraft/README.md)     | Build command tools with CLI, SDK, and MCP interfaces         |
| [Safe Bash](../packages/safe-bash/README.md)     | Embed shell scripts and command plugins                       |
| [SafeJS](../packages/safe-js/README.md)          | Run JavaScript with explicit host capabilities                |
| [SafeFS](../packages/safe-fs/README.md)          | Supply virtual and backed filesystems                         |

## Work on the project

[Development guides](development/README.md) cover package conventions and infrastructure. Use [testing guidance](TESTING.md) for maintained checks and [QA checklists](qa/README.md) for manual validation. [Adding an agent](ADDING_AGENT.md) explains provider-driven integration.

## Understand the design

Explore the [vision](../VISION.md), [roadmap](../ROADMAP.md), [big picture](big-picture.md), and [design language](DESIGN_LANGUAGE.md). [Research notes](research/README.md) record prior investigations; package documentation is the starting point for current behavior.
