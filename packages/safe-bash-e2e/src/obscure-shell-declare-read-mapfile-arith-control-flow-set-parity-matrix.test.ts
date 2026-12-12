import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { withE2EHarness } from "./harness.js";

describe("obscure shell declare -F, read -n/-N, readonly builtins/arithmetic/loops, control-flow validation, and set -o/+o parity matrix", () => {
  it("1. declare -F with no operands lists all defined function names in sorted order", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("z_func() { echo z; }; a_func() { echo a; }; m_func() { echo m; }; declare -F");
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "a_func\nm_func\nz_func\n");
      assert.equal(r.stderr, "");
    });
  });

  it("2. declare -F with operands prints matching functions and exits 1 when any function is missing", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("f1() { :; }; f2() { :; }; declare -F f1 missing_fn f2; echo rc:$?");
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "f1\nf2\nrc:1\n");
    });
  });

  it("3. read -n stops at delimiter before character limit while read -N ignores delimiter and IFS splitting", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec(
        'printf "a\\nb\\n" | { read -n 3 v1; printf "n=<%s> rc=%d\\n" "$v1" "$?"; }; ' +
          'printf "a b\\nc\\n" | { read -N 4 x y; printf "N_x=<%s> N_y=<%s> rc=%d\\n" "$x" "$y" "$?"; }'
      );
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "n=<a> rc=0\nN_x=<a b\n> N_y=<> rc=0\n");
    });
  });

  it("4. read into readonly single variable exits 1 while readonly default REPLY exits 2", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec(
        "readonly RO=init; echo hello | { read RO; echo rc1:$?:$RO; }; " +
          "readonly REPLY=rep; echo world | { read; echo rc2:$?:$REPLY; }"
      );
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "rc1:1:init\nrc2:2:rep\n");
      assert.match(r.stderr, /RO: readonly variable/);
      assert.match(r.stderr, /REPLY: readonly variable/);
    });
  });

  it("5. read into multiple variables where a non-final variable is readonly exits 2 without assigning later vars", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec(
        'readonly RO=keep; LATER=orig; echo "first second" | { read RO LATER; echo "rc:$? RO=$RO LATER=$LATER"; }'
      );
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "rc:2 RO=keep LATER=orig\n");
      assert.match(r.stderr, /RO: readonly variable/);
    });
  });

  it("6. read -a and mapfile/readarray into a readonly array fail with exit code 1", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec(
        'readonly -a RARR=(one two); echo "x y" | { read -a RARR; echo "read_rc:$? len=${#RARR[@]}"; }; ' +
          'printf "m1\\nm2\\n" | { mapfile -t RARR; echo "map_rc:$? len=${#RARR[@]}"; }'
      );
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "read_rc:1 len=2\nmap_rc:1 len=2\n");
      assert.match(r.stderr, /RARR: readonly variable/);
    });
  });

  it("7. printf -v into a readonly variable fails with exit code 1 and printf diagnostic", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec('readonly R_PRINTF=orig; printf -v R_PRINTF "%s-%d" new 42; echo "rc:$? val=$R_PRINTF"');
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "rc:1 val=orig\n");
      assert.equal(r.stderr, "printf: R_PRINTF: readonly variable\n");
    });
  });

  it("8. getopts with a readonly option variable updates OPTIND and fails with exit code 2", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec('readonly R_OPT=z; set -- -a -b; getopts "ab" R_OPT; echo "rc:$? OPTIND=$OPTIND R_OPT=$R_OPT"');
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "rc:2 OPTIND=2 R_OPT=z\n");
      assert.match(r.stderr, /R_OPT: readonly variable/);
    });
  });

  it("9. let and (( )) assignment or increment on a readonly variable fail with exit code 1 without aborting script", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec(
        'readonly R_NUM=10; let "R_NUM = 20"; echo "let_rc:$? val=$R_NUM"; ' +
          '(( R_NUM += 5 )); echo "arith_rc:$? val=$R_NUM"'
      );
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "let_rc:1 val=10\narith_rc:1 val=10\n");
      assert.equal(
        r.stderr,
        "shell: line 1: let: R_NUM: readonly variable\n" +
          "shell: line 1: R_NUM: readonly variable\n"
      );
    });
  });

  it("10. arithmetic expansion $(( RO = 5 )) on a readonly variable aborts command and script with exit code 1", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("readonly RO=1; echo $(( RO = 5 )); echo after:$?");
      assert.equal(r.exitCode, 1);
      assert.equal(r.stdout, "");
      assert.match(r.stderr, /RO: readonly variable/);
    });
  });

  it("11. for loop with a readonly loop variable fails with exit code 1 and continues after the loop", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("readonly R_LOOP=init; for R_LOOP in a b c; do echo body:$R_LOOP; done; echo after:$?:$R_LOOP");
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "after:1:init\n");
      assert.match(r.stderr, /R_LOOP: readonly variable/);
    });
  });

  it("12. parameter default assignment ${RO:=default} on a readonly variable fails the command with exit code 1 and continues script", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("readonly RO_EMPTY=; echo ${RO_EMPTY:=fallback}; echo after:$?");
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "after:1\n");
      assert.match(r.stderr, /RO_EMPTY: readonly variable/);
    });
  });

  it("13. prefix assignment on a readonly variable before a regular command emits diagnostic and runs the command", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("readonly RO_PRE=1; RO_PRE=2 echo ran:$RO_PRE; echo rc:$?");
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "ran:1\nrc:0\n");
      assert.match(r.stderr, /RO_PRE: readonly variable/);
    });
  });

  // Numeric exit follows Bash 5.2.15's fatal-error contract; Bash 5.3.0 differs.
  it("14a. exit with a non-numeric argument emits a diagnostic and terminates with status 2", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("exit not_a_num; echo after_bad:$?");
      assert.equal(r.exitCode, 2);
      assert.equal(r.stdout, "");
      assert.equal(r.stderr, "exit: not_a_num: numeric argument required\n");
    });
  });

  it("14b. exit with too many arguments emits a diagnostic and terminates with status 1", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("exit 1 2; echo after_many:$?");
      assert.equal(r.exitCode, 1);
      assert.equal(r.stdout, "");
      assert.equal(r.stderr, "exit: too many arguments\n");
    });
  });

  it("15a. return outside function/source returns 2 and continues the script", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("return 1; echo top:$?");
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "top:2\n");
      assert.equal(r.stderr, "return: can only `return' from a function or sourced script\n");
    });
  });

  it("15b. return with too many arguments inside a function aborts the script with exit code 1", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec(
        "f_many() { return 1 2; echo in_many:$?; }; f_many; echo after_many:$?"
      );
      assert.equal(r.exitCode, 1);
      assert.equal(r.stdout, "");
      assert.equal(r.stderr, "return: too many arguments\n");
    });
  });

  it("15c. return with a non-numeric argument returns 2 from the function and continues the caller", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("f_bad() { return xyz; echo unreachable; }; f_bad; echo after_bad:$?");
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "after_bad:2\n");
      assert.equal(r.stderr, "return: xyz: numeric argument required\n");
    });
  });

  it("16. break and continue outside loops warn and return 0, while invalid loop count breaks with exit code 1", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec(
        "break; echo b_out:$?; continue; echo c_out:$?; " +
          "for i in 1 2; do break 0; echo unreachable; done; echo b_zero:$?"
      );
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "b_out:0\nc_out:0\nb_zero:1\n");
      assert.equal(
        r.stderr,
        "shell: line 1: break: only meaningful in a `for', `while', or `until' loop\n" +
          "shell: line 1: continue: only meaningful in a `for', `while', or `until' loop\n" +
          "shell: line 1: break: 0: loop count out of range\n"
      );
    });
  });

  it("17. break with non-numeric argument inside a loop aborts script with exit code 2", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("for i in 1 2; do break bogus; echo loop; done; echo after");
      assert.equal(r.exitCode, 2);
      assert.equal(r.stdout, "");
      assert.equal(r.stderr, "break: bogus: numeric argument required\n");
    });
  });

  // Nonnumeric shift returns 2 in the current Shell/Bash 5.3 contract; Bash 5.2 returns 1.
  it("18a. shift preserves arguments after invalid counts and aborts on extra arguments", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec(
        'set -- a b c; shift bad; echo "bad:$?:$*"; shift -1; echo "neg:$?:$*"; ' +
          'shift 5; echo "over:$?:$*"; shift 1 2; echo "many:$?:$*"'
      );
      assert.equal(r.exitCode, 1);
      assert.equal(r.stdout, "bad:2:a b c\nneg:1:a b c\nover:1:a b c\n");
      assert.equal(
        r.stderr,
        "shell: line 1: shift: bad: numeric argument required\n" +
          "shell: line 1: shift: -1: shift count out of range\n" +
          "shell: line 1: shift: too many arguments\n"
      );
    });
  });

  it("18b. shift accepts a count after the option terminator", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec('set -- a b c; shift -- 2; echo "ok:$?:$*"');
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "ok:0:c\n");
      assert.equal(r.stderr, "");
    });
  });

  it("19. set -o and set +o list all shell options in tabular and re-inputtable formats", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec("set -e -o pipefail; set -o; echo '---'; set +o");
      assert.equal(r.exitCode, 0);
      assert.equal(
        r.stdout,
        "allexport\toff\n" +
          "braceexpand\ton\n" +
          "emacs\toff\n" +
          "errexit\ton\n" +
          "hashall\ton\n" +
          "histexpand\toff\n" +
          "history\toff\n" +
          "ignoreeof\toff\n" +
          "interactive-comments\toff\n" +
          "keyword\toff\n" +
          "monitor\toff\n" +
          "noclobber\toff\n" +
          "noexec\toff\n" +
          "noglob\toff\n" +
          "nolog\toff\n" +
          "notify\toff\n" +
          "nounset\toff\n" +
          "onecmd\toff\n" +
          "physical\toff\n" +
          "pipefail\ton\n" +
          "posix\toff\n" +
          "privileged\toff\n" +
          "verbose\toff\n" +
          "vi\toff\n" +
          "xtrace\toff\n" +
          "errtrace\toff\n" +
          "functrace\toff\n" +
          "---\n" +
          "set +o allexport\n" +
          "set -o braceexpand\n" +
          "set +o emacs\n" +
          "set -o errexit\n" +
          "set -o hashall\n" +
          "set +o histexpand\n" +
          "set +o history\n" +
          "set +o ignoreeof\n" +
          "set +o interactive-comments\n" +
          "set +o keyword\n" +
          "set +o monitor\n" +
          "set +o noclobber\n" +
          "set +o noexec\n" +
          "set +o noglob\n" +
          "set +o nolog\n" +
          "set +o notify\n" +
          "set +o nounset\n" +
          "set +o onecmd\n" +
          "set +o physical\n" +
          "set -o pipefail\n" +
          "set +o posix\n" +
          "set +o privileged\n" +
          "set +o verbose\n" +
          "set +o vi\n" +
          "set +o xtrace\n" +
          "set +o errtrace\n" +
          "set +o functrace\n"
      );
      assert.equal(r.stderr, "");
    });
  });

  // Safe Bash tracks posix as a compatibility toggle without native POSIX-mode fatal errors.
  it("20. set accepts posix, validates invalid options, and preserves - vs -- positional replacement", async () => {
    await withE2EHarness(async (h) => {
      const r = await h.exec(
        'set -o unknown_opt; echo "unk:$?"; set -o posix; echo "posix:$?"; set -z; echo "z:$?"; ' +
          'set -- x y; set -; echo "dash:$*"; set --; echo "ddash:$*"'
      );
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "unk:2\nposix:0\nz:1\ndash:x y\nddash:\n");
      assert.equal(
        r.stderr,
        "shell: line 1: set: unknown_opt: invalid option name\n" +
          "set: unsupported shell option; supported forms are +/- a/e/h/u/f/n/B/C/P/x/v/m/b/k/p/t/H/E/T clusters, -- arguments and terminal o with standard shell option names\n"
      );
    });
  });
});
