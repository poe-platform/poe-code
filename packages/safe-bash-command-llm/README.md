# LLM commands

Bring language-model prompts and embeddings into shell pipelines. Your application supplies the provider, credentials, model catalog, and optional history or tool bindings.

```mermaid
flowchart LR
    Input["Prompt and registered model"] --> Command["LLM commands"]
    Command --> Output["Streamed response or embedding"]
```

| Task                   | Use                                 |
| ---------------------- | ----------------------------------- |
| Prompt a model         | `llm -m demo 'Summarize this text'` |
| List registered models | `llm models`                        |
| Inspect prompt options | `llm prompt --help`                 |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { llmCommands, type LlmProvider } from "@poe-platform/safe-bash/commands/llm";

// Supply your application's provider with a registered model named "demo".
declare const provider: LlmProvider;
shell.use(llmCommands({ providers: [provider], defaultModel: "demo" }));
const result = await shell.exec("llm 'Summarize this text'", {
  stdin: "The release adds CSV import and document search."
});
console.log(result.stdout);
```

## Behavior and limits

Register provider models through `providers` or supply a shared `service`. Prompts, attachments, options, structured schemas, and tool definitions are admitted against that model's declared capabilities. Credentials and remote access belong to the host provider.

JSON result formatting and import staging share a SafeFS page cache plus bounded integer-table caches. `maxFileBytes` bounds index-file allocation, not resident cache size; spilled bytes remain in the caller’s filesystem.

History is host-owned: the library does not silently persist conversations or migrate a history database. Tool execution, template loading, remote fragments, package management, and embedding collections require their respective explicit bindings. Set input, buffered-input, and output limits; cancellation reaches cooperative providers. A canceled provider request may already have performed remote work.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
