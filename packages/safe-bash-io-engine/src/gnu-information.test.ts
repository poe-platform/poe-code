import assert from "node:assert/strict";
import { test } from "node:test";
import { gnuInformationSync } from "./gnu-information.js";

test("mktemp information respects POSIX template ordering", () => {
  for (const option of ["--help", "--version", "--h", "-V"]) {
    assert.equal(gnuInformationSync("mktemp", ["a.XXX", option], false, true), undefined);
    assert.equal(gnuInformationSync("mktemp", ["a.XXX", option]), gnuInformationSync("mktemp", [option]));
    assert.equal(gnuInformationSync("mktemp", ["-p", "/dir", option], false, true), gnuInformationSync("mktemp", [option]));
  }
});

test("checksum information respects POSIX operand boundaries", () => {
  // GNU coreutils 9.5 digest.c/getopt_long stops at the first operand in POSIX mode.
  for (const name of ["md5sum", "sha1sum", "sha224sum", "sha256sum", "sha384sum", "sha512sum"]) {
    for (const option of ["--help", "--he", "--version", "--ver"]) {
      const information = gnuInformationSync(name, [option]);
      assert.ok(information);
      for (const operand of ["file", "-"]) {
        assert.equal(gnuInformationSync(name, [operand, option], false, true), undefined);
        assert.equal(gnuInformationSync(name, [operand, option]), information);
        assert.equal(gnuInformationSync(name, ["--", operand, option]), undefined);
      }
      assert.equal(gnuInformationSync(name, ["--bin", option, "file"], false, true), information);
    }
  }
});

test("checksum information accepts unique GNU long-option prefixes", () => {
  // GNU coreutils 9.5 digest.c: getopt_long accepts unique prefixes.
  for (const name of ["md5sum", "sha1sum", "sha224sum", "sha256sum", "sha384sum", "sha512sum"]) {
    for (const [prefix, full] of [["--he", "--help"], ["--ver", "--version"]] as const) {
      const expected = gnuInformationSync(name, [full]);
      assert.ok(expected);
      for (const preceding of [[], ["--bin"], ["--che"]]) {
        assert.equal(gnuInformationSync(name, [...preceding, prefix]), expected);
      }
      for (const preceding of [["--"], ["--t"], ["--unknown"], ["--bin=yes"]]) {
        assert.equal(gnuInformationSync(name, [...preceding, prefix]), undefined);
      }
    }
  }
});

test("mktemp information accepts the supported -t flag without consuming an argument", () => {
  // GNU coreutils 9.5: -t --help and -t --version exit successfully.
  for (const option of ["--help", "--version"]) {
    const information = gnuInformationSync("mktemp", [option]);
    assert.ok(information);
    for (const preceding of [["-t"], ["-dt"], ["-d"]]) {
      assert.equal(gnuInformationSync("mktemp", [...preceding, option]), information);
    }
    for (const preceding of [["-t", "--"], ["-tp"], ["--suffix"]]) {
      assert.equal(gnuInformationSync("mktemp", [...preceding, option]), undefined);
    }
  }
});

test("readlink information scanning stops at the first POSIX operand", () => {
 for (const option of ["--help", "--version"]) {
  const information = gnuInformationSync("readlink", [option]);
  assert.ok(information);
  for (const operand of ["link", "-"]) {
   assert.equal(gnuInformationSync("readlink", [operand, option], false, true), undefined);
   assert.equal(gnuInformationSync("readlink", [operand, option]), information);
   assert.equal(gnuInformationSync("readlink", ["--", operand, option]), undefined);
  }
  assert.equal(gnuInformationSync("readlink", ["-f", option, "link"], false, true), information);
 }
});

test("comm information scanning stops at the first POSIX operand", () => {
  for (const option of ["--help", "--version"]) {
    const information = gnuInformationSync("comm", [option]);
    assert.ok(information);
    for (const operand of ["left", "-"]) {
      assert.equal(gnuInformationSync("comm", [operand, option], false, true), undefined);
      assert.equal(gnuInformationSync("comm", [operand, option]), information);
      assert.equal(gnuInformationSync("comm", ["--", operand, option]), undefined);
    }
    assert.equal(gnuInformationSync("comm", ["--output-delimiter", ":", option], false, true), information);
    assert.equal(gnuInformationSync("comm", ["--output-delimiter", option], false, true), undefined);
  }
});

