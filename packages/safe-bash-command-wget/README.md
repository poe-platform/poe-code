# wget

Bring an authorized remote file into the workspace where it will be used. `wget` writes downloads to virtual files or a pipeline, so scripts can fetch an input and immediately pass it to their next command.

The application supplies network authority and transport behavior. Familiar output and retry options let the script express how it wants to receive the data. Use `-U AGENT` or `--user-agent=AGENT` to identify your client.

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
| Mirror a site for offline use | `wget -m -p -k https://example.com/docs/` |
| Limit crawling | `wget -r -l 2 -np https://example.com/docs/` |
| Archive HTTP responses | `wget --warc-file=capture https://example.com` |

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

The native Rust shell has a smaller single-GET profile: `wget -q -O - URL`. Supply `commands::wget::WgetOptions` through `create_wget_command` and register it on the Rust shell. Its shared HTTP capability requires both an authorizer and a transport, with finite download, chunk and time limits. It preserves binary stdout and closes owned responses on completion or failure; redirects, retries and file-output options are outside this native profile. The JavaScript WASM host currently has no HTTP capability binding and fails closed without fallback.

Native `wget -q --no-proxy -O - URL` additionally requires the supplied `HttpTransport::is_direct()` to return `true`. The host must guarantee direct routing for every request before declaring this capability; the default is `false`, covering unknown routing and transports that require a proxy. Without the guarantee, the command returns 4 before sending a request. URL authorization and transfer limits still apply, and `-q` suppresses the refusal diagnostic. The flag does not inspect ambient proxy settings or switch transports.

Requests are denied until an `authorize` callback allows them, including every redirect. Fetch is the default transport; hosts may supply another. Recursive downloads preserve host and path directories, stay on the initial host by default, and visit each discovered URL once. `-l` controls link depth (default 5; 0 means unlimited); `-m` enables unlimited recursion and conditional downloads using server timestamps. `-p` follows HTML and CSS assets without following page navigation. `-k` rewrites downloaded links to local files and leaves unfetched links absolute. `-H`, domain lists, filename accept/reject lists, directory lists, and `-np` restrict traversal; none bypass host authorization.

`--no-proxy` accepts an explicitly direct transport: the host marks its supplied transport function with `direct: true` only when every request, including redirects, is guaranteed to use direct routing. For example, pass `transport: Object.assign(directTransport, { direct: true as const })` to `wgetCommands`. The flag preserves that transport and normal authorization. Without that guarantee it produces an explicit error before any request; the default Fetch transport also rejects the flag because Fetch cannot control host proxy policy. No ambient proxy settings are discovered, and the flag never switches transports or bypasses a required proxy.

`--warc-file` writes WARC 1.0 response records, including redirects and HTTP errors, to a gzip archive. Use `--no-warc-compression` for plain `.warc` output and `--warc-header` for capture metadata. Archives contain the supplied transport's HTTP representation, not a raw socket recording. Recursive mode requires GET and separate URL files; output-document, spider, request bodies, and content-disposition naming cannot be combined with it. WARC capture requires complete responses and cannot use resume, spider, or no-clobber.

Before fetching discovered URLs, recursive and page-requisite downloads load `/robots.txt` once per origin. Wget-specific rules take precedence over wildcard rules, and the first matching `Allow` or `Disallow` path prefix decides whether to follow a link. Explicit start URLs remain exempt; missing policies permit traversal. Policy requests and redirects require host authorization, and a denied policy request prevents child downloads from that origin.

Host URL and buffer limits cover the whole traversal queue and cached robot policies; response sizes, redirects, retries, and authorization remain enforced by the shared HTTP engine. The aggregate deadline includes policy retrieval, discovery, archival, and link conversion. Downloads use virtual files and cancellation waits for response cleanup.

Ordinary downloads retain the URL query in the filename and save numbered copies (`file.1`, `file.2`, …) when a name already exists. `-O FILE` truncates the file once and concatenates all URL responses in order. `-nc` preserves existing downloads; `-c` resumes them.

`--content-disposition` uses the server's suggested filename, including quoted semicolons and encoded `filename*` values. A supported extended filename takes precedence over `filename`. Downloads retain only the basename inside the selected directory; `-O` still selects the output explicitly.

Cookies are enabled by default and scoped to the server domain, path, expiry, and HTTPS requirement. `--no-cookies` disables them. Cookie files use Netscape format in the virtual filesystem; `--save-cookies` omits session cookies unless `--keep-session-cookies` is supplied. Even `-` is a literal cookie filename.

`--user`/`--password` and `--http-user`/`--http-password` configure HTTP Basic authentication. HTTP-specific credentials take precedence. Configured credentials follow a Basic challenge unless `--auth-no-challenge` is supplied; URL credentials and explicit Authorization headers retain their immediate behavior. Authentication failure returns status 6, and credentials are stripped when a redirect changes origin. Digest/NTLM negotiation and interactive password prompts are unsupported.

`--spider` checks availability without saving a response body. It starts with HEAD and retries with GET when HEAD returns HTTP 500 or 501, subject to the attempt and host limits.

Successful downloads report HTTP status, progress and completion on stderr. `-v`/`--verbose` selects this default, `-nv`/`--no-verbose` prints one compact completion line, and `-q`/`--quiet` suppresses transfer messages. `-S`/`--server-response` adds response headers, including redirects. Response bodies remain separate. `-o FILE`/`--output-file=FILE` replaces a virtual log; `-a FILE`/`--append-output=FILE` appends to it. Progress uses periodic byte counts and a final completion line, without terminal animation.

Startup settings come from the virtual `$WGETRC`, or `$HOME/.wgetrc` when WGETRC is unset. `--config=FILE` selects an explicit virtual file; `--no-config` disables startup files. Lines use `name = value`, with blank lines and `#` comment lines ignored. Names ignore case, underscores and hyphens; booleans accept `on/off`, `yes/no` or `1/0`. Supported settings cover download, request, reporting and TLS options shown by `--help`; unsupported directives fail explicitly. Command-line options override startup settings. `-e 'name=value'`/`--execute` applies a setting in argument order. Host configuration files are never read.

`--no-check-certificate` and `--ca-certificate=FILE` use the shared transport's TLS capabilities; CA bytes come from the virtual filesystem. Transports must explicitly support these controls. Default Fetch rejects them before sending a request because it cannot enforce per-request TLS policy. Client certificate/key selection and host certificate directories remain unsupported.

Downloads default to 20 total attempts and at most 20 redirects. `--max-redirect=COUNT` changes the redirect count, including zero to reject redirects. `-t COUNT` or `--tries=COUNT` sets the total attempt count; zero allows unlimited attempts. Host retry and redirect limits always take precedence.

`-T SECONDS` / `--timeout=SECONDS` sets a whole-attempt deadline in the shared transport, rather than separate DNS, connection and read-idle timeouts. Host time limits also bound retries and waits; without an explicit timeout or host limit, time is unbounded. Wait/rate controls and additional GNU Wget retry-tuning flags are unsupported.

Exit statuses distinguish file I/O (3), network failures (4), certificate verification (5), authentication (6), malformed HTTP replies (7), and server errors (8). When multiple URLs fail, the lowest nonzero status takes precedence. Successful downloads are still saved.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
