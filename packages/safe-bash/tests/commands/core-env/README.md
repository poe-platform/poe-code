# Environment replacement and ordering

`order.test.ts` checks 23 cases against recorded GNU coreutils 9.4 Linux results:
new names append, replacements keep their position, and removed names append
when reintroduced. The tests also cover empty values, repeated assignments,
NUL output and parent-environment isolation.

`forwarding.test.ts` checks command invocation options.
`runtime-acceptance.test.ts` checks environment replacement through the shell.
These tests do not invoke host reference commands. POSIX does not prescribe
environment-variable ordering.
