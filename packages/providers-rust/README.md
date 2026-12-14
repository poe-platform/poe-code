# Providers Rust

Choose model providers and authentication strategies from declarative definitions. Resolve credentials and API shapes without hard-coding provider branches into each command. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["Provider and agent requirements"] --> Work["Registry and authentication strategy in Rust"]
    Work --> Output["Credentials and API endpoint"]
```

## What you can do

- List Poe, Anthropic, OpenAI and Cloudflare AI Gateway providers.
- Match API shapes in the agent's preference order.
- Reject duplicate provider identities and shared credential storage keys.
- Resolve explicit keys, own environment variables and stored credentials.
- Support preferred login callbacks, interactive prompts and read-only store access.

## Get started

```typescript
import { ProviderRegistry, allAuthProviders } from "@poe-code/providers-rust";

const registry = new ProviderRegistry(allAuthProviders, (provider) => secretStore(provider), {
  envVars: process.env
});
const available = registry.forAgent({
  id: "codex",
  apiShapes: ["openai-responses", "openai-chat-completions"]
});
const key = await registry.resolveCredential("openai", {}, { readOnly: true });
```

## Usage notes

This private, additive package exposes the original public runtime exports and
structurally compatible public methods. Original classes with private TypeScript
members retain their nominal class identity. Existing consumers remain unchanged.
Current native artifact checks cover macOS arm64; other platforms and Python
bindings remain pending. Small registry/credential operations are slower than the
TypeScript reference in the current mocked benchmark. The bounded-heap iterator
checks establish finite retention coverage, not general memory superiority.
