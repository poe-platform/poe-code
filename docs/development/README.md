# Development guides

Build, extend, and maintain Poe Code using the repository's package and testing conventions. Choose a guide by the change you are making.

```mermaid
flowchart LR
    Change["Package or integration change"] --> Build["Follow the relevant convention"]
    Build --> Verify["Tests and manual QA"]
    Verify --> Ship["Publish through the owning workflow"]
```

| Task                              | Guide                                                 |
| --------------------------------- | ----------------------------------------------------- |
| Add a package with public exports | [Creating packages](CREATING_PACKAGES.md)             |
| Integrate a coding agent          | [Adding an agent](../ADDING_AGENT.md)                 |
| Test model output reproducibly    | [Snapshot testing](SNAPSHOT_TESTING.md)               |
| Work with npm publication         | [Publishing](NPM_PUBLISHING.md)                       |
| Connect MCP tools to Poe Agent    | [MCP plugin pattern](poe-agent-mcp-plugin-pattern.md) |
| Check default-agent behavior      | [Default agent QA](qa-default-agent.md)               |
| Check terminal control over MCP   | [Terminal Pilot MCP QA](qa-terminal-pilot-mcp.md)     |

Use the [testing guide](../TESTING.md) for maintained commands and [QA index](../qa/README.md) for broader manual checks. Package READMEs explain how to use a package; these guides explain how changes fit into the repository.
