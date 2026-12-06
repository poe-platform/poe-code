# safe-bash-command-printf

Format shell arguments with Bash-style `printf`: text, integers, decimal and hexadecimal floats, quoted shell values, and dates.

```sh
printf '%.0f\n' 9007199254740993
printf '%#.3a\n' 1.5
printf '%10s: %.2f\n' total 12.375
```

Integer operands accept decimal, octal, hexadecimal, and binary prefixes, with signed or unsigned 64-bit bounds. Quoted numeric operands use the first byte in the C/POSIX locale and the first GNU multibyte character in UTF-8 locales.

Shell quoting preserves raw bytes and uses Unicode 17 character categories in UTF-8 locales. `%Q` applies byte precision before quoting; `%q` applies it afterward. Shell parameter and declaration quoting use the same Rust implementation.

Wide string and character formats (`%S`, `%C`, `%ls`, `%lc`) count characters in UTF-8 locales. Ordinary `%s` precision counts bytes.

Floating-point operands retain Linux long-double precision and exponent range. Numeric prefixes, signed zero, rounding, alternate forms, and padding work consistently in native and WebAssembly execution.

Format width is limited to 1,000,000 characters and floating-point precision to 100 digits; other precision fields are limited to 1,000. Output writes honor backpressure and cancellation.

Use `createPrintfCommand()` or `createPrintfCommands()` for a command registry, or `printfCommands()` as a shell plugin. The `limits.maxWidth` and `limits.maxPrecision` options can lower the default formatting limits; `replace: true` allows the plugin to replace an existing registration.
