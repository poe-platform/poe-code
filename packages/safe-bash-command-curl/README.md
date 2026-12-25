# curl

Let a shell workflow fetch an API response or download an input file, then pass it straight to the next command. `curl` connects remote data to the virtual workspace, avoiding a separate application-side download and file-copy step.

The application supplies destination authorization and can choose the transport, so the workflow's HTTP access follows the host's integration policy.

```mermaid
flowchart LR
    Input["An authorized API request or download"] --> Action["Send HTTP through the selected transport"]
    Action --> Result["Response data ready for shell processing"]
```

| Task                       | Use                                       |
| -------------------------- | ----------------------------------------- |
| Read virtual curl documentation | `curl --manual` or `curl -M` |
| Fetch a response           | `curl https://example.com/`               |
| Save to a virtual file     | `curl -o /page.html https://example.com/` |
| Save each URL filename     | `curl --remote-name-all https://example.com/a https://example.com/b` |
| Save response cookies      | `curl -c /cookies https://example.com/login` |
| Reuse saved cookies        | `curl -b /cookies https://example.com/` |
| Require direct routing     | `curl --noproxy '*' https://example.com/` |
| Follow permitted redirects | `curl -L https://example.com/`            |
| Inspect transfer metadata  | `curl -o /body -w '%{json}' https://example.com/` |
| Read a response header     | `curl -w '%header{content-type}' https://example.com/` |
| Use the response filename  | `curl -OJ https://example.com/download` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { curlCommands } from "@poe-platform/safe-bash/commands/curl";

shell.use(
  curlCommands({
    authorize: ({ url }) => new URL(url).origin === "https://example.com",
    limits: { maxDownloadBytes: 1024 * 1024 }
  })
);
const result = await shell.exec("curl https://example.com/");
console.log(result.stdout);
```

## Behavior and limits

`--manual` (`-M`) and `--help` print the same concise documentation for this virtual HTTP/VFS command, without requiring a URL or network authorization. They stop option processing immediately. `--no-manual` continues with the following transfer. Documentation uses the shell’s backpressured, cancellable stdout.

`--json` can be combined with `--data`, `--data-raw`, `--data-binary`, and `--data-urlencode`; curl preserves argument order and supplies JSON headers. `-T '{a,b}.txt' https://example.com/uploads/` uploads each virtual file and appends its filename to the destination directory. `--globoff` keeps upload filenames literal. `-F 'group=(;type=multipart/alternative'` opens a nested MIME group and `-F '=)'` closes it; unclosed groups close at the end. `--form-string` keeps these markers literal. Upload expansion and multipart bodies respect host transfer, buffer, and upload limits.

`--path-as-is` keeps `/./` and `/../` segments in request paths, including redirects; `--no-path-as-is` restores normalization. Each literal URL is still authorized before sending. Use Safe Bash's Node HTTP transport for these paths: Fetch fails with status 2 when it would change the request target.

`--next` (or `-:`) starts a new operation with fresh request and output options. `--parallel` (`-Z`) runs up to `--parallel-max` transfers at once (default 50, maximum 300); stdout may interleave. `--fail-early` stops on the first transfer failure and cancels active parallel transfers. These options, verbosity, and `--rate` apply across operations.

`--rate 10/m` spaces sequential transfer starts; parallel transfers ignore it. `--limit-rate 100K` caps upload and download bytes per second for each transfer. `--speed-limit` and `--speed-time` abort transfers that remain below the requested speed. Host deadlines and byte limits still apply during waits. `--post301`, `--post302`, and `--post303` retain POST bodies when following the corresponding redirects.

Default config discovery checks `$CURL_HOME/.curlrc`, `$XDG_CONFIG_HOME/curlrc`, then `$HOME/.curlrc`, using the first existing file in the virtual filesystem. Put `-q` or `--disable` first to disable discovery. Explicit `--config` files still work.

Use `--variable base=hello --expand-variable 'message={{base}}' --expand-data '{{message}}'` to build request data from variables. `--expand-config '{{file}}'` resolves a variable in a virtual config filename. Definitions and config files take effect in argument order; expansions retain the host's byte and config-depth limits.

`-b` and `-c` enable response-cookie learning across redirects and URLs in one invocation. Cookies respect domain, path, expiry and HTTPS restrictions; jars use the Netscape format in the virtual filesystem (`-c -` writes to stdout). Cookie state counts toward the host buffer limit.

