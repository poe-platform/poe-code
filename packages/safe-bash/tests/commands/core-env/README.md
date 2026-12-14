# Environment command checks

Catch environment leaks between nested commands before they make a workflow depend on an earlier step's settings. This suite checks that Safe Bash's `env` gives a child the requested environment, preserves assignment order, and leaves its parent unchanged.

Use it when changing environment handling or dispatch: these cases make the expected child and parent behavior explicit, so a successful child command alone is not mistaken for correct environment handling.

```mermaid
flowchart LR
  Parent[Parent environment] --> Env[env options and assignments]
  Env --> Child[Exact child environment]
  Child --> Check[Order and forwarding assertions]
  Parent --> Unchanged[Parent remains unchanged]
```

## What it covers

| Check                  | Behavior                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| Assignment order       | New names append in operand order; replacing a value keeps its position                          |
| Remove and reintroduce | A removed name returns at the end when assigned again                                            |
| Exact replacement      | `env -i` clears inherited values, including through nested invocations                           |
| Child dispatch         | Arguments, streams, working directory, exit status, and cancellation pass through correctly      |
| Runtime isolation      | Child environments do not leak parent exports or shell locals                                    |
| Edge cases             | Duplicate assignments, numeric names, empty values, embedded equals and newlines, and NUL output |

The ordering target is GNU coreutils on Linux. For example:

```sh
env -i A=1 B=2
# A=1
# B=2
```

## Run the suite

From the repository root, with Safe Bash's test dependencies installed:

```sh
npm --prefix packages/safe-bash test -- \
  --test-file=tests/commands/core-env/order.test.ts \
  --test-file=tests/commands/core-env/forwarding.test.ts \
  --test-file=tests/commands/core-env/runtime-acceptance.test.ts
```

[Ordering cases](order.test.ts) define the expected output. [Forwarding checks](forwarding.test.ts) exercise the command boundary; [runtime checks](runtime-acceptance.test.ts) verify the same contract through actual shell execution.

For command adapters, `replaceEnv: true` requests the supplied environment exactly, or an empty environment if omitted. Leaving that option unset or false retains the normal merge behavior. Historical native captures in this directory may describe a different platform's ordering; the current assertions define this suite's target.
