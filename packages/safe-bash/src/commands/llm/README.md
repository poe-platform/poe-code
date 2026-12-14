# Model calls from the shell

Make a model call one step in a file-processing workflow: prepare input with shell tools, generate text or supported media, then save or transform the result. Your application supplies the model provider, keeping provider access in the host's configuration while scripts compose the work.

```mermaid
flowchart LR
    Input["Prompt and attachments"] --> Work["Configured model provider"]
    Work --> Output["Text or media output"]
```

## Register a provider

This deterministic example shows the provider boundary without making a service request:

```ts
import { llmCommands } from "@poe-platform/safe-bash/commands/llm";

shell.use(
  llmCommands({
    defaultModel: "echo",
    providers: [
      {
        name: "example",
        models: [{ id: "echo" }],
        async *complete(request) {
          yield request.prompt;
        }
      }
    ]
  })
);
const result = await shell.exec("llm 'Explain this change'");
```

A real provider owns authentication, querying, and supported models. Register
`llm` explicitly; it is separate from `agentCommands()`. The command does not
implicitly grant network access or discover model credentials.

Use `-m` to select a model, `-s` for a system prompt, and `-a` for an attachment.
Attachments and saved configuration use the supplied filesystem. Media,
structured output, and embedding support depend on declared model capabilities.

The [LLM command and SDK guide](../../../../safe-bash-command-llm/README.md)
describes provider factories, streaming, configuration, budgets, and supported
input forms. Direct service callers own iteration, cancellation, and cleanup.