test("paste information prefixes use the synchronous option scan", () => {
  for (const [args, option] of [
    [["--he"], "--help"],
    [["--vers"], "--version"],
    [["--ser", "--version"], "--version"],
    [["--del=:", "--he"], "--help"],
    [["--del", "--help", "--vers"], "--version"],
  ] as const) {
    assert.equal(gnuInformationSync("paste", args), gnuInformationSync("paste", [option]));
  }
  for (const args of [["--", "--he"], ["--del", "--help"], ["--he=yes", "--version"], ["rows", "--vers"]]) {
    assert.equal(gnuInformationSync("paste", args, false, true), undefined);
  }
});

test("other commands retain their information option rules", () => {
  assert.equal(gnuInformationSync("sort", ["--vers"]), undefined);
  assert.equal(gnuInformationSync("cat", ["--help"]), undefined);
  assert.equal(gnuInformationSync("echo", ["--version"]), undefined);
  assert.equal(gnuInformationSync("echo", ["--version"], true), "echo (safe-bash virtual implementation)\n");
  assert.equal(gnuInformationSync("sort", ["--version-sort", "--version"]), "sort (safe-bash virtual implementation)\n");
  assert.equal(gnuInformationSync("sort", ["-o", "--help"]), undefined);
});

for (const name of ["basename", "dirname"]) {
  test(`${name} information prefixes preserve option and operand boundaries`, () => {
    for (const option of ["--help", "--version"]) {
      const information = gnuInformationSync(name, [option]);
      assert.ok(information);
      for (let length = 3; length <= option.length; length++) {
        const prefix = option.slice(0, length);
        for (const posix of [false, true]) {
          assert.equal(gnuInformationSync(name, [prefix], false, posix), information);
          assert.equal(gnuInformationSync(name, ["--ze", prefix], false, posix), information);
          assert.equal(gnuInformationSync(name, ["--", prefix], false, posix), undefined);
          assert.equal(gnuInformationSync(name, ["dir/file", prefix], false, posix),
            name === "dirname" && !posix ? information : undefined);
          assert.equal(gnuInformationSync(name, [`${prefix}=yes`, option], false, posix), undefined);
          assert.equal(gnuInformationSync(name, ["--unknown", prefix], false, posix), undefined);
          if (name === "basename") {
            assert.equal(gnuInformationSync(name, ["--su", prefix, "dir/file"], false, posix), undefined);
            assert.equal(gnuInformationSync(name, ["--su", ".txt", prefix], false, posix), information);
            assert.equal(gnuInformationSync(name, ["--su=.txt", prefix], false, posix), information);
          }
        }
      }
    }
  });
}

test("fold leaves information and operand parsing to its command", () => {
  for (const args of [["--help"], ["--version"], ["-w2", "--help"], ["a", "--help"], ["--", "--help"], ["--width", "--help"]]) {
    for (const posix of [false, true]) {
      assert.equal(gnuInformationSync("fold", args, false, posix), undefined);
    }
  }
});

for (const name of ["base64", "base32", "basenc"]) {
  test(`${name} information accepts unambiguous long-option prefixes`, () => {
    for (const option of ["--help", "--version"]) {
      const information = gnuInformationSync(name, [option]);
      assert.ok(information);
      for (let length = 3; length <= option.length; length++) {
        const prefix = option.slice(0, length);
        for (const preceding of [[], ["--dec"], ["--ignore-g"], ["-di"]]) {
          assert.equal(gnuInformationSync(name, [...preceding, prefix]), information);
        }
        assert.equal(gnuInformationSync(name, [prefix, "--unknown"]), information);
        for (const args of [["--", prefix], ["--wr", prefix], ["--unknown", prefix],
          ["--dec=yes", prefix], [`${prefix}=yes`, option]]) {
          assert.equal(gnuInformationSync(name, args), undefined);
        }
        if (name === "basenc") {
          assert.equal(gnuInformationSync(name, ["--base64u", prefix]), information);
          assert.equal(gnuInformationSync(name, ["--base58", prefix]), information);
          assert.equal(gnuInformationSync(name, ["--base", prefix]), undefined);
        }
      }
    }
  });
}

