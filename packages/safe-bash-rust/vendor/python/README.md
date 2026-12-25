The native host embeds the CPython 3.12.0 interpreter from
[`safe-bash-command-python/src/vendor`](../../../safe-bash-command-python/src/vendor/README.md),
including its standard library and bounded guest thread scheduler. Both hosts
use that same checked-in binary; execution never downloads code or starts a
host process. The adjacent LICENSE contains the upstream Python notices.
