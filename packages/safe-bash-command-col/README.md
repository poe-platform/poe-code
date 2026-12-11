# col

Clean overstruck terminal text in Safe Bash pipelines:

```sh
printf 'ab\bc\n' | col -b    # ac
printf 'ab\bc\tZ\n' | col -bx
```

`col` reads standard input, resolves backspaces, carriage returns and reverse line feeds, and writes lines in forward order. Use `-b` (`--no-backspaces`) to keep the last character at each column, `-x` (`--spaces`) to expand tabs, `-h` (`--tabs`) to compress spaces, and `-p` (`--pass`) to preserve unknown control characters. The last `-h` or `-x` wins. UTF-8 display widths include wide characters. Backspaces use the width of the last stored character, including double-width characters and zero-width combining marks. With `-p`, retained nonprinting controls have width -1 for spacing and backspaces; NUL retains width zero. Output columns stop at zero, preserving bounded padding for leading controls instead of native unsigned wraparound. With `-b`, a wide character that overlaps a later column ends that output line, matching native `col`. Forward and reverse half-line motions round up to the next full line by default; `-f` (`--fine`) preserves half-line spacing using forward half-line escapes. Alternate character-set shifts follow their characters through reordering and overstrikes. Use `-l NUM` / `--lines NUM` to retain at least NUM lines (default 32), with a 16-line flush margin. Line counts accept an optional `+` and leading ASCII whitespace. Text that moves back past flushed lines is placed on the earliest retained line, with a warning.

Available by default in `agentCommands()`, or separately through `colCommands`, `createColCommand`, and `createColCommands` from `@poe-platform/safe-bash/commands/col`. `ColCommandsOptions.limits` controls input, output, retained text, chunk, argument, and work bounds. Quotas inherit the shared stream-inspection defaults, which are unlimited; explicit finite limits are enforced. Output buffers remain bounded, and older lines are flushed as text moves forward, releasing retained bytes independently of total input, output, and work limits. Malformed UTF-8 returns an error.