for (const name of ["base32", "base64", "basenc"]) {
  test(`${name} information respects POSIX operand ordering`, () => {
    for (const option of ["--help", "--version", "--he", "--ver"]) {
      for (const operand of ["input", "-"]) {
        assert.equal(gnuInformationSync(name, [operand, option], false, true), undefined);
        assert.equal(gnuInformationSync(name, [operand, option]), gnuInformationSync(name, [option]));
      }
      assert.equal(gnuInformationSync(name, [option, "input"], false, true), gnuInformationSync(name, [option]));
    }
  });
}

for (const name of ["base64", "base32", "basenc"]) {
  test(`${name} defers information after wrap to the validating parser`, () => {
    for (const args of [["-wno", "--help"], ["--wr=no", "--ver"], ["--wrap", "0", "--help"], ["-diw0", "--version"]]) {
      assert.equal(gnuInformationSync(name, args), undefined);
    }
    assert.equal(gnuInformationSync(name, ["--version", "-wno"]), gnuInformationSync(name, ["--version"]));
  });
}

test("chmod information stops at POSIX operands", () => {
  for (const option of ["--help", "--version", "--he"]) {
    const information = gnuInformationSync("chmod", [option]);
    assert.ok(information);
    for (const preceding of [["u+x"], ["u+x", "file"], ["-w", "file"], ["--ref", "reference", "file"]]) {
      assert.equal(gnuInformationSync("chmod", [...preceding, option], false, true), undefined);
      assert.equal(gnuInformationSync("chmod", [...preceding, option]), information);
    }
    assert.equal(gnuInformationSync("chmod", [option, "u+x", "file"], false, true), information);
    assert.equal(gnuInformationSync("chmod", ["--", "u+x", "file", option]), undefined);
    assert.equal(gnuInformationSync("chmod", ["--ref", "reference", option], false, true), information);
  }
});

test("chmod information recognizes root controls, minus modes, and required reference values", () => {
  for (const option of ["--help", "--version"]) {
    const information = gnuInformationSync("chmod", [option]);
    assert.ok(information);
    for (const preceding of [["--preserve-root"], ["--preserve-ro"], ["--no-preserve-ro"],
      ["-r"], ["-w,+x"], ["-002"], ["-HLPh"], ["--no-deref"], ["--ref", "-r"], ["--ref", "--"], ["--ref=-r"]]) {
      assert.equal(gnuInformationSync("chmod", [...preceding, option]), information, preceding.join(" "));
    }
    for (const preceding of [["--"], ["--ref"], ["--reference"], ["--re"], ["--no"], ["--unknown"], ["--preserve-ro=yes"]]) {
      assert.equal(gnuInformationSync("chmod", [...preceding, option]), undefined, preceding.join(" "));
    }
  }
});

test("expand leaves ordered tab validation and information to its command", () => {
  for (const args of [["--help"], ["--version"], ["--he"], ["-4", "--help"], ["-t", "bad", "--help"]]) {
    assert.equal(gnuInformationSync("expand", args), undefined);
  }
});

test("nl information accepts unique prefixes while preserving argument boundaries", () => {
  // GNU coreutils 9.10 accepts unique long-option prefixes, including --hel and --vers.
  for (const option of ["--help", "--version"]) {
    const information = gnuInformationSync("nl", [option]);
    assert.ok(information);
    for (const prefix of option === "--help" ? ["--hel", option] : ["--v", "--vers", option]) {
      for (const preceding of [[], ["--body=a"], ["--body", "a"], ["--no-r"], ["-ba"]]) {
        assert.equal(gnuInformationSync("nl", [...preceding, prefix]), information);
      }
      for (const preceding of [["--"], ["--h"], ["--he"], ["--number"], ["--unknown"], ["--number-s"], ["--no-r=yes"]]) {
        assert.equal(gnuInformationSync("nl", [...preceding, prefix]), undefined);
      }
      assert.equal(gnuInformationSync("nl", [`${prefix}=yes`, option]), undefined);
    }
  }
  assert.equal(gnuInformationSync("nl", ["--number-s", "--help", "--vers"]),
    "nl (safe-bash virtual implementation)\n");
});


