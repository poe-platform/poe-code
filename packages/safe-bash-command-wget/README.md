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
| Authenticate      | `wget --user alice --password secret https://example.com/private` |
| Save a session    | `wget --save-cookies cookies.txt --keep-session-cookies https://example.com/login` |
| Reuse a session   | `wget --load-cookies cookies.txt https://example.com/private` |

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

Cookies are enabled by default and scoped to the server domain, path, expiry, and HTTPS requirement. `--no-cookies` disables them. Cookie files use Netscape format in the virtual filesystem; `--save-cookies` omits session cookies unless `--keep-session-cookies` is supplied. Even `-` is a literal cookie filename.

`--user`/`--password` and `--http-user`/`--http-password` configure HTTP Basic authentication. HTTP-specific credentials take precedence. Configured credentials follow a Basic challenge unless `--auth-no-challenge` is supplied; URL credentials and explicit Authorization headers retain their immediate behavior. Authentication failure returns status 6, and credentials are stripped when a redirect changes origin. Digest/NTLM negotiation and interactive password prompts are unsupported.

`--spider` checks availability without saving a response body. It starts with HEAD and retries with GET when HEAD returns HTTP 500 or 501, subject to the attempt and host limits.

Downloads default to 20 total attempts and at most 20 redirects. `-t COUNT` or `--tries=COUNT` sets the total attempt count; zero allows unlimited attempts. Host retry and redirect limits always take precedence.

`-T SECONDS` / `--timeout=SECONDS` sets a whole-attempt deadline in the shared transport, rather than separate DNS, connection and read-idle timeouts. Host time limits also bound retries and waits; without an explicit timeout or host limit, time is unbounded. Timestamping, wait/rate controls and additional GNU Wget retry-tuning flags are unsupported.

Exit statuses distinguish file I/O (3), network failures (4), certificate verification (5), authentication (6), malformed HTTP replies (7), and server errors (8). When multiple URLs fail, the lowest nonzero status takes precedence. Successful downloads are still saved.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
