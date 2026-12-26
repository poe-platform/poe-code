# Safe Bash playground

Try a file-processing idea in your browser: upload a CSV or document, run a shell pipeline, and download the result. The playground puts an editable virtual workspace beside the script and output, making it easy to see what each command changed.

Use the sample files to explore Safe Bash before integrating it into an application, or test a small workflow with your own data. You can inspect generated files in the same workspace instead of reconstructing the run from console output alone. The explorer shows the entire virtual filesystem from `/`, including shell-created files outside `/home`, for preview and download.

```mermaid
flowchart LR
    A["Samples, uploads, and editor"]
    B["Safe Bash in the browser"]
    C["Terminal output and downloadable files"]
    A --> B --> C
```

| Try           | What happens                                       |
| ------------- | -------------------------------------------------- |
| `help`        | Show available commands, examples, and limits      |
| A pipeline    | Connect registered commands through shell streams  |
| Upload a file | Add its bytes under `/home/uploads`                |
| Edit and save | Update a virtual text file                         |
| Reset         | Restore sample files and clear the current session |

## Use it

From a repository checkout with its dependencies and engine artifacts available:

```sh
npm run dev --workspace packages/safe-bash-playground
```

Open the local URL printed by Vite, normally `http://127.0.0.1:5173/`. Enter `help` to explore the current command set. The production site is static and loads no engine or UI library from a runtime CDN. On first use, it reloads once to enable the browser isolation needed by its WebAssembly commands; all runtime assets come from the same site.

## Behavior and limits

Files and history live only in the current tab’s memory. Download anything you want to keep before refreshing, closing, or resetting. Files and the working directory persist between submissions; variables and function definitions do not. Uploads and editor saves are limited to 2 MiB per file, and the workspace has a 16 MiB total byte budget. Captured output is limited to 64 KiB.

Opening or downloading an untouched file preserves its original bytes, including line endings. The text editor displays CRLF and CR line endings as LF; saving actual edits writes UTF-8 text with LF line endings. Discard restores the displayed text without rewriting the file.

Each submission runs in a browser worker that is terminated if it exceeds the five-second deadline. This deadline does not impose a browser heap limit. Host files and OS processes are unavailable, and external service connections are not configured. Use `help` to see the registered command set; the `node`, `python`, and `safejs` runtimes are not included. The supported shell subset is not complete Bash compatibility.

See [Safe Bash](../safe-bash/README.md) to embed a configurable shell in your own application.