test("paste help explains GNU input defaults and option semantics", () => {
  // Recorded from GNU coreutils 9.5 paste.c; retain Safe Bash's branding.
  assert.equal(gnuInformationSync("paste", ["--help"]), `Usage: paste [OPTION]... [FILE]...
Write lines consisting of the sequentially corresponding lines from
each FILE, separated by TABs, to standard output.

With no FILE, or when FILE is -, read standard input.

Mandatory arguments to long options are mandatory for short options too.
  -d, --delimiters=LIST   reuse characters from LIST instead of TABs
  -s, --serial            paste one file at a time instead of in parallel
  -z, --zero-terminated    line delimiter is NUL, not newline
      --help        display this help and exit
      --version     display implementation information and exit

This is the safe-bash virtual implementation; filesystem operations require backend capabilities.
`);
  assert.equal(gnuInformationSync("paste", ["--version"]), "paste (safe-bash virtual implementation)\n");
});

test("realpath information stops at the first POSIX operand", () => {
 for (const option of ["--help", "--hel", "--version", "--vers"]) {
  const information = gnuInformationSync("realpath", [option]);
  assert.ok(information);
  for (const operand of [".", "-"]) {
   assert.equal(gnuInformationSync("realpath", [operand, option], false, true), undefined);
   assert.equal(gnuInformationSync("realpath", [operand, option]), information);
   assert.equal(gnuInformationSync("realpath", ["--", operand, option]), undefined);
  }
  assert.equal(gnuInformationSync("realpath", ["-z", "--relative-to", "/work", option], false, true), information);
  assert.equal(gnuInformationSync("realpath", ["--relative-to", option], false, true), undefined);
 }
});

test("realpath information recognizes its complete option set and unique prefixes", () => {
 for (const option of ["--help", "--version"]) {
  const expected = gnuInformationSync("realpath", [option]);
  assert.ok(expected);
  for (const preceding of [["-ELPq"], ["--logical"], ["--relative-t=/work"], ["--relative-b", "/work"]]) {
   assert.equal(gnuInformationSync("realpath", [...preceding, option]), expected);
  }
  assert.equal(gnuInformationSync("realpath", [option.slice(0, -1)]), expected);
  for (const preceding of [["--relative=/work"], ["--relative-to"], ["--"], ["--quiet=yes"]]) {
   assert.equal(gnuInformationSync("realpath", [...preceding, option]), undefined);
  }
 }
});

// GNU coreutils 9.4 seq stops option parsing at the first operand.
test("seq information accepts prefixes before operands and respects option arguments", () => {
  for (const option of ["--help", "--version"]) {
    const expected = gnuInformationSync("seq", [option]);
    assert.ok(expected);
    for (const prefix of [option.slice(0, 3), option.slice(0, -1), option]) {
      for (const preceding of [[], ["-w"], ["--equ"], ["--sep", ":"], ["-s", "--help"], ["--for=%g"]]) {
        assert.equal(gnuInformationSync("seq", [...preceding, prefix]), expected);
      }
      for (const preceding of [["--"], ["--sep"], ["-f"], ["--unknown"], ["--equal-width=yes"]]) {
        assert.equal(gnuInformationSync("seq", [...preceding, prefix]), undefined);
      }
    }
  }
});

test("seq information stops at numeric and nonnumeric operands", () => {
  for (const operand of ["2", "-2", ".5", "-.5", "-", "invalid"]) {
    for (const option of ["--help", "--version", "--he", "--ver"]) {
      assert.equal(gnuInformationSync("seq", [operand, option]), undefined);
    }
  }
});

test("basenc help lists Base58", () => {
  assert.ok(gnuInformationSync("basenc", ["--help"])!.includes("--base58"));
});

test("join help describes byte ordering and locale-aware collation", () => {
  const help = gnuInformationSync("join", ["--help"])!;
  assert.ok(help.includes("C/POSIX and C.UTF-8 use byte ordering"));
  assert.ok(help.includes("other supported locales use locale-aware collation"));
  assert.ok(help.includes("LC_ALL, LC_COLLATE, then LANG"));
  assert.ok(help.includes("--ignore-case uses case-folded byte ordering"));
});

test("join defers operands before information to its parser", () => {
  for (const option of ["--help", "--version", "--hel", "--v"]) {
    for (const operands of [["left"], ["-"], ["left", "right", "third"]]) {
      assert.equal(gnuInformationSync("join", [...operands, option]), undefined);
      assert.equal(gnuInformationSync("join", [option, ...operands]), gnuInformationSync("join", [option]));
    }
  }
});
