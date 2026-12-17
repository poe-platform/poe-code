# wget

Bring an authorized remote file into the workspace where it will be used. `wget` writes downloads to virtual files or a pipeline, so scripts can fetch an input and immediately pass it to their next command.

The application supplies network authority and transport behavior. Familiar output and retry options let the script express how it wants to receive the data.

```mermaid
flowchart LR
    Need["Authorized URL needed by a script"] --> Action["wget: download through the supplied transport"]
    Action --> Result["Input ready for a file or pipeline step"]
```

| Task              | Command                                 |
| ----------------- | --------------------------------------- |
| Save a download   | `wget -O page.html https://example.com` |
| Stream a response | `wget -O - https://example.com`         |
| Check a URL       | `wget --spider https://example.com`     |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { wgetCommands } from "@poe-platform/safe-bash/commands/wget";

shell.use(
  wgetCommands({
    authorize: ({ url }) => new URL(url).origin === "https://example.com",
    limits: { maxDownloadBytes: 1024 * 1024 }
  })
);
const result = await shell.exec("wget -O page.html https://example.com");
console.log(result.stdout);
```

## Behavior and limits

Requests are denied until an `authorize` callback allows them, including every redirect. Fetch is the default transport; hosts may supply another. Recursive mirroring is unsupported. Downloads use virtual files and cancellation waits for response cleanup.

Ordinary downloads retain the URL query in the filename and save numbered copies (`file.1`, `file.2`, …) when a name already exists. `-O FILE` truncates the file once and concatenates all URL responses in order. `-nc` preserves existing downloads; `-c` resumes them.

Downloads default to 20 total attempts and at most 20 redirects. `-t COUNT` or `--tries=COUNT` sets the total attempt count; zero allows unlimited attempts. Host retry and redirect limits always take precedence.

`-T SECONDS` / `--timeout=SECONDS` sets a whole-attempt deadline in the shared transport, rather than separate DNS, connection and read-idle timeouts. Host time limits also bound retries and waits; without an explicit timeout or host limit, time is unbounded. Timestamping, wait/rate controls and additional GNU Wget retry-tuning flags are unsupported.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