Curl is bundled in Safe Bash and also published independently as `@poe-platform/safe-bash-command-curl` on GitHub Packages.

Only HTTP and HTTPS transfers are supported. `curl example.com/path` infers HTTP; an explicit `https://` selects HTTPS. As in curl, hostnames starting with `dict.`, `ftp.`, `imap.`, `ldap.`, `pop3.`, or `smtp.` infer those protocols and fail as unsupported. FTP(S), SFTP/SCP, FILE, mail, and other non-HTTP protocols are outside this HTTP transport contract, including when a custom transport is supplied.

Requests are denied by default. Supply `authorize`, which is checked at every redirect hop, and optionally a custom `transport`. With `-L`, custom `-H` headers follow redirects, including header overrides and removals. Authorization and Cookie headers stop after a cross-origin redirect. Bun defaults to the Node HTTP transport, including GET request bodies. Other runtimes default to Fetch. Explicit `createFetchTransport()` selection still rejects GET/HEAD request bodies before reading them. With Fetch, `--connect-timeout` bounds the wait for response headers rather than only DNS/TCP/TLS connection time.

`--noproxy '*'` (also `--noproxy=*`) requires a transport with the host guarantee `direct: true`: every request, including redirects and retries, already routes directly without a proxy. Mark only a transport whose routing the host controls, for example `Object.assign(directTransport, { direct: true as const })`. The option never replaces the transport or bypasses authorization. Default Fetch and custom transports without this guarantee refuse the option before sending a request, because Fetch routing may be controlled by the host. An empty value clears the request; the last value wins, and `--next` resets it. Host lists, proxy configuration, and ambient proxy discovery are unsupported.

`--max-time` applies separately to each transfer attempt and excludes retry delays; `--retry-max-time` bounds retries across attempts and delays. `--max-redirs -1` removes the command redirect limit. Host time and redirect quotas still apply.

Without `--compressed`, curl requests `Accept-Encoding: identity`. `--compressed` advertises gzip and deflate. The explicit decoder accepts gzip and both zlib-wrapped and raw DEFLATE; Brotli and zstd require host decoding and are not advertised. If Fetch has already decoded a body, curl requires `--compressed` without `--raw`; otherwise it fails with status 61 before opening the output file. Use an encoded-body transport when original compressed bytes are needed.

Fetch does not expose the negotiated HTTP version: included/dumped headers use a status line such as `HTTP 200 OK`, and `%{http_version}` is empty. `%{size_download}` reports encoded bytes when available, using Content-Length only after a decoded response completes; it is empty if that size is unknown. Download quotas still limit decoded bytes.

`--write-out` supports status, transfer sizes and speeds, header counts and rendered header size, elapsed and redirect timing, effective URL and filename, `%{json}`, and `%{header_json}`. `%header{name}` reads a response header without case sensitivity. `%{stderr}` and `%{stdout}` switch the destination of subsequent write-out text; `%{onerror}` emits the remaining format only for failures. Unknown variables produce a warning after the request without changing its status. Socket addresses, ports, DNS/connect/TLS timings and other unavailable transport measurements are empty in text and `null` in JSON. Write-out expansion remains bounded by the host buffer limit.

`--trace FILE` writes a hex trace and `--trace-ascii FILE` a text trace; `-` selects stdout and `%` stderr. `--trace-time` adds timestamps. Traces include response headers and body bytes; request header values and request paths remain redacted. Trace and verbosity options override one another in argument order and apply across `--next`. `--progress-meter` or `--progress-bar` (`-#`) enables progress; `--no-progress-meter` and `--silent` suppress it. Progress stays quiet by default.

`--remote-header-name` (`-J`) with `--remote-name` (`-O`) uses the Content-Disposition filename, strips directory components, honors `--output-dir`, and refuses to overwrite an existing file. Without a usable filename it retains the URL filename.

`--remote-name-all` makes remote filenames the default for following URL slots. Explicit `-o FILE`, `-o -`, and `--no-remote-name` override individual slots in URL order. `--no-remote-name-all` disables the default for subsequent URLs; `--next` resets it along with the other output options.

`--random-file FILE`, `--egd-file FILE`, and `--ntlm-wb` are obsolete: curl warns and continues without reading those files or running authentication helpers.

Cookies and output files use the virtual filesystem. Retries can repeat request side effects or output. `--insecure` requires a transport advertising that capability; unsupported TLS changes fail explicitly. Omitted quotas are unbounded; set download, upload, redirect, and other network limits for the intended workload.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
