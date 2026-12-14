# Providers Rust

Resolve a model provider's credentials and endpoint from one declared definition in a native-backed integration. This private Rust registry keeps provider capabilities and authentication strategies together instead of spreading special cases through commands.

Use it when a launcher must determine whether a provider supports an agent's API shape and then obtain the correct credential. Host-specific authentication behavior remains supplied through the supported strategies.

```mermaid
flowchart LR
    Need["Agent needs a model API and credentials"] --> Work["Select the provider definition<br/>and auth strategy"]
    Work --> Result["Use the matching endpoint and credential"]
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
