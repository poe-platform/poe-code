# LLM commands

Add a language-model step where ordinary text processing runs out: summarize an extracted report, transform selected text, or obtain embeddings from a registered model. The LLM commands let those operations participate in shell pipelines instead of requiring each workflow to call a provider API itself.

Your application supplies the models, credentials, and optional history or tool bindings, so the command uses the integration you have chosen.

```mermaid
flowchart LR
    Input["Text selected by the shell workflow"] --> Action["Prompt a registered host-provided model"]
    Action --> Result["A response or embedding for the next step"]
```

| Task                   | Use                                 |
| ---------------------- | ----------------------------------- |
| Prompt a model         | `llm -m demo 'Summarize this text'` |
| List registered models | `llm models`                        |
| List accessible OpenAI models | `llm openai models [--json]` |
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

Register provider models through `providers` or supply a shared `service`. Prompts, attachments, options, structured schemas, and tool definitions are admitted against that model's declared capabilities. Credentials and remote access belong to the host provider. Both `service.complete()` and `service.stream()` honor `maxOutputBytes`, counting cumulative UTF-8 text or raw binary bytes before exposing each chunk. Omit the limit or use `Infinity` for unlimited output.

YAML template defaults preserve Python-style interpolation: booleans become `True` or `False`, null becomes `None`, and lists and mappings retain their Python representation. Strings and explicit `-p` parameter values are inserted as written.

`llm openai models` uses the shell's explicitly supplied `fetch` capability to query the OpenAI API. It prints a table, or JSON with `--json`; credentials come from `--key`, the virtual LLM key store, or the shell's `OPENAI_API_KEY`. It never follows redirects. Response bytes count toward the input and buffered-input limits, and formatted output counts toward the output limit.

Register additional plugin CLI groups with `commands: [{ name, description, execute }]`. These use the standard Safe Bash `CommandDefinition`: `execute` receives the remaining arguments, virtual filesystem, cancellation signal, bounded output streams, and invocation cleanup registration. Commands appear in root help; an explicit `llm prompt 'name'` still prompts the model.

JSON result formatting and import staging share a SafeFS page cache plus bounded integer-table caches. `maxFileBytes` bounds index-file allocation, not resident cache size; spilled bytes remain in the caller’s filesystem.

History is host-owned: the library does not silently persist conversations or migrate a history database. Tool execution, template loading, remote fragments, package management, and embedding collections require their respective explicit bindings. Set input, buffered-input, and output limits; cancellation reaches cooperative providers. A canceled provider request may already have performed remote work.

`llm collections`, `llm embed-multi`, and `llm similar` are disabled and hidden from help by default. Omit `collections` or set `collections: false` to disable them. Prompts and single-text `llm embed` remain available. To enable collection commands and stored embeddings, supply the collection binding explicitly:

```ts
import { createLlmCollectionCommands } from "@poe-platform/safe-bash/commands/llm/collections";

shell.use(llmCommands({
  providers: [provider],
  collections: createLlmCollectionCommands({
    maxFileBytes: 1_048_576,
    maxIndexBytes: 1_048_576,
    maxOpenFiles: 8
  })
}));
```

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
