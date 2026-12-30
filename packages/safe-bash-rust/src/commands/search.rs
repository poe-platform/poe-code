mod awk_record;
mod expr_bre;
mod fd_glob;
mod grep_stream;
mod rg_ignore;
mod rg_stream;
mod rg_types;
mod zgrep;
use fd_glob::{FdGlob, GlobSyntax, IgnoreFile, RuleError};
mod mdq_class;
mod mdq_classes;
mod office_regex;
#[cfg(test)]
mod pcre_tests;
use super::{ChildIo, ChildRun, CommandInput, CommandWriter};
use crate::shell::builtins::BuiltinOutcome;
use crate::shell::expand::{glob_match, glob_match_full};
use crate::vfs::fuse::{FuseDirectoryEntry, FuseFileSystem, FuseStat, milliseconds_to_nanoseconds};
use crate::vfs::fuse_runtime::{
    FuseOutputStream, FuseReadDirectoryOptions, OpenFuseOutputOptions, read_fuse_directory,
    resolve_fuse_path, run_fuse_future,
};
use crate::vfs::path::absolute_operand;
use crate::vfs::{
    VfsEntryKind, basename_posix_path, bytes_to_stream_string, resolve_posix_path, stream_byte_len,
    stream_string_to_bytes,
};
use crate::{ExecutionBudget, ShellLimits};
pub(super) use expr_bre::expr_match;
use std::collections::BTreeMap;

pub fn try_run_search_command<F>(
    cmd: &str,
    args: &[String],
    stdin: &str,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    mut exec_sub: F,
) -> Option<BuiltinOutcome>
where
    F: FnMut(&[String], &str, &mut String, &mut BTreeMap<String, String>) -> BuiltinOutcome,
{
    try_run_search_command_with_input(
        cmd,
        args,
        CommandInput {
            text: &mut stdin.to_owned(),
            file: None,
        },
        cwd,
        env,
        fs,
        budget,
        &mut super::capture_write,
        |words, input, cwd, env, io| Ok(io.captured(exec_sub(words, input, cwd, env))),
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn try_run_search_command_with_input<F>(
    cmd: &str,
    args: &[String],
    input: CommandInput,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter<'_>,
    mut exec_sub: F,
) -> Option<BuiltinOutcome>
where
    F: FnMut(
        &[String],
        &mut String,
        &mut String,
        &mut BTreeMap<String, String>,
        ChildIo,
    ) -> ChildRun,
{
    match cmd {
        "grep" | "egrep" | "fgrep" | "rgrep" | "zgrep" => {
            Some(cmd_grep(cmd, args, input, cwd, env, fs, budget, write))
        }
        "zegrep" | "zfgrep" => {
            let flag = if cmd == "zegrep" { "-E" } else { "-F" };
            let args = std::iter::once(flag.to_owned())
                .chain(args.iter().cloned())
                .collect::<Vec<_>>();
            Some(cmd_grep("zgrep", &args, input, cwd, env, fs, budget, write))
        }
        "rg" => Some(cmd_rg(args, input, cwd, env, fs, budget, write)),
        "find" => Some(cmd_find(
            args,
            input,
            cwd,
            env,
            fs,
            budget,
            write,
            &mut |words, stdin, cwd, env| {
                exec_sub(
                    words,
                    stdin,
                    cwd,
                    env,
                    ChildIo::Inherit { stderr_before: "" },
                )
            },
        )),
        "fd" => Some(cmd_fd(args, cwd, fs, budget, write, &mut |words, cwd| {
            exec_sub(
                words,
                &mut String::new(),
                cwd,
                env,
                ChildIo::Inherit { stderr_before: "" },
            )
        })),
        "xargs" => Some(cmd_xargs(args, input, cwd, env, fs, budget, &mut exec_sub)),
        "which" => Some(cmd_which(args, cwd, env, fs, budget, |_| false)),
        _ => None,
    }
}

fn ok_out(stdout: &str) -> BuiltinOutcome {
    BuiltinOutcome {
        stdout: stdout.to_string(),
        stderr: String::new(),
        exit_code: 0,
    }
}

pub(crate) fn cmd_which(
    args: &[String],
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    registered: impl Fn(&str) -> bool,
) -> BuiltinOutcome {
    const USAGE: &str = "usage: which [-as] program ...\n";
    let mut show_all = false;
    let mut silent = false;
    let mut names = Vec::new();
    let mut parse_opts = true;
    for a in args {
        if parse_opts && a == "--" {
            parse_opts = false;
            continue;
        }
        if parse_opts && a.starts_with('-') && a.len() > 1 {
            let flags = &a[1..];
            for ch in flags.chars() {
                if ch == 'a' {
                    show_all = true;
                } else if ch == 's' {
                    silent = true;
                } else {
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("which: illegal option -- {ch}\n{USAGE}"),
                        exit_code: 1,
                    };
                }
            }
        } else {
            parse_opts = false;
            names.push(a.clone());
        }
    }
    if names.is_empty() {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: USAGE.to_string(),
            exit_code: 1,
        };
    }
    let path_str = if let Some(p) = env.get("PATH").cloned() {
        p
    } else if env.get("\0path_unset__").map(|v| v == "1").unwrap_or(false) {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 1,
        };
    } else {
        "/bin:/usr/bin".to_string()
    };
    let path_dirs: Vec<&str> = path_str.split(':').collect();

    let mut out = String::new();
    let mut code = 0;
    for name in &names {
        if name.is_empty() {
            code = 1;
            continue;
        }
        let mut found = Vec::new();
        if name.contains('/') {
            if !(name.ends_with('/') || name.ends_with("/.") || name.ends_with("/..")) {
                let full = absolute_operand(cwd, name);
                if is_which_executable(fs, budget, &full, &registered) {
                    found.push(name.clone());
                }
            }
        } else {
            for dir in &path_dirs {
                let search_dir = if dir.is_empty() { "." } else { *dir };
                let candidate = format!("{search_dir}/{name}");
                if candidate.ends_with('/')
                    || candidate.ends_with("/.")
                    || candidate.ends_with("/..")
                {
                    continue;
                }
                let lookup = absolute_operand(cwd, &candidate);
                if is_which_executable(fs, budget, &lookup, &registered) {
                    found.push(candidate);
                    if !show_all {
                        break;
                    }
                }
            }
        }
        if found.is_empty() {
            code = 1;
        } else if !silent {
            for f in found {
                out.push_str(&f);
                out.push('\n');
            }
        }
    }
    BuiltinOutcome {
        stdout: out,
        stderr: String::new(),
        exit_code: code,
    }
}

fn is_which_executable(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    full_path: &str,
    registered: &impl Fn(&str) -> bool,
) -> bool {
    if matches!(full_path, "/tmp/sh" | "/tmp/bash" | "/tmp/zsh") {
        return true;
    }
    for prefix in ["/usr/bin/", "/bin/"] {
        if let Some(cmd) = full_path.strip_prefix(prefix)
            && !cmd.is_empty()
            && !cmd.contains('/')
            && (is_external_command(cmd) || registered(cmd))
        {
            return true;
        }
    }
    super::operand_stat(fs, budget, full_path, true)
        .map(|st| st.metadata)
        .is_ok_and(|st| st.kind == VfsEntryKind::File && st.mode & 0o111 != 0)
}

pub(crate) fn is_external_command(name: &str) -> bool {
    matches!(name, "sh" | "bash" | "zsh")
        || (is_known_command(name) && !is_pure_shell_builtin(name))
}

fn is_pure_shell_builtin(name: &str) -> bool {
    matches!(
        name,
        ":" | "."
            | "source"
            | "cd"
            | "export"
            | "unset"
            | "set"
            | "shift"
            | "local"
            | "declare"
            | "typeset"
            | "readonly"
            | "return"
            | "exit"
            | "break"
            | "continue"
            | "eval"
            | "exec"
            | "type"
            | "command"
            | "compgen"
            | "enable"
            | "builtin"
            | "let"
            | "trap"
            | "getopts"
            | "alias"
            | "unalias"
            | "hash"
            | "umask"
            | "wait"
            | "jobs"
            | "disown"
            | "caller"
            | "read"
            | "[["
            | "shopt"
    )
}

pub(crate) const KNOWN_COMMAND_NAMES: &[&str] = &[
    ":",
    "true",
    "false",
    "pwd",
    "cd",
    "echo",
    "printf",
    "export",
    "unset",
    "test",
    "[",
    "[[",
    "read",
    "set",
    "shift",
    "local",
    "declare",
    "typeset",
    "readonly",
    "return",
    "exit",
    "break",
    "continue",
    "eval",
    "source",
    ".",
    "type",
    "command",
    "builtin",
    "let",
    "trap",
    "getopts",
    "alias",
    "unalias",
    "hash",
    "umask",
    "wait",
    "jobs",
    "cat",
    "head",
    "tail",
    "wc",
    "sort",
    "uniq",
    "cut",
    "tr",
    "nl",
    "tac",
    "rev",
    "paste",
    "comm",
    "tsort",
    "truncate",
    "expand",
    "unexpand",
    "tee",
    "sponge",
    "seq",
    "yes",
    "basename",
    "dirname",
    "env",
    "printenv",
    "envsubst",
    "expr",
    "bc",
    "numfmt",
    "uname",
    "whoami",
    "hostname",
    "nproc",
    "id",
    "sleep",
    "factor",
    "fold",
    "fmt",
    "column",
    "shuf",
    "split",
    "ls",
    "mkdir",
    "trash-put",
    "trash-list",
    "trash-restore",
    "rmdir",
    "rm",
    "cp",
    "mv",
    "touch",
    "ln",
    "readlink",
    "realpath",
    "chmod",
    "stat",
    "du",
    "df",
    "mktemp",
    "tree",
    "file",
    "grep",
    "zgrep",
    "zegrep",
    "zfgrep",
    "egrep",
    "fgrep",
    "rgrep",
    "wdiff",
    "openssl",
    "gpg",
    #[cfg(not(target_arch = "wasm32"))]
    "git",
    "node",
    "mdq",
    "rg",
    "find",
    "fd",
    "xargs",
    "which",
    "sed",
    "awk",
    "diff",
    "zdiff",
    "patch",
    "apply_patch",
    "apply-patch",
    "cmp",
    "zcmp",
    "jq",
    "yq",
    "join",
    "getopt",
    "dos2unix",
    "unix2dos",
    "timeout",
    "stdbuf",
    "col",
    "colrm",
    "typst",
    "fc-scan",
    "disown",
    "kill",
    "csvcut",
    "csvgrep",
    "csvstat",
    "csvsort",
    "csvstack",
    "csvjoin",
    "csvjson",
    "in2csv",
    "csvformat",
    "csvlook",
    "csvsql",
    "sql2csv",
    "csvclean",
    "xq",
    "xan",
    "xmllint",
    "htmlq",
    "unrtf",
    "pandoc",
    "ssconvert",
    "ast-grep",
    "sg",
    "caller",
    "sqlite3",
    "duckdb",
    "tar",
    "gzip",
    "gunzip",
    "zcat",
    "bzip2",
    "bunzip2",
    "bzcat",
    "xz",
    "unxz",
    "xzcat",
    "lzma",
    "unlzma",
    "lzcat",
    "zstd",
    "unzstd",
    "zstdcat",
    "zip",
    "unzip",
    "7zz",
    "7z",
    "sha256sum",
    "sha224sum",
    "sha384sum",
    "sha512sum",
    "sha1sum",
    "md5sum",
    "cksum",
    "base64",
    "base32",
    "basenc",
    "xxd",
    "strings",
    "od",
    "hexdump",
    "hd",
    "iconv",
    "csplit",
    "pr",
    "date",
    "cal",
    "getconf",
    "locale",
    "less",
    "more",
    "zless",
    "zmore",
    "pathchk",
    "dd",
    "install",
    "gawk",
    "mawk",
    "diff3",
    "html-to-markdown",
    "mmdc",
    "sha256",
    "sha224",
    "sha384",
    "sha512",
    "sha1",
    "md5",
    "b2sum",
    "blake2b",
    "ffmpeg",
    "ffprobe",
    "soffice",
    "libreoffice",
    "wkhtmltopdf",
    "pdfunite",
    "pdfseparate",
    "qpdf",
    "pdftk",
    "pdfinfo",
    "pdffonts",
    "pdfdetach",
    "pdftotext",
    "pdftohtml",
    "pdftoppm",
    "mutool",
    "pdftocairo",
    "pdfimages",
    "diffpdf",
    "pdfdiff",
    "svgo",
    "rsvg-convert",
    "sox",
    "soxi",
    "qrencode",
    "ssh",
    "ssh-keygen",
    "magick",
    "convert",
    "mogrify",
    "composite",
    "montage",
    "compare",
    "sips",
    "jpegtran",
    "vips",
    "exiftool",
    "identify",
    "csvpy",
    "dot",
    "gh",
    "ncal",
    "neato",
    "op",
    "tomlq",
    "compgen",
    "enable",
];

pub fn is_known_command(name: &str) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    if matches!(name, "python" | "python3" | "ruby") {
        return true;
    }
    KNOWN_COMMAND_NAMES.contains(&name)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RxSearch {
    Longest,
    AwkRecord,
    JqLongest,
    Expr,
    BytewiseLongest,
    First,
    Re2,
    Mdq {
        continuation: usize,
        trailing_start: usize,
    },
    Rg {
        empty_pattern: bool,
        binary_text: bool,
        word_assertions: bool,
    },
}

// A required leading run whose members are all single-byte characters.
#[derive(Clone)]
struct AsciiRun {
    members: [bool; 128],
    min: usize,
}

impl AsciiRun {
    fn from_token(t: &RxToken) -> Option<Self> {
        (matches!(t.case, RxCase::Sensitive | RxCase::Ascii)
            && (matches!(t.atom, RxAtom::Digit(false) | RxAtom::Space(false) | RxAtom::Word(false))
                || matches!(&t.atom, RxAtom::Class { negate: false, chars } if chars.iter().all(|(_, end)| end.is_ascii()))))
            .then(|| Self { members: std::array::from_fn(|i| matches_char(t, char::from(i as u8), false)), min: t.min })
    }

    // Repeated bytes surrounding a literal separator may be skipped only
    // when no adjacent run could consume them instead.
    fn padding(tokens: &[RxToken]) -> (Option<(Self, usize)>, &[RxToken]) {
        if let Some((t, tail)) = tokens.split_first()
            && (t.min != 1 || t.max != Some(1))
            && let Some(run) = Self::from_token(t).or_else(|| {
                let RxAtom::Char(c) = t.atom else { return None };
                (c.is_ascii() && matches!(t.case, RxCase::Sensitive | RxCase::Ascii)).then(|| {
                    Self {
                        members: std::array::from_fn(|i| {
                            matches_char(t, char::from(i as u8), false)
                        }),
                        min: t.min,
                    }
                })
            })
        {
            (Some((run, t.max.unwrap_or(usize::MAX))), tail)
        } else {
            (None, tokens)
        }
    }

    fn overlaps(&self, other: &Self) -> bool {
        (0..128).any(|i| self.members[i] && other.members[i])
    }

    fn contains(&self, b: u8) -> bool {
        self.members.get(usize::from(b)) == Some(&true)
    }

    fn first(&self, mut text: &[u8]) -> Option<usize> {
        let len = text.len();
        while text.len() >= self.min {
            let i = text.iter().position(|&b| self.contains(b))?;
            text = &text[i..];
            if text.len() < self.min {
                return None;
            }
            match text[1..self.min].iter().position(|&b| !self.contains(b)) {
                None => return Some(len - text.len()),
                Some(stop) => text = &text[stop + 2..],
            }
        }
        None
    }
}

// Two nonempty ASCII runs with a literal between them (possibly empty).
// The separator cannot start inside the left run, so each maximal left run
// has exactly one possible split. No regex backtracking is needed.
#[derive(Clone)]
struct SeparatedRuns {
    complete: bool,
    left: AsciiRun,
    left_max: usize,
    left_head: Option<AsciiRun>,
    before_separator: Option<(AsciiRun, usize)>,
    separator: Vec<u8>,
    after_separator: Option<(AsciiRun, usize)>,
    suffix: Vec<u8>,
    literal_ends: Vec<Vec<u8>>,
    right: Option<AsciiRun>,
    right_tail: Option<AsciiRun>,
    right_max: usize,
    right_lazy: bool,
}

impl SeparatedRuns {
    fn new(parsed: &[ParsedRegex]) -> Option<Self> {
        let [p] = parsed else { return None };
        let [branch] = p.root.as_slice() else {
            return None;
        };
        // Leading word assertions do not consume input; the VM verifies
        // them at each candidate, including starts inside a longer run.
        let leading_assertions = branch
            .iter()
            .take_while(|t| {
                matches!(
                    t.atom,
                    RxAtom::WordBoundary(_) | RxAtom::MdqBoundary(_) | RxAtom::WordStart | RxAtom::WordEnd
                )
            })
            .count();
        let (first, tail) = branch[leading_assertions..].split_first()?;
        let mut left = AsciiRun::from_token(first)?;
        if left.min == 0 {
            return None;
        }
        // For [head][body]*, scan the body backwards from the separator
        // and discard leading body-only bytes (e.g. digits in 123foo.bar).
        let mut left_max = first.max.unwrap_or(usize::MAX);
        let mut left_head = None;
        let mut tail = tail;
        if first.min == 1
            && first.max == Some(1)
            && let Some((next, remaining)) = tail.split_first()
            && next.min == 0
            && next.max.is_none()
            && !remaining.is_empty()
            && let Some(mut body) = AsciiRun::from_token(next)
            && (0..128).all(|i| !left.members[i] || body.members[i])
        {
            body.min = 1;
            left_head = Some(std::mem::replace(&mut left, body));
            left_max = usize::MAX;
            tail = remaining;
        }
        // A mandatory group at the start of the tail can supply a required
        // prefix too. Leave the complete match and its captures to the VM.
        let grouped = matches!(tail.first()?.atom, RxAtom::Group { .. });
        let tail = if grouped {
            let token = &tail[0];
            let RxAtom::Group {
                index,
                kind: RxGroup::Plain | RxGroup::Capture(_),
                ..
            } = token.atom
            else {
                return None;
            };
            if token.min == 0 {
                return None;
            }
            let [only] = p.groups[index].as_slice() else {
                return None;
            };
            only.as_slice()
        } else {
            tail
        };
        let (before_separator, unpadded) = AsciiRun::padding(tail);
        let n = unpadded
            .iter()
            .take_while(|t| matches!(t.atom, RxAtom::Char(_)) && t.min == 1 && t.max == Some(1))
            .count();
        // Without a literal, preserve the ordinary adjacent-class path.
        let (before_separator, middle, rest) = if n == 0 {
            (None, &tail[..0], tail)
        } else {
            (before_separator, &unpadded[..n], &unpadded[n..])
        };
        let literal = |tokens: &[RxToken]| {
            tokens
                .iter()
                .map(|t| match t {
                    RxToken {
                        atom: RxAtom::Char(c),
                        min: 1,
                        max: Some(1),
                        case,
                        ..
                    } if c.is_ascii()
                        && (*case == RxCase::Sensitive
                            || *case == RxCase::Ascii && !c.is_ascii_alphabetic()) =>
                    {
                        Some(*c as u8)
                    }
                    _ => None,
                })
                .collect::<Option<Vec<u8>>>()
        };
        let separator = literal(middle)?;
        // After a literal separator the operand may itself be a literal, or
        // a required group of literals. A grouped hit is only a candidate:
        // the VM still chooses the branch, repeat count and capture spans.
        let (pad, operand) = AsciiRun::padding(rest);
        let mut literal_ends = Vec::new();
        let mut literal_complete = false;
        if !separator.is_empty() && !operand.is_empty() {
            let end_len = operand
                .iter()
                .take_while(|t| matches!(t.atom, RxAtom::Char(_)) && t.min == 1 && t.max == Some(1))
                .count();
            if end_len != 0
                && let Some(end) = literal(&operand[..end_len])
            {
                literal_ends.push(end);
                literal_complete = !grouped && end_len == operand.len();
            } else if let RxAtom::Group {
                index,
                kind: RxGroup::Plain | RxGroup::Capture(_),
                ..
            } = operand[0].atom
                && operand[0].min > 0
            {
                for branch in &p.groups[index] {
                    let Some(end) = literal(branch).filter(|s| !s.is_empty()) else {
                        literal_ends.clear();
                        break;
                    };
                    literal_ends.push(end);
                }
            }
        }
        let (after_separator, rest) = if !literal_ends.is_empty() {
            if pad
                .as_ref()
                .is_some_and(|(run, _)| literal_ends.iter().any(|s| run.contains(s[0])))
            {
                return None;
            }
            (pad, &rest[..0])
        } else if !separator.is_empty()
            && operand
                .first()
                .is_some_and(|t| t.min != 0 && AsciiRun::from_token(t).is_some())
        {
            (pad, operand)
        } else {
            (None, rest)
        };
        let right = if let Some(last) = rest.first() {
            Some(AsciiRun::from_token(last).filter(|r| r.min != 0)?)
        } else {
            None
        };
        if right.is_none() && separator.is_empty() {
            return None;
        }
        if let Some(&b) = separator.first() {
            if left.contains(b)
                || before_separator
                    .as_ref()
                    .is_some_and(|(p, _)| p.contains(b) || p.overlaps(&left))
                || after_separator
                    .as_ref()
                    .is_some_and(|(p, _)| right.as_ref().is_some_and(|r| p.overlaps(r)))
            {
                return None;
            }
        } else if left_head.is_some()
            || (0..128).any(|i| left.members[i] && right.as_ref().unwrap().members[i])
        {
            return None;
        }
        let right_tail = match rest {
            [head, body, ..]
                if !grouped
                    && head.min == 1
                    && head.max == Some(1)
                    && body.min == 0
                    && body.max.is_none()
                    && !body.lazy =>
            {
                AsciiRun::from_token(body)
            }
            _ => None,
        };
        let trailing = &rest[usize::from(right.is_some()) + usize::from(right_tail.is_some())..];
        let suffix = (!grouped).then(|| literal(trailing)).flatten().filter(|s| {
            // A delimiter outside the final class fixes the end of that run.
            // For a lazy run or an overlapping delimiter, the VM chooses the split.
            s.first().is_none_or(|&b| {
                !rest[0].lazy && !right_tail.as_ref().or(right.as_ref()).unwrap().contains(b)
            })
        });
        let complete = leading_assertions == 0
            && if literal_ends.is_empty() {
                suffix.is_some()
            } else {
                literal_complete
            };
        Some(Self {
            complete,
            literal_ends,
            left,
            left_max,
            left_head,
            before_separator,
            separator,
            after_separator,
            right,
            right_tail,
            suffix: suffix.unwrap_or_default(),
            right_max: rest.first().and_then(|t| t.max).unwrap_or(usize::MAX),
            right_lazy: rest.first().is_some_and(|t| t.lazy),
        })
    }

    fn find(&self, text: &[u8], mut from: usize, first_match: bool) -> Option<(usize, usize)> {
        while from < text.len() {
            let (start, split, rest) = if !self.separator.is_empty() {
                let split = from + find_binary_literal(&text[from..], &self.separator)?;
                let previous = from;
                // A separator may overlap another candidate; its first byte is
                // outside the left class, so no later match can start before it.
                from = split + 1;
                let mut left_end = split;
                if let Some((pad, max)) = &self.before_separator {
                    let count = text[previous..split]
                        .iter()
                        .rev()
                        .take(*max)
                        .take_while(|&&b| pad.contains(b))
                        .count();
                    if count < pad.min {
                        continue;
                    }
                    left_end -= count;
                }
                let width = text[previous..left_end]
                    .iter()
                    .rev()
                    .take(self.left_max)
                    .take_while(|&&b| self.left.contains(b))
                    .count();
                if width < self.left.min {
                    continue;
                }
                let mut start = left_end - width;
                if let Some(head) = &self.left_head {
                    let Some(offset) = text[start..left_end].iter().position(|&b| head.contains(b))
                    else {
                        continue;
                    };
                    start += offset;
                }
                (start, split, &text[split + self.separator.len()..])
            } else {
                let start = from + self.left.first(&text[from..])?;
                let required = start + self.left.min;
                let split = required
                    + text[required..]
                        .iter()
                        .take_while(|&&b| self.left.contains(b))
                        .count();
                from = split;
                (
                    start.max(split.saturating_sub(self.left_max)),
                    split,
                    &text[split..],
                )
            };
            let mut after_separator = split + self.separator.len();
            let mut rest = rest;
            if let Some((pad, max)) = &self.after_separator {
                let count = rest
                    .iter()
                    .take(*max)
                    .take_while(|&&b| pad.contains(b))
                    .count();
                if count < pad.min {
                    continue;
                }
                after_separator += count;
                rest = &rest[count..];
            }
            let Some(right) = &self.right else {
                if self.literal_ends.is_empty() {
                    return Some((start, after_separator));
                }
                if let Some(end) = self.literal_ends.iter().find(|s| rest.starts_with(s)) {
                    return Some((start, after_separator + end.len()));
                }
                continue;
            };
            let Some(required) = rest.get(..right.min) else {
                continue;
            };
            if !required.iter().all(|&b| right.contains(b)) {
                continue;
            }
            let mut width = right.min;
            if !(first_match && self.right_lazy) {
                width += rest[width..self.right_max.min(rest.len())]
                    .iter()
                    .take_while(|&&b| right.contains(b))
                    .count();
            }
            if let Some(tail) = &self.right_tail {
                width += rest[width..]
                    .iter()
                    .take_while(|&&b| tail.contains(b))
                    .count();
            }
            if rest[width..].starts_with(&self.suffix) {
                return Some((start, after_separator + width + self.suffix.len()));
            }
        }
        None
    }
}

#[derive(Clone)]
pub struct ZeroRegex {
    budget: Option<ExecutionBudget>,
    separated_runs: Option<SeparatedRuns>,
    class_run: Option<AsciiRun>,
    required_literals: Vec<String>,
    fold_required_literals: bool,
    needles_at_start: bool,
    anchored_prefix: Vec<u8>,
    literal: Option<Vec<u8>>,
    ascii_folded_literal: Option<String>,
    branches: Vec<RxProgram>,
    pub(super) capture_names: Vec<(String, usize)>,
    ignore_case: bool,
    word_regexp: bool,
    unicode_word_regexp: bool,
    match_invalid_utf8: bool,
    anchored: bool,
    search: RxSearch,
}

// Find a nonempty literal without decoding the subject.
fn find_binary_literal(subject: &[u8], needle: &[u8]) -> Option<usize> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        unsafe extern "C" {
            fn memmem(text: *const u8, bytes: usize, pattern: *const u8, len: usize) -> *const u8;
        }
        // Both slices live through the call. A non-null result is within subject.
        let hit = unsafe {
            memmem(
                subject.as_ptr(),
                subject.len(),
                needle.as_ptr(),
                needle.len(),
            )
        };
        (!hit.is_null()).then(|| unsafe { hit.offset_from(subject.as_ptr()) as usize })
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    subject.windows(needle.len()).position(|w| w == needle)
}

impl ZeroRegex {
    pub fn new(
        patterns: Vec<String>,
        ignore_case: bool,
        fixed_strings: bool,
        word_regexp: bool,
        line_regexp: bool,
    ) -> Self {
        Self::from_branches(
            patterns.iter().map(|p| {
                parse_rx_branches(p, fixed_strings, RxDialect::Auto)
                    .expect("permissive regex parser")
            }),
            ignore_case,
            word_regexp,
            line_regexp,
        )
    }

    pub(super) fn sed(pattern: &str, ignore_case: bool, multiline: Option<char>, bytewise: bool) -> Result<Self, String> {
        let utf8 = crate::vfs::stream_utf8(pattern);
        let invalid_utf8 = utf8.is_err();
        let source = if bytewise {
            stream_string_to_bytes(pattern)
                .into_iter()
                .map(char::from)
                .collect()
        } else {
            utf8.unwrap_or_else(|_| pattern.into()).into_owned()
        };
        let branches = parse_rx_branches(&source, false, RxDialect::Sed { ignore_case, multiline, bytewise })
            .map_err(|err| err.message)?;
        let mut rx = Self::from_branches([branches], ignore_case, false, false);
        if bytewise {
            rx.search = RxSearch::BytewiseLongest;
            if rx.literal.as_ref().is_some_and(|literal| !literal.is_ascii()) {
                rx.literal = None;
            }
        } else if invalid_utf8 && let Some(literal) = &mut rx.literal {
            // The parser retains stream markers for invalid pattern bytes.
            // Literal matching must compare the original bytes, not the markers.
            *literal = stream_string_to_bytes(std::str::from_utf8(literal).unwrap());
        }
        Ok(rx)
    }

    pub(super) fn extended(pattern: &str, ignore_case: bool) -> Result<Self, String> {
        let branches = parse_rx_branches(pattern, false, RxDialect::SedExtended { ignore_case })
            .map_err(|err| err.message)?;
        Ok(Self::from_branches([branches], false, false, false))
    }

    pub(super) fn csplit(pattern: &str, bytewise: bool) -> Result<Self, String> {
        let source = if bytewise {
            crate::vfs::stream_string_to_bytes(pattern)
                .into_iter()
                .map(char::from)
                .collect()
        } else {
            crate::vfs::stream_utf8(pattern)
                .map_err(|_| "Invalid regular expression")?
                .into_owned()
        };
        let (ere, _) =
            super::text::sed_pattern(&source, super::text::PatternSyntax::GnuBasic, true, false)?;
        let branches =
            parse_rx_branches(&ere, false, RxDialect::Csplit { bytewise }).map_err(|err| err.message)?;
        let mut rx = Self::from_branches([branches], false, false, false);
        if bytewise {
            rx.search = RxSearch::BytewiseLongest;
            // The literal shortcut searches encoded UTF-8, not individual byte values.
            if rx
                .literal
                .as_ref()
                .is_some_and(|literal| !literal.is_ascii())
            {
                rx.literal = None;
            }
        }
        Ok(rx)
    }

    pub(super) fn mdq(pattern: &str) -> Result<Self, RxParseError> {
        let branches = parse_rx_branches(pattern, false, RxDialect::Mdq)?;
        let mut rx = Self::from_branches([branches], false, false, false);
        rx.search = RxSearch::Mdq {
            continuation: 0,
            trailing_start: 0,
        };
        Ok(rx)
    }

    pub(super) fn awk(pattern: &str, ignore_case: bool) -> Self {
        let branches =
            parse_rx_branches(pattern, false, RxDialect::Awk).expect("permissive awk regex parser");
        Self::from_branches([branches], ignore_case, false, false)
    }

    pub(super) fn csvgrep(pattern: &str, budget: &ExecutionBudget) -> Result<Self, String> {
        let branches =
            parse_rx_branches(pattern, false, RxDialect::Csvgrep).map_err(|err| err.message)?;
        let mut rx = Self::from_branches([branches], false, false, false);
        rx.search = RxSearch::First;
        rx.budget = Some(budget.clone());
        Ok(rx)
    }

    pub(super) fn yq(pattern: &str) -> Result<Self, String> {
        parse_rx_branches(pattern, false, RxDialect::Yq)
            .map(Self::from_re2_branches)
            .map_err(|err| err.message)
    }

    fn from_re2_branches(mut parsed: ParsedRegex) -> Self {
        // Like Go regexp/syntax (issue 46123), compile a nullable star as an
        // optional plus, so the initial empty path and loop continuation
        // keep distinct priorities.
        let count = parsed.groups.len();
        for index in 0..=count {
            let mut branches = std::mem::take(if index == count {
                &mut parsed.root
            } else {
                &mut parsed.groups[index]
            });
            for token in branches.iter_mut().flatten() {
                if token.min == 0
                    && token.max.is_none()
                    && matches!(token.atom, RxAtom::Group { nullable: true, .. })
                {
                    let mut plus = token.clone();
                    plus.min = 1;
                    token.atom = parsed.close_group(vec![vec![plus]], RxGroup::Plain);
                    token.max = Some(1);
                }
            }
            if index == count {
                parsed.root = branches;
            } else {
                parsed.groups[index] = branches;
            }
        }
        let mut rx = Self::from_branches([parsed], false, false, false);
        rx.search = RxSearch::Re2;
        rx
    }

    pub(super) fn jq(pattern: &str, flags: &str) -> Result<Self, String> {
        let branches = parse_rx_branches(pattern, false, RxDialect::Jq(flags)).map_err(|err| {
            let message = match err.message.as_str() {
                "unterminated bracket expression" => "premature end of char-class",
                "unmatched '(' in regular expression" => "end pattern with unmatched parenthesis",
                "unmatched ')' in regular expression" => "unmatched close parenthesis",
                "unterminated inline regular expression flags" => "end pattern in group",
                "unsupported jq regular expression group" => "undefined group option",
                "quantifier without an expression" => {
                    "target of repeat operator is not specified"
                }
                "reversed character range" => "empty range in char class",
                "trailing backslash in regular expression" => "end pattern at escape",
                "character class cannot be a range endpoint" => "char-class value at end of range",
                message if message.starts_with("unsupported character class '") => "invalid POSIX bracket type",
                other => other,
            };
            format!("Regex failure: {message}")
        })?;
        let mut rx = Self::from_branches([branches], false, false, false);
        rx.search = if flags.contains('l') {
            RxSearch::JqLongest
        } else {
            RxSearch::First
        };
        rx.branches[0].nonempty = flags.contains('n');
        rx.branches[0].reject_open_backrefs = true;
        Ok(rx)
    }

    fn for_search(
        parsed: Vec<ParsedRegex>,
        ignore_case: bool,
        word_regexp: bool,
        line_regexp: bool,
        bytewise: bool,
    ) -> Self {
        // Each branch needs a literal somewhere in the match. It is also a
        // candidate start only if every path reaches it without consuming input.
        // Walk the parser's flat group table without recursion or expanding products.
        let mut at_start = true;
        let mut needles = Vec::new();
        'patterns: for pattern in &parsed {
            let mut pending: Vec<_> = pattern.root.iter().collect();
            'branches: while let Some(seq) = pending.pop() {
                for (i, token) in seq.iter().enumerate() {
                    if matches!(
                        token.atom,
                        RxAtom::Begin
                            | RxAtom::LineBegin(_)
                            | RxAtom::WordBoundary(_)
                            | RxAtom::MdqBoundary(_)
                            | RxAtom::WordStart
                            | RxAtom::WordEnd
                    ) {
                        continue;
                    }
                    if token.min > 0 {
                        if let RxAtom::Group {
                            index,
                            kind: RxGroup::Plain | RxGroup::Capture(_),
                            nullable: false,
                            ..
                        } = token.atom
                        {
                            pending.extend(&pattern.groups[index]);
                            continue 'branches;
                        }
                        let mut literal = String::new();
                        for t in &seq[i..] {
                            let RxAtom::Char(c) = t.atom else { break };
                            if t.min == 0
                                || bytewise && !c.is_ascii()
                                || !(t.case == RxCase::Sensitive
                                    || ignore_case && t.case == RxCase::Ascii)
                            {
                                break;
                            }
                            literal.push(if ignore_case {
                                c.to_ascii_lowercase()
                            } else {
                                c
                            });
                            if t.min != 1 || t.max != Some(1) {
                                break;
                            }
                        }
                        if !literal.is_empty() {
                            needles.push(literal);
                            continue 'branches;
                        }
                    }
                    at_start = false;
                }
                needles.clear();
                break 'patterns;
            }
        }
        let separated = if word_regexp || line_regexp {
            None
        } else {
            SeparatedRuns::new(&parsed)
        };
        let mut rx = Self::from_branches(parsed, false, word_regexp, line_regexp);
        rx.separated_runs = separated;
        // Inspect the compiled first instruction: splits, assertions, optional
        // tokens and scoped Unicode folds must still enter the ordinary matcher.
        if let [program] = rx.branches.as_slice()
            && let Some(RxOp::Atom(t)) = program.ops.first()
        {
            rx.class_run = AsciiRun::from_token(t).filter(|r| r.min != 0);
        }
        if rx.literal.is_none() && rx.ascii_folded_literal.is_none() {
            rx.required_literals = needles;
            rx.needles_at_start = at_start;
            rx.fold_required_literals = ignore_case && !rx.required_literals.is_empty();
        }
        rx
    }

    fn from_branches(
        patterns: impl IntoIterator<Item = ParsedRegex>,
        ignore_case: bool,
        word_regexp: bool,
        line_regexp: bool,
    ) -> Self {
        let mut branches = Vec::new();
        let mut anchored = true;
        let mut capture_names = Vec::new();
        let mut group_offset = 0;
        for alternatives in patterns {
            anchored &= line_regexp
                || alternatives
                    .root
                    .iter()
                    .all(|seq| matches!(seq.first().map(|t| &t.atom), Some(RxAtom::Begin)));
            let mut program = RxProgram::new(alternatives);
            if line_regexp {
                program.ops.push(RxOp::Atom(RxToken {
                    atom: RxAtom::End,
                    case: RxCase::Sensitive,
                    min: 1,
                    max: Some(1),
                    lazy: false,
                }));
            }
            for (name, slot) in std::mem::take(&mut program.names) {
                capture_names.push((name, group_offset + slot));
            }
            group_offset += program.groups;
            branches.push(program);
        }
        let literal: Option<String> = match branches.as_slice() {
            [program] if !ignore_case && !anchored && !program.ops.is_empty() => program
                .ops
                .iter()
                .map(|op| match op {
                    RxOp::Atom(RxToken {
                        atom: RxAtom::Char(c),
                        case: RxCase::Sensitive,
                        min: 1,
                        max: Some(1),
                        ..
                    }) if !word_regexp || c.is_ascii() => Some(*c),
                    _ => None,
                })
                .collect(),
            _ => None,
        };
        let ascii_folded_literal = match branches.as_slice() {
            [program] if literal.is_none() && !anchored && !program.ops.is_empty() => program
                .ops
                .iter()
                .map(|op| match op {
                    RxOp::Atom(RxToken {
                        atom: RxAtom::Char(c),
                        case,
                        min: 1,
                        max: Some(1),
                        ..
                    }) if c.is_ascii()
                        && (matches!(*case, RxCase::Ascii | RxCase::Mdq)
                            || ignore_case && *case == RxCase::Sensitive) =>
                    {
                        Some(c.to_ascii_lowercase())
                    }
                    _ => None,
                })
                .collect(),
            _ => None,
        };
        // Only an unconditional beginning-of-subject assertion qualifies. A line
        // anchor can match past a newline; a split can choose another prefix.
        let mut anchored_prefix = Vec::new();
        if !ignore_case
            && let [program] = branches.as_slice()
            && let [
                RxOp::Atom(RxToken {
                    atom: RxAtom::Begin,
                    min: 1,
                    max: Some(1),
                    ..
                }),
                rest @ ..,
            ] = program.ops.as_slice()
        {
            for op in rest {
                let RxOp::Atom(RxToken {
                    atom: RxAtom::Char(c),
                    case: RxCase::Sensitive,
                    min: 1,
                    max: Some(1),
                    ..
                }) = op
                else {
                    break;
                };
                if !c.is_ascii() {
                    break;
                }
                anchored_prefix.push(*c as u8);
            }
        }
        Self {
            budget: None,
            separated_runs: None,
            class_run: None,
            required_literals: Vec::new(),
            fold_required_literals: false,
            needles_at_start: false,
            anchored_prefix,
            literal: literal.map(String::into_bytes),
            ascii_folded_literal,
            branches,
            capture_names,
            ignore_case,
            word_regexp,
            unicode_word_regexp: false,
            match_invalid_utf8: false,
            anchored,
            search: RxSearch::Longest,
        }
    }

    pub(super) fn replace_count(
        &self,
        text: &str,
        replacement: &str,
        global: bool,
        nth: Option<usize>,
    ) -> (String, usize) {
        let text = crate::vfs::stream_string_to_bytes(text);
        let mut out = Vec::new();
        let mut last_end = 0;
        let mut occurrence = 0;
        let mut replace_count = 0;
        self.scan(&text, replacement.contains('\\'), |s, e, caps| {
            if s == e && s == last_end && occurrence != 0 {
                return true;
            }
            occurrence += 1;
            let matched = &text[s..e];
            out.extend_from_slice(&text[last_end..s]);
            last_end = e;
            if occurrence < nth.unwrap_or(1) {
                out.extend_from_slice(matched);
                return true;
            }
            let expanded = expand_regex_replacement(
                replacement, matched, &text, caps, self.search == RxSearch::BytewiseLongest,
            );
            out.extend_from_slice(&crate::vfs::stream_string_to_bytes(&expanded));
            replace_count += 1;
            global
        });
        out.extend_from_slice(&text[last_end..]);
        (crate::vfs::bytes_to_stream_string(&out), replace_count)
    }

    pub fn is_match(&self, text: &str) -> bool {
        self.scan(text.as_bytes(), false, |_, _, _| false)
    }

    pub fn find_all(&self, text: &str) -> Vec<(usize, usize)> {
        let mut results = Vec::new();
        self.scan(text.as_bytes(), false, |start, end, _| {
            results.push((start, end));
            true
        });
        results
    }

    fn literal_subject<'a>(&self, subject: &'a str) -> std::borrow::Cow<'a, str> {
        if self.fold_required_literals {
            subject.to_ascii_lowercase().into()
        } else {
            subject.into()
        }
    }

    pub(super) fn scan(
        &self,
        text: &[u8],
        capture: bool,
        visit: impl FnMut(usize, usize, &[Option<(usize, usize)>]) -> bool,
    ) -> bool {
        if let Some(budget) = &self.budget {
            let memory = budget.alloc_guard.scope();
            return self
                .scan_bounded(
                    text,
                    capture,
                    |bytes| {
                        budget
                            .tick_iteration()
                            .and_then(|()| memory.reserve(bytes))
                            .map_err(|error| budget.record_exceeded(error))
                            .ok()
                    },
                    visit,
                )
                .unwrap_or(false);
        }
        self.scan_bounded(text, capture, |_| Some(()), visit)
            .unwrap()
    }

    pub(super) fn scan_bounded(
        &self,
        text: &[u8],
        capture: bool,
        mut charge: impl FnMut(usize) -> Option<()>,
        mut visit: impl FnMut(usize, usize, &[Option<(usize, usize)>]) -> bool,
    ) -> Option<bool> {
        charge(text.len().saturating_mul(size_of::<(usize, char)>()))?;
        if !text.starts_with(&self.anchored_prefix) {
            return Some(false);
        }
        // ASCII folding leaves byte offsets and every non-ASCII byte intact.
        // Reuse both literal scanners, including their non-overlap semantics.
        let folded;
        let (literal, text) = if let Some(needle) = &self.ascii_folded_literal
            && text.is_ascii()
        {
            charge(text.len())?;
            folded = text.to_ascii_lowercase();
            (Some(needle.as_bytes()), folded.as_slice())
        } else {
            (self.literal.as_deref(), text)
        };
        // Text-mode matching decodes invalid bytes as U+FFFD. A raw byte
        // literal search cannot find those replacement characters.
        let literal = literal.filter(|_| {
            (!self.unicode_word_regexp || text.is_ascii())
                && !(matches!(self.search, RxSearch::Rg { binary_text: true, .. })
                    && std::str::from_utf8(text).is_err())
        });
        if self.word_regexp
            && let Some(literal) = literal
        {
            let needle = literal; // Word literals are nonempty ASCII.
            let word = |b: u8| is_word_char(char::from(b));
            if matches!(
                self.search,
                RxSearch::Rg {
                    word_assertions: true,
                    ..
                }
            ) && !(word(needle[0]) && word(needle[needle.len() - 1]))
            {
                return Some(false);
            }
            let mut found = false;
            let mut from = 0;
            while let Some(i) = find_binary_literal(&text[from..], needle) {
                charge(1)?;
                let start = from + i;
                let end = start + needle.len();
                if (start == 0 || !word(text[start - 1])) && (end == text.len() || !word(text[end]))
                {
                    found = true;
                    if !visit(start, end, &[]) {
                        break;
                    }
                    from = end;
                } else {
                    // A rejected occurrence may overlap a valid one. Resume at
                    // the next possible left boundary, not at the rejected end.
                    let Some(i) = text[start..].iter().position(|&b| !word(b)) else {
                        break;
                    };
                    from = start + i + 1;
                }
            }
            return Some(found);
        }
        if let Some(needle) = literal {
            let mut start = 0;
            let mut found = false;
            while let Some(i) = find_binary_literal(&text[start..], needle) {
                charge(1)?;
                let begin = start + i;
                start = begin + needle.len();
                found = true;
                if !visit(begin, start, &[]) {
                    break;
                }
            }
            return Some(found);
        }
        if let Some(runs) = &self.separated_runs
            && runs.complete
        {
            let first_match = matches!(self.search, RxSearch::Rg { .. });
            let mut from = 0;
            while let Some((start, end)) = runs.find(text, from, first_match) {
                charge(1)?;
                if !visit(start, end, &[]) {
                    return Some(true);
                }
                from = end;
            }
            return Some(from != 0);
        }
        let class_start = if let Some(run) = &self.class_run {
            let Some(mut start) = run.first(text) else {
                return Some(false);
            };
            if !self.word_regexp
                && !self.anchored
                && let [RxOp::Atom(t)] = self.branches[0].ops.as_slice()
            {
                let lazy = t.lazy && matches!(self.search, RxSearch::Rg { .. });
                loop {
                    charge(1)?;
                    let mut end = start + run.min;
                    if !lazy {
                        let limit = start
                            .saturating_add(t.max.unwrap_or(usize::MAX))
                            .min(text.len());
                        end += text[end..limit]
                            .iter()
                            .take_while(|&&b| run.contains(b))
                            .count();
                    }
                    if !visit(start, end, &[]) {
                        break;
                    }
                    let Some(next) = run.first(&text[end..]) else {
                        break;
                    };
                    start = end + next;
                }
                return Some(true);
            }
            start
        } else {
            0
        };
        if self.fold_required_literals {
            charge(text.len())?;
        }
        let candidates = (!self.required_literals.is_empty())
            .then(|| std::str::from_utf8(text).ok())
            .flatten()
            .map(|s| self.literal_subject(s));
        let first_byte = if let Some(subject) = &candidates {
            let Some(start) = self
                .required_literals
                .iter()
                .filter_map(|s| subject.find(s))
                .min()
            else {
                return Some(false);
            };
            if self.needles_at_start {
                start.max(class_start)
            } else {
                class_start
            }
        } else {
            class_start
        };
        // The pair scanner proves the earliest possible start, even when its
        // end is inside a repeated group. Never use that end for match output.
        let prefix_runs = self.separated_runs.as_ref();
        let first_byte = if let Some(runs) = prefix_runs {
            let Some((start, _)) = runs.find(text, first_byte, true) else {
                return Some(false);
            };
            start
        } else {
            first_byte
        };
        let mut hay = Vec::with_capacity(text.len());
        let mut invalid = Vec::new();
        if self.search == RxSearch::BytewiseLongest {
            hay.extend(
                text.iter()
                    .enumerate()
                    .map(|(i, &byte)| (i, char::from(byte))),
            );
        } else {
            let mut offset = 0;
            for chunk in text.utf8_chunks() {
                hay.extend(chunk.valid().char_indices().map(|(i, c)| (offset + i, c)));
                offset += chunk.valid().len();
                for _ in chunk.invalid() {
                    if !self.match_invalid_utf8 && !matches!(
                        self.search,
                        RxSearch::Rg {
                            binary_text: true,
                            ..
                        }
                    ) {
                        invalid.push(hay.len());
                    }
                    hay.push((offset, char::REPLACEMENT_CHARACTER));
                    offset += 1;
                }
            }
        }
        let mut invalid = invalid.into_iter().peekable();
        let byte_at = |i| hay.get(i).map_or(text.len(), |&(byte, _)| byte);
        let mut found = false;
        let mut pos = if first_byte == 0 {
            0
        } else {
            hay.partition_point(|&(byte, _)| byte < first_byte)
        };
        let mut search = self.search;
        if let RxSearch::Mdq { trailing_start, .. } = &mut search {
            *trailing_start = hay
                .iter()
                .rposition(|&(_, c)| c != '\n')
                .map_or(0, |last| last + 1);
        }
        let last_start = if self.anchored { 0 } else { hay.len() };
        if self.search == RxSearch::JqLongest {
            // Oniguruma's longest mode searches all remaining start positions
            // and compares byte lengths, retaining the first equal-length match.
            while pos <= last_start {
                let mut best: Option<RxMatch> = None;
                for start in pos..=last_start {
                    charge(1)?;
                    let mut exhausted = false;
                    let matched = self.branches[0].run(
                        &hay,
                        start..=hay.len(),
                        self.ignore_case,
                        RxSearch::Longest,
                        true,
                        capture,
                        |bytes| {
                            let result = charge(bytes.max(1));
                            exhausted |= result.is_none();
                            result
                        },
                        |_| true,
                    );
                    if exhausted {
                        return None;
                    }
                    if let Some(m) = matched
                        && best.as_ref().is_none_or(|b| {
                            byte_at(m.pos) - byte_at(m.start) > byte_at(b.pos) - byte_at(b.start)
                        })
                    {
                        best = Some(m);
                    }
                }
                let Some(mut m) = best else { break };
                found = true;
                pos = if m.pos > m.start { m.pos } else { m.pos + 1 };
                if capture {
                    for (lo, hi) in m.caps.iter_mut().flatten() {
                        *lo = byte_at(*lo);
                        *hi = byte_at(*hi);
                    }
                }
                if !visit(byte_at(m.start), byte_at(m.pos), &m.caps) {
                    break;
                }
            }
            return Some(found);
        }
        let first = !matches!(self.search, RxSearch::Longest | RxSearch::BytewiseLongest);
        let rg = matches!(self.search, RxSearch::Rg { .. });
        let word = |c| if self.unicode_word_regexp { is_unicode_word_char(c) } else { is_word_char(c) };
        let mut interior_empty = None;
        let mut initial_candidate = true;
        while pos <= last_start {
            charge(1)?;
            if let Some(runs) = prefix_runs
                && !initial_candidate
            {
                let Some((start, _)) = runs.find(text, byte_at(pos), true) else {
                    break;
                };
                pos += hay[pos..].partition_point(|&(byte, _)| byte < start);
                if pos > last_start {
                    break;
                }
            }
            initial_candidate = false;
            if let Some(run) = &self.class_run
                && !text.get(byte_at(pos)).is_some_and(|&b| run.contains(b))
            {
                pos += 1;
                continue;
            }
            if self.needles_at_start
                && let Some(subject) = &candidates
                && !self
                    .required_literals
                    .iter()
                    .any(|s| subject.as_bytes()[byte_at(pos)..].starts_with(s.as_bytes()))
            {
                pos += 1;
                continue;
            }
            // Keep anchors relative to the original subject, but do not consume across an invalid byte.
            while invalid.next_if(|i| *i < pos).is_some() {}
            let bound = invalid.peek().copied().unwrap_or(hay.len());
            let mut exhausted = false;
            let mut group_offset = 0;
            let mut matches = self.branches.iter().filter_map(|program| {
                let base = group_offset;
                group_offset += program.groups;
                program
                    .run(
                        &hay,
                        pos..=bound,
                        self.ignore_case,
                        search,
                        true,
                        capture,
                        |bytes| {
                            let result = charge(bytes.max(1));
                            exhausted |= result.is_none();
                            result
                        },
                        |end| {
                            !self.word_regexp
                                || is_word_boundary(&hay, pos, end, word)
                                    && (!matches!(
                                        self.search,
                                        RxSearch::Rg {
                                            word_assertions: true,
                                            ..
                                        }
                                    ) || pos < end
                                        && word(hay[pos].1)
                                        && word(hay[end - 1].1))
                        },
                    )
                    .map(|m| (base, m))
            });
            let matched = if first {
                matches.next()
            } else {
                matches.max_by_key(|(_, m)| m.pos)
            };
            if exhausted {
                return None;
            }
            if let Some((base, mut m)) = matched {
                found = true;
                if capture {
                    if base > 0 {
                        m.caps.splice(0..0, std::iter::repeat_n(None, base));
                    }
                    for (lo, hi) in m.caps.iter_mut().flatten() {
                        *lo = byte_at(*lo);
                        *hi = byte_at(*hi);
                    }
                }
                if !visit(byte_at(m.start), byte_at(m.pos), &m.caps) {
                    break;
                }
                if let RxSearch::Mdq { continuation, .. } = &mut search {
                    *continuation = m.pos;
                    if m.pos <= m.start {
                        pos = m.pos + 1;
                        continue;
                    }
                }
                if m.pos > pos {
                    pos = m.pos;
                    continue;
                }
            }
            if rg
                && !self.word_regexp
                && let Some(&(start, ch)) = hay.get(pos)
                && byte_at(pos + 1) > start + 1
            {
                // No consuming atom or Unicode word assertion can start inside a scalar.
                // Evaluate the remaining zero-width paths once.
                if *interior_empty.get_or_insert_with(|| {
                    let neighbors = [(0, ch), (1, ch)];
                    self.branches.iter().any(|p| {
                        p.run(
                            &neighbors,
                            1..=1,
                            false,
                            self.search,
                            false,
                            false,
                            |_| Some(()),
                            |end| end == 1,
                        )
                        .is_some()
                    })
                }) {
                    for byte in start + 1..byte_at(pos + 1) {
                        found = true;
                        // Every participating capture is empty at this byte.
                        if !visit(byte, byte, &[]) {
                            return Some(true);
                        }
                    }
                }
            }
            pos += 1;
        }
        Some(found)
    }
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn is_unicode_word_char(c: char) -> bool {
    mdq_classes::WORD.partition_point(|&edge| edge <= c as u32) % 2 == 1
}

fn is_word_boundary(hay: &[(usize, char)], start: usize, end: usize, word: impl Fn(char) -> bool) -> bool {
    let before_ok = if start == 0 {
        true
    } else {
        !word(hay[start - 1].1)
    };
    let after_ok = if end >= hay.len() {
        true
    } else {
        !word(hay[end].1)
    };
    before_ok && after_ok
}

#[derive(Debug, Clone)]
enum RxAtom {
    Any {
        newline: bool,
        nul: bool,
    },
    Char(char),
    Digit(bool),
    Word(bool),
    Space(bool),
    Class {
        negate: bool,
        chars: Vec<(char, char)>,
    },
    Group {
        index: usize,
        width: Option<usize>,
        nullable: bool,
        kind: RxGroup,
    },
    Backref(usize),
    CaptureSet(usize),
    Begin,
    LineBegin(char),
    End,
    NewlineEnd {
        multiline: bool,
        delimiter: char,
    },
    WordBoundary(bool),
    MdqBoundary(char),
    MdqPosition(char),
    MdqClass(std::borrow::Cow<'static, [u32]>, bool),
    WordStart,
    WordEnd,
}

#[derive(Debug, Clone)]
enum RxGroup {
    Conditional,
    ConditionTest,
    Atomic,
    Capture(Option<String>),
    BranchReset { start: usize, end: usize },
    Plain,
    Assertion { behind: bool, positive: bool },
}

fn check_boundary_atom(atom: &RxAtom, hay: &[(usize, char)], pos: usize) -> Option<bool> {
    let before_word = pos > 0 && is_word_char(hay[pos - 1].1);
    let after_word = pos < hay.len() && is_word_char(hay[pos].1);
    match atom {
        RxAtom::MdqBoundary(kind) => {
            let word = |&(_, c): &(usize, char)| is_unicode_word_char(c);
            let before = pos
                .checked_sub(1)
                .and_then(|i| hay.get(i))
                .is_some_and(word);
            let after = hay.get(pos).is_some_and(word);
            Some(match kind {
                'b' => before != after,
                'B' => before == after,
                '<' => !before && after,
                _ => before && !after,
            })
        }
        RxAtom::Begin => Some(pos == 0),
        RxAtom::LineBegin(delimiter) => Some(pos == 0 || hay[pos - 1].1 == *delimiter),
        RxAtom::End => Some(pos == hay.len()),
        RxAtom::NewlineEnd { multiline, delimiter } => Some(
            pos == hay.len() || ((*multiline || pos + 1 == hay.len()) && hay[pos].1 == *delimiter),
        ),
        RxAtom::WordBoundary(negate) => Some((before_word != after_word) ^ negate),
        RxAtom::WordStart => Some(!before_word && after_word),
        RxAtom::WordEnd => Some(before_word && !after_word),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RxCase {
    Sensitive,
    Ascii,
    Unicode,
    Mdq,
}

#[derive(Debug, Clone)]
struct RxToken {
    atom: RxAtom,
    case: RxCase,
    min: usize,
    max: Option<usize>,
    lazy: bool,
}

fn has_unescaped_ere_syntax(pat: &str) -> bool {
    let mut in_bracket = false;
    let mut chars = pat.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            let _ = chars.next();
            continue;
        }
        if c == '[' && !in_bracket {
            in_bracket = true;
            continue;
        }
        if c == ']' && in_bracket {
            in_bracket = false;
            continue;
        }
        if !in_bracket && matches!(c, '(' | ')' | '+' | '?' | '|') {
            return true;
        }
    }
    false
}

fn normalize_bre_escapes(pat: &str) -> String {
    if has_unescaped_ere_syntax(pat) || pat.contains("\\(\\)") {
        return pat.to_string();
    }
    if !pat.contains("\\(")
        && !pat.contains("\\)")
        && !pat.contains("\\+")
        && !pat.contains("\\|")
        && !pat.contains("\\?")
        && !pat.contains("\\{")
        && !pat.contains("\\}")
    {
        return pat.to_string();
    }
    let mut out = String::new();
    let mut chars = pat.chars().peekable();
    let mut in_bre_interval = false;
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(&nc) = chars.peek() {
                if matches!(nc, '(' | ')' | '+' | '?' | '|') {
                    out.push(chars.next().unwrap());
                    continue;
                }
                if nc == '{' {
                    let mut clone = chars.clone();
                    let _ = clone.next();
                    if clone.peek().is_some_and(|d| d.is_ascii_digit()) {
                        in_bre_interval = true;
                        out.push(chars.next().unwrap());
                        continue;
                    }
                } else if nc == '}' && in_bre_interval {
                    in_bre_interval = false;
                    out.push(chars.next().unwrap());
                    continue;
                }
                out.push(c);
                out.push(chars.next().unwrap());
                continue;
            }
        }
        out.push(c);
    }
    out
}

fn has_unsupported_regex_features(pat: &str) -> bool {
    let chs: Vec<char> = pat.chars().collect();
    let mut k = 0usize;
    let mut in_bracket = false;
    while k < chs.len() {
        if chs[k] == '\\' && k + 1 < chs.len() {
            let nc = chs[k + 1];
            if !in_bracket && nc.is_ascii_digit() && nc != '0' {
                return true;
            }
            k += 2;
            continue;
        }
        if chs[k] == '[' && !in_bracket {
            in_bracket = true;
            k += 1;
            continue;
        }
        if chs[k] == ']' && in_bracket {
            in_bracket = false;
            k += 1;
            continue;
        }
        if !in_bracket && chs[k] == '(' && k + 2 < chs.len() && chs[k + 1] == '?' {
            let third = chs[k + 2];
            if third == '=' || third == '!' {
                return true;
            }
            if third == '<' && k + 3 < chs.len() && (chs[k + 3] == '=' || chs[k + 3] == '!') {
                return true;
            }
        }
        k += 1;
    }
    false
}

pub(super) fn posix_class_ranges(name: &str) -> Option<&'static [(char, char)]> {
    Some(match name {
        "digit" => &[('0', '9')],
        "lower" => &[('a', 'z')],
        "upper" => &[('A', 'Z')],
        "alpha" => &[('A', 'Z'), ('a', 'z')],
        "alnum" => &[('0', '9'), ('A', 'Z'), ('a', 'z')],
        "xdigit" => &[('0', '9'), ('A', 'F'), ('a', 'f')],
        "space" => &[('\t', '\r'), (' ', ' ')],
        "blank" => &[('\t', '\t'), (' ', ' ')],
        "cntrl" => &[('\0', '\x1f'), ('\x7f', '\x7f')],
        "graph" => &[('!', '~')],
        "print" => &[(' ', '~')],
        "punct" => &[('!', '/'), (':', '@'), ('[', '`'), ('{', '~')],
        _ => return None,
    })
}

pub(in crate::commands) fn is_unicode_decimal_digit(c: char) -> bool {
    mdq_classes::DIGIT.partition_point(|&edge| edge <= c as u32) % 2 == 1
}

fn bracket_shorthand(chars: &[char]) -> Option<&'static [(char, char)]> {
    let ['\\', c, ..] = chars else { return None };
    Some(match c {
        'd' => &[('0', '9')],
        'D' => &[('\0', '/'), (':', char::MAX)],
        'w' => &[('0', '9'), ('A', 'Z'), ('_', '_'), ('a', 'z')],
        'W' => &[
            ('\0', '/'),
            (':', '@'),
            ('[', '^'),
            ('`', '`'),
            ('{', char::MAX),
        ],
        's' => &[('\t', '\r'), (' ', ' ')],
        'S' => &[('\0', '\x08'), ('\x0e', '\x1f'), ('!', char::MAX)],
        _ => return None,
    })
}

type RxBranches = Vec<Vec<RxToken>>;

struct ParsedRegex {
    bounded_error: Option<(usize, &'static str)>,
    cross_line: bool,
    requires_vm: bool,
    root: RxBranches,
    groups: Vec<RxBranches>,
}

impl ParsedRegex {
    fn close_group(&mut self, branches: RxBranches, kind: RxGroup) -> RxAtom {
        let index = self.groups.len();
        let width = if matches!(kind, RxGroup::Conditional) {
            None
        } else {
            rx_fixed_width(&branches)
        };
        let nullable = branches.iter().any(|seq| {
            seq.iter().all(|tok| {
                tok.min == 0
                    || matches!(
                        tok.atom,
                        RxAtom::Begin
                            | RxAtom::End
                            | RxAtom::LineBegin(_)
                            | RxAtom::NewlineEnd { .. }
                            | RxAtom::MdqBoundary(_)
                            | RxAtom::MdqPosition(_)
                            | RxAtom::CaptureSet(_)
                            | RxAtom::WordBoundary(_)
                            | RxAtom::WordStart
                            | RxAtom::WordEnd
                            | RxAtom::Group { nullable: true, .. }
                    )
            })
        });
        self.groups.push(branches);
        RxAtom::Group {
            index,
            width,
            nullable,
            kind,
        }
    }
}

#[derive(Clone, Copy, Default)]
struct RxFlags {
    pcre: bool,
    icase: bool,
    multiline: bool,
    crlf: bool,
    dotall: bool,
    extended: bool,
    ungreedy: bool,
}

enum RxDialect<'a> {
    Auto,
    Tar,
    Sed { ignore_case: bool, multiline: Option<char>, bytewise: bool },
    Csplit { bytewise: bool },
    SedExtended { ignore_case: bool },
    Awk,
    Csvgrep,
    Mdq,
    Office { vertical_space: bool },
    Rg { flags: RxFlags, dot_nul: bool, line_terminator: char },
    Grep { flags: RxFlags, dot_nul: bool },
    Jq(&'a str),
    Yq,
    Re2,
}

#[derive(Debug)]
pub(super) struct RxParseError {
    pub message: String,
    pub offset: Option<usize>,
}

impl<T: Into<String>> From<T> for RxParseError {
    fn from(message: T) -> Self {
        Self {
            message: message.into(),
            offset: None,
        }
    }
}

impl RxParseError {
    fn at(offset: usize, message: &str) -> Self {
        Self {
            message: message.into(),
            offset: Some(offset),
        }
    }
}

// Go accepts category abbreviations and full script names, not Unicode aliases.
fn yq_unicode_class(
    chars: &[char],
    at: &mut usize,
    insensitive: bool,
) -> Result<(Vec<u32>, bool), RxParseError> {
    let start = *at - 2;
    let mut invert = chars[*at - 1] == 'P';
    let name = if chars.get(*at) == Some(&'{') {
        *at += 1;
        let begin = *at;
        let end = chars[begin..]
            .iter()
            .position(|&c| c == '}')
            .ok_or("invalid Unicode character class")?;
        *at += end + 1;
        chars[begin..begin + end].iter().collect::<String>()
    } else {
        let c = chars.get(*at).ok_or("invalid Unicode character class")?;
        *at += 1;
        c.to_string()
    };
    let name = if let Some(name) = name.strip_prefix('^') {
        invert = !invert;
        name
    } else {
        &name
    };
    let category = matches!(
        name,
        "C" | "Cc"
            | "Cn"
            | "Cf"
            | "Co"
            | "Cs"
            | "L"
            | "Ll"
            | "Lm"
            | "Lo"
            | "Lt"
            | "Lu"
            | "M"
            | "Mc"
            | "Me"
            | "Mn"
            | "N"
            | "Nd"
            | "Nl"
            | "No"
            | "P"
            | "Pc"
            | "Pd"
            | "Pe"
            | "Pf"
            | "Pi"
            | "Po"
            | "Ps"
            | "S"
            | "Sc"
            | "Sk"
            | "Sm"
            | "So"
            | "Z"
            | "Zl"
            | "Zp"
            | "Zs"
            | "Any"
    );
    let edges = if category {
        mdq_class::lookup(name, insensitive)
    } else if name.len() > 4
        || matches!(
            name,
            "Ahom"
                | "Cham"
                | "Lisu"
                | "Miao"
                | "Modi"
                | "Newa"
                | "Thai"
                | "Toto"
                | "Vai"
                | "Han"
                | "Yi"
                | "Nko"
        )
    {
        mdq_class::lookup(&format!("Script={name}"), insensitive)
    } else {
        None
    };
    let edges = edges.ok_or_else(|| {
        let source: String = chars[start..*at].iter().collect();
        RxParseError::from(format!(
            "error parsing regexp: invalid character class range: `{source}`"
        ))
    })?;
    Ok((edges, invert))
}

fn yq_class_ranges(mut edges: Vec<u32>, invert: bool) -> Vec<(u32, u32)> {
    if invert {
        if edges.first() == Some(&0) {
            edges.remove(0);
        } else {
            edges.insert(0, 0);
        }
        if edges.last() == Some(&0x110000) {
            edges.pop();
        } else {
            edges.push(0x110000);
        }
    }
    edges
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[lo, hi]| (lo, hi))
        .collect()
}

fn mdq_escaped(
    c: char,
    chars: &[char],
    at: &mut usize,
    office: Option<bool>,
) -> Result<char, RxParseError> {
    Ok(match c {
        'a' => '\x07',
        'b' => '\x08',
        'e' => '\x1b',
        'f' => '\x0c',
        'n' => '\n',
        'r' => '\r',
        't' => '\t',
        'v' => '\x0b',
        'x' | 'u' | 'U' | 'o' if c != 'o' || office == Some(true) => {
            let offset = *at;
            let octal = c == 'o';
            let radix = if octal { 8 } else { 16 };
            let error = if octal {
                "Invalid octal escape"
            } else {
                "Invalid hex escape"
            };
            let braced = chars.get(*at) == Some(&'{');
            if octal && !braced {
                return Err(RxParseError::at(offset, error));
            }
            if braced {
                *at += 1;
            }
            let start = *at;
            let width = match c {
                'x' => 2,
                'u' => 4,
                _ => 8,
            };
            let mut value = 0u32;
            while let Some(digit) = chars.get(*at).and_then(|c| c.to_digit(radix)) {
                if !braced && *at - start == width {
                    break;
                }
                value = value.saturating_mul(radix).saturating_add(digit);
                *at += 1;
            }
            if *at == start
                || if braced {
                    chars.get(*at) != Some(&'}')
                } else {
                    *at - start != width
                }
            {
                return Err(RxParseError::at(offset, error));
            }
            if braced {
                *at += 1;
            }
            char::from_u32(value).ok_or_else(|| RxParseError::at(offset, error))?
        }
        _ if c.is_ascii_alphabetic() => {
            return Err(RxParseError::at(*at - 2, &format!("Invalid escape: \\{c}")));
        }
        _ => c,
    })
}

fn yq_escape(
    escaped: char,
    chars: &[char],
    idx: &mut usize,
    in_class: bool,
    re2: bool,
) -> Result<Option<char>, RxParseError> {
    let invalid = || {
        RxParseError::from(format!(
            "error parsing regexp: invalid escape sequence: `\\{escaped}`"
        ))
    };
    if escaped.is_ascii_digit() {
        let Some(mut value) = escaped.to_digit(8) else {
            return Err(invalid());
        };
        let start = *idx;
        while *idx < start + 2 {
            let Some(digit) = chars.get(*idx).and_then(|c| c.to_digit(8)) else {
                break;
            };
            value = value * 8 + digit;
            *idx += 1;
        }
        if escaped != '0' && *idx == start {
            return Err(invalid());
        }
        return Ok(char::from_u32(value));
    }
    let allowed = if in_class {
        "afnrtvdDsSwWpPx"
    } else {
        "afnrtvdDsSwWpPxAbBzQ"
    };
    if re2 && !escaped.is_ascii() || escaped.is_ascii_alphabetic() && !allowed.contains(escaped) {
        return Err(invalid());
    }
    Ok(None)
}

fn parse_rx_branches(
    pat: &str,
    fixed: bool,
    dialect: RxDialect<'_>,
) -> Result<ParsedRegex, RxParseError> {
    let jq = matches!(dialect, RxDialect::Jq(_));
    let csvgrep = matches!(dialect, RxDialect::Csvgrep);
    let sed = matches!(dialect, RxDialect::SedExtended { .. } | RxDialect::Csplit { .. });
    let sed_command = matches!(dialect, RxDialect::Sed { .. });
    let unicode_classes = matches!(dialect, RxDialect::Sed { bytewise: false, .. } | RxDialect::Csplit { bytewise: false });
    let sed_icase = matches!(dialect, RxDialect::Sed { ignore_case: true, .. });
    let sed_multiline = match dialect {
        RxDialect::Sed { multiline, .. } => multiline,
        _ => None,
    };
    let re2 = matches!(dialect, RxDialect::Re2);
    let yq = matches!(dialect, RxDialect::Yq) || re2;
    let strict_ere = sed || jq || yq;
    let mdq = matches!(dialect, RxDialect::Mdq | RxDialect::Office { .. });
    let office = match dialect {
        RxDialect::Office { vertical_space } => Some(vertical_space),
        _ => None,
    };
    let unicode_rg = matches!(dialect, RxDialect::Rg { .. });
    let line_terminator = match dialect {
        RxDialect::Rg { line_terminator, .. } => line_terminator,
        _ => '\n',
    };
    let grep = matches!(dialect, RxDialect::Grep { .. });
    let rg = unicode_rg || grep;
    let mut mode = match dialect {
        RxDialect::Awk | RxDialect::Sed { .. } => RxFlags {
            dotall: true,
            ..Default::default()
        },
        RxDialect::SedExtended { ignore_case } => RxFlags {
            icase: ignore_case,
            dotall: true,
            ..Default::default()
        },
        RxDialect::Rg { flags, .. } | RxDialect::Grep { flags, .. } => flags,
        RxDialect::Jq(f) => RxFlags {
            icase: f.contains('i'),
            multiline: false,
            dotall: f.contains(['m', 'p']),
            extended: f.contains('x'),
            ..Default::default()
        },
        _ => RxFlags::default(),
    };
    let assertions = jq || mdq || mode.pcre || csvgrep;
    let allow_newline = !rg || mode.multiline;
    if !allow_newline && pat.contains('\n') {
        return Err(if fixed {
            "literal newline in pattern requires --multiline (-U)"
        } else {
            "unsupported ERE literal newline without --multiline (-U)"
        }
        .into());
    }
    if fixed {
        return Ok(ParsedRegex {
            bounded_error: None,
            cross_line: pat.contains('\n'),
            requires_vm: false,
            root: vec![
                pat.chars()
                    .map(|c| RxToken {
                        atom: RxAtom::Char(c),
                        case: if mode.icase {
                            if unicode_rg { RxCase::Mdq } else { RxCase::Ascii }
                        } else {
                            RxCase::Sensitive
                        },
                        min: 1,
                        max: Some(1),
                        lazy: false,
                    })
                    .collect(),
            ],
            groups: Vec::new(),
        });
    }
    let mut parsed = ParsedRegex {
        bounded_error: None,
        cross_line: mode.dotall || pat.contains('\n'),
        requires_vm: false,
        root: Vec::new(),
        groups: Vec::new(),
    };
    let normalized;
    let source = if matches!(dialect, RxDialect::Auto | RxDialect::Tar | RxDialect::Sed { .. }) {
        normalized = normalize_bre_escapes(pat);
        &normalized
    } else {
        pat
    };
    let chars: Vec<char> = source.chars().collect();
    let mut idx = 0usize;
    let mut out = Vec::new();
    let mut alts = Vec::new();
    let mut groups = Vec::new();
    let mut search_group_starts = Vec::new();
    let mut repetition_wrappers = Vec::new();
    let mut group_count = 0;
    let mut closed = [false; 9];
    let mut rg_names = std::collections::BTreeSet::new();
    let mut mdq_names = std::collections::HashMap::<String, usize>::new();
    let mut numbered_refs = Vec::new();
    let mut numeric_ref = |index: f64| {
        numbered_refs.push(index);
        (index as usize).saturating_sub(1)
    };

    let skip = |at: &mut usize, mode: RxFlags| {
        if mode.extended {
            loop {
                while chars
                    .get(*at)
                    .is_some_and(|c| matches!(c, ' ' | '\n' | '\t' | '\r' | '\x0b' | '\x0c'))
                {
                    *at += 1;
                }
                if chars.get(*at) != Some(&'#') {
                    break;
                }
                while chars.get(*at).is_some_and(|c| *c != '\n') {
                    *at += 1;
                }
            }
        }
    };
    while idx < chars.len() {
        skip(&mut idx, mode);
        if idx == chars.len() {
            break;
        }
        let mut atom_start = idx;
        let mut atom = match chars[idx] {
            '\\' if yq && chars.get(idx + 1) == Some(&'Q') => {
                let previous = out.len();
                idx += 2;
                while idx < chars.len() && !chars[idx..].starts_with(&['\\', 'E']) {
                    out.push(RxToken {
                        atom: RxAtom::Char(chars[idx]),
                        case: if mode.icase {
                            RxCase::Unicode
                        } else {
                            RxCase::Sensitive
                        },
                        min: 1,
                        max: Some(1),
                        lazy: false,
                    });
                    idx += 1;
                }
                if idx < chars.len() {
                    idx += 2;
                }
                if !matches!(chars.get(idx), Some('*' | '+' | '?' | '{')) {
                    continue;
                }
                // A quote contributes individual atoms; only its final scalar
                // (or the previous atom for an empty quote) can be repeated.
                let Some(last) = out.pop() else { continue };
                if out.len() >= previous {
                    last.atom
                } else {
                    parsed.close_group(vec![vec![last]], RxGroup::Plain)
                }
            }
            '^' if sed_multiline.is_some() && out.is_empty() => {
                idx += 1;
                RxAtom::LineBegin(sed_multiline.unwrap())
            }
            '$' if sed_multiline.is_some()
                && matches!(chars.get(idx + 1), None | Some('|') | Some(')')) => {
                idx += 1;
                RxAtom::NewlineEnd {
                    multiline: true,
                    delimiter: sed_multiline.unwrap(),
                }
            }
            c @ ('^' | '$') if mdq && mode.multiline && mode.crlf => {
                idx += 1;
                RxAtom::MdqPosition(c)
            }
            '^' if (mdq || rg || jq || yq || csvgrep) && mode.multiline => {
                idx += 1;
                RxAtom::LineBegin(line_terminator)
            }
            '^' if mdq || rg || strict_ere || out.is_empty() => {
                idx += 1;
                RxAtom::Begin
            }
            '$' if (mdq || rg || sed || yq) && !mode.multiline => {
                idx += 1;
                RxAtom::End
            }
            '$' if mdq || rg || jq || yq || csvgrep => {
                idx += 1;
                RxAtom::NewlineEnd {
                    multiline: mode.multiline,
                    delimiter: line_terminator,
                }
            }
            '$' if matches!(chars.get(idx + 1), None | Some('|') | Some(')')) => {
                idx += 1;
                RxAtom::End
            }
            '.' if mdq && mode.crlf && !mode.dotall => {
                idx += 1;
                RxAtom::Class {
                    negate: true,
                    chars: vec![('\n', '\n'), ('\r', '\r')],
                }
            }
            '.' => {
                idx += 1;
                RxAtom::Any {
                    newline: mode.dotall && sed_multiline.is_none(),
                    nul: sed_multiline != Some('\0') && !matches!(
                        dialect,
                        RxDialect::Rg { dot_nul: false, .. }
                            | RxDialect::Grep { dot_nul: false, .. }
                            | RxDialect::Csplit { .. }
                    ),
                }
            }
            '\\' if idx + 1 < chars.len() => {
                let nc = chars[idx + 1];
                idx += 2;
                if (yq || unicode_rg) && matches!(nc, 'p' | 'P') {
                    let (edges, invert) = yq_unicode_class(&chars, &mut idx, mode.icase)?;
                    parsed.cross_line = true;
                    RxAtom::MdqClass(edges.into(), invert)
                } else if yq && let Some(edges) = mdq_class::yq_shorthand(nc, mode.icase) {
                    parsed.cross_line |= matches!(nc, 's' | 'S' | 'D' | 'W');
                    RxAtom::MdqClass(edges.into(), false)
                } else if yq && let Some(c) = yq_escape(nc, &chars, &mut idx, false, re2)? {
                    RxAtom::Char(c)
                } else if mdq
                    && let Some((edges, invert)) =
                        mdq_class::escape(nc, &chars, &mut idx, mode.icase, office)?
                {
                    RxAtom::MdqClass(edges, invert)
                } else {
                    match nc {
                        '`' if sed_command => RxAtom::Begin,
                        '\'' if sed_command => RxAtom::End,
                        'E' if yq => {
                            return Err(
                                "error parsing regexp: invalid escape sequence: `\\E`".into()
                            );
                        }
                        c @ ('b' | 'B' | '<' | '>') if mdq || unicode_rg => RxAtom::MdqBoundary(c),
                        c @ ('w' | 'W') if unicode_rg => {
                            parsed.cross_line |= c == 'W';
                            RxAtom::MdqClass(std::borrow::Cow::Borrowed(mdq_classes::WORD), c == 'W')
                        }
                        'd' => RxAtom::Digit(false),
                        'D' => RxAtom::Digit(true),
                        'w' => RxAtom::Word(false),
                        'W' => RxAtom::Word(true),
                        's' => RxAtom::Space(false),
                        'S' => RxAtom::Space(true),
                        'b' if matches!(dialect, RxDialect::Awk) => RxAtom::Char('\x08'),
                        'b' => RxAtom::WordBoundary(false),
                        'y' if sed => RxAtom::WordBoundary(false),
                        'B' | 'Y' if sed => RxAtom::WordBoundary(true),
                        'a' if sed || yq => RxAtom::Char('\x07'),
                        'f' if sed || yq => RxAtom::Char('\x0c'),
                        'v' if sed || yq => RxAtom::Char('\x0b'),
                        'B' if rg || yq => RxAtom::WordBoundary(true),
                        '<' => RxAtom::WordStart,
                        '>' => RxAtom::WordEnd,
                        'n' if !allow_newline && !(grep && mode.pcre) => {
                            return Err(
                                "unsupported ERE '\\n' escape without --multiline (-U)".into()
                            );
                        }
                        'n' => RxAtom::Char('\n'),
                        't' => RxAtom::Char('\t'),
                        'r' => RxAtom::Char('\r'),
                        'R' if office == Some(true) => {
                            // PCRE2's Unicode newline sequence is atomic: once
                            // CRLF matches, a suffix cannot backtrack to CR alone.
                            // Reuse group repetition so counts refer to newlines,
                            // including variable-width CRLF, rather than scalars.
                            let token = |atom| RxToken {
                                atom,
                                case: RxCase::Sensitive,
                                min: 1,
                                max: Some(1),
                                lazy: false,
                            };
                            parsed.requires_vm = true;
                            parsed.cross_line = true;
                            parsed.close_group(
                                vec![
                                    vec![token(RxAtom::Char('\r')), token(RxAtom::Char('\n'))],
                                    vec![token(RxAtom::MdqClass(
                                        std::borrow::Cow::Borrowed(&[
                                            0xa, 0xe, 0x85, 0x86, 0x2028, 0x202a,
                                        ]),
                                        false,
                                    ))],
                                ],
                                RxGroup::Atomic,
                            )
                        }
                        '`' if sed_command => RxAtom::Begin,
                        '\'' if sed_command => RxAtom::End,
                        'A' if mdq || yq => RxAtom::Begin,
                        'z' if mdq || yq => RxAtom::End,
                        c @ ('Z' | 'G' | 'K') if mdq => RxAtom::MdqPosition(c),
                        '0'..='9' if mdq => {
                            let start = idx - 1;
                            while chars.get(idx).is_some_and(char::is_ascii_digit) {
                                idx += 1;
                            }
                            let index =
                                super::js_number(&chars[start..idx].iter().collect::<String>(), 0.);
                            if nc == '0' && index != 0.0 {
                                return Err(RxParseError::at(start, "Invalid back reference"));
                            }
                            RxAtom::Backref(numeric_ref(index))
                        }
                        'k' | 'g' if mdq => {
                            let error_at = idx;
                            let close = match chars.get(idx) {
                                Some('<') => '>',
                                Some('\'') => '\'',
                                Some('{') if nc == 'g' && office.is_some() => '}',
                                _ => {
                                    return Err(RxParseError::at(
                                        error_at,
                                        "Could not parse group name",
                                    ));
                                }
                            };
                            idx += 1;
                            let Some(len) = chars[idx..].iter().position(|&c| c == close) else {
                                return Err(RxParseError::at(
                                    error_at,
                                    "Could not parse group name",
                                ));
                            };
                            if nc == 'g' && close != '}' {
                                return Err(
                                    "Regex uses currently unimplemented feature: Subroutine Call"
                                        .into(),
                                );
                            }
                            let name = chars[idx..idx + len].iter().collect::<String>();
                            idx += len + 1;
                            let number = super::js_number(&name, 0.0);
                            let digits = name.strip_prefix(['+', '-']).unwrap_or(&name);
                            if !digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit()) {
                                if number == 0.0 {
                                    return Err(RxParseError::at(
                                        error_at,
                                        "Invalid back reference",
                                    ));
                                }
                                RxAtom::Backref(numeric_ref(if name.starts_with('-') {
                                    group_count as f64 + number + 1.0
                                } else if name.starts_with('+') {
                                    group_count as f64 + number
                                } else {
                                    number
                                }))
                            } else {
                                let slot = mdq_names.get(&name).ok_or_else(|| {
                                    RxParseError::at(
                                        error_at,
                                        &format!("Invalid group name in back reference: {name}"),
                                    )
                                })?;
                                RxAtom::Backref(*slot)
                            }
                        }
                        d @ '1'..='9' => {
                            if unicode_rg {
                                return Err("unsupported ERE backreference".into());
                            }
                            let slot = (d as u8 - b'1') as usize;
                            if jq {
                                numeric_ref((slot + 1) as f64);
                            } else if (strict_ere || grep) && !closed[slot] {
                                return Err(
                                    "pattern references an undefined or open capture group".into(),
                                );
                            }
                            RxAtom::Backref(slot)
                        }
                        'x' if yq => RxAtom::Char(mdq_escaped(nc, &chars, &mut idx, office)?),
                        other if mdq => RxAtom::Char(mdq_escaped(other, &chars, &mut idx, office)?),
                        other => RxAtom::Char(other),
                    }
                }
            }
            '\\' if rg => return Err("invalid ERE: trailing backslash".into()),
            ')' if mdq && groups.is_empty() => {
                return Err(RxParseError::at(
                    idx,
                    "General parsing error: end of string not reached",
                ));
            }
            '*' | '+' | '?' if office.is_some() => {
                return Err("quantifier without an expression".into());
            }
            '{' if office.is_some()
                && chars[idx + 1..]
                    .iter()
                    .position(|&c| c == '}')
                    .is_some_and(|end| {
                        let body = &chars[idx + 1..idx + 1 + end];
                        body.iter().all(|c| c.is_ascii_digit() || *c == ',')
                            && body.iter().any(char::is_ascii_digit)
                            && body.iter().filter(|&&c| c == ',').count() <= 1
                    }) =>
            {
                return Err("quantifier without an expression".into());
            }
            '*' | '+' | '?'
                if mdq
                    && (idx == 0
                        || chars[idx] == '*'
                        || chars[idx - 1] == '|'
                        || out.is_empty()
                            && groups.last().is_some_and(|(_, _, kind, _, _)| {
                                matches!(kind, RxGroup::ConditionTest)
                            })) =>
            {
                return Err(RxParseError::at(
                    idx,
                    "Target of repeat operator is invalid",
                ));
            }
            ')' if rg && groups.is_empty() => return Err("invalid ERE: unmatched ')'".into()),
            c @ ('*' | '+' | '?' | '{') if rg => {
                return Err(format!("invalid ERE: unexpected quantifier '{c}'").into());
            }
            '\\' if strict_ere => return Err("trailing backslash in regular expression".into()),
            c @ ('{' | '}') if jq && (c == '}' || parse_quantifier(&chars[idx..]).is_none_or(|(_, _, used)| {
                chars[idx + 1..idx + used - 1].iter().any(|c| !c.is_ascii_digit() && *c != ',')
            })) => {
                idx += 1;
                RxAtom::Char(c)
            }
            c @ ('{' | '}')
                if yq && (c == '}' || parse_yq_quantifier(&chars[idx..], re2)?.is_none()) =>
            {
                idx += 1;
                RxAtom::Char(c)
            }
            '*' | '+' | '?' | '{' if yq && !out.is_empty() => {
                // Inline flags do not create an atom. A following quantifier
                // repeats the previous token, retaining that token's flags.
                let previous = out.pop().unwrap();
                parsed.close_group(vec![vec![previous]], RxGroup::Plain)
            }
            '*' | '+' | '?' | '{' if yq => {
                let mut end = if chars[idx] == '{' {
                    idx + parse_yq_quantifier(&chars[idx..], re2)?.unwrap().2
                } else {
                    idx + 1
                };
                if chars.get(end) == Some(&'?') {
                    end += 1;
                }
                let operator: String = chars[idx..end].iter().collect();
                return Err(format!(
                    "error parsing regexp: missing argument to repetition operator: `{operator}`"
                )
                .into());
            }
            '*' | '+' | '?' | '{' | '}' if strict_ere => {
                return Err("quantifier without an expression".into());
            }
            ')' if strict_ere && groups.is_empty() => {
                return Err("unmatched ')' in regular expression".into());
            }
            '[' if mdq => mdq_class::bracket(&chars, &mut idx, mode.icase, office, |at| {
                if office.is_none() {
                    skip(at, mode);
                }
            })?,
            '[' => {
                idx += 1;
                let mut negate = false;
                if idx < chars.len() && chars[idx] == '^' {
                    negate = true;
                    idx += 1;
                }
                parsed.cross_line |= negate;
                let mut ranges = Vec::new();
                let mut properties = Vec::new();
                let scalar = |idx: &mut usize| -> Result<char, RxParseError> {
                    let c = chars[*idx];
                    *idx += 1;
                    if (sed_command || matches!(dialect, RxDialect::Tar | RxDialect::Csplit { .. }))
                        && c == '['
                        && matches!(chars.get(*idx), Some('.' | '='))
                    {
                        let value = super::text::sed_collating_char(
                            chars[*idx],
                            &mut chars[*idx + 1..].iter().copied(),
                        )?;
                        *idx += 4;
                        return Ok(value);
                    }
                    if c != '\\' {
                        return Ok(c);
                    }
                    let Some(&esc) = chars.get(*idx) else {
                        if rg {
                            return Err(
                                "invalid ERE: trailing backslash in bracket expression".into()
                            );
                        }
                        return if jq {
                            Err("trailing backslash in regular expression".into())
                        } else {
                            Ok('\\')
                        };
                    };
                    if sed && !matches!(esc, '\\' | 'n' | 't' | 'r' | 'f' | 'v' | 'a') {
                        return Ok('\\');
                    }
                    *idx += 1;
                    if yq && let Some(value) = yq_escape(esc, &chars, idx, true, re2)? {
                        return Ok(value);
                    }
                    if esc == 'n' && !allow_newline && !(grep && mode.pcre) {
                        return Err("unsupported ERE '\\n' escape without --multiline (-U)".into());
                    }
                    Ok(match esc {
                        'Q' | 'E' if yq => {
                            return Err(format!(
                                "error parsing regexp: invalid escape sequence: `\\{esc}`"
                            )
                            .into());
                        }
                        'n' => '\n',
                        'r' => '\r',
                        't' => '\t',
                        'f' if strict_ere => '\x0c',
                        'v' if strict_ere => '\x0b',
                        'a' if strict_ere => '\x07',
                        'x' if yq => mdq_escaped(esc, &chars, idx, office)?,
                        c => c,
                    })
                };
                let mut first = true;
                while idx < chars.len() && (first || chars[idx] != ']') {
                    first = false;
                    if chars[idx..].starts_with(&['[', ':']) {
                        if let Some(end) = chars[idx + 2..].windows(2).position(|w| w == [':', ']'])
                        {
                            let name: String = chars[idx + 2..idx + 2 + end].iter().collect();
                            parsed.cross_line |= name == "space";
                            if yq {
                                properties.extend(yq_class_ranges(
                                    mdq_class::yq_ascii(&name, mode.icase)?,
                                    false,
                                ));
                                parsed.cross_line = true;
                            } else if let Some(class) = posix_class_ranges(&name) {
                                // C/POSIX remain byte classes; UTF-8 BRE uses Unicode letters.
                                let property = match name.as_str() {
                                    "alpha" | "alnum" => Some("Alphabetic"),
                                    "lower" => Some("Lowercase"),
                                    "upper" => Some("Uppercase"),
                                    _ => None,
                                }.filter(|_| unicode_classes);
                                if let Some(property) = property {
                                    properties.extend(yq_class_ranges(
                                        mdq_class::lookup(property, sed_icase).unwrap(),
                                        false,
                                    ));
                                    if name == "alnum" {
                                        ranges.push(('0', '9'));
                                    }
                                } else {
                                    ranges.extend_from_slice(class);
                                }
                            } else if rg {
                                return Err(
                                    format!("invalid ERE character class [:{name}:]").into()
                                );
                            } else if strict_ere {
                                return Err(format!("unsupported character class '{name}'").into());
                            }
                            idx += end + 4;
                            if rg && matches!(&chars[idx..], ['-', end, ..] if *end != ']') {
                                return Err("invalid ERE character range".into());
                            }
                            continue;
                        } else if rg {
                            return Err("invalid ERE: unclosed character class".into());
                        } else if strict_ere && !jq {
                            return Err("unsupported character class ''".into());
                        }
                    }
                    if rg && let ['[', kind @ ('.' | '='), tail @ ..] = &chars[idx..] {
                        return Err(if tail.windows(2).any(|w| w == [*kind, ']']) {
                            "unsupported ERE collating or equivalence class"
                        } else {
                            "invalid ERE: unclosed character class"
                        }
                        .into());
                    }
                    if strict_ere
                        && !jq
                        && !matches!(dialect, RxDialect::Csplit { .. })
                        && matches!(&chars[idx..], ['[', '.' | '=', ..])
                    {
                        return Err("collating and equivalence classes are not supported".into());
                    }
                    if chars[idx..].starts_with(&['\\', 'n']) {
                        parsed.cross_line = true;
                    }
                    if (yq || unicode_rg) && matches!(&chars[idx..], ['\\', 'p' | 'P', ..]) {
                        idx += 2;
                        let (edges, invert) = yq_unicode_class(&chars, &mut idx, mode.icase)?;
                        properties.extend(yq_class_ranges(edges, invert));
                        parsed.cross_line = true;
                        continue;
                    }
                    if let Some(class) = bracket_shorthand(&chars[idx..]) {
                        parsed.requires_vm |= matches!(chars[idx + 1], 'S' | 'W' | 'D');
                        parsed.cross_line |= matches!(chars[idx + 1], 's' | 'S' | 'W' | 'D');
                        if unicode_rg && matches!(chars[idx + 1], 'w' | 'W') {
                            properties.extend(yq_class_ranges(mdq_classes::WORD.to_vec(), chars[idx + 1] == 'W'));
                        } else if yq {
                            properties.extend(yq_class_ranges(
                                mdq_class::yq_shorthand(chars[idx + 1], mode.icase).unwrap(),
                                false,
                            ));
                        } else {
                            ranges.extend_from_slice(class);
                        }
                        idx += 2;
                        if rg && matches!(&chars[idx..], ['-', end, ..] if *end != ']') {
                            return Err("invalid ERE character range".into());
                        }
                        if strict_ere
                            && !jq
                            && chars.get(idx) == Some(&'-')
                            && chars.get(idx + 1) != Some(&']')
                        {
                            return Err("character class cannot be a range endpoint".into());
                        }
                        continue;
                    }
                    let lo = scalar(&mut idx)?;
                    let hi = if chars.get(idx) == Some(&'-')
                        && chars.get(idx + 1).is_some_and(|c| *c != ']')
                    {
                        idx += 1;
                        if rg
                            && (bracket_shorthand(&chars[idx..]).is_some()
                                || chars[idx..].starts_with(&['[', ':']))
                        {
                            return Err("invalid ERE character range".into());
                        }
                        if yq && matches!(&chars[idx..], ['\\', 'p' | 'P', ..]) {
                            return Err("character class cannot be a range endpoint".into());
                        }
                        if strict_ere && bracket_shorthand(&chars[idx..]).is_some() {
                            return Err("character class cannot be a range endpoint".into());
                        }
                        scalar(&mut idx)?
                    } else {
                        lo
                    };
                    // C-locale sed folds letter endpoints before expanding a positive range.
                    let hi = if matches!(dialect, RxDialect::Sed { ignore_case: true, .. })
                        && !negate
                        && lo.is_ascii_uppercase()
                        && hi.is_ascii_lowercase()
                    {
                        let folded = hi.to_ascii_uppercase();
                        if lo > folded {
                            return Err("reversed character range".into());
                        }
                        folded
                    } else {
                        hi
                    };
                    if rg && lo > hi {
                        return Err("invalid ERE character range".into());
                    }
                    if jq && lo > hi {
                        return Err("reversed character range".into());
                    }
                    if strict_ere && !jq && lo != hi {
                        // In UTF-16, supplementary characters sort between these two BMP segments.
                        let segments = [
                            ('\0', '\u{d7ff}'),
                            ('\u{10000}', char::MAX),
                            ('\u{e000}', '\u{ffff}'),
                        ];
                        let segment = |c| {
                            if c < '\u{e000}' {
                                0
                            } else if c > '\u{ffff}' {
                                1
                            } else {
                                2
                            }
                        };
                        let (first, last) = (segment(lo), segment(hi));
                        if (first, lo) > (last, hi) {
                            return Err("reversed character range".into());
                        }
                        for i in first..=last {
                            ranges.push((
                                if i == first { lo } else { segments[i].0 },
                                if i == last { hi } else { segments[i].1 },
                            ));
                        }
                    } else {
                        ranges.push((lo, hi));
                    }
                }
                if idx < chars.len() && chars[idx] == ']' {
                    idx += 1;
                } else if rg {
                    return Err("invalid ERE: unclosed bracket expression".into());
                } else if strict_ere {
                    return Err("unterminated bracket expression".into());
                }
                // GNU multiline mode excludes LF even for NUL-delimited input.
                if negate && let Some(delimiter) = sed_multiline {
                    ranges.push(('\n', '\n'));
                    if delimiter != '\n' {
                        ranges.push((delimiter, delimiter));
                    }
                }
                if yq || (unicode_rg || unicode_classes) && (mode.icase || !properties.is_empty()) {
                    mdq_class::yq_bracket(ranges, properties, negate, mode.icase || sed_icase)
                } else {
                    RxAtom::Class {
                        negate,
                        chars: ranges,
                    }
                }
            }
            '(' if mdq && chars[idx..].starts_with(&['(', '?', '#']) => {
                idx += 3;
                let len = chars[idx..].iter().position(|&c| c == ')').ok_or_else(|| {
                    RxParseError::at(idx, "Opening parenthesis without closing parenthesis")
                })?;
                idx += len + 1;
                parsed.close_group(vec![Vec::new()], RxGroup::Plain)
            }
            '(' if mdq && chars[idx..].starts_with(&['(', '?', '(']) => {
                idx += 3;
                groups.push((
                    std::mem::take(&mut out),
                    std::mem::take(&mut alts),
                    RxGroup::Conditional,
                    None,
                    mode,
                ));
                let end = chars[idx..]
                    .iter()
                    .position(|&c| c == ')')
                    .map_or(chars.len(), |n| idx + n);
                let token: String = chars[idx..end].iter().collect();
                let name = token
                    .strip_prefix('<')
                    .and_then(|s| s.strip_suffix('>'))
                    .or_else(|| token.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
                    .unwrap_or(&token);
                let slot = if !name.is_empty() && name.bytes().all(|c| c.is_ascii_digit()) {
                    Some(numeric_ref(super::js_number(name, 0.)))
                } else {
                    mdq_names.get(name).copied()
                };
                if let Some(slot) = slot {
                    if end == chars.len() {
                        return Err(RxParseError::at(
                            end + 1,
                            "Opening parenthesis without closing parenthesis",
                        ));
                    }
                    alts.push(vec![RxToken {
                        atom: RxAtom::CaptureSet(slot),
                        case: RxCase::Sensitive,
                        min: 1,
                        max: Some(1),
                        lazy: false,
                    }]);
                    idx = end + 1;
                } else if name != token {
                    return Err(RxParseError::at(
                        idx,
                        &format!("Invalid group name in back reference: {name}"),
                    ));
                } else {
                    groups.push((Vec::new(), Vec::new(), RxGroup::ConditionTest, None, mode));
                }
                continue;
            }
            '(' if (mdq || csvgrep) && chars[idx..].starts_with(&['(', '?', 'P', '=']) => {
                idx += 4;
                let Some(len) = chars[idx..].iter().position(|&c| c == ')') else {
                    return Err(RxParseError::at(idx, "Could not parse group name"));
                };
                let name = chars[idx..idx + len].iter().collect::<String>();
                let slot = mdq_names.get(&name).ok_or_else(|| {
                    RxParseError::at(
                        idx,
                        &format!("Invalid group name in back reference: {name}"),
                    )
                })?;
                if csvgrep && groups.iter().any(|(_, _, _, open, _)| *open == Some(*slot)) {
                    return Err("cannot refer to an open group".into());
                }
                idx += len + 1;
                RxAtom::Backref(*slot)
            }
            '(' => {
                idx += 1;
                let outer_mode = mode;
                let kind = match &chars[idx..] {
                    ['?', '=' | '!', ..] | ['?', 'P', '=', ..] if yq => {
                        return Err(format!(
                            "error parsing regexp: invalid or unsupported Perl syntax: `({}`",
                            chars[idx..idx + 2].iter().collect::<String>()
                        )
                        .into());
                    }
                    ['?', '<', '=' | '!', ..] if yq => {
                        let end = chars[idx..]
                            .iter()
                            .position(|c| *c == '>')
                            .map_or(chars.len(), |end| idx + end + 1);
                        return Err(format!(
                            "error parsing regexp: invalid named capture: `{}`",
                            chars[idx - 1..end].iter().collect::<String>()
                        )
                        .into());
                    }
                    ['?', flag, ..]
                        if (rg || jq || yq || csvgrep) && "ims-".contains(*flag)
                            || (jq || csvgrep) && *flag == 'x'
                            || yq && *flag == 'U'
                            || mdq
                                && (flag.is_ascii_alphabetic() || *flag == '-')
                                && *flag != 'P' =>
                    {
                        let start = idx - 1;
                        parsed.requires_vm = true;
                        idx += 1;
                        let mut enabled = true;
                        let mut changed = false;
                        while let Some(&flag) = chars.get(idx) {
                            match flag {
                                ')' | ':' => break,
                                '-' if enabled || mdq => {
                                    enabled = false;
                                    if !mdq {
                                        changed = false;
                                    }
                                    idx += 1;
                                    continue;
                                }
                                'i' => mode.icase = enabled,
                                'm' => mode.multiline = enabled,
                                's' => mode.dotall = enabled,
                                'R' if matches!(dialect, RxDialect::Mdq) => mode.crlf = enabled,
                                'x' if mdq || jq || csvgrep => mode.extended = enabled,
                                'U' if mdq || yq => mode.ungreedy = enabled,
                                'u' if mdq && enabled => {}
                                'u' if mdq => {
                                    return Err(RxParseError::at(
                                        idx,
                                        "Disabling Unicode not supported",
                                    ));
                                }
                                _ if mdq => {
                                    return Err(RxParseError::at(
                                        start + 2,
                                        &format!(
                                            "Unknown group flag: {}",
                                            chars[start..=idx].iter().collect::<String>()
                                        ),
                                    ));
                                }
                                _ => {
                                    return Err("unsupported inline regular expression flag".into());
                                }
                            }
                            changed = true;
                            idx += 1;
                        }
                        if !changed && !jq {
                            return Err("empty inline regular expression flags".into());
                        }
                        match chars.get(idx) {
                            Some(')') => {
                                idx += 1;
                                continue;
                            }
                            Some(':') => {
                                idx += 1;
                                RxGroup::Plain
                            }
                            _ => return Err("unterminated inline regular expression flags".into()),
                        }
                    }

                    ['?', '>', ..] if mdq => {
                        idx += 2;
                        RxGroup::Atomic
                    }
                    ['?', ':', ..] => {
                        idx += 2;
                        RxGroup::Plain
                    }
                    ['?', '|', ..] if office.is_some() => {
                        idx += 2;
                        RxGroup::BranchReset {
                            start: group_count,
                            end: group_count,
                        }
                    }
                    ['?', '=' | '!', ..] | ['?', '<', '=' | '!', ..] if rg && !assertions => {
                        return Err("unsupported ERE lookaround".into());
                    }
                    ['?', c @ ('=' | '!'), ..] if assertions => {
                        idx += 2;
                        RxGroup::Assertion {
                            behind: false,
                            positive: *c == '=',
                        }
                    }
                    ['?', '<', c @ ('=' | '!'), ..] if assertions => {
                        idx += 3;
                        RxGroup::Assertion {
                            behind: true,
                            positive: *c == '=',
                        }
                    }
                    tail if !sed
                        && ((!jq && tail.starts_with(&['?', 'P', '<']))
                            || (tail.starts_with(&['?', '<'])
                                && !matches!(tail.get(2), Some('=' | '!')))
                            || office.is_some() && tail.starts_with(&['?', '\'']))
                        && let Some(end) = tail
                            .iter()
                            .skip(2)
                            .position(|&c| c == if tail[1] == '\'' { '\'' } else { '>' })
                            .map(|i| i + 2) =>
                    {
                        let start = if tail[1] == 'P' { 3 } else { 2 };
                        let name = &tail[start..end];
                        if jq && name.is_empty() {
                            return Err("group name is empty".into());
                        }
                        if yq
                            && if re2 {
                                !mdq_class::re2_capture_name(name)
                            } else {
                                name.is_empty()
                                    || !name.iter().all(|c| c.is_ascii_alphanumeric() || *c == '_')
                            }
                        {
                            return Err("invalid named capture".into());
                        }
                        if rg
                            && (!matches!(name.first(), Some(c) if c.is_alphabetic() || *c == '_')
                                || !name
                                    .iter()
                                    .all(|c| c.is_alphanumeric() || "_.[]".contains(*c))
                                || !rg_names.insert(name))
                        {
                            return Err("invalid ERE capture name".into());
                        }
                        idx += end + 1;
                        let name = name.iter().collect::<String>();
                        if (mdq || csvgrep)
                            && (!name.starts_with(|c: char| c == '_' || c.is_alphabetic())
                                || !name.chars().all(|c| c == '_' || c.is_alphanumeric())
                                || mdq_names
                                    .get(&name)
                                    .is_some_and(|&slot| office.is_none() || slot != group_count)
                                || office.is_some()
                                    && mdq_names
                                        .iter()
                                        .any(|(old, &slot)| slot == group_count && *old != name))
                        {
                            return Err(RxParseError::at(idx, "Could not parse group name"));
                        }
                        if mdq || csvgrep {
                            mdq_names.insert(name.clone(), group_count);
                        }
                        RxGroup::Capture(Some(name))
                    }
                    ['?', '<', ..] | ['?', 'P', '<', ..] if rg => {
                        return Err("invalid ERE capture name".into());
                    }
                    ['?', '<', name @ ..] if jq => {
                        if name.is_empty() {
                            return Err("unmatched '(' in regular expression".into());
                        }
                        let end = name.len().saturating_sub(1).max(1);
                        return Err(format!("invalid group name <{}>", name[..end].iter().collect::<String>()).into());
                    }
                    ['?', ..] if rg => return Err("unsupported ERE group syntax".into()),
                    ['?', ..] if jq => return Err("unsupported jq regular expression group".into()),
                    ['?', ..] if yq => return Err("unsupported yq regular expression group".into()),
                    ['?', ..] if csvgrep => {
                        return Err("unsupported csvgrep regular expression group".into());
                    }
                    ['?', ..] if mdq => return Err(RxParseError::at(idx, "Unknown group flag")),
                    _ => RxGroup::Capture(None),
                };
                parsed.requires_vm |= matches!(kind, RxGroup::Assertion { .. });
                let slot = if (mdq || strict_ere || grep || csvgrep)
                    && matches!(kind, RxGroup::Capture(_))
                {
                    group_count += 1;
                    Some(group_count - 1)
                } else {
                    None
                };
                if rg {
                    search_group_starts.push(atom_start);
                }
                groups.push((
                    std::mem::take(&mut out),
                    std::mem::take(&mut alts),
                    kind,
                    slot,
                    outer_mode,
                ));
                continue;
            }
            '|' => {
                if let Some((_, _, RxGroup::BranchReset { start, end }, _, _)) = groups.last_mut() {
                    *end = (*end).max(group_count);
                    group_count = *start;
                }
                parsed.requires_vm |= out.is_empty();
                idx += 1;
                alts.push(std::mem::take(&mut out));
                continue;
            }
            ')' if !groups.is_empty() => {
                idx += 1;
                if rg {
                    atom_start = search_group_starts.pop().unwrap();
                }
                let (outer, outer_alts, mut kind, slot, outer_mode) = groups.pop().unwrap();
                if let RxGroup::BranchReset { end, .. } = &mut kind {
                    *end = (*end).max(group_count);
                    group_count = *end;
                }
                mode = outer_mode;
                if let Some(entry) = slot.and_then(|i| closed.get_mut(i)) {
                    *entry = true;
                }
                parsed.requires_vm |= out.is_empty();
                alts.push(std::mem::replace(&mut out, outer));
                let mut branches = std::mem::replace(&mut alts, outer_alts);
                if (mode.pcre || csvgrep)
                    && matches!(kind, RxGroup::Assertion { behind: true, .. })
                    && rx_fixed_width(&branches).is_none()
                {
                    return Err(if csvgrep {
                        "look-behind requires fixed-width pattern"
                    } else {
                        "PCRE lookbehind requires a fixed-width pattern"
                    }
                    .into());
                }
                if matches!(kind, RxGroup::ConditionTest) {
                    let atom = parsed.close_group(branches, RxGroup::Plain);
                    alts.push(vec![RxToken {
                        atom,
                        case: RxCase::Sensitive,
                        min: 1,
                        max: Some(1),
                        lazy: false,
                    }]);
                    continue;
                }
                if matches!(kind, RxGroup::Conditional) {
                    if branches.len() > 3 {
                        return Err(RxParseError::at(
                            idx,
                            "Opening parenthesis without closing parenthesis",
                        ));
                    }
                    branches.resize_with(3, Vec::new);
                }
                parsed.close_group(branches, kind)
            }
            c => {
                idx += 1;
                RxAtom::Char(c)
            }
        };

        parsed.requires_vm |= matches!(
            atom,
            RxAtom::MdqBoundary(_)
                | RxAtom::MdqPosition(_)
                | RxAtom::CaptureSet(_)
                | RxAtom::WordBoundary(_)
                | RxAtom::WordStart
                | RxAtom::WordEnd
        );
        parsed.cross_line |= matches!(
            atom,
            RxAtom::Any { newline: true, .. }
                | RxAtom::Space(_)
                | RxAtom::Word(true)
                | RxAtom::Digit(true)
                | RxAtom::Char('\n')
                | RxAtom::Begin
                | RxAtom::End
        );
        skip(&mut idx, mode);
        let case = if !mode.icase {
            RxCase::Sensitive
        } else if rg && !unicode_rg {
            RxCase::Ascii
        } else if mdq || unicode_rg {
            RxCase::Mdq
        } else {
            RxCase::Unicode
        };
        let mut min = 1usize;
        let mut max = Some(1usize);
        let mut lazy = mode.ungreedy;
        let mut repeated_atom = false;
        if rg {
            let mut inner = &atom;
            while let RxAtom::Group { index, .. } = inner {
                let [branch] = parsed.groups[*index].as_slice() else {
                    break;
                };
                let [token] = branch.as_slice() else {
                    break;
                };
                if token.min != 1 || token.max != Some(1) {
                    repeated_atom = true;
                    break;
                }
                inner = &token.atom;
            }
        }
        if matches!(
            atom,
            RxAtom::Begin
                | RxAtom::LineBegin(_)
                | RxAtom::End
                | RxAtom::NewlineEnd { .. }
                | RxAtom::MdqBoundary(_)
                | RxAtom::MdqPosition(_)
                | RxAtom::CaptureSet(_)
                | RxAtom::WordBoundary(_)
                | RxAtom::WordStart
                | RxAtom::WordEnd
        ) {
            if rg && matches!(chars.get(idx), Some('*' | '+' | '?' | '{')) {
                return Err("invalid ERE: assertion cannot be quantified".into());
            }
            if (mdq || sed) && matches!(chars.get(idx), Some('*' | '+' | '?' | '{')) {
                atom = parsed.close_group(
                    vec![vec![RxToken {
                        atom,
                        case,
                        min: 1,
                        max: Some(1),
                        lazy: false,
                    }]],
                    RxGroup::Plain,
                );
            } else {
                out.push(RxToken {
                    atom,
                    case,
                    min: 1,
                    max: Some(1),
                    lazy: false,
                });
                continue;
            }
        }
        while idx < chars.len() {
            let before_quantifier = idx;
            match chars[idx] {
                '*' => {
                    min = 0;
                    max = None;
                    idx += 1;
                }
                '+' => {
                    min = 1;
                    max = None;
                    idx += 1;
                }
                '?' => {
                    min = 0;
                    max = Some(1);
                    idx += 1;
                }
                '{' => {
                    if yq {
                        if let Some((low, high, consumed)) =
                            parse_yq_quantifier(&chars[idx..], re2)?
                        {
                            min = low;
                            max = high;
                            idx += consumed;
                        }
                    } else if mdq {
                        let mut at = idx + 1;
                        let count = |at: &mut usize| {
                            let begin = *at;
                            while chars.get(*at).is_some_and(char::is_ascii_digit) {
                                *at += 1;
                            }
                            (begin < *at).then(|| {
                                chars[begin..*at]
                                    .iter()
                                    .collect::<String>()
                                    .parse::<u64>()
                                    .unwrap_or(u64::MAX)
                            })
                        };
                        let low = count(&mut at);
                        let high = if chars.get(at) == Some(&',') {
                            at += 1;
                            count(&mut at)
                        } else {
                            low
                        };
                        if chars.get(at) == Some(&'}')
                            && (low.is_some() || high != Some(0) && at > idx + 1)
                        {
                            const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
                            let low = low.unwrap_or(0);
                            if low > MAX_SAFE_INTEGER
                                || high.is_some_and(|n| n < low || n > MAX_SAFE_INTEGER)
                            {
                                return Err("Regex error: error parsing pattern 0".into());
                            }
                            min = usize::try_from(low).unwrap_or(usize::MAX);
                            max = high.map(|n| usize::try_from(n).unwrap_or(usize::MAX));
                            idx = at + 1;
                        }
                    } else if rg {
                        let end = chars[idx..]
                            .iter()
                            .position(|&c| c == '}')
                            .ok_or("invalid ERE: unclosed repetition interval")?;
                        let body: String = chars[idx + 1..idx + end].iter().collect();
                        let (lo, hi) = body.split_once(',').unwrap_or((&body, &body));
                        if lo.is_empty()
                            || !lo.bytes().chain(hi.bytes()).all(|b| b.is_ascii_digit())
                        {
                            return Err(
                                format!("invalid ERE repetition interval '{{{body}}}'").into()
                            );
                        }
                        let low = lo.parse::<u64>().unwrap_or(u64::MAX);
                        let high = (!hi.is_empty()).then(|| hi.parse::<u64>().unwrap_or(u64::MAX));
                        let bound = if unicode_rg { (1_u64 << 53) - 1 } else { 1000 };
                        if low > bound || high.is_some_and(|n| n < low || n > bound) {
                            return Err(
                                format!("invalid ERE repetition bounds '{{{body}}}'").into()
                            );
                        }
                        parsed.requires_vm |= low > 1000 || high.is_some_and(|n| n > 1000);
                        min = usize::try_from(low).unwrap_or(usize::MAX);
                        max = high.map(|n| usize::try_from(n).unwrap_or(usize::MAX));
                        idx += end + 1;
                    } else if let Some((m_min, m_max, consumed)) = parse_quantifier(&chars[idx..])
                        .filter(|(_, _, used)| !jq || chars[idx + 1..idx + used - 1].iter().all(|c| c.is_ascii_digit() || *c == ','))
                    {
                        if strict_ere {
                            if !chars[idx + 1..idx + consumed - 1]
                                .iter()
                                .all(|c| c.is_ascii_digit() || *c == ',')
                            {
                                return Err("invalid repetition interval".into());
                            }
                            if jq && m_min > m_max.unwrap_or(usize::MAX) {
                                return Err("upper is smaller than lower in repeat range".into());
                            }
                            if m_min > m_max.unwrap_or(usize::MAX)
                                || (m_max.unwrap_or(m_min) as u64) > (1_u64 << 53) - 1
                            {
                                return Err("invalid or excessive repetition interval".into());
                            }
                        }
                        min = m_min;
                        max = m_max;
                        idx += consumed;
                    } else if strict_ere && !yq && !jq {
                        return Err("invalid repetition interval".into());
                    }
                }
                _ => {}
            }
            if mdq
                && office.is_none()
                && idx != before_quantifier
                && let RxAtom::Group {
                    index,
                    kind: RxGroup::Plain,
                    ..
                } = atom
                && matches!(parsed.groups[index].as_slice(), [only] if only.is_empty())
            {
                return Err(RxParseError::at(
                    before_quantifier,
                    "Target of repeat operator is invalid",
                ));
            }
            if !sed && !sed_command && idx < chars.len() && chars[idx] == '?' && idx != before_quantifier {
                lazy = !lazy;
                parsed.requires_vm = true;
                idx += 1;
            } else if (mdq || jq) && idx != before_quantifier && chars.get(idx) == Some(&'+') {
                idx += 1;
                // PCRE2 possessive operators always consume greedily, even with U.
                if office.is_some() {
                    lazy = false;
                }
                let repeated = RxToken {
                    atom,
                    case,
                    min,
                    max,
                    lazy,
                };
                atom = parsed.close_group(vec![vec![repeated]], RxGroup::Atomic);
                min = 1;
                max = Some(1);
            }
            if mdq && idx != before_quantifier && matches!(chars.get(idx), Some('*' | '+' | '?')) {
                return Err(RxParseError::at(
                    idx,
                    "Target of repeat operator is invalid",
                ));
            }
            if yq && idx != before_quantifier {
                if chars[before_quantifier] == '{'
                    && (min >= 2 || max.is_some_and(|n| n >= 2))
                    && !yq_repeat_valid(&atom, max.unwrap_or(min), &parsed.groups, re2)
                {
                    let operator: String = chars[before_quantifier..idx].iter().collect();
                    return Err(format!(
                        "error parsing regexp: invalid repeat count: `{operator}`"
                    )
                    .into());
                }
                let next = match chars.get(idx) {
                    Some('*' | '+' | '?') => Some(idx + 1),
                    Some('{') => parse_yq_quantifier(&chars[idx..], re2)?
                        .map(|(_, _, consumed)| idx + consumed),
                    _ => None,
                };
                if let Some(mut end) = next {
                    if chars.get(end) == Some(&'?') {
                        end += 1;
                    }
                    let operator: String = chars[before_quantifier..end].iter().collect();
                    return Err(format!(
                        "error parsing regexp: invalid nested repetition operator: `{operator}`"
                    )
                    .into());
                }
            }
            // nl and csplit use GNU BRE, which permits stacked repetitions;
            // keep the stricter ERE profiles' existing rejection.
            let gnu_bre = matches!(dialect, RxDialect::Csplit { .. });
            if strict_ere
                && !yq
                && !gnu_bre
                && idx != before_quantifier
                && matches!(chars.get(idx), Some('*' | '+' | '?' | '{'))
            {
                return Err("nested quantifier is not supported".into());
            }
            let stacked = (rg || sed_command || gnu_bre)
                && idx != before_quantifier
                && matches!(chars.get(idx), Some('*' | '+' | '?' | '{'));
            if rg && idx != before_quantifier {
                // The ergonomic grammar serializes a repeated atom as (atom)op.
                // Track those parentheses in the parser, including repetitions
                // exposed through a group, to retain delegated error offsets.
                if repeated_atom {
                    repetition_wrappers.push((atom_start, before_quantifier));
                }
                repeated_atom = true;
            }
            if rg && parsed.bounded_error.is_none() {
                let error = if matches!(atom, RxAtom::Group { nullable: true, .. })
                    && max.is_none_or(|n| n > 1)
                {
                    Some((before_quantifier, "nullable captured repetition"))
                } else {
                    None
                };
                if let Some((pos, message)) = error {
                    parsed.bounded_error = Some((pos, message));
                }
            }
            if stacked {
                let inner = RxToken {
                    atom,
                    case,
                    min,
                    max,
                    lazy,
                };
                atom = parsed.close_group(vec![vec![inner]], RxGroup::Plain);
                lazy = false;
                continue;
            }
            break;
        }
        out.push(RxToken {
            atom,
            case,
            min,
            max,
            lazy,
        });
    }
    if mdq && !groups.is_empty() {
        return Err(RxParseError::at(
            idx,
            "Opening parenthesis without closing parenthesis",
        ));
    }
    if rg && !groups.is_empty() {
        return Err("invalid ERE: unclosed '('".into());
    }
    if (strict_ere || csvgrep) && !groups.is_empty() {
        return Err("unmatched '(' in regular expression".into());
    }
    while let Some((outer, outer_alts, kind, _, _)) = groups.pop() {
        alts.push(std::mem::replace(&mut out, outer));
        let atom = parsed.close_group(std::mem::replace(&mut alts, outer_alts), kind);
        out.push(RxToken {
            atom,
            case: RxCase::Sensitive,
            min: 1,
            max: Some(1),
            lazy: false,
        });
    }
    if let Some(index) = numbered_refs
        .iter()
        .find(|&&n| n < 1.0 || n > group_count as f64)
    {
        if jq {
            return Err("invalid backref number/name".into());
        }
        return Err(format!("Invalid back reference to group {index}").into());
    }
    if !numbered_refs.is_empty() && !mdq_names.is_empty() {
        return Err("Numbered backref/call not allowed because named group was used, use a named backref instead".into());
    }
    parsed.requires_vm |= out.is_empty() && !alts.is_empty();
    alts.push(out);
    parsed.root = alts;
    if let Some((pos, message)) = parsed.bounded_error {
        let (prefix, headers) =
            translate_search_pattern(&chars[..pos].iter().collect::<String>(), true);
        let wrappers: usize = repetition_wrappers
            .iter()
            .map(|&(start, end)| usize::from(start <= pos) + usize::from(end <= pos))
            .sum();
        parsed.bounded_error = Some((
            prefix.encode_utf16().count() - headers + wrappers,
            message,
        ));
    }
    Ok(parsed)
}

// Go treats malformed intervals (including leading zeroes) as literal braces.
fn parse_yq_quantifier(
    chars: &[char],
    re2: bool,
) -> Result<Option<(usize, Option<usize>, usize)>, RxParseError> {
    let mut at = 1;
    let count = |at: &mut usize| {
        let start = *at;
        let mut value = 0usize;
        while let Some(c) = chars.get(*at).filter(|c| c.is_ascii_digit()) {
            value = value
                .saturating_mul(10)
                .saturating_add(*c as usize - '0' as usize);
            *at += 1;
        }
        (start != *at && (!re2 || *at - start <= 9) && (chars[start] != '0' || *at == start + 1))
            .then_some(value)
    };
    let Some(min) = count(&mut at) else {
        return Ok(None);
    };
    let max = if chars.get(at) == Some(&',') {
        at += 1;
        if chars.get(at) == Some(&'}') {
            None
        } else if let Some(max) = count(&mut at) {
            Some(max)
        } else {
            return Ok(None);
        }
    } else {
        Some(min)
    };
    if chars.get(at) != Some(&'}') {
        return Ok(None);
    }
    at += 1;
    if min > 1000 || max.is_some_and(|max| max > 1000 || max < min) {
        let operator: String = chars[..at].iter().collect();
        return Err(format!("error parsing regexp: invalid repeat count: `{operator}`").into());
    }
    Ok(Some((min, max, at)))
}

fn yq_repeat_valid(atom: &RxAtom, count: usize, groups: &[RxBranches], re2: bool) -> bool {
    if count == 0 {
        return true;
    }
    let mut pending = vec![(atom, 1000 / count)];
    while let Some((atom, limit)) = pending.pop() {
        if let RxAtom::Group { index, .. } = atom {
            for token in groups[*index].iter().flatten() {
                if token.max == Some(0) && !re2 {
                    continue;
                }
                let count = token.max.unwrap_or(token.min);
                if count > limit {
                    return false;
                }
                pending.push((&token.atom, if count > 0 { limit / count } else { limit }));
            }
        }
    }
    true
}

fn parse_quantifier(chars: &[char]) -> Option<(usize, Option<usize>, usize)> {
    let close = chars.iter().position(|&c| c == '}')?;
    let body: String = chars[1..close].iter().collect();
    if let Some((a, b)) = body.split_once(',') {
        let min = a.trim().parse::<usize>().ok()?;
        let max = if b.trim().is_empty() {
            None
        } else {
            Some(b.trim().parse::<usize>().ok()?)
        };
        Some((min, max, close + 1))
    } else {
        let exact = body.trim().parse::<usize>().ok()?;
        Some((exact, Some(exact), close + 1))
    }
}

// A fixed-width lookbehind has exactly one possible starting position.
fn rx_fixed_width(alts: &[Vec<RxToken>]) -> Option<usize> {
    let mut width = None;
    for seq in alts {
        let mut sum = 0usize;
        for tok in seq {
            let n = match &tok.atom {
                RxAtom::Backref(_) => return None,
                RxAtom::Begin
                | RxAtom::LineBegin(_)
                | RxAtom::End
                | RxAtom::NewlineEnd { .. }
                | RxAtom::MdqBoundary(_)
                | RxAtom::MdqPosition(_)
                | RxAtom::CaptureSet(_)
                | RxAtom::WordBoundary(_)
                | RxAtom::WordStart
                | RxAtom::WordEnd
                | RxAtom::Group {
                    kind: RxGroup::Assertion { .. },
                    ..
                } => 0,
                RxAtom::Group { width, .. } => (*width)?,
                _ => 1,
            };
            if n != 0 && Some(tok.min) != tok.max {
                return None;
            }
            sum = sum.checked_add(n.checked_mul(tok.min)?)?;
        }
        if width.is_some_and(|w| w != sum) {
            return None;
        }
        width = Some(sum);
    }
    width
}

pub(super) fn mdq_fold(c: char) -> char {
    let mut lower = c.to_lowercase();
    let first = lower.next().unwrap();
    if c == 'ı' || lower.next().is_some() {
        return c;
    }
    let mut upper = first.to_uppercase();
    let candidate = upper.next().unwrap();
    if upper.next().is_some() {
        first
    } else {
        candidate.to_lowercase().next().unwrap()
    }
}

fn folded_in_range(mut folded: impl Iterator<Item = char>, lo: char, hi: char) -> bool {
    folded
        .next()
        .is_some_and(|first| (lo..=hi).contains(&first) && folded.next().is_none())
}

fn matches_char(token: &RxToken, ch: char, ignore_case: bool) -> bool {
    let ignore_case = ignore_case || token.case == RxCase::Ascii;
    match &token.atom {
        RxAtom::Any { newline, nul } => (*newline || ch != '\n') && (*nul || ch != '\0'),
        RxAtom::Char(expected) => {
            if token.case == RxCase::Mdq {
                ch == *expected || mdq_fold(ch) == mdq_fold(*expected)
            } else if token.case == RxCase::Unicode {
                ch == *expected || ch.to_lowercase().eq(expected.to_lowercase())
            } else if ignore_case {
                ch.to_ascii_lowercase() == expected.to_ascii_lowercase()
            } else {
                ch == *expected
            }
        }
        RxAtom::MdqClass(edges, invert) => {
            (edges.partition_point(|&edge| edge <= ch as u32) % 2 == 1) ^ invert
        }
        RxAtom::Digit(inv) => ch.is_ascii_digit() ^ inv,
        RxAtom::Word(inv) => is_word_char(ch) ^ inv,
        RxAtom::Space(inv) => ch.is_ascii_whitespace() ^ inv,
        RxAtom::Class { negate, chars } => {
            let inside = chars.iter().any(|&(s, e)| {
                let range = s..=e;
                range.contains(&ch)
                    || token.case == RxCase::Unicode
                        && (folded_in_range(ch.to_lowercase(), s, e)
                            || folded_in_range(ch.to_uppercase(), s, e))
                    || ignore_case
                        && (range.contains(&ch.to_ascii_lowercase())
                            || range.contains(&ch.to_ascii_uppercase()))
            });
            inside ^ negate
        }
        RxAtom::Group { .. }
        | RxAtom::Backref(_)
        | RxAtom::Begin
        | RxAtom::LineBegin(_)
        | RxAtom::NewlineEnd { .. }
        | RxAtom::End
        | RxAtom::MdqBoundary(_)
        | RxAtom::MdqPosition(_)
        | RxAtom::CaptureSet(_)
        | RxAtom::WordBoundary(_)
        | RxAtom::WordStart
        | RxAtom::WordEnd => false,
    }
}

#[derive(Clone)]
enum RxOp {
    Atom(RxToken),
    Probe {
        behind: bool,
        positive: bool,
        width: Option<usize>,
        after: usize,
    },
    ProbeEnd {
        consume: bool,
    },
    Condition {
        yes: usize,
        no: usize,
    },
    Split(usize),
    Jump(usize),
    Open {
        slot: usize,
        until: usize,
    },
    Close(usize),
    Enter,
    Repeat {
        min: usize,
        max: Option<usize>,
        lazy: bool,
        after: usize,
    },
    Again(usize),
}

#[derive(Clone)]
struct RxProgram {
    ops: Vec<RxOp>,
    groups: usize,
    names: Vec<(String, usize)>,
    backrefs: bool,
    nonempty: bool,
    excel: bool,
    reject_open_backrefs: bool,
}

#[derive(Clone)]
struct RxMatch {
    incomplete: bool,
    pc: usize,
    start: usize,
    pos: usize,
    caps: Vec<Option<(usize, usize)>>,
    // Repeat count and progress position; RE2 stores the repeat instruction
    // instead of a progress position, because its seen states stop empty cycles.
    repeats: Vec<(usize, usize)>,
}

struct AssertionFrame {
    resume: RxMatch,
    body: usize,
    origin: usize,
    last_origin: usize,
    end: Option<usize>,
    positive: bool,
    otherwise: Option<usize>,
    pending_base: usize,
    seen: std::collections::HashSet<(
        usize,
        usize,
        Vec<(usize, usize)>,
        Vec<Option<(usize, usize)>>,
    )>,
}

// Parsing, compilation and teardown all use flat storage. Each open group
// has one frame; finishing a child patches its parent's pending instructions.
#[derive(Default)]
struct CompileFrame {
    branches: std::vec::IntoIter<Vec<RxToken>>,
    tokens: std::vec::IntoIter<RxToken>,
    split: Option<usize>,
    jumps: Vec<usize>,
    close: Option<usize>,
    consume: bool,
    condition: Option<usize>,
    repeat: Option<usize>,
    reset: Option<(usize, usize)>,
}

impl RxProgram {
    fn new(mut parsed: ParsedRegex) -> Self {
        let mut program = Self {
            ops: Vec::new(),
            groups: 0,
            names: Vec::new(),
            backrefs: false,
            nonempty: false,
            excel: false,
            reject_open_backrefs: false,
        };
        let ops = &mut program.ops;
        let mut frames = vec![CompileFrame {
            branches: parsed.root.into_iter(),
            ..Default::default()
        }];
        while !frames.is_empty() {
            let root = frames.len() == 1;
            let frame = frames.last_mut().unwrap();
            let repeat = if let Some(mut tok) = frame.tokens.next() {
                let grouped = matches!(tok.atom, RxAtom::Group { .. });
                let variable = tok.max != Some(tok.min);
                // A terminal scalar run can be scanned directly. Before another atom,
                // put variable counts on the worklist so converging paths share states.
                let repeat = ((grouped && (tok.min != 1 || tok.max != Some(1)))
                    || (variable && !(root && frame.tokens.len() == 0)))
                    .then(|| {
                        ops.push(RxOp::Enter);
                        let head = ops.len();
                        ops.push(RxOp::Repeat {
                            min: tok.min,
                            max: tok.max,
                            lazy: tok.lazy,
                            after: 0,
                        });
                        head
                    });
                if let RxAtom::Group {
                    index, width, kind, ..
                } = tok.atom
                {
                    let open = ops.len();
                    // An atomic group commits to the first successful path just like
                    // a positive lookahead, but also consumes the matched input.
                    let consume = matches!(kind, RxGroup::Atomic);
                    let condition = matches!(kind, RxGroup::Conditional).then_some(open);
                    let reset = if let RxGroup::BranchReset { start, end } = kind {
                        Some((start, end))
                    } else {
                        None
                    };
                    match kind {
                        RxGroup::ConditionTest => unreachable!(),
                        RxGroup::Conditional => ops.push(RxOp::Condition { yes: 0, no: 0 }),
                        RxGroup::Atomic => ops.push(RxOp::Probe {
                            behind: false,
                            positive: true,
                            width: Some(0),
                            after: 0,
                        }),
                        RxGroup::Assertion { behind, positive } => ops.push(RxOp::Probe {
                            behind,
                            positive,
                            width: if behind { width } else { Some(0) },
                            after: 0,
                        }),
                        RxGroup::Capture(name) => {
                            let slot = program.groups;
                            if let Some(name) = name {
                                program.names.push((name, slot));
                            }
                            program.groups += 1;
                            ops.push(RxOp::Open {
                                slot,
                                until: slot + 1,
                            });
                        }
                        RxGroup::Plain | RxGroup::BranchReset { .. } => {}
                    }
                    frames.push(CompileFrame {
                        branches: std::mem::take(&mut parsed.groups[index]).into_iter(),
                        close: (ops.len() > open && condition.is_none()).then_some(open),
                        consume,
                        condition,
                        repeat,
                        reset,
                        ..Default::default()
                    });
                    continue;
                }
                program.backrefs |= matches!(tok.atom, RxAtom::Backref(_) | RxAtom::CaptureSet(_));
                if repeat.is_some() {
                    tok.min = 1;
                    tok.max = Some(1);
                }
                ops.push(RxOp::Atom(tok));
                repeat
            } else {
                if let Some(split) = frame.split.take() {
                    frame.jumps.push(ops.len());
                    ops.push(RxOp::Jump(0));
                    ops[split] = RxOp::Split(ops.len());
                }
                if let Some(seq) = frame.branches.next() {
                    if let Some((start, _)) = frame.reset {
                        program.groups = start;
                    }
                    if let Some(open) = frame.condition {
                        match frame.branches.len() {
                            1 => {
                                ops.push(RxOp::ProbeEnd { consume: true });
                                let dest = ops.len();
                                if let RxOp::Condition { yes, .. } = &mut ops[open] {
                                    *yes = dest;
                                }
                            }
                            0 => {
                                frame.jumps.push(ops.len());
                                ops.push(RxOp::Jump(0));
                                let dest = ops.len();
                                if let RxOp::Condition { no, .. } = &mut ops[open] {
                                    *no = dest;
                                }
                            }
                            _ => {}
                        }
                    } else if frame.branches.len() != 0 {
                        frame.split = Some(ops.len());
                        ops.push(RxOp::Split(0));
                    }
                    frame.tokens = seq.into_iter();
                    continue;
                }
                let frame = frames.pop().unwrap();
                if let Some((_, end)) = frame.reset {
                    program.groups = end;
                }
                for jump in frame.jumps {
                    ops[jump] = RxOp::Jump(ops.len());
                }
                if let Some(open) = frame.close {
                    let end = ops.len();
                    let close = match &mut ops[open] {
                        RxOp::Open { slot, until } => {
                            *until = program.groups;
                            RxOp::Close(*slot)
                        }
                        RxOp::Probe { after, .. } => {
                            *after = end + 1;
                            RxOp::ProbeEnd {
                                consume: frame.consume,
                            }
                        }
                        _ => unreachable!(),
                    };
                    ops.push(close);
                }
                frame.repeat
            };
            if let Some(head) = repeat {
                ops.push(RxOp::Again(head));
                let end = ops.len();
                if let RxOp::Repeat { after, .. } = &mut ops[head] {
                    *after = end;
                }
            }
        }
        program
    }

    #[allow(clippy::too_many_arguments)]
    fn run(
        &self,
        hay: &[(usize, char)],
        range: std::ops::RangeInclusive<usize>,
        icase: bool,
        search: RxSearch,
        scalar_boundary: bool,
        capture: bool,
        mut charge: impl FnMut(usize) -> Option<()>,
        accept: impl Fn(usize) -> bool,
    ) -> Option<RxMatch> {
        let first = !matches!(
            search,
            RxSearch::Longest | RxSearch::AwkRecord | RxSearch::BytewiseLongest | RxSearch::Expr
        );
        let (start, stop) = range.into_inner();
        charge(
            self.groups
                .saturating_mul(std::mem::size_of::<Option<(usize, usize)>>()),
        )?;
        let mut state = RxMatch {
            incomplete: false,
            pc: 0,
            start,
            pos: start,
            caps: vec![
                None;
                if capture || self.backrefs {
                    self.groups
                } else {
                    0
                }
            ],
            repeats: Vec::new(),
        };
        let mut pending = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut best: Option<RxMatch> = None;
        let mut assertions: Vec<AssertionFrame> = Vec::new();
        'search: loop {
            loop {
                // Cover state copies, hash keys, captures and assertion frames before
                // following a path. Unbounded callers specialize this callback away.
                let state_bytes = std::mem::size_of::<RxMatch>()
                    .saturating_add(
                        state
                            .caps
                            .len()
                            .saturating_mul(std::mem::size_of::<Option<(usize, usize)>>()),
                    )
                    .saturating_add(
                        state
                            .repeats
                            .len()
                            .saturating_mul(std::mem::size_of::<(usize, usize)>()),
                    );
                // Required empty RE2 copies still execute each instruction, but
                // counter and capture-offset updates do not allocate new states.
                let forced_repeat = search == RxSearch::Re2
                    && matches!(self.ops.get(state.pc), Some(RxOp::Repeat { min, max, .. })
                        if state.repeats.last().unwrap().0 < *min
                            || Some(state.repeats.last().unwrap().0) == *max);
                let in_place = search == RxSearch::Re2
                    && matches!(
                        self.ops.get(state.pc),
                        Some(RxOp::Jump(_) | RxOp::Open { .. } | RxOp::Close(_) | RxOp::Again(_))
                    );
                charge(if in_place || forced_repeat {
                    1
                } else {
                    state_bytes
                        .saturating_mul(4)
                        .saturating_add(std::mem::size_of::<AssertionFrame>())
                })?;
                let Some(op) = self.ops.get(state.pc) else {
                    if (!self.nonempty || state.pos > start)
                        && accept(state.pos)
                        && best.as_ref().is_none_or(|m| m.pos < state.pos)
                    {
                        if first || state.pos == hay.len() {
                            return Some(state);
                        }
                        best = Some(state);
                    }
                    break;
                };
                state.pc += 1;
                match op {
                    RxOp::Probe { .. } | RxOp::Condition { .. } => {
                        let (behind, positive, width, after, otherwise) = match *op {
                            RxOp::Probe {
                                behind,
                                positive,
                                width,
                                after,
                            } => (behind, positive, width, after, None),
                            RxOp::Condition { yes, no } => (false, true, Some(0), yes, Some(no)),
                            _ => unreachable!(),
                        };
                        let pos = state.pos;
                        let origin = match width {
                            Some(w) if w > pos => {
                                if positive {
                                    break;
                                }
                                state.pc = after;
                                continue;
                            }
                            Some(w) => pos - w,
                            None => 0,
                        };
                        let body = state.pc;
                        state.pc = after;
                        let probe = RxMatch {
                            incomplete: false,
                            pc: body,
                            start: state.start,
                            pos: origin,
                            caps: state.caps.clone(),
                            repeats: Vec::new(),
                        };
                        assertions.push(AssertionFrame {
                            resume: state,
                            body,
                            origin,
                            last_origin: if width.is_some() { origin } else { pos },
                            end: behind.then_some(pos),
                            positive,
                            otherwise,
                            pending_base: pending.len(),
                            seen: std::mem::take(&mut seen),
                        });
                        state = probe;
                    }
                    RxOp::ProbeEnd { consume } => {
                        let frame = assertions.last().unwrap();
                        if frame.end.is_some_and(|end| state.pos != end) {
                            break;
                        }
                        let frame = assertions.pop().unwrap();
                        seen = frame.seen;
                        pending.truncate(frame.pending_base);
                        if !frame.positive {
                            break;
                        }
                        state = RxMatch {
                            start: state.start,
                            pos: if *consume {
                                state.pos
                            } else {
                                frame.resume.pos
                            },
                            caps: state.caps,
                            ..frame.resume
                        };
                    }
                    RxOp::Jump(dest) => state.pc = *dest,
                    RxOp::Open { slot, until } if !state.caps.is_empty() => {
                        // PCRE and RE2 keep a nested group's last successful capture when
                        // a later iteration skips it. Cell search/JS clears it.
                        if !matches!(search, RxSearch::Expr | RxSearch::Re2) && !self.excel {
                            state.caps[*slot..*until].fill(None);
                        }
                        // mdq distinguishes an open group from a closed empty capture.
                        state.caps[*slot] = Some((
                            state.pos,
                            if self.reject_open_backrefs || matches!(search, RxSearch::Mdq { .. }) {
                                usize::MAX
                            } else {
                                state.pos
                            },
                        ));
                    }
                    RxOp::Close(slot) if !state.caps.is_empty() => {
                        state.caps[*slot].as_mut().unwrap().1 = state.pos;
                    }
                    RxOp::Open { .. } | RxOp::Close(_) => {}
                    RxOp::Enter => state.repeats.push((
                        0,
                        if search == RxSearch::Re2 {
                            state.pc
                        } else {
                            state.pos
                        },
                    )),
                    RxOp::Again(head) => {
                        let RxOp::Repeat {
                            min,
                            max,
                            lazy,
                            after,
                        } = self.ops[*head]
                        else {
                            unreachable!()
                        };
                        let (count, from) = state.repeats.last_mut().unwrap();
                        if search == RxSearch::Re2 {
                            // Finite copies have distinct instructions. The final
                            // required copy of an unbounded repeat shares its body
                            // with every later iteration, including empty paths.
                            if max.is_some() || *count < min {
                                *count += 1;
                            }
                        } else if state.pos == *from {
                            if self.excel {
                                // Finite repeats try every remaining copy, including
                                // empty captures and alternatives needed by a suffix.
                                // Commit an unbounded repeat's final empty capture, then
                                // exit once the required copies are complete.
                                *count += 1;
                                if max.is_none() && *count >= min {
                                    state.repeats.pop();
                                    state.pc = after;
                                    continue;
                                }
                            } else if search == RxSearch::Expr && max.is_some() {
                                // Each optional copy may capture the empty string.
                                *count += 1;
                            } else if let Some(max) = max
                                && matches!(search, RxSearch::Rg { .. })
                            {
                                // Finite repeats in the scalar matcher allow a final empty
                                // capture. Repeating that same path cannot advance the cursor.
                                *count = if lazy && *count < min { min } else { max };
                            } else {
                                if *count >= min {
                                    break;
                                }
                                *count = min;
                            }
                        } else if max.is_some() || *count < min || self.excel && *count == 0 {
                            *count += 1;
                        }
                        if Some(*count) == max {
                            state.repeats.pop();
                            state.pc = after;
                        } else {
                            if search != RxSearch::Re2 {
                                *from = state.pos;
                            }
                            state.pc = *head;
                        }
                    }
                    RxOp::Split(_) | RxOp::Repeat { .. } => {
                        // At the same instruction only backreferences can distinguish paths
                        // by their captures. Keep the first path for equal-length ties.
                        if !forced_repeat
                            && !seen.insert((
                                state.pc,
                                state.pos,
                                if search == RxSearch::Re2 {
                                    state
                                        .repeats
                                        .iter()
                                        .map(|&(count, head)| {
                                            let RxOp::Repeat { min, max, .. } = self.ops[head]
                                            else {
                                                unreachable!()
                                            };
                                            (
                                                if max.is_none() {
                                                    count.min(min.saturating_sub(1))
                                                } else {
                                                    count
                                                },
                                                0,
                                            )
                                        })
                                        .collect()
                                } else {
                                    state.repeats.clone()
                                },
                                if self.backrefs {
                                    state.caps.clone()
                                } else {
                                    Vec::new()
                                },
                            ))
                        {
                            break;
                        }
                        match op {
                            RxOp::Split(next) => pending.push(RxMatch {
                                pc: *next,
                                ..state.clone()
                            }),
                            RxOp::Repeat {
                                min,
                                max,
                                lazy,
                                after,
                            } => {
                                let count = state.repeats.last().unwrap().0;
                                if Some(count) == *max {
                                    state.repeats.pop();
                                    state.pc = *after;
                                } else if count >= *min {
                                    let mut exit = state.clone();
                                    exit.repeats.pop();
                                    exit.pc = *after;
                                    if *lazy {
                                        std::mem::swap(&mut state, &mut exit);
                                    }
                                    pending.push(exit);
                                }
                            }
                            _ => unreachable!(),
                        }
                    }
                    RxOp::Atom(tok) => {
                        // A streaming record separator must not treat the current
                        // chunk boundary as EOF, including end/word assertions.
                        if search == RxSearch::AwkRecord && state.pos == hay.len() {
                            return Some(RxMatch {
                                incomplete: true,
                                ..state
                            });
                        }
                        if let RxAtom::CaptureSet(slot) = tok.atom {
                            if state.caps.get(slot).is_none_or(Option::is_none) {
                                break;
                            }
                            continue;
                        }
                        if let RxAtom::MdqPosition(kind) = tok.atom
                            && let RxSearch::Mdq {
                                continuation,
                                trailing_start,
                            } = search
                        {
                            match kind {
                                'K' => state.start = state.pos,
                                'G' if state.pos != continuation => break,
                                'Z' if state.pos < trailing_start => break,
                                '^' if state.pos != 0
                                    && hay[state.pos - 1].1 != '\n'
                                    && !(hay[state.pos - 1].1 == '\r'
                                        && hay.get(state.pos).is_none_or(|&(_, c)| c != '\n')) =>
                                {
                                    break;
                                }
                                '$' if state.pos != hay.len()
                                    && hay[state.pos].1 != '\r'
                                    && !(hay[state.pos].1 == '\n'
                                        && (state.pos == 0 || hay[state.pos - 1].1 != '\r')) =>
                                {
                                    break;
                                }
                                _ => {}
                            }
                            continue;
                        }
                        if !scalar_boundary && matches!(tok.atom, RxAtom::MdqBoundary(_)) {
                            break;
                        }
                        if let Some(ok) = check_boundary_atom(&tok.atom, hay, state.pos) {
                            if !ok {
                                break;
                            }
                            continue;
                        }
                        let reference = if let RxAtom::Backref(i) = tok.atom {
                            match state
                                .caps
                                .get(i)
                                .copied()
                                .flatten()
                                .filter(|&(_, end)| end != usize::MAX)
                            {
                                Some((lo, hi)) if lo == hi => continue,
                                Some(range) => Some(range),
                                None if tok.min == 0 => continue,
                                None => break,
                            }
                        } else {
                            None
                        };
                        let width = reference.map_or(1, |(lo, hi)| hi - lo);
                        let mut end = state.pos;
                        let bound = assertions
                            .last()
                            .and_then(|frame| frame.end)
                            .unwrap_or(stop);
                        let limit = tok.max.unwrap_or(usize::MAX).min((bound - end) / width);
                        let atom_work = match &tok.atom {
                            RxAtom::Class { chars, .. } => chars.len().saturating_add(1),
                            RxAtom::MdqClass(edges, _) => {
                                (edges.len().saturating_add(1).ilog2() as usize).saturating_add(1)
                            }
                            _ => 1,
                        };
                        for _ in 0..limit {
                            charge(width.saturating_mul(16).saturating_add(atom_work))?;
                            let ok = if let Some((lo, hi)) = reference {
                                let left = &hay[lo..hi];
                                let right = &hay[end..end + width];
                                if tok.case == RxCase::Mdq {
                                    left.iter()
                                        .zip(right)
                                        .all(|(&(_, a), &(_, b))| mdq_fold(a) == mdq_fold(b))
                                } else if tok.case == RxCase::Unicode
                                    && left.iter().chain(right).any(|&(_, c)| !c.is_ascii())
                                {
                                    let lower = |chars: &[(usize, char)]| {
                                        chars
                                            .iter()
                                            .map(|&(_, c)| c)
                                            .collect::<String>()
                                            .to_lowercase()
                                    };
                                    lower(left) == lower(right)
                                } else {
                                    left.iter().zip(right).all(|(&(_, a), &(_, b))| {
                                        a == b
                                            || (icase || tok.case != RxCase::Sensitive)
                                                && a.eq_ignore_ascii_case(&b)
                                    })
                                }
                            } else {
                                matches_char(tok, hay[end].1, icase)
                            };
                            if !ok {
                                break;
                            }
                            end += width;
                        }
                        if search == RxSearch::AwkRecord
                            && end == hay.len()
                            && (end - state.pos) / width < tok.max.unwrap_or(usize::MAX)
                        {
                            return Some(RxMatch {
                                incomplete: true,
                                ..state
                            });
                        }
                        if (end - state.pos) / width < tok.min {
                            break;
                        }
                        let low = state.pos + tok.min * width;
                        if tok.lazy && first {
                            for n in (1..=(end - low) / width).rev() {
                                let pos = low + n * width;
                                charge(state_bytes)?;
                                pending.push(RxMatch {
                                    pos,
                                    ..state.clone()
                                });
                            }
                            state.pos = low;
                        } else {
                            if state.pc != self.ops.len() || !accept(end) {
                                for pos in (low..end).step_by(width) {
                                    charge(state_bytes)?;
                                    pending.push(RxMatch {
                                        pos,
                                        ..state.clone()
                                    });
                                }
                            }
                            state.pos = end;
                        }
                    }
                }
            }
            // Once all alternatives in an assertion fail, try its next possible
            // start (variable-width lookbehind), or resume a negative assertion.
            while let Some(frame) = assertions.last_mut() {
                charge(
                    std::mem::size_of::<AssertionFrame>()
                        .saturating_add(frame.resume.caps.len().saturating_mul(24)),
                )?;
                if pending.len() != frame.pending_base {
                    break;
                }
                if frame.origin < frame.last_origin {
                    frame.origin += 1;
                    seen.clear();
                    state = RxMatch {
                        incomplete: false,
                        pc: frame.body,
                        start: frame.resume.start,
                        pos: frame.origin,
                        caps: frame.resume.caps.clone(),
                        repeats: Vec::new(),
                    };
                    continue 'search;
                }
                let frame = assertions.pop().unwrap();
                seen = frame.seen;
                if let Some(dest) = frame.otherwise {
                    state = frame.resume;
                    state.pc = dest;
                    continue 'search;
                }
                if !frame.positive {
                    state = frame.resume;
                    continue 'search;
                }
            }
            match pending.pop() {
                Some(next) => state = next,
                None => return best,
            }
        }
    }
}

pub fn regex_captures(pat: &str, text: &str, ignore_case: bool) -> Option<Vec<String>> {
    let program = RxProgram::new(
        parse_rx_branches(pat, false, RxDialect::Auto).expect("permissive regex parser"),
    );
    let hay: Vec<_> = text.char_indices().collect();
    let byte = |i| hay.get(i).map_or(text.len(), |&(offset, _)| offset);
    for start in 0..=hay.len() {
        if let Some(m) = program.run(
            &hay,
            start..=hay.len(),
            ignore_case,
            RxSearch::First,
            true,
            true,
            |_| Some(()),
            |_| true,
        ) {
            return Some(
                std::iter::once(Some((start, m.pos)))
                    .chain(m.caps)
                    .map(|cap| {
                        cap.map_or_else(String::new, |(lo, hi)| text[byte(lo)..byte(hi)].to_owned())
                    })
                    .collect(),
            );
        }
    }
    None
}

pub fn regex_capture_spans_in_hay(
    pat: &str,
    hay: &[(usize, char)],
    start: usize,
    end: usize,
    ignore_case: bool,
) -> Vec<Option<(usize, usize)>> {
    let program = RxProgram::new(
        parse_rx_branches(pat, false, RxDialect::Auto).expect("permissive regex parser"),
    );
    program
        .run(
            hay,
            start..=hay.len(),
            ignore_case,
            RxSearch::First,
            true,
            true,
            |_| Some(()),
            |pos| pos == end,
        )
        .map_or_else(|| vec![None; program.groups], |m| m.caps)
}

fn expand_regex_replacement(
    replacement: &str,
    matched: &[u8],
    text: &[u8],
    caps: &[Option<(usize, usize)>],
    bytewise: bool,
) -> String {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum CaseMode {
        None,
        UpperAll,
        LowerAll,
    }
    let mut mode = CaseMode::None;
    let mut next_char_case: Option<bool> = None;
    let push_converted =
        |out: &mut String, s: &str, mode: CaseMode, next_case: &mut Option<bool>| {
            for ch in s.chars() {
                if bytewise {
                    let upper = next_case.take().or(match mode {
                        CaseMode::None => None,
                        CaseMode::UpperAll => Some(true),
                        CaseMode::LowerAll => Some(false),
                    });
                    out.push(match upper {
                        Some(true) => ch.to_ascii_uppercase(),
                        Some(false) => ch.to_ascii_lowercase(),
                        None => ch,
                    });
                } else if let Some(upper) = next_case.take() {
                    if upper {
                        for uc in ch.to_uppercase() {
                            out.push(uc);
                        }
                    } else {
                        for lc in ch.to_lowercase() {
                            out.push(lc);
                        }
                    }
                } else {
                    match mode {
                        CaseMode::None => out.push(ch),
                        CaseMode::UpperAll => {
                            for uc in ch.to_uppercase() {
                                out.push(uc);
                            }
                        }
                        CaseMode::LowerAll => {
                            for lc in ch.to_lowercase() {
                                out.push(lc);
                            }
                        }
                    }
                }
            }
        };
    let matched_str = crate::vfs::bytes_to_stream_string(matched);
    let mut out = String::new();
    let mut chars = replacement.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('0') => {
                    push_converted(&mut out, &matched_str, mode, &mut next_char_case);
                }
                Some(d @ '1'..='9') => {
                    let idx = (d as u8 - b'1') as usize;
                    if let Some(Some((lo, hi))) = caps.get(idx) {
                        push_converted(
                            &mut out, &crate::vfs::bytes_to_stream_string(&text[*lo..*hi]),
                            mode, &mut next_char_case,
                        );
                    }
                }
                Some('U') => mode = CaseMode::UpperAll,
                Some('L') => mode = CaseMode::LowerAll,
                Some('E') => {
                    mode = CaseMode::None;
                    next_char_case = None;
                }
                Some('u') => next_char_case = Some(true),
                Some('l') => next_char_case = Some(false),
                Some('&') => out.push('&'),
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some(other) => {
                    let mut tmp = String::new();
                    tmp.push(other);
                    push_converted(&mut out, &tmp, mode, &mut next_char_case);
                }
                None => out.push('\\'),
            }
        } else if c == '&' {
            push_converted(&mut out, &matched_str, mode, &mut next_char_case);
        } else {
            let mut tmp = String::new();
            tmp.push(c);
            push_converted(&mut out, &tmp, mode, &mut next_char_case);
        }
    }
    out
}

pub fn replace_regex_in_text(
    text: &str,
    pat: &str,
    replacement: &str,
    ignore_case: bool,
    global: bool,
    nth: Option<usize>,
) -> (String, bool) {
    // Tar validates the expression before publishing any archive bytes.
    let branches = parse_rx_branches(pat, false, RxDialect::Tar)
        .expect("validated tar transform expression");
    let (out, count) = ZeroRegex::from_branches([branches], ignore_case, false, false).replace_count(
        text,
        replacement,
        global,
        nth,
    );
    (out, count > 0)
}

fn apply_rg_line_replace(
    line: &[u8],
    offset: usize,
    spans: &[(usize, usize)],
    replacements: &BTreeMap<usize, Vec<u8>>,
) -> Vec<u8> {
    let mut out = Vec::new();
    let mut last = 0;
    for &(s, e) in spans {
        out.extend_from_slice(&line[last..s]);
        out.extend_from_slice(&replacements[&(offset + s)]);
        last = e;
    }
    out.extend_from_slice(&line[last..]);
    out
}

fn rg_json_data(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => format!(
            "{{\"text\":\"{}\"}}",
            json_escape_str(&crate::vfs::shell_text(text))
        ),
        Err(_) => format!("{{\"bytes\":\"{}\"}}", super::archive::base64_encode(bytes)),
    }
}

enum RgReplacementPart<'a> {
    Literal(&'a str),
    Match,
    Group(usize),
}

fn parse_rg_replacement<'a>(
    mut source: &'a str,
    names: &[(String, usize)],
) -> Vec<RgReplacementPart<'a>> {
    use RgReplacementPart::*;
    let mut parts = Vec::new();
    while let Some((literal, rest)) = source.split_once('$') {
        if !literal.is_empty() {
            parts.push(Literal(literal));
        }
        if let Some(tail) = rest.strip_prefix('$') {
            parts.push(Literal("$"));
            source = tail;
            continue;
        }
        let braced = rest.starts_with('{');
        let key = if braced { &rest[1..] } else { rest };
        let n = key
            .bytes()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == b'_')
            .count();
        if n == 0 || (braced && !key[n..].starts_with('}')) {
            parts.push(Literal("$"));
            source = rest;
            continue;
        }
        source = &key[n + usize::from(braced)..];
        match key[..n].parse::<usize>() {
            Ok(0) => parts.push(Match),
            Ok(i) => parts.push(Group(i - 1)),
            Err(_) => {
                if let Some((_, i)) = names.iter().rev().find(|(name, _)| name == &key[..n]) {
                    parts.push(Group(*i));
                }
            }
        }
    }
    if !source.is_empty() {
        parts.push(Literal(source));
    }
    parts
}

fn json_escape_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            other => out.push(other),
        }
    }
    out
}

// Translate grep syntax to the common search parser. The bounded provider's
// diagnostics refer to its translated ERE, where group names are omitted.
fn translate_search_pattern(source: &str, extended: bool) -> (String, usize) {
    let mut out = String::with_capacity(source.len());
    let mut group_headers = 0;
    let mut chars = source.chars().peekable();
    let mut bracket = false;
    let mut first_member = false;
    let mut branch_start = true;
    while let Some(c) = chars.next() {
        let first = branch_start;
        branch_start = false;
        if !bracket
            && (extended && c == '{' || !extended && c == '\\' && chars.next_if_eq(&'{').is_some())
        {
            out.push('{');
            let start = out.len();
            let mut closed = false;
            while let Some(c) = chars.next() {
                if extended && c == '}'
                    || !extended && c == '\\' && chars.next_if_eq(&'}').is_some()
                {
                    closed = true;
                    break;
                }
                out.push(c);
            }
            let body = &out[start..];
            let (left, right) = body.split_once(',').unwrap_or((body, body));
            if closed
                && !left.is_empty()
                && left
                    .bytes()
                    .chain(right.bytes())
                    .all(|b| b.is_ascii_digit())
                && let Ok(lo @ 0..=1000) = left.parse::<usize>()
            {
                let hi = right.parse::<usize>().ok();
                if right.is_empty() || hi.is_some_and(|n| (lo..=1000).contains(&n)) {
                    out.truncate(start);
                    out.push_str(&lo.to_string());
                    if hi != Some(lo) {
                        out.push(',');
                        if let Some(n) = hi {
                            out.push_str(&n.to_string());
                        }
                    }
                }
            }
            if closed {
                out.push('}');
            }
        } else if c == '\\'
            && let Some(next) = chars.next()
        {
            if !bracket && !extended && "()+?|}".contains(next) {
                branch_start = matches!(next, '(' | '|');
                out.push(next);
                continue;
            }
            let class = match next {
                'd' | 'D' => "0-9",
                'w' | 'W' => "[:alnum:]_",
                's' | 'S' => "[:space:]",
                _ => "",
            };
            if !class.is_empty() && (!bracket || next.is_ascii_lowercase()) {
                if !bracket {
                    out.push('[');
                    if next.is_ascii_uppercase() {
                        out.push('^');
                    }
                }
                out.push_str(class);
                if !bracket {
                    out.push(']');
                }
            } else if matches!(next, 't' | 'r') {
                out.push(if next == 't' { '\t' } else { '\r' });
            } else {
                let escapes = if bracket {
                    r"]\^-nDWS"
                } else {
                    r"\.^$*+?()[]{}|bB<>n123456789"
                };
                if escapes.contains(next) {
                    out.push('\\');
                }
                out.push(next);
            }
            first_member = false;
        } else if bracket {
            if c == '[' && chars.peek() == Some(&':') {
                out.push(c);
                for c in chars.by_ref() {
                    out.push(c);
                    if c == ']' {
                        break;
                    }
                }
            } else {
                if c == ']' && !first_member {
                    bracket = false;
                }
                out.push(c);
            }
            first_member = false;
        } else if c == '[' {
            out.push(c);
            if chars.next_if_eq(&'^').is_some() {
                out.push('^');
            }
            bracket = true;
            first_member = true;
        } else if extended && c == '(' && chars.peek() == Some(&'?') {
            out.push(c);
            let mut tail = chars.clone();
            tail.next();
            if tail.next_if_eq(&':').is_some() {
                chars = tail;
                continue;
            }
            tail.next_if_eq(&'P');
            if tail.next_if_eq(&'<').is_some() && !matches!(tail.peek(), Some('=' | '!')) {
                let start = out.len();
                for c in chars.by_ref() {
                    out.push(c);
                    if c == '>' {
                        break;
                    }
                }
                group_headers += out[start..].encode_utf16().count();
            }
        } else {
            if !extended && ("()+?|{}".contains(c) || first && c == '*') || c == ']' || c == '}' {
                out.push('\\');
            }
            out.push(c);
        }
    }
    (out, group_headers)
}

fn cmd_grep(
    invoked_as: &str,
    args: &[String],
    mut stdin: CommandInput,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .find_map(|key| env.get(*key).filter(|value| !value.is_empty()))
        .map(String::as_str)
        .unwrap_or("C.UTF-8");
    let byte_locale = matches!(locale, "C" | "POSIX");
    let mut line_buffered = false;
    let mut ignore_case = false;
    let mut invert = false;
    let mut count_only = false;
    let mut line_number = false;
    let mut byte_offset = false;
    let mut null_delim = false;
    let mut null_data = false;
    let mut files_with_matches = false;
    let mut files_without_match = false;
    let mut only_matching = false;
    let mut word_regexp = false;
    let mut line_regexp = false;
    let mut fixed_strings = invoked_as == "fgrep";
    let mut extended_regexp = invoked_as == "egrep";
    let mut matcher: Option<char> = match invoked_as {
        "egrep" => Some('E'),
        "fgrep" => Some('F'),
        _ => None,
    };
    let mut recursive = invoked_as == "rgrep";
    let mut saw_recursive = recursive;
    let mut dereference_recursive = false;
    let mut dir_action: Option<String> = None;
    let mut quiet = false;
    let mut no_messages = false;
    let mut no_filename = false;
    let mut binary_files = "binary";
    let mut text = false;
    let mut with_filename = false;
    let mut initial_tab = false;
    let mut stdin_label: Option<String> = None;
    let mut before_ctx = 0usize;
    let mut after_ctx = 0usize;
    let mut context = false;
    let mut context_separator: Option<String> = Some("--".to_string());
    let mut rules = Vec::new();
    let mut excluded_dirs = Vec::new();
    let mut pattern_args = Vec::new();
    let mut pattern_files = Vec::new();
    let mut targets = Vec::new();
    let mut help_requested = false;
    let mut version_requested = false;

    let error = |message: String| BuiltinOutcome {
        stdout: String::new(),
        stderr: format!("{invoked_as}: {message}\n"),
        exit_code: 2,
    };
    let stop_at_operand = env.contains_key("POSIXLY_CORRECT");
    let mut zgrep_stdin_patterns = None;
    let information_args = if invoked_as == "zgrep" {
        match zgrep::information_option(args, stop_at_operand, |file| {
            if file == "-" {
                if zgrep_stdin_patterns.is_none() {
                    let mut bytes = Vec::new();
                    let limits = &budget.limits;
                    let mut exceeded = None;
                    stdin.read_stdin(|chunk| {
                        for (name, limit) in [
                            ("maxInputBytes", limits.max_input_bytes),
                            ("maxMemoryBytes", limits.max_memory_bytes),
                        ] {
                            if chunk.len() > limit.saturating_sub(bytes.len()) {
                                exceeded = Some(
                                    budget.record_exceeded(ShellLimits::limit_error(name, limit)),
                                );
                                return false;
                            }
                        }
                        bytes.extend_from_slice(chunk);
                        true
                    })?;
                    if let Some(error) = exceeded {
                        return Err(error);
                    }
                    zgrep_stdin_patterns = Some(bytes);
                }
            } else {
                let path = absolute_operand(cwd, file);
                let stat = super::operand_stat(fs, budget, &path, true)
                    .map(|st| st.metadata)
                    .map_err(|e| search_fs_error(&e, "stat", &path))?;
                if stat.kind != VfsEntryKind::File {
                    read_search_file(fs, budget, &path, "readStream")?;
                }
            }
            Ok(())
        }) {
            Ok(information) => information.map(|flag| vec![flag.to_string()]),
            Err(message) => return error(message),
        }
    } else {
        None
    };
    let args = information_args.as_deref().unwrap_or(args);
    let number = |value: &str| {
        value
            .parse::<u64>()
            .ok()
            .filter(|&n| n <= (1 << 53) - 1)
            .map(|n| usize::try_from(n).unwrap_or(usize::MAX))
    };
    let mut color = None;
    let mut count_arg = None;
    let mut devices = None;
    let mut filters = Vec::new();
    let mut args_iter = args.iter().map(String::as_str);
    while let Some(arg) = args_iter.next() {
        if arg == "--" {
            targets.extend(args_iter.map(str::to_owned));
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            targets.push(arg.to_owned());
            if stop_at_operand {
                targets.extend(args_iter.map(str::to_owned));
                break;
            }
            continue;
        }
        if arg[1..].bytes().all(|b| b.is_ascii_digit()) {
            let Some(n) = number(&arg[1..]) else {
                return error(format!("{}: invalid context length argument", &arg[1..]));
            };
            before_ctx = n;
            after_ctx = n;
            context = true;
            continue;
        }
        let long = arg.starts_with("--");
        let mut rest = &arg[1..];
        while !rest.is_empty() {
            let (key, attached) = if long {
                let (name, value) = arg[2..]
                    .split_once('=')
                    .map_or((&arg[2..], None), |(n, v)| (n, Some(v)));
                let options = [
                    ("ignore-case", "i"),
                    ("invert-match", "v"),
                    ("count", "c"),
                    ("line-number", "n"),
                    ("byte-offset", "b"),
                    ("null", "Z"),
                    ("null-data", "z"),
                    ("files-with-matches", "l"),
                    ("files-without-match", "L"),
                    ("only-matching", "o"),
                    ("word-regexp", "w"),
                    ("line-regexp", "x"),
                    ("fixed-strings", "F"),
                    ("extended-regexp", "E"),
                    ("perl-regexp", "P"),
                    ("basic-regexp", "G"),
                    ("recursive", "r"),
                    ("dereference-recursive", "R"),
                    ("quiet", "q"),
                    ("silent", "q"),
                    ("no-messages", "s"),
                    ("text", "a"),
                    ("no-filename", "h"),
                    ("with-filename", "H"),
                    ("initial-tab", "T"),
                    ("directories", "d"),
                    ("devices", "D"),
                    ("file", "f"),
                    ("regexp", "e"),
                    ("max-count", "m"),
                    ("after-context", "A"),
                    ("before-context", "B"),
                    ("context", "C"),
                    ("colour", "color"),
                    ("version", "V"),
                    ("help", "help"),
                    ("binary", "binary"),
                    ("line-buffered", "line-buffered"),
                    ("no-group-separator", "no-group-separator"),
                    ("no-ignore-case", "no-ignore-case"),
                    ("group-separator", "group-separator"),
                    ("label", "label"),
                    ("exclude-from", "exclude-from"),
                    ("exclude-dir", "exclude-dir"),
                    ("include", "include"),
                    ("exclude", "exclude"),
                    ("binary-files", "binary-files"),
                    ("color", "color"),
                ];
                let key = if let Some((_, key)) = options.iter().find(|(option, _)| *option == name)
                {
                    *key
                } else {
                    let mut matches = options
                        .iter()
                        .filter(|(option, _)| !name.is_empty() && option.starts_with(name))
                        .map(|(_, key)| *key);
                    match matches.next() {
                        // GNU accepts shared prefixes of equivalent aliases (color/colour).
                        Some(key) if matches.all(|other| other == key) => key,
                        None => return error(format!("unrecognized option '{arg}'")),
                        _ => return error(format!("option '{arg}' is ambiguous")),
                    }
                };
                rest = "";
                (key, value)
            } else {
                let (key, tail) = rest.split_at(rest.chars().next().unwrap().len_utf8());
                rest = tail;
                (key, None)
            };
            if matches!(
                key,
                "e" | "f"
                    | "m"
                    | "A"
                    | "B"
                    | "C"
                    | "d"
                    | "D"
                    | "label"
                    | "color"
                    | "include"
                    | "exclude"
                    | "exclude-dir"
                    | "exclude-from"
                    | "binary-files"
                    | "group-separator"
            ) {
                let Some(value) = attached
                    .or_else(|| (long && key == "color").then_some("auto"))
                    .or_else(|| (!rest.is_empty()).then_some(rest))
                    .or_else(|| args_iter.next())
                else {
                    return error(if long {
                        format!("option '{arg}' requires an argument")
                    } else {
                        format!("option requires an argument -- '{key}'")
                    });
                };
                match key {
                    "e" => pattern_args.push(value.to_owned()),
                    "f" => pattern_files.push(value.to_owned()),
                    "m" => count_arg = Some(value),
                    "A" | "B" | "C" => {
                        let Some(n) = number(value) else {
                            return error(format!("{value}: invalid context length argument"));
                        };
                        context = true;
                        if key != "B" {
                            after_ctx = n;
                        }
                        if key != "A" {
                            before_ctx = n;
                        }
                    }
                    "d" => {
                        recursive = value == "recurse";
                        dir_action = Some(value.to_owned());
                    }
                    "D" => devices = Some(value),
                    "label" => stdin_label = Some(value.to_owned()),
                    "group-separator" => context_separator = Some(value.to_owned()),
                    "color" => color = Some(value),
                    "binary-files" => match value {
                        "without-match" | "text" | "binary" => binary_files = value,
                        _ => {
                            return error(format!(
                                "unsupported binary-files mode '{value}'; use text"
                            ));
                        }
                    },
                    _ => filters.push((key, value)),
                }
                break;
            }
            if attached.is_some() {
                return error(format!(
                    "option '{}' does not take an argument",
                    arg.split_once('=').unwrap().0
                ));
            }
            match key {
                "help" => help_requested = true,
                "V" => version_requested = true,
                "i" => ignore_case = true,
                "no-ignore-case" => ignore_case = false,
                "v" => invert = true,
                "c" => count_only = true,
                "n" => line_number = true,
                "b" => byte_offset = true,
                "Z" => null_delim = true,
                "z" => null_data = true,
                "l" | "L" => {
                    if invoked_as == "zgrep" {
                        files_with_matches |= key == "l";
                        files_without_match = !files_with_matches;
                    } else {
                        files_with_matches = key == "l";
                        files_without_match = key == "L";
                    }
                }
                "o" => only_matching = true,
                "w" => word_regexp = true,
                "x" => line_regexp = true,
                "F" | "E" | "P" | "G" => {
                    let next = key.as_bytes()[0] as char;
                    if !help_requested && matcher.is_some_and(|m| m != next) {
                        return error("conflicting matchers specified".into());
                    }
                    matcher = Some(next);
                    fixed_strings = next == 'F';
                    extended_regexp = matches!(next, 'E' | 'P');
                }
                "r" | "R" => {
                    recursive = true;
                    saw_recursive = true;
                    dereference_recursive |= key == "R";
                    dir_action = None;
                }
                "q" => quiet = true,
                "s" => no_messages = true,
                "a" => {
                    text = true;
                    binary_files = "text";
                }
                "I" => binary_files = "without-match",
                "h" | "H" => {
                    no_filename = key == "h";
                    with_filename = key == "H";
                }
                "T" => initial_tab = true,
                "no-group-separator" => context_separator = None,
                "line-buffered" => line_buffered = true,
                "U" | "binary" => {}
                _ => return error(format!("invalid option -- '{key}'")),
            }
        }
    }

    // GNU zgrep's temporary-pattern cleanup exits with 2 after information.
    let information_exit_code = if zgrep_stdin_patterns.is_some() { 2 } else { 0 };
    if version_requested {
        return BuiltinOutcome {
            exit_code: information_exit_code,
            ..ok_out(&format!("{invoked_as} (safe-bash)\n"))
        };
    }
    if help_requested && invoked_as == "zgrep" {
        return BuiltinOutcome {
            exit_code: information_exit_code,
            ..ok_out(
                "Usage: zgrep [OPTION]... PATTERN [FILE]...\nSearch gzip-compressed or plain files for lines matching PATTERN.\nWith no FILE, or FILE -, read standard input.\n\n  -E, --extended-regexp     Use extended regular expressions\n  -F, --fixed-strings       Use fixed strings\n  -e, --regexp=PATTERN      Add a pattern (repeatable)\n  -f, --file=FILE           Read patterns from FILE\n  -i, --ignore-case         Ignore case distinctions\n  -v, --invert-match        Select nonmatching lines\n  -w, --word-regexp         Match whole words\n  -x, --line-regexp         Match whole lines\n  -n, --line-number         Print line numbers\n  -H, --with-filename       Print filenames\n  -h, --no-filename         Suppress filenames\n  -o, --only-matching       Print only matching parts\n  -c, --count               Print matching line counts\n  -l, --files-with-matches  Print filenames with matches\n  -L, --files-without-match Print filenames without matches\n  -q, --quiet, --silent     Suppress normal output\n  -m, --max-count=NUM       Stop after NUM selected lines per file\n  -A, --after-context=NUM   Print NUM lines after selected lines\n  -B, --before-context=NUM  Print NUM lines before selected lines\n  -C, --context=NUM         Print NUM lines before and after selected lines\n      --help                Display this help and exit\n  -V, --version             Display implementation information and exit\n      --                    End options\n\nRecursive, directory and device traversal are not supported.\nInclude/exclude filters and NUL delimiters (-z/-Z) are also unsupported.\nExit status: 0 when a line is selected, 1 when none is selected, 2 on error.\nRegular expression support depends on the configured regex executor.\n",
            )
        };
    }
    if help_requested {
        return ok_out(
            "Usage: grep [OPTION]... PATTERN [FILE]...\nPrint lines matching PATTERN. With no FILE, or FILE -, read standard input.\n\n  -G, --basic-regexp       Use basic regular expressions (default)\n  -E, --extended-regexp    Use extended regular expressions\n  -F, --fixed-strings      Use fixed strings\n  -e, --regexp=PATTERN     Add a pattern (repeatable)\n  -f, --file=FILE          Read patterns from FILE\n  -i, --ignore-case        Ignore case distinctions\n  -v, --invert-match       Select nonmatching lines\n  -w, --word-regexp        Match whole words\n  -x, --line-regexp        Match whole lines\n  -n, --line-number        Print line numbers\n  -H, --with-filename      Print filenames\n  -h, --no-filename        Suppress filenames\n  -o, --only-matching      Print only matching parts\n  -c, --count              Print matching line counts\n  -l, --files-with-matches Print filenames with matches\n  -L, --files-without-match Print filenames without matches\n  -q, --quiet, --silent    Suppress normal output\n  -m, --max-count=NUM      Stop after NUM selected lines per file\n  -A, --after-context=NUM  Print NUM lines after selected lines\n  -B, --before-context=NUM Print NUM lines before selected lines\n  -C, --context=NUM        Print NUM lines before and after selected lines\n  -s, --no-messages        Suppress file error messages\n  -a, --text               Process input as text\n  -z, --null-data          Use NUL-delimited records\n  -b, --byte-offset        Print byte offsets (match offsets with -o)\n  -Z, --null               Follow printed filenames with NUL\n  -r, --recursive          Search directories recursively\n  -R, --dereference-recursive Follow links during recursive search\n  -d, --directories=ACTION Read, skip or recurse into directories\n  -D, --devices=ACTION     Read or skip special files\n      --include=GLOB      Search matching basenames\n      --exclude=GLOB      Skip matching basenames\n      --exclude-dir=GLOB  Skip matching directories\n      --exclude-from=FILE Read exclusion globs from FILE\n      --no-group-separator Suppress separators between context groups\n      --no-ignore-case    Use case-sensitive matching\n      --line-buffered     Accepted; output writes are already awaited\n      --color=WHEN, --colour=WHEN Highlight matches with always; never/auto emit plain output\n      --binary-files=text Treat input as text within regex executor limits\n  -U, --binary            Preserve bytes (no Windows text-mode translation)\n      --label=LABEL       Name standard input in filename prefixes\n      --initial-tab       Insert a tab after line prefixes\n      --group-separator=SEP Use SEP between context groups\n      --help              Display this help and exit\n  -V, --version           Display implementation information and exit\n      --                  End options\n\nExit status: 0 when a line is selected, 1 when none is selected, 2 on error.\nRegular expression support depends on the configured regex executor.\nThe default bounded matcher supports BRE groups, backreferences, intervals and escaped operators.\nCharacter-class escape extensions remain unsupported.\nUse extended alternation: grep -E 'Remove upvote|Upvoted'\nFor literal alternatives: grep -F -e 'Remove upvote' -e 'Upvoted'\nIf an action succeeded but filtering failed, retry only the read-only verification;\ninspect the resulting state before repeating the action.\n",
        );
    }
    if invoked_as == "zgrep" && (saw_recursive || dir_action.is_some() || devices.is_some()) {
        return error("recursive, directory and device options are not supported by zgrep".into());
    }
    if invoked_as == "zgrep" && null_delim {
        return error("option -Z is not supported by zgrep".into());
    }
    if let Some(mode) = color
        && !matches!(mode, "always" | "never" | "auto")
    {
        return error(format!(
            "unsupported color mode '{mode}'; use always, never or auto (non-terminal output)"
        ));
    }
    if pattern_args.is_empty() && pattern_files.is_empty() {
        if targets.is_empty() {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{invoked_as}: missing pattern\n"),
                exit_code: 2,
            };
        }
        pattern_args.push(targets.remove(0));
    }
    let mut raw_patterns: Vec<_> = pattern_args
        .iter()
        .flat_map(|arg| arg.split('\n').map(stream_string_to_bytes))
        .collect();
    for file in pattern_files {
        let bytes = if file == "-" && invoked_as == "zgrep" {
            zgrep_stdin_patterns.take().unwrap_or_default()
        } else if file == "-" {
            let mut bytes = Vec::new();
            if let Err(e) = stdin.read_stdin(|chunk| {
                bytes.extend_from_slice(chunk);
                true
            }) {
                return error(e);
            }
            bytes
        } else {
            match read_search_file(fs, budget, &absolute_operand(cwd, &file), "readStream") {
                Ok(bytes) => bytes,
                Err(e) => return error(e),
            }
        };
        raw_patterns.extend(
            bytes
                .split_inclusive(|&b| b == b'\n')
                .map(|row| row.strip_suffix(b"\n").unwrap_or(row).to_vec()),
        );
    }
    let mut max_count = match count_arg {
        Some("-1") | None => None,
        Some(value) => match number(value) {
            Some(n) => Some(n),
            None => return error(format!("invalid number '{value}'")),
        },
    };
    // GNU grep skips input for a sole inverted empty pattern, except with -L.
    if raw_patterns.len() == 1
        && raw_patterns[0].is_empty()
        && invert
        && !word_regexp
        && !line_regexp
        && (invoked_as == "zgrep" || !files_without_match || quiet)
    {
        max_count = Some(0);
    }
    if max_count == Some(0) && (invoked_as == "zgrep" || !files_without_match || quiet) {
        raw_patterns.clear();
    }
    let bytewise_fixed = text
        && fixed_strings
        && raw_patterns.iter().any(|p| std::str::from_utf8(p).is_err());
    let mut patterns = Vec::with_capacity(raw_patterns.len());
    for bytes in &raw_patterns {
        // Decode valid UTF-8 consistently with the matcher in both input modes.
        // Explicit text mode still admits NUL and legacy non-UTF-8 patterns.
        let pat = if !text {
            let Some(pat) = std::str::from_utf8(bytes)
                .ok()
                .filter(|pat| !pat.contains('\0'))
            else {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!(
                        "{invoked_as}: bounded regex unsupported: literal patterns and subjects require valid non-NUL UTF-8 bytes\n"
                    ),
                    exit_code: 2,
                };
            };
            pat.to_owned()
        } else if bytewise_fixed {
            // Keep every pattern in the same byte alphabet, including mixed UTF-8.
            bytes.iter().copied().map(char::from).collect()
        } else {
            String::from_utf8(bytes.clone())
                .unwrap_or_else(|err| err.into_bytes().into_iter().map(char::from).collect())
        };
        patterns.push(pat);
    }
    let mut parsed = Vec::with_capacity(patterns.len());
    let mut use_vm = text;
    let mut bounded_ere = false;
    let mut profile_error = None;
    for source in &patterns {
        let normalized;
        let pat = if fixed_strings {
            source
        } else {
            let (expr, _) = translate_search_pattern(source, extended_regexp);
            normalized = expr;
            &normalized
        };
        let flags = RxFlags {
            pcre: matcher == Some('P'),
            icase: ignore_case,
            multiline: false,
            dotall: false,
            ..Default::default()
        };
        let branches = match parse_rx_branches(
            pat,
            fixed_strings,
            RxDialect::Grep {
                flags,
                dot_nul: text || null_data,
            },
        ) {
            Ok(parsed) => parsed,
            Err(message) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{invoked_as}: {}\n", message.message),
                    exit_code: 2,
                };
            }
        };
        use_vm |= branches.requires_vm;
        if profile_error.is_none()
            && let Some((i, message)) = branches.bounded_error
        {
            profile_error = Some(format!(
                "unsupported ERE profile at {}: {message}",
                i + 2 * usize::from(line_regexp)
            ));
        }
        // The delegated provider searches ASCII literals as bytes, including under -E.
        // Escaped ordinary characters translate to literals too; shorthands translate to classes.
        if !fixed_strings {
            let mut chars = pat.chars();
            while let Some(mut c) = chars.next() {
                if c == '\\'
                    && let Some(escaped) = chars.next()
                {
                    c = escaped;
                    if "dDsSwW".contains(c) {
                        bounded_ere = true;
                        break;
                    }
                }
                if !c.is_ascii() || r"\.^$[]()|*+?{}".contains(c) {
                    bounded_ere = true;
                    break;
                }
            }
        }
        parsed.push(branches);
    }
    if !use_vm && let Some(error) = profile_error {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("{invoked_as}: {error}\n"),
            exit_code: 2,
        };
    }
    let mut rx = ZeroRegex::for_search(
        parsed,
        ignore_case,
        word_regexp && !line_regexp,
        line_regexp,
        bytewise_fixed || !use_vm && word_regexp && bounded_ere && byte_locale,
    );
    // The grep provider matches decoded replacement characters, then checks
    // the original bytes before publishing records or selected -o spans.
    rx.match_invalid_utf8 = !byte_locale;
    rx.unicode_word_regexp = rx.word_regexp && bounded_ere && !use_vm && !byte_locale;
    if matcher == Some('P') {
        rx.budget = Some(budget.clone());
    }
    if bytewise_fixed {
        rx.search = RxSearch::BytewiseLongest;
        if rx.literal.is_some() {
            // The literal fast path also needs the original bytes, not UTF-8
            // encodings of the byte alphabet used by the regex VM.
            rx.literal = raw_patterns.into_iter().next();
        }
    } else if use_vm {
        rx.search = RxSearch::Rg {
            empty_pattern: false,
            binary_text: text,
            word_assertions: true,
        };
    } else if word_regexp && bounded_ere && byte_locale {
        rx.search = RxSearch::BytewiseLongest;
    }
    if !use_vm && null_data {
        // The bounded ERE dot includes LF within a NUL-delimited record.
        for op in rx.branches.iter_mut().flat_map(|p| &mut p.ops) {
            if let RxOp::Atom(RxToken {
                atom: RxAtom::Any { newline, .. },
                ..
            }) = op
            {
                *newline = true;
            }
        }
    }
    if let Some(action) = &dir_action
        && !matches!(action.as_str(), "read" | "skip" | "recurse")
    {
        return error(format!("invalid argument '{action}' for 'directories'"));
    }
    if let Some(action) = devices
        && !matches!(action, "read" | "skip")
    {
        return error(format!("invalid argument '{action}' for 'devices'"));
    }
    for (key, value) in filters {
        match key {
            "exclude-dir" => excluded_dirs.push(value.trim_end_matches('/')),
            "exclude-from" => {
                let bytes =
                    match read_search_file(fs, budget, &absolute_operand(cwd, value), "readStream")
                    {
                        Ok(bytes) => bytes,
                        Err(e) => return error(e),
                    };
                for line in bytes.split_inclusive(|&b| b == b'\n') {
                    rules.push((
                        String::from_utf8_lossy(line.strip_suffix(b"\n").unwrap_or(line))
                            .into_owned(),
                        false,
                    ));
                }
            }
            _ => rules.push((value.to_owned(), key == "include")),
        }
    }
    let cfg = GrepConfig {
        grep_input: if byte_locale {
            GrepInput::CLocale
        } else if bounded_ere && !use_vm {
            GrepInput::Bounded(invoked_as)
        } else {
            GrepInput::Bytes
        },
        ascii_record_rx: None,
        invert,
        count_only,
        line_number,
        files_with_matches,
        files_without_match,
        only_matching,
        quiet,
        no_messages,
        no_filename,
        with_filename,
        max_count,
        before_ctx,
        after_ctx,
        context,
        binary: if binary_files == "binary" {
            RgBinary::Binary
        } else {
            RgBinary::Auto
        },
        byte_offset,
        null_delim,
        null_data,
        json_output: false,
        replace: None,
        multiline: false,
        show_column: false,
        vimgrep: false,
        ignore_binary: binary_files == "without-match",
        count_matches: false,
        include_zero: true,
        trim: false,
        heading: false,
        rg_color: false,
        crlf: false,
        context_separator,
        initial_tab,
        stdin_label,
        files: SearchFiles::Grep(GrepFiles {
            name: invoked_as,
            excluded_dirs,
            recursive,
            inspect: !rules.is_empty()
                || saw_recursive
                || recursive
                || dir_action.as_deref() == Some("skip")
                || devices == Some("skip"),
            rules,
            skip_dirs: dir_action.as_deref() == Some("skip"),
            skip_devices: devices == Some("skip"),
            follow: dereference_recursive,
        }),
        max_columns: None,
        max_columns_preview: false,
        stats: false,
    };
    grep_stream::run(
        rx,
        (fixed_strings
            && !ignore_case
            && !word_regexp
            && !line_regexp
            && patterns.len() > 1
            && patterns.iter().all(|p| p.is_ascii()))
        .then_some(patterns.as_slice()),
        targets,
        stdin,
        cwd,
        fs,
        budget,
        &cfg,
        line_buffered,
        color == Some("always"),
        write,
    )
}

fn cmd_rg(
    raw_args: &[String],
    mut stdin: CommandInput,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let mut has_no_config = false;
    for a in raw_args {
        if a == "--" {
            break;
        }
        if a == "--no-config" {
            has_no_config = true;
            break;
        }
    }
    let mut combined_args: Vec<String> = Vec::new();
    if !has_no_config
        && let Some(cfg_path) = env.get("RIPGREP_CONFIG_PATH")
        && !cfg_path.is_empty()
    {
        let resolved = absolute_operand(cwd, cfg_path);
        let Ok(bytes) = super::collect_operand(fs, budget, &resolved) else {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("rg: ENOENT: no such file or directory, readStream '{resolved}'\n"),
                exit_code: 2,
            };
        };
        for line in String::from_utf8_lossy(&bytes).lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('#') {
                combined_args.push(trimmed.to_string());
            }
        }
    }
    combined_args.extend_from_slice(raw_args);
    let args = &combined_args;
    let mut ignore_case = false;
    let mut smart_case = false;
    let mut pcre = false;
    let mut invert = false;
    let mut count_only = false;
    let mut count_matches = false;
    let mut include_zero = false;
    let mut trim = false;
    let mut heading = false;
    let mut rg_color = false;
    let mut crlf = false;
    let mut line_number = false;
    let mut show_column = false;
    let mut vimgrep = false;
    let mut byte_offset = false;
    let mut null_delim = false;
    let mut null_data = false;
    let mut files_with_matches = false;
    let mut files_without_match = false;
    let mut only_matching = false;
    let mut word_regexp = false;
    let mut line_regexp = false;
    let mut fixed_strings = false;
    let mut quiet = false;
    let mut no_messages = false;
    let mut no_filename = false;
    let mut with_filename = false;
    let mut list_files_only = false;
    let mut show_hidden = false;
    let mut unrestricted_level = 0usize;
    let mut respect_ignore = true;
    let mut binary = RgBinary::Auto;
    let mut json_output = false;
    let mut stats = false;
    let mut multiline = false;
    let mut multiline_dotall = false;
    let mut replace: Option<String> = None;
    let mut max_count: Option<usize> = None;
    let mut max_depth: Option<usize> = None;
    let mut max_filesize: Option<usize> = None;
    let mut max_columns: Option<usize> = None;
    let mut max_columns_preview = false;
    let mut no_ignore_vcs = false;
    let mut no_ignore_dot = false;
    let mut ignore_parent = true;
    let mut require_git = true;
    let mut use_ignore_files = true;
    let mut custom_ignore_files: Vec<String> = Vec::new();
    let mut follow = false;
    let mut before_ctx = 0usize;
    let mut after_ctx = 0usize;
    let mut context_separator: Option<String> = Some("--".to_string());
    let mut globs = Vec::new();
    let mut types = rg_types::FileTypes::default();
    let mut patterns: Vec<String> = Vec::new();
    let mut pattern_files: Vec<String> = Vec::new();
    let mut targets: Vec<String> = Vec::new();
    let mut has_explicit_pattern = false;
    let mut help_requested = false;
    let mut version_mode: Option<&'static str> = None;

    let mut numeric_option = |flag: &str,
                              inline: Option<&str>,
                              index: &mut usize,
                              long: bool|
     -> Result<bool, BuiltinOutcome> {
        let mut count = || {
            let error = |msg: String| BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("rg: {msg}\n"),
                exit_code: 2,
            };
            let value = inline
                .or_else(|| {
                    *index += 1;
                    args.get(*index).map(String::as_str)
                })
                .ok_or_else(|| {
                    error(format!(
                        "{}{flag} requires a value",
                        if long { "--" } else { "-" }
                    ))
                })?;
            let (digits, scale) = if flag == "max-filesize" {
                match value.as_bytes().last() {
                    Some(b'K') => (&value[..value.len() - 1], 1024),
                    Some(b'M') => (&value[..value.len() - 1], 1024 * 1024),
                    Some(b'G') => (&value[..value.len() - 1], 1024 * 1024 * 1024),
                    _ => (value, 1),
                }
            } else {
                (value, 1)
            };
            let n = digits
                .parse::<u64>()
                .ok()
                .filter(|&n| n < 1 << 53 && !digits.starts_with('+'))
                .ok_or_else(|| error(format!("{flag} requires a nonnegative integer")))?;
            let n = n
                .checked_mul(scale)
                .filter(|&n| n < 1 << 53)
                .ok_or_else(|| error("max-filesize is too large".into()))?;
            Ok(usize::try_from(n).unwrap_or(usize::MAX))
        };
        match flag {
            "m" | "max-count" => max_count = Some(count()?),
            "M" | "max-columns" => max_columns = Some(count()?),
            "d" | "max-depth" | "maxdepth" => max_depth = Some(count()?),
            "C" | "context" => {
                before_ctx = count()?;
                after_ctx = before_ctx;
            }
            "A" | "after-context" => after_ctx = count()?,
            "B" | "before-context" => before_ctx = count()?,
            "j" | "threads" => {
                count()?;
            }
            "max-filesize" => max_filesize = Some(count()?),
            _ => return Ok(false),
        }
        Ok(true)
    };
    let mut i = 0usize;
    let mut end_of_opts = false;
    while i < args.len() {
        let a = &args[i];
        if !end_of_opts && a == "--" {
            end_of_opts = true;
            i += 1;
            continue;
        }
        if !end_of_opts && a.starts_with("--") {
            let (name, value) = a[2..]
                .split_once('=')
                .map_or((&a[2..], None), |(name, v)| (name, Some(v)));
            match numeric_option(name, value, &mut i, true) {
                Ok(true) => {
                    i += 1;
                    continue;
                }
                Err(e) => return e,
                Ok(false) => {}
            }
            match a.as_str() {
                "--help" => help_requested = true,
                "--version" => version_mode = Some("long"),
                "--follow" => follow = true,
                "--no-follow" => follow = false,
                "--no-config" => {}
                "--max-columns-preview" => max_columns_preview = true,
                "--no-max-columns-preview" => max_columns_preview = false,
                "--pcre2" => pcre = true,
                "--no-pcre2" => pcre = false,
                "--no-messages" => no_messages = true,
                "--messages" => no_messages = false,
                "--no-ignore-parent" => ignore_parent = false,
                "--no-require-git" => require_git = false,
                "--no-ignore-global" => {}
                "--no-ignore-files" => use_ignore_files = false,
                "--ignore-files" => use_ignore_files = true,
                "--files" => {
                    list_files_only = true;
                    count_only = false;
                    count_matches = false;
                    files_with_matches = false;
                    files_without_match = false;
                    json_output = false;
                }
                "--ignore-case" => {
                    ignore_case = true;
                    smart_case = false;
                }
                "--smart-case" => {
                    smart_case = true;
                    ignore_case = false;
                }
                "--case-sensitive" => {
                    ignore_case = false;
                    smart_case = false;
                }
                "--invert-match" => invert = true,
                "--no-invert-match" => invert = false,
                "--count" => {
                    count_only = true;
                    count_matches = false;
                    files_with_matches = false;
                    files_without_match = false;
                    list_files_only = false;
                    json_output = false;
                }
                "--count-matches" => {
                    count_only = true;
                    count_matches = true;
                    files_with_matches = false;
                    files_without_match = false;
                    list_files_only = false;
                    json_output = false;
                }
                "--stats" => stats = true,
                "--no-stats" => stats = false,
                "--include-zero" => include_zero = true,
                "--trim" => trim = true,
                "--no-trim" => trim = false,
                "--heading" => heading = true,
                "--no-heading" => heading = false,
                "--crlf" => crlf = true,
                "--no-crlf" => crlf = false,
                "--no-context-separator" => context_separator = None,
                "--context-separator" if i + 1 < args.len() => {
                    i += 1;
                    context_separator = Some(args[i].clone());
                }
                "--line-number" => line_number = true,
                "--column" => {
                    show_column = true;
                    line_number = true;
                }
                "--vimgrep" => {
                    vimgrep = true;
                    show_column = true;
                    line_number = true;
                    with_filename = true;
                }
                "--no-column" => show_column = false,
                "--no-line-number" => line_number = false,
                "--byte-offset" => byte_offset = true,
                "--null" => null_delim = true,
                "--null-data" => null_data = true,
                "--hidden" => show_hidden = true,
                "--no-hidden" => show_hidden = false,
                "--no-ignore" => respect_ignore = false,
                "--text" | "--a" => binary = RgBinary::Text,
                "--binary" => binary = RgBinary::Binary,
                "--no-binary" | "--no-text" => binary = RgBinary::Auto,
                "--ignore" => respect_ignore = true,
                "--no-ignore-vcs" => no_ignore_vcs = true,
                "--ignore-vcs" => no_ignore_vcs = false,
                "--no-ignore-dot" => no_ignore_dot = true,
                "--ignore-dot" => no_ignore_dot = false,
                "--unrestricted" => {
                    unrestricted_level += 1;
                    respect_ignore = false;
                    if unrestricted_level >= 2 {
                        show_hidden = true;
                    }
                    if unrestricted_level >= 3 {
                        binary = RgBinary::Binary;
                    }
                }
                "--json" => {
                    json_output = true;
                    count_only = false;
                    count_matches = false;
                    files_with_matches = false;
                    files_without_match = false;
                    list_files_only = false;
                }
                "--multiline" => multiline = true,
                "--no-multiline" => multiline = false,
                "--multiline-dotall" => multiline_dotall = true,
                "--no-multiline-dotall" => multiline_dotall = false,
                "--ignore-file" if i + 1 < args.len() => {
                    i += 1;
                    custom_ignore_files.push(args[i].clone());
                }
                "--sort" if i + 1 < args.len() => {
                    i += 1;
                    if args[i] != "path" {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: "rg: only --sort=path is supported\n".to_string(),
                            exit_code: 2,
                        };
                    }
                }
                "--color" if i + 1 < args.len() => {
                    i += 1;
                    if !matches!(args[i].as_str(), "never" | "auto" | "always" | "ansi") {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: "rg: invalid color mode\n".to_string(),
                            exit_code: 2,
                        };
                    }
                    rg_color = matches!(args[i].as_str(), "always" | "ansi");
                }
                "--file" if i + 1 < args.len() => {
                    i += 1;
                    has_explicit_pattern = true;
                    pattern_files.push(args[i].clone());
                }
                "--files-with-matches" => {
                    files_with_matches = true;
                    files_without_match = false;
                    count_only = false;
                    count_matches = false;
                    list_files_only = false;
                    json_output = false;
                }
                "--files-without-match" => {
                    files_without_match = true;
                    files_with_matches = false;
                    count_only = false;
                    count_matches = false;
                    list_files_only = false;
                    json_output = false;
                }
                "--only-matching" => only_matching = true,
                "--no-only-matching" => only_matching = false,
                "--word-regexp" => {
                    word_regexp = true;
                    line_regexp = false;
                }
                "--line-regexp" => {
                    line_regexp = true;
                    word_regexp = false;
                }
                "--fixed-strings" => fixed_strings = true,
                "--no-fixed-strings" => fixed_strings = false,
                "--quiet" => quiet = true,
                "--no-filename" => {
                    no_filename = true;
                    with_filename = false;
                }
                "--with-filename" => {
                    with_filename = true;
                    no_filename = false;
                }
                "--replace" if i + 1 < args.len() => {
                    i += 1;
                    replace = Some(args[i].clone());
                }
                "--type" if i + 1 < args.len() => {
                    i += 1;
                    if !types.select(&args[i], true) {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("rg: unrecognized file type: {}\n", args[i]),
                            exit_code: 2,
                        };
                    }
                }
                "--type-not" if i + 1 < args.len() => {
                    i += 1;
                    if !types.select(&args[i], false) {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("rg: unrecognized file type: {}\n", args[i]),
                            exit_code: 2,
                        };
                    }
                }
                "--glob" | "-g" if i + 1 < args.len() => {
                    i += 1;
                    globs.push((args[i].as_str(), false));
                }
                "--iglob" if i + 1 < args.len() => {
                    i += 1;
                    globs.push((args[i].as_str(), true));
                }
                "--regexp" if i + 1 < args.len() => {
                    i += 1;
                    has_explicit_pattern = true;
                    patterns.push(args[i].clone());
                }
                _ => {
                    if let Some(g) = a.strip_prefix("--glob=") {
                        globs.push((g, false));
                    } else if let Some(ig) = a.strip_prefix("--iglob=") {
                        globs.push((ig, true));
                    } else if let Some(cs) = a.strip_prefix("--context-separator=") {
                        context_separator = Some(cs.to_string());
                    } else if let Some(igf) = a.strip_prefix("--ignore-file=") {
                        custom_ignore_files.push(igf.to_string());
                    } else if let Some(srt) = a.strip_prefix("--sort=") {
                        if srt != "path" {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: "rg: only --sort=path is supported\n".to_string(),
                                exit_code: 2,
                            };
                        }
                    } else if let Some(clr) = a.strip_prefix("--color=") {
                        if !matches!(clr, "never" | "auto" | "always" | "ansi") {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: "rg: invalid color mode\n".to_string(),
                                exit_code: 2,
                            };
                        }
                        rg_color = matches!(clr, "always" | "ansi");
                    } else if let Some(r) = a.strip_prefix("--replace=") {
                        replace = Some(r.to_string());
                    } else if let Some(p) = a.strip_prefix("--regexp=") {
                        has_explicit_pattern = true;
                        patterns.push(p.to_string());
                    } else if let Some(f) = a.strip_prefix("--file=") {
                        has_explicit_pattern = true;
                        pattern_files.push(f.to_string());
                    } else if let Some(t) = a.strip_prefix("--type=") {
                        if !types.select(t, true) {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("rg: unrecognized file type: {t}\n"),
                                exit_code: 2,
                            };
                        }
                    } else if let Some(t) = a.strip_prefix("--type-not=") {
                        if !types.select(t, false) {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("rg: unrecognized file type: {t}\n"),
                                exit_code: 2,
                            };
                        }
                    } else {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("rg: unsupported option '{a}'\n"),
                            exit_code: 2,
                        };
                    }
                }
            }
            i += 1;
            continue;
        }
        if !end_of_opts && a.starts_with('-') && a.len() > 1 {
            let chars: Vec<char> = a[1..].chars().collect();
            let mut ci = 0usize;
            while ci < chars.len() {
                match chars[ci] {
                    'h' => help_requested = true,
                    'V' => version_mode = Some("short"),
                    'P' => pcre = true,
                    'i' => {
                        ignore_case = true;
                        smart_case = false;
                    }
                    's' => {
                        ignore_case = false;
                        smart_case = false;
                    }
                    'S' => {
                        smart_case = true;
                        ignore_case = false;
                    }
                    'v' => invert = true,
                    'c' => {
                        count_only = true;
                        count_matches = false;
                        files_with_matches = false;
                        files_without_match = false;
                        list_files_only = false;
                        json_output = false;
                    }
                    'n' => line_number = true,
                    'N' => line_number = false,
                    'b' => byte_offset = true,
                    '0' => null_delim = true,
                    '.' => show_hidden = true,
                    'a' => binary = RgBinary::Text,
                    'u' => {
                        unrestricted_level += 1;
                        respect_ignore = false;
                        if unrestricted_level >= 2 {
                            show_hidden = true;
                        }
                        if unrestricted_level >= 3 {
                            binary = RgBinary::Binary;
                        }
                    }
                    'l' => {
                        files_with_matches = true;
                        files_without_match = false;
                        count_only = false;
                        count_matches = false;
                        list_files_only = false;
                        json_output = false;
                    }
                    'o' => only_matching = true,
                    'w' => {
                        word_regexp = true;
                        line_regexp = false;
                    }
                    'x' => {
                        line_regexp = true;
                        word_regexp = false;
                    }
                    'L' => follow = true,
                    'F' => fixed_strings = true,
                    'q' => quiet = true,
                    'I' => {
                        no_filename = true;
                        with_filename = false;
                    }
                    'H' => {
                        with_filename = true;
                        no_filename = false;
                    }
                    'r' => {
                        let rest: String = chars[ci + 1..].iter().collect();
                        if !rest.is_empty() {
                            replace = Some(rest);
                        } else if i + 1 < args.len() {
                            i += 1;
                            replace = Some(args[i].clone());
                        }
                        break;
                    }
                    't' => {
                        let rest: String = chars[ci + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            rest
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: "rg: -t requires a value\n".to_string(),
                                exit_code: 2,
                            };
                        };
                        if !types.select(&val, true) {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("rg: unrecognized file type: {val}\n"),
                                exit_code: 2,
                            };
                        }
                        break;
                    }
                    'U' => multiline = true,
                    'T' => {
                        let rest: String = chars[ci + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            rest
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: "rg: -T requires a value\n".to_string(),
                                exit_code: 2,
                            };
                        };
                        if !types.select(&val, false) {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("rg: unrecognized file type: {val}\n"),
                                exit_code: 2,
                            };
                        }
                        break;
                    }
                    'f' => {
                        has_explicit_pattern = true;
                        let file_arg = if ci + 1 < chars.len() {
                            chars[ci + 1..].iter().collect::<String>()
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: "rg: -f requires a value\n".to_string(),
                                exit_code: 2,
                            };
                        };
                        pattern_files.push(file_arg);
                        break;
                    }
                    'e' => {
                        has_explicit_pattern = true;
                        let rest: String = chars[ci + 1..].iter().collect();
                        if !rest.is_empty() {
                            patterns.push(rest);
                        } else if i + 1 < args.len() {
                            i += 1;
                            patterns.push(args[i].clone());
                        }
                        break;
                    }
                    'g' => {
                        let rest: String = chars[ci + 1..].iter().collect();
                        if !rest.is_empty() {
                            globs.push((&a[a.len() - rest.len()..], false));
                        } else if i + 1 < args.len() {
                            i += 1;
                            globs.push((args[i].as_str(), false));
                        }
                        break;
                    }
                    flag @ ('m' | 'M' | 'A' | 'B' | 'C' | 'd' | 'j') => {
                        let tail = (ci + 1 < chars.len())
                            .then(|| chars[ci + 1..].iter().collect::<String>());
                        if let Err(e) = numeric_option(
                            flag.encode_utf8(&mut [0; 4]),
                            tail.as_deref(),
                            &mut i,
                            false,
                        ) {
                            return e;
                        }
                        break;
                    }
                    other => {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("rg: unsupported option '-{other}'\n"),
                            exit_code: 2,
                        };
                    }
                }
                ci += 1;
            }
            i += 1;
            continue;
        }
        if !list_files_only && !has_explicit_pattern {
            has_explicit_pattern = true;
            patterns.push(a.clone());
        } else {
            targets.push(a.clone());
        }
        i += 1;
    }

    if help_requested {
        return ok_out(
            "Usage: rg [OPTIONS] PATTERN [PATH ...]\nSearch files for PATTERN. PATH - reads standard input.\nDefault input depends on shell configuration.\n\n  -e, --regexp=PATTERN     Add a pattern (repeatable)\n  -f, --file=FILE          Read patterns from FILE\n  -r, --replace=TEXT       Replace matches with text and capture references\n      --trim              Trim leading ASCII whitespace\n  -F, --fixed-strings      Use fixed strings\n      --max-filesize=SIZE  Filter discovered files (bytes or K/M/G)\n      --ignore-file=FILE   Read an explicit virtual ignore file\n      --no-ignore-files   Disable explicit ignore files\n      --ignore-files      Enable explicit ignore files\n      --maxdepth=NUM      Alias for --max-depth\n  -j, --threads=NUM        Accept a count (virtual execution stays serial)\n  -U, --multiline          Admit line-compatible searches only\n  -i, --ignore-case        Ignore case distinctions\n  -s, --case-sensitive     Match case sensitively\n  -S, --smart-case         Infer case sensitivity from the pattern\n  -v, --invert-match       Select nonmatching lines\n  -w, --word-regexp        Match whole words\n  -x, --line-regexp        Match whole lines\n  -n, --line-number        Print line numbers\n  -N, --no-line-number     Suppress line numbers\n  -H, --with-filename      Print filenames\n  -I, --no-filename        Suppress filenames\n  -o, --only-matching      Print matching parts\n  -l, --files-with-matches Print filenames with matches\n      --files-without-match Print filenames without matches\n      --files             List files without searching\n  -c, --count              Print matching line counts\n      --count-matches     Print match counts\n      --json              Emit JSON events\n      --stats             Report aggregate search statistics\n  -q, --quiet              Suppress normal output\n  -g, --glob=GLOB          Include or exclude paths (repeatable)\n      --iglob=GLOB        Case-insensitive glob\n  -t, --type=TYPE          Include a file type\n  -T, --type-not=TYPE      Exclude a file type\n  -., --hidden             Search hidden files\n  -L, --follow             Follow symbolic links\n      --no-ignore         Disable ignore-file filtering\n  -u, --unrestricted       Relax ignore, hidden and binary filtering (repeatable)\n  -a, --text               Search binary files as text\n  -A, --after-context=NUM  Print NUM lines after matches\n  -B, --before-context=NUM Print NUM lines before matches\n  -C, --context=NUM        Print NUM lines before and after matches\n  -M, --max-columns=NUM   Omit output lines longer than NUM bytes (0 disables)\n      --max-columns-preview Show the start of omitted long lines\n      --no-max-columns-preview Disable long-line previews\n  -m, --max-count=NUM      Limit matching lines per file\n  -d, --max-depth=NUM     Limit directory traversal depth\n      --column            Print columns\n      --vimgrep           Print each match with filename, line and column\n  -b, --byte-offset        Print byte offsets\n  -0, --null               NUL-terminate filenames\n      --null-data         Use NUL-delimited records\n      --crlf              Handle CRLF line endings\n      --heading           Group output by filename\n      --sort=path         Sort paths\n      --color=WHEN        never/auto (plain), always/ansi (ANSI highlighting)\n  -h, --help              Display this help and exit\n  -V, --version           Display implementation information and exit\n      --                  End options\n\nExit status: 0 when a match is found, 1 when none is found, 2 on error.\nRegular expression support depends on the configured regex executor.\nThe default supports UTF-8 literals and bounded regular expressions.\nRegex operators: . ^ $ [...] (...) | * + ? {n,m}; -F treats patterns literally.\nCase selection supports Unicode simple case folding.\nWord selection (-w, \\w, \\b) supports Unicode letters, marks and numbers.\nExtended regex syntax requires a configured executor.\n",
        );
    }
    if let Some(vmode) = version_mode {
        if vmode == "long" {
            return ok_out(
                "rg (safe-bash bounded implementation)\nRegex engine: bounded regular expressions, UTF-8 literals and Unicode word selection\nNative ripgrep revision, PCRE2 and SIMD capabilities are not reported by this implementation.\n",
            );
        }
        return ok_out("rg (safe-bash bounded implementation)\n");
    }
    if !list_files_only && !has_explicit_pattern {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: "rg: a search pattern is required\n".to_string(),
            exit_code: 2,
        };
    }
    if !list_files_only
        && pattern_files.iter().any(|f| f == "-")
        && targets.iter().any(|t| t == "-")
    {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: "rg: cannot search stdin while also reading patterns from stdin\n".to_string(),
            exit_code: 2,
        };
    }
    let mut read_patterns_from_stdin = false;
    if !list_files_only {
        let pattern_error = |message: String| BuiltinOutcome {
            stdout: String::new(),
            stderr: if no_messages {
                String::new()
            } else {
                format!("rg: {message}\n")
            },
            exit_code: 2,
        };
        for pf in &pattern_files {
            let bytes = if pf == "-" {
                read_patterns_from_stdin = true;
                let mut bytes = Vec::new();
                if let Err(e) = stdin.read_stdin(|chunk| {
                    bytes.extend_from_slice(chunk);
                    true
                }) {
                    return pattern_error(e);
                }
                bytes
            } else {
                let path = absolute_operand(cwd, pf);
                if pf.is_empty() {
                    return pattern_error("ENOENT: no such file or directory ''".into());
                }
                match read_search_file(fs, budget, &path, "readFile") {
                    Ok(bytes) => bytes,
                    Err(e) => return pattern_error(e),
                }
            };
            let Ok(text) =
                std::str::from_utf8(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
            else {
                return pattern_error(format!("pattern file '{pf}' is not UTF-8"));
            };
            patterns.extend(
                text.split_terminator('\n')
                    .map(|line| line.strip_suffix('\r').unwrap_or(line).to_owned()),
            );
        }
    }
    let mut overrides = Vec::with_capacity(globs.len());
    for (source, insensitive) in globs {
        let (pattern, include) = source
            .strip_prefix('!')
            .map_or((source, true), |p| (p, false));
        match FdGlob::compile(pattern, GlobSyntax::Override { insensitive }) {
            Ok(glob) => overrides.push((glob, include)),
            Err(e) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: if no_messages {
                        String::new()
                    } else {
                        format!("rg: {e}\n")
                    },
                    exit_code: 2,
                };
            }
        }
    }
    let mut explicit = rg_ignore::Rules::default();
    if use_ignore_files {
        for operand in custom_ignore_files {
            let path = absolute_operand(cwd, &operand);
            if path.is_empty() || path.contains('\0') {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: if no_messages {
                        String::new()
                    } else {
                        "rg: invalid empty or NUL-containing path\n".into()
                    },
                    exit_code: 2,
                };
            }
            match rg_ignore::read(fs, budget, &path, cwd, 0) {
                Ok(file) => explicit.add(file),
                Err(e) => {
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr: if no_messages {
                            String::new()
                        } else {
                            format!("rg: {}\n", e.message())
                        },
                        exit_code: 2,
                    };
                }
            }
        }
    }
    let files = RgFiles {
        follow,
        globs: overrides,
        types,
        show_hidden,
        respect_ignore,
        no_ignore_vcs,
        no_ignore_dot,
        require_git,
        ignore_parent,
        explicit,
        max_depth,
        max_filesize,
    };
    if list_files_only {
        let mut out = rg_stream::Output::new(write);
        let mut found = false;
        let mut failed = false;
        for input in files.inputs(&targets, cwd, fs, budget, false) {
            let input = match input {
                Ok(i) => i,
                Err(e) => return out.abort(&e, no_messages),
            };
            let label = match input {
                SearchInput::Error(message) => {
                    failed = true;
                    out.report(&message, no_messages);
                    if !out.writable {
                        break;
                    }
                    continue;
                }
                SearchInput::Stdin => "<stdin>".to_owned(),
                SearchInput::File(label, _, _) => label,
            };
            found = true;
            let label = rg_style(&label, "\x1b[35m", rg_color);
            if quiet || !out.put(&format!("{label}{}", if null_delim { '\0' } else { '\n' })) {
                break;
            }
        }
        if stats && out.writable {
            out.put(&rg_stats(0, 0, 0, 0, 0, 0));
        }
        out.result.exit_code = if !out.writable || !out.flush() || failed && !(found && quiet) {
            2
        } else {
            i32::from(!found)
        };
        return out.result;
    }

    if max_count == Some(0) {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 1,
        };
    }

    if smart_case && !ignore_case {
        let has_upper = patterns
            .iter()
            .any(|p| p.chars().any(|c| c.is_ascii_uppercase()));
        if !has_upper {
            ignore_case = true;
        }
    }

    let flags = RxFlags {
        pcre,
        icase: ignore_case,
        multiline,
        dotall: multiline_dotall,
        ..Default::default()
    };
    let mut parsed = Vec::with_capacity(patterns.len());
    let mut cross_line = false;
    let mut bounded_error = None;
    let mut requires_vm =
        binary == RgBinary::Text || replace.as_deref().is_some_and(|rep| rep.contains('$'));
    let multiline_whole =
        multiline && (!fixed_strings || patterns.iter().any(|pat| pat.contains('\n')));
    for pattern in &patterns {
        let mut branches = match parse_rx_branches(
            pattern,
            fixed_strings,
            RxDialect::Rg {
                flags,
                dot_nul: null_data || binary == RgBinary::Text,
                // Inline (?m) follows record framing; -U retains LF anchors.
                line_terminator: if null_data && !multiline { '\0' } else { '\n' },
            },
        ) {
            Ok(branches) => branches,
            Err(error) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("rg: {}\n", error.message),
                    exit_code: 2,
                };
            }
        };
        if line_regexp {
            for branch in &mut branches.root {
                branch.insert(
                    0,
                    RxToken {
                        atom: if multiline_whole {
                            RxAtom::LineBegin('\n')
                        } else {
                            RxAtom::Begin
                        },
                        case: RxCase::Sensitive,
                        min: 1,
                        max: Some(1),
                        lazy: false,
                    },
                );
                branch.push(RxToken {
                    atom: if multiline_whole {
                        RxAtom::NewlineEnd { multiline: true, delimiter: '\n' }
                    } else {
                        RxAtom::End
                    },
                    case: RxCase::Sensitive,
                    min: 1,
                    max: Some(1),
                    lazy: false,
                });
            }
        }
        bounded_error = bounded_error.or(branches.bounded_error);
        requires_vm |= branches.requires_vm;
        cross_line |= branches.cross_line;
        parsed.push(branches);
    }
    if !requires_vm
        && !(multiline && cross_line)
        && let Some((p, at)) = patterns.iter().find_map(|p| p.find('\0').map(|at| (p, at)))
    {
        let literal = fixed_strings
            || patterns
                .iter()
                .all(|p| !p.bytes().any(|b| br"\.^$[]()|*+?{}".contains(&b)));
        let message = if literal {
            "bounded regex unsupported: rg literal patterns require non-NUL Unicode scalars for UTF-8".into()
        } else {
            format!(
                "unsupported ERE profile at {}: expected non-NUL Unicode scalars",
                p[..at].encode_utf16().count()
            )
        };
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: if no_messages {
                String::new()
            } else {
                format!("rg: {message}\n")
            },
            exit_code: 2,
        };
    }
    if !requires_vm
        && !(multiline && cross_line)
        && let Some((i, message)) = bounded_error
    {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: format!(
                "rg: unsupported ERE profile at {}: {message}\n",
                i + 2 * usize::from(line_regexp)
            ),
            exit_code: 2,
        };
    }
    let mut rx = ZeroRegex::for_search(
        parsed,
        ignore_case,
        !line_regexp && word_regexp,
        false,
        false,
    );
    if pcre || requires_vm {
        rx.budget = Some(budget.clone());
    }
    rx.unicode_word_regexp = rx.word_regexp;
    rx.search = RxSearch::Rg {
        word_assertions: false,
        binary_text: binary == RgBinary::Text,
        empty_pattern: !line_regexp && patterns.len() == 1 && patterns[0].is_empty(),
    };

    // Only -x uses whole-record anchors in the delegated NUL-record profile.
    // Explicit multiline ^/$ keep their LF boundaries inside each record.
    let record_anchors = null_data && multiline && line_regexp;
    let ascii_record_rx =
        if !requires_vm && !(multiline && cross_line) && record_anchors {
            let mut record_rx = rx.clone();
            for program in &mut record_rx.branches {
                for op in &mut program.ops {
                    if let RxOp::Atom(token) = op {
                        match token.atom {
                            RxAtom::LineBegin(_) => token.atom = RxAtom::Begin,
                            RxAtom::NewlineEnd { .. } => token.atom = RxAtom::End,
                            _ => {}
                        }
                    }
                }
            }
            Some(record_rx)
        } else {
            None
        };
    if read_patterns_from_stdin {
        stdin.file = None;
    }
    run_grep_engine(
        rx,
        targets,
        stdin,
        cwd,
        fs,
        budget,
        GrepConfig {
            grep_input: GrepInput::Bytes,
            ascii_record_rx,
            invert,
            count_only,
            line_number,
            files_with_matches,
            files_without_match,
            only_matching,
            quiet,
            no_messages,
            no_filename,
            with_filename,
            max_count,
            before_ctx,
            after_ctx,
            context: before_ctx > 0 || after_ctx > 0,
            binary,
            byte_offset,
            null_delim,
            null_data,
            json_output,
            replace,
            multiline: multiline && cross_line,
            show_column,
            vimgrep,
            ignore_binary: false,
            count_matches,
            include_zero,
            trim,
            heading: heading && !vimgrep,
            rg_color,
            crlf,
            context_separator,
            initial_tab: false,
            stdin_label: None,
            files: SearchFiles::Rg(files),
            max_columns,
            max_columns_preview,
            stats,
        },
        write,
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RgBinary {
    Auto,
    Binary,
    Text,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum GrepInput<'a> {
    Bytes,
    CLocale,
    Bounded(&'a str),
}

struct GrepConfig<'a> {
    grep_input: GrepInput<'a>,
    ascii_record_rx: Option<ZeroRegex>,
    invert: bool,
    count_only: bool,
    line_number: bool,
    files_with_matches: bool,
    files_without_match: bool,
    only_matching: bool,
    quiet: bool,
    no_messages: bool,
    no_filename: bool,
    with_filename: bool,
    max_count: Option<usize>,
    before_ctx: usize,
    after_ctx: usize,
    context: bool,
    binary: RgBinary,
    byte_offset: bool,
    null_delim: bool,
    null_data: bool,
    json_output: bool,
    replace: Option<String>,
    multiline: bool,
    show_column: bool,
    vimgrep: bool,
    ignore_binary: bool,
    count_matches: bool,
    include_zero: bool,
    trim: bool,
    heading: bool,
    rg_color: bool,
    crlf: bool,
    context_separator: Option<String>,
    initial_tab: bool,
    stdin_label: Option<String>,
    files: SearchFiles<'a>,
    max_columns: Option<usize>,
    max_columns_preview: bool,
    stats: bool,
}

struct RgFiles {
    follow: bool,
    globs: Vec<(FdGlob, bool)>,
    types: rg_types::FileTypes,
    show_hidden: bool,
    respect_ignore: bool,
    max_depth: Option<usize>,
    max_filesize: Option<usize>,
    no_ignore_vcs: bool,
    no_ignore_dot: bool,
    ignore_parent: bool,
    require_git: bool,
    explicit: rg_ignore::Rules,
}

enum SearchFiles<'a> {
    Grep(GrepFiles<'a>),
    Rg(RgFiles),
}

impl RgFiles {
    fn inputs<'a>(
        &'a self,
        targets: &[String],
        cwd: &'a str,
        fs: &'a dyn FuseFileSystem,
        budget: &'a ExecutionBudget,
        stdin: bool,
    ) -> impl Iterator<Item = Result<SearchInput, String>> + 'a {
        enum Visit {
            Entry(
                String,
                usize,
                Option<(VfsEntryKind, String)>,
                rg_ignore::Rules,
            ),
            Leave(String),
            Error(String),
        }
        let mut cache = BTreeMap::new();
        let mut pending: Vec<_> = targets
            .iter()
            .rev()
            .map(|t| Visit::Entry(t.clone(), 0, None, self.explicit.clone()))
            .collect();
        let implicit = targets.is_empty();
        if implicit {
            pending.push(Visit::Entry(
                if stdin { "-" } else { "." }.into(),
                0,
                None,
                self.explicit.clone(),
            ));
        }
        let mut ancestors = BTreeMap::new();
        let positive_glob = self.globs.iter().any(|(_, include)| *include);
        std::iter::from_fn(move || {
            loop {
                let (label, depth, mode, mut rules) = match pending.pop()? {
                    Visit::Error(e) => return Some(Ok(SearchInput::Error(format!("rg: {e}\n")))),
                    Visit::Leave(path) => {
                        ancestors.remove(&path);
                        continue;
                    }
                    Visit::Entry(label, depth, mode, rules) => (label, depth, mode, rules),
                };
                let explicit = depth == 0;
                if explicit && label == "-" {
                    return Some(Ok(SearchInput::Stdin));
                }
                let path = absolute_operand(cwd, &label);
                let report = |e: String, op| {
                    if explicit && e.starts_with("EACCES:") {
                        return Some(Err(format!("rg: {}\n", super::coreutils::stream_file_error(e, op, &path))));
                    }
                    let message = format!(
                        "rg: {}\n",
                        super::coreutils::stream_file_error(e, op, &path)
                    );
                    Some(if message.starts_with("rg: Execution aborted:") {
                        Err(message)
                    } else {
                        Ok(SearchInput::Error(message))
                    })
                };
                let logical = resolve_posix_path(cwd, &label);
                let (resolved, kind) = match mode {
                    Some((VfsEntryKind::Symlink, _)) if !self.follow => continue,
                    Some((VfsEntryKind::Symlink, _)) | None => {
                        match inspect_search_entry(fs, budget, &path, true) {
                            Ok((entry, st)) => (entry, st.metadata.kind),
                            Err(e) => return report(e, "stat"),
                        }
                    }
                    Some((kind, child)) => (child, kind),
                };
                let directory = kind == VfsEntryKind::Directory;
                if !explicit {
                    if directory && let Some(ancestor) = ancestors.get(&resolved) {
                        return Some(Ok(SearchInput::Error(format!(
                            "rg: File system loop found: {label} points to an ancestor {ancestor}\n"
                        ))));
                    }
                    let base = label.rsplit('/').next().unwrap_or("");
                    let mut selected_glob = None;
                    if !self.globs.is_empty() {
                        let relative = super::fs::relative_posix_path(cwd, &logical);
                        for (glob, include) in &self.globs {
                            match glob.matches_override(&relative, directory) {
                                Ok(true) => selected_glob = Some(*include),
                                Ok(false) => {}
                                Err(e) => return Some(Err(e)),
                            }
                        }
                    }
                    match selected_glob {
                        Some(false) => continue,
                        Some(true) => {}
                        None => {
                            let included = rules.selected(&logical, directory);
                            if !directory && positive_glob || included == Some(false) {
                                continue;
                            }
                            let selected =
                                (!directory).then(|| self.types.selected(base)).flatten();
                            if !selected
                                .or(included)
                                .unwrap_or_else(|| self.show_hidden || !base.starts_with('.'))
                            {
                                continue;
                            }
                        }
                    }
                    if !directory && kind != VfsEntryKind::File {
                        continue;
                    }
                    if !directory && let Some(max) = self.max_filesize {
                        match super::operand_stat(fs, budget, &path, true) {
                            Ok(st) if st.metadata.size > max as u64 => continue,
                            Err(e) => return report(e, "stat"),
                            _ => {}
                        }
                    }
                }
                if !directory {
                    return Some(Ok(SearchInput::File(label, path, explicit)));
                }
                let mut errors = Vec::new();
                if explicit {
                    let parents = search_parents(&resolved, &logical);
                    if self.ignore_parent {
                        for (directory, base) in parents.iter().rev() {
                            rules.load(
                                self,
                                fs,
                                budget,
                                directory,
                                base,
                                None,
                                &mut cache,
                                &mut errors,
                            );
                        }
                    } else if self.respect_ignore && !self.no_ignore_vcs && self.require_git {
                        rules.repository = parents
                            .iter()
                            .any(|(dir, _)| rg_ignore::repository_marker(fs, budget, dir));
                    }
                }
                if self.max_depth.is_some_and(|max| depth >= max) {
                    pending.extend(errors.into_iter().rev().map(Visit::Error));
                    continue;
                }
                let mut entries = match search_directory(fs, budget, &path) {
                    Ok(entries) => entries
                        .into_iter()
                        .map(|entry| (bytes_to_stream_string(&entry.name), entry.kind))
                        .collect::<Vec<_>>(),
                    Err(e) => {
                        errors.push(super::coreutils::stream_file_error(e, "readdir", &path));
                        pending.extend(errors.into_iter().rev().map(Visit::Error));
                        continue;
                    }
                };
                entries.sort_unstable_by(|a, b| a.0.cmp(&b.0));
                rules.load(
                    self,
                    fs,
                    budget,
                    &path,
                    &logical,
                    Some(&entries),
                    &mut cache,
                    &mut errors,
                );
                ancestors.insert(resolved.clone(), label.clone());
                pending.push(Visit::Leave(resolved.clone()));
                let prefix = label.strip_suffix('/').unwrap_or(&label);
                pending.extend(entries.into_iter().rev().map(|(child, kind)| {
                    let entry = format!("{}/{child}", resolved.trim_end_matches('/'));
                    Visit::Entry(
                        if implicit && explicit {
                            child
                        } else {
                            format!("{prefix}/{child}")
                        },
                        depth + 1,
                        Some((kind, entry)),
                        rules.clone(),
                    )
                }));
                pending.extend(errors.into_iter().rev().map(Visit::Error));
            }
        })
    }
}

enum SearchInput {
    Stdin,
    File(String, String, bool),
    Error(String),
}

struct GrepFiles<'a> {
    name: &'a str,
    recursive: bool,
    rules: Vec<(String, bool)>,
    excluded_dirs: Vec<&'a str>,
    inspect: bool,
    skip_dirs: bool,
    skip_devices: bool,
    follow: bool,
}

// Ignore files are read from the resolved ancestors. Their patterns match the
// spelling used to select the search root, including a symlink alias.
fn search_parents(resolved: &str, logical: &str) -> Vec<(String, String)> {
    let mut parents = Vec::new();
    let (mut directory, mut base) = (resolved.to_owned(), logical.to_owned());
    while directory != "/" && base != "/" {
        directory = crate::vfs::dirname_posix_path(&directory);
        base = crate::vfs::dirname_posix_path(&base);
        parents.push((directory.clone(), base.clone()));
    }
    parents
}

fn search_fs_error(error: &str, op: &str, path: &str) -> String {
    if path.is_empty() {
        return "ENOENT: no such file or directory ''".into();
    }
    if error.split_once(", ").is_some_and(|(_, location)| location.contains(" '")) {
        return error.to_owned();
    }
    if error.starts_with("ELOOP:") {
        return format!("ELOOP: too many symbolic links encountered '{path}'");
    }
    let reason = match error.split_once(':') {
        Some(("EACCES", _)) => "EACCES: permission denied",
        Some(("ENOENT", _)) => "ENOENT: no such file or directory",
        Some(("EISDIR", _)) => "EISDIR: illegal operation on a directory",
        _ => error.split_once(", ").map_or(error, |(why, _)| why),
    };
    format!("{reason}, {op} '{path}'")
}

fn inspect_search_entry(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    follow: bool,
) -> Result<(String, FuseStat), String> {
    let mut options = budget.fuse_path_options(path)?;
    options.follow_final = follow;
    let mut resolved = resolve_fuse_path(fs, &stream_string_to_bytes(path), &options)?;
    let path = bytes_to_stream_string(&resolved.canonical_path);
    resolved.forget()?;
    Ok((path, resolved.entry.stat))
}

fn search_directory(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
) -> Result<Vec<FuseDirectoryEntry>, String> {
    read_fuse_directory(
        fs,
        &stream_string_to_bytes(path),
        &FuseReadDirectoryOptions {
            resolution: budget.fuse_path_options(path)?,
            max_entries: Some(
                budget.limits.max_memory_bytes / std::mem::size_of::<FuseDirectoryEntry>(),
            ),
            max_bytes: Some(budget.limits.max_memory_bytes),
        },
    )
}

fn read_search_file(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    op: &str,
) -> Result<Vec<u8>, String> {
    super::collect_operand(fs, budget, path).map_err(|error| {
        // Resolution can identify the failing operation and a different operand
        // before a read opens. Preserve that diagnostic, including cleanup errors.
        if error.split_once(", ").is_some_and(|(_, location)| location.contains(" '")) {
            error
        } else {
            search_fs_error(&error, op, path)
        }
    })
}

impl GrepFiles<'_> {
    fn inputs<'a>(
        &'a self,
        targets: &'a [String],
        cwd: &'a str,
        fs: &'a dyn FuseFileSystem,
        budget: &'a ExecutionBudget,
    ) -> impl Iterator<Item = SearchInput> + 'a {
        enum Visit {
            Entry(String, bool),
            Leave(String),
        }
        let mut pending = targets
            .iter()
            .rev()
            .map(|t| Visit::Entry(t.clone(), true))
            .collect::<Vec<_>>();
        let implicit = pending.is_empty();
        if implicit {
            pending.push(Visit::Entry(
                if self.recursive { "." } else { "-" }.into(),
                true,
            ));
        }
        let mut ancestors = std::collections::BTreeSet::new();
        let default_include = self.rules.first().is_none_or(|(_, include)| !include);
        std::iter::from_fn(move || {
            loop {
                let (label, explicit) = match pending.pop()? {
                    Visit::Leave(path) => {
                        ancestors.remove(&path);
                        continue;
                    }
                    Visit::Entry(label, explicit) => (label, explicit),
                };
                if explicit && label == "-" {
                    return Some(SearchInput::Stdin);
                }
                let base = label.rsplit('/').next().unwrap_or("");
                let path = absolute_operand(cwd, &label);
                if self.inspect {
                    let follow = explicit || self.follow;
                    let op = if follow { "stat" } else { "lstat" };
                    let (resolved, st) = match inspect_search_entry(fs, budget, &path, follow) {
                        Ok(entry) => entry,
                        Err(e) => {
                            return Some(SearchInput::Error(format!(
                                "{}: {}\n",
                                self.name,
                                search_fs_error(&e, op, &path)
                            )));
                        }
                    };
                    let st = st.metadata;
                    if st.kind == VfsEntryKind::Symlink && !follow {
                        continue;
                    }
                    if st.kind == VfsEntryKind::Directory {
                        if self.skip_dirs {
                            continue;
                        }
                        if self.recursive {
                            if self.excluded_dirs.iter().any(|p| glob_match(p, base)) {
                                continue;
                            }
                            if ancestors.contains(&resolved) {
                                return Some(SearchInput::Error(format!(
                                    "{}: {label}: recursive directory loop\n",
                                    self.name
                                )));
                            }
                            let children = match search_directory(fs, budget, &path) {
                                Ok(children) => children,
                                Err(e) => {
                                    return Some(SearchInput::Error(format!(
                                        "{}: {}\n",
                                        self.name,
                                        search_fs_error(&e, "readdir", &path)
                                    )));
                                }
                            };
                            ancestors.insert(resolved.clone());
                            pending.push(Visit::Leave(resolved));
                            let prefix = label.strip_suffix('/').unwrap_or(&label);
                            pending.extend(children.into_iter().rev().map(|c| {
                                Visit::Entry(
                                    if implicit && explicit {
                                        bytes_to_stream_string(&c.name)
                                    } else {
                                        format!("{prefix}/{}", bytes_to_stream_string(&c.name))
                                    },
                                    false,
                                )
                            }));
                            continue;
                        }
                        return Some(SearchInput::File(label, path, explicit));
                    }
                    if self.skip_devices && st.kind != VfsEntryKind::File {
                        continue;
                    }
                }
                if self
                    .rules
                    .iter()
                    .rev()
                    .find(|(pat, _)| glob_match(pat, base))
                    .map_or(default_include, |(_, v)| *v)
                {
                    return Some(SearchInput::File(label, path, explicit));
                }
            }
        })
    }
}

fn match_spans(
    rx: &ZeroRegex,
    subject: &[u8],
    offset: usize,
    unterminated: bool,
    is_rg: bool,
    capture: bool,
    replacement: Option<&[RgReplacementPart]>,
    replacements: &mut BTreeMap<usize, Vec<u8>>,
) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    rx.scan(subject, capture, |s, e, caps| {
        if is_rg
            && s == e
            && (spans.last().is_some_and(|&(_, end)| end == s)
                || matches!(
                    rx.search,
                    RxSearch::Rg {
                        empty_pattern: true,
                        ..
                    }
                ) && s == subject.len()
                    && unterminated)
        {
            return true;
        }
        if let Some(parts) = replacement {
            let mut expanded = Vec::new();
            for part in parts {
                expanded.extend_from_slice(match part {
                    RgReplacementPart::Literal(text) => text.as_bytes(),
                    RgReplacementPart::Match => &subject[s..e],
                    RgReplacementPart::Group(i) => caps
                        .get(*i)
                        .copied()
                        .flatten()
                        .map_or(&[][..], |(lo, hi)| &subject[lo..hi]),
                });
            }
            replacements.insert(offset + s, expanded);
        }
        spans.push((s, e));
        true
    });
    spans
}

fn rg_style<'a>(text: &'a str, style: &str, color: bool) -> std::borrow::Cow<'a, str> {
    if color {
        format!("\x1b[0m{style}{text}\x1b[0m").into()
    } else {
        text.into()
    }
}

fn emit_search_text(
    cfg: &GrepConfig,
    out: &mut String,
    chunk: &[u8],
    spans: &[(usize, usize)],
    selected: bool,
    count: usize,
    ending: usize,
    has_replacement: bool,
    rec_term: char,
) {
    let start = if cfg.trim {
        chunk
            .iter()
            .position(|b| *b != b' ' && !(9..=13).contains(b))
            .unwrap_or(chunk.len())
    } else {
        0
    };
    let chunk = &chunk[start..];
    let emit = |out: &mut String, chunk: &[u8]| {
        let mut cursor = 0;
        if cfg.rg_color {
            for &(s, e) in spans {
                let s = s.saturating_sub(start).min(chunk.len());
                let e = e.saturating_sub(start).min(chunk.len());
                if s >= e {
                    continue;
                }
                out.push_str(&bytes_to_stream_string(&chunk[cursor..s]));
                out.push_str(&rg_style(
                    &bytes_to_stream_string(&chunk[s..e]),
                    "\x1b[1m\x1b[31m",
                    true,
                ));
                cursor = e;
            }
        }
        out.push_str(&bytes_to_stream_string(&chunk[cursor..]));
    };
    let piece = selected && cfg.only_matching && !cfg.invert;
    let max_columns = cfg.max_columns.unwrap_or(0);
    let omitted = max_columns > 0 && chunk.len() + if piece { 0 } else { ending } > max_columns;
    if omitted {
        if cfg.max_columns_preview {
            let chunk = if cfg.crlf && !cfg.null_data && !piece {
                chunk.strip_suffix(b"\r").unwrap_or(chunk)
            } else {
                chunk
            };
            let mut end = max_columns.min(chunk.len());
            // Keep a UTF-8 code point whole when the byte limit splits it.
            while end < chunk.len() && chunk[end] & 0xc0 == 0x80 {
                end += 1;
            }
            emit(out, &chunk[..end]);
            out.push_str(" [... omitted end of long line]");
        } else if (has_replacement || cfg.rg_color) && selected {
            out.push_str(&format!(
                "[Omitted long line with {} matches]",
                if piece { 1 } else { count }
            ));
        } else if selected {
            out.push_str("[Omitted long matching line]");
        } else {
            out.push_str("[Omitted long context line]");
        }
    } else {
        emit(out, chunk);
    }
    if cfg.crlf && !cfg.null_data && (piece || omitted || ending == 0) {
        out.push('\r');
    }
    out.push(rec_term);
}

fn render_search_record(
    cfg: &GrepConfig,
    out: &mut String,
    line: &[u8],
    spans: &[(usize, usize)],
    base: usize,
    number: usize,
    ending: usize,
    selected: bool,
    filename: Option<&str>,
    is_rg: bool,
    has_replacement: bool,
    replacements: &BTreeMap<usize, Vec<u8>>,
    rec_term: char,
    mut finish_piece: impl FnMut(&mut String) -> bool,
) -> bool {
    let sep = if selected { ':' } else { '-' };
    let pieces = (cfg.only_matching || cfg.vimgrep) && !cfg.invert && selected;
    let (mut previous_end, mut expanded_offset) = (0, 0);
    for i in 0..if pieces { spans.len() } else { 1 } {
        let matched = pieces.then(|| spans[i]);
        let piece = matched.filter(|_| cfg.only_matching);
        if !is_rg && piece.is_some_and(|(s, e)| s == e) {
            continue;
        }
        let position = matched.map(|(s, e)| {
            if is_rg && has_replacement && cfg.only_matching {
                expanded_offset += s - previous_end;
                let start = expanded_offset;
                expanded_offset += replacements[&(base + s)].len();
                previous_end = e;
                start
            } else {
                s
            }
        });
        if let Some(f) = filename {
            out.push_str(&rg_style(f, "\x1b[35m", cfg.rg_color));
            out.push(if cfg.null_delim { '\0' } else { sep });
        }
        if cfg.line_number {
            out.push_str(&format!(
                "{}{sep}",
                rg_style(&number.to_string(), "\x1b[32m", cfg.rg_color)
            ));
        }
        if cfg.show_column
            && let Some(start) = position.or_else(|| spans.first().map(|span| span.0))
        {
            out.push_str(&format!(
                "{}{sep}",
                rg_style(&(start + 1).to_string(), "", cfg.rg_color)
            ));
        }
        if cfg.byte_offset {
            out.push_str(&format!(
                "{}{sep}",
                rg_style(
                    &(base + if cfg.only_matching { position.unwrap_or(0) } else { 0 }).to_string(),
                    "",
                    cfg.rg_color
                )
            ));
        }
        if cfg.initial_tab && (filename.is_some() || cfg.line_number || cfg.byte_offset) {
            out.push('\t');
        }
        let expanded;
        let text = if let Some((s, e)) = piece {
            replacements
                .get(&(base + s))
                .map_or(&line[s..e], Vec::as_slice)
        } else if has_replacement && selected {
            expanded = apply_rg_line_replace(line, base, spans, replacements);
            &expanded
        } else {
            line
        };
        let mut replaced_spans = Vec::new();
        let highlight = if piece.is_some() {
            &[(0, text.len())][..]
        } else if cfg.rg_color && has_replacement && selected {
            let (mut previous, mut offset) = (0, 0);
            for &(s, e) in spans {
                offset += s - previous;
                let end = offset + replacements[&(base + s)].len();
                replaced_spans.push((offset, end));
                offset = end;
                previous = e;
            }
            &replaced_spans
        } else if cfg.vimgrep && matched.is_some() {
            &spans[i..i + 1]
        } else {
            spans
        };
        emit_search_text(
            cfg,
            out,
            text,
            highlight,
            selected,
            spans.len(),
            ending,
            has_replacement,
            rec_term,
        );
        if !finish_piece(out) {
            return false;
        }
    }
    true
}

fn rg_json_begin(escaped_path: &str) -> String {
    format!("{{\"type\":\"begin\",\"data\":{{\"path\":{{\"text\":\"{escaped_path}\"}}}}}}\n")
}

fn rg_json_record(
    escaped_path: &str,
    line: &[u8],
    ending: Option<u8>,
    line_no: usize,
    abs_off: usize,
    selected: bool,
    spans: &[(usize, usize)],
) -> String {
    let line_data = if let Some(term) = ending {
        let mut raw = Vec::with_capacity(line.len() + 1);
        raw.extend_from_slice(line);
        raw.push(term);
        rg_json_data(&raw)
    } else {
        rg_json_data(line)
    };
    let event = if selected { "match" } else { "context" };
    let mut subs_json = String::new();
    for (si, &(s, e)) in spans.iter().enumerate() {
        if si > 0 {
            subs_json.push(',');
        }
        let mtxt = rg_json_data(&line[s..e]);
        subs_json.push_str(&format!("{{\"match\":{mtxt},\"start\":{s},\"end\":{e}}}"));
    }
    format!(
        "{{\"type\":\"{event}\",\"data\":{{\"path\":{{\"text\":\"{escaped_path}\"}},\"lines\":{line_data},\"line_number\":{line_no},\"absolute_offset\":{abs_off},\"submatches\":[{subs_json}]}}}}\n"
    )
}

fn rg_json_end(
    escaped_path: &str,
    binary: Option<usize>,
    file_searched: usize,
    file_printed: usize,
    matched_count: usize,
    file_submatch_count: usize,
) -> String {
    let binary_offset = binary.map_or_else(|| "null".to_owned(), |off| off.to_string());
    format!(
        "{{\"type\":\"end\",\"data\":{{\"path\":{{\"text\":\"{escaped_path}\"}},\"binary_offset\":{binary_offset},\"stats\":{{\"elapsed\":{{\"secs\":0,\"nanos\":0,\"human\":\"0.000000s\"}},\"searches\":1,\"searches_with_match\":1,\"bytes_searched\":{file_searched},\"bytes_printed\":{file_printed},\"matched_lines\":{matched_count},\"matches\":{file_submatch_count}}}}}}}\n"
    )
}

fn rg_json_summary(
    json_bytes_printed: usize,
    bytes_searched: usize,
    total_matched_lines: usize,
    total_matches: usize,
    searches: usize,
    searches_with_match: usize,
) -> String {
    format!(
        "{{\"data\":{{\"elapsed_total\":{{\"human\":\"0.000000s\",\"nanos\":0,\"secs\":0}},\"stats\":{{\"bytes_printed\":{json_bytes_printed},\"bytes_searched\":{bytes_searched},\"elapsed\":{{\"human\":\"0.000000s\",\"nanos\":0,\"secs\":0}},\"matched_lines\":{total_matched_lines},\"matches\":{total_matches},\"searches\":{searches},\"searches_with_match\":{searches_with_match}}}}},\"type\":\"summary\"}}\n"
    )
}

fn rg_stats(
    total_matches: usize,
    total_matched_lines: usize,
    searches_with_match: usize,
    searches: usize,
    bytes_printed: usize,
    bytes_searched: usize,
) -> String {
    format!(
        "\n{total_matches} matches\n{total_matched_lines} matched lines\n{searches_with_match} files contained matches\n{searches} files searched\n{bytes_printed} bytes printed\n{bytes_searched} bytes searched\n0.000000 seconds spent searching\n0.000000 seconds total\n"
    )
}

fn run_grep_engine(
    rx: ZeroRegex,
    targets: Vec<String>,
    mut stdin: CommandInput,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    cfg: GrepConfig<'_>,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let replacement = cfg
        .replace
        .as_deref()
        .filter(|_| {
            !(cfg.count_only
                || cfg.quiet
                || cfg.json_output
                || cfg.files_with_matches
                || cfg.files_without_match
                || cfg.invert)
        })
        .map(|rep| parse_rg_replacement(rep, &rx.capture_names));
    let capture = replacement
        .iter()
        .flatten()
        .any(|part| matches!(part, RgReplacementPart::Group(_)));

    let is_rg = matches!(&cfg.files, SearchFiles::Rg(_));
    let mut err = String::new();
    let mut had_error = false;
    let stdin_label =
        cfg.stdin_label
            .as_deref()
            .unwrap_or(if is_rg { "<stdin>" } else { "(standard input)" });
    let multiple_files = targets.len() > 1;
    let inputs: Box<dyn Iterator<Item = Result<SearchInput, String>> + '_> = match &cfg.files {
        SearchFiles::Grep(files) => Box::new(files.inputs(&targets, cwd, fs, budget).map(Ok)),
        SearchFiles::Rg(files) => Box::new(files.inputs(
            &targets,
            cwd,
            fs,
            budget,
            stdin.file.is_some() || !stdin.text.is_empty(),
        )),
    };

    if is_rg && !cfg.multiline {
        return rg_stream::lines(
            &cfg,
            &rx,
            inputs,
            multiple_files,
            stdin,
            fs,
            budget,
            replacement.as_deref(),
            capture,
            write,
        );
    }
    let mut stream = rg_stream::Output::new(write);
    let mut out = String::new();
    let mut any_match = false;
    let mut total_matches = 0usize;
    let mut total_matched_lines = 0usize;
    let mut searches_with_match = 0usize;

    let rec_term = if cfg.null_data { '\0' } else { '\n' };
    let multiline = cfg.multiline;
    let mut searches = 0;
    let mut bytes_searched = 0;
    let mut json_bytes_printed = 0;
    let mut failed_batch = false;
    let mut last_label = None::<String>;
    let mut last_line = 0;
    let mut headings = std::collections::BTreeSet::new();
    'inputs: for input in inputs {
        if failed_batch {
            break;
        }
        let mut matched_count = 0usize;
        let mut read_failed = false;
        let mut chunk_ends = Vec::new();
        let output_start = stream.total;
        let input = match input {
            Ok(i) => i,
            Err(e) => return stream.abort(&e, cfg.no_messages),
        };
        let (fname, content, explicit) = match input {
            SearchInput::Stdin => {
                let mut bytes = Vec::new();
                let presence_only = !multiline
                    && !cfg.stats
                    && !cfg.json_output
                    && (cfg.quiet || cfg.files_with_matches || cfg.files_without_match);
                let binary_delimiter = is_rg && !cfg.null_data && cfg.binary != RgBinary::Text;
                let delimiter = |b| b == rec_term as u8 || binary_delimiter && b == 0;
                let selected = |line: &[u8]| {
                    let matcher = cfg
                        .ascii_record_rx
                        .as_ref()
                        .filter(|_| line.is_ascii() && !line.contains(&0))
                        .unwrap_or(&rx);
                    let subject = if cfg.crlf {
                        line.strip_suffix(b"\r").unwrap_or(line)
                    } else {
                        line
                    };
                    matcher.scan(subject, false, |_, _, _| false) != cfg.invert
                };
                let result = if cfg.max_count == Some(0) {
                    Ok(())
                } else if presence_only {
                    stdin.read_stdin_records(delimiter, |line| {
                        if cfg.ignore_binary && line.contains(&0) { return false; }
                        if let GrepInput::Bounded(name) = cfg.grep_input && (line.contains(&0) || std::str::from_utf8(line).is_err()) {
                            err.push_str(&format!("{name}: bounded regex unsupported: literal patterns and subjects require valid non-NUL UTF-8 bytes\n"));
                            failed_batch = true;
                            return false;
                        }
                        matched_count = usize::from(selected(line));
                        matched_count == 0
                    })
                } else if let Some(limit) = cfg.max_count
                    && !multiline
                    && stdin.file.is_some()
                {
                    let display = !(cfg.count_only
                        || cfg.quiet
                        || cfg.files_with_matches
                        || cfg.files_without_match);
                    let mut after = if display && (is_rg || !(cfg.only_matching && cfg.invert)) {
                        cfg.after_ctx
                    } else {
                        0
                    };
                    let (mut start, mut hits) = (0, 0);
                    stdin.read_stdin(|chunk| {
                        let base = bytes.len();
                        bytes.extend_from_slice(chunk);
                        for (i, _) in chunk.iter().enumerate().filter(|(_, b)| delimiter(**b)) {
                            let line = &bytes[start..base + i];
                            start = base + i + 1;
                            if cfg.ignore_binary && line.contains(&0)
                                || matches!(cfg.grep_input, GrepInput::Bounded(_))
                                    && (line.contains(&0) || std::str::from_utf8(line).is_err())
                            {
                                return false;
                            }
                            if hits == limit {
                                after -= 1;
                            } else if selected(line) {
                                hits += 1;
                            }
                            if hits == limit && after == 0 {
                                return false;
                            }
                        }
                        true
                    })
                } else if matches!(cfg.grep_input, GrepInput::Bounded(_)) {
                    let mut start = 0;
                    stdin.read_stdin(|chunk| {
                        let base = bytes.len();
                        bytes.extend_from_slice(chunk);
                        for (i, _) in chunk.iter().enumerate().filter(|(_, b)| delimiter(**b)) {
                            let end = base + i;
                            let line = &bytes[start..end];
                            start = end + 1;
                            if line.contains(&0) || std::str::from_utf8(line).is_err() {
                                bytes.truncate(start);
                                return false;
                            }
                        }
                        if start > base {
                            chunk_ends.push(start);
                        }
                        true
                    })
                } else {
                    stdin.append_bytes(&mut bytes)
                };
                if failed_batch {
                    had_error = true;
                    break;
                }
                if let Err(e) = result {
                    had_error = true;
                    if is_rg {
                        if e.starts_with("Execution aborted:") {
                            stream.writable = false;
                            break;
                        }
                        stream.report(&format!("rg: {e}\n"), cfg.no_messages);
                        if !stream.writable {
                            break;
                        }
                    } else if let SearchFiles::Grep(g) = &cfg.files
                        && !cfg.no_messages
                    {
                        err.push_str(&format!("{}: {e}\n", g.name));
                    }
                    if cfg.count_only
                        || cfg.files_with_matches
                        || cfg.files_without_match
                        || cfg.quiet
                        || multiline
                    {
                        continue;
                    }
                    read_failed = true;
                    // A failed pull does not terminate a partial record.
                    bytes.truncate(
                        bytes
                            .iter()
                            .rposition(|&b| delimiter(b))
                            .map_or(0, |i| i + 1),
                    );
                }
                (Some(stdin_label), bytes, true)
            }
            SearchInput::File(ref label, ref path, explicit) => {
                let bytes = if let SearchFiles::Grep(files) = &cfg.files {
                    if cfg.max_count == Some(0) {
                        Vec::new()
                    } else {
                        let read = read_search_file(fs, budget, path, "readStream");
                        match read {
                            Ok(bytes) => bytes,
                            Err(e) => {
                                had_error = true;
                                if !cfg.no_messages {
                                    err.push_str(&format!("{}: {e}\n", files.name));
                                }
                                continue;
                            }
                        }
                    }
                } else {
                    // Cross-line matching needs the complete operand. Use the same
                    // bounded streaming read as the record matcher.
                    let read = (|| {
                        let mut reader =
                            super::coreutils::open_record_input(path, "/", fs, budget, false, 65536)?;
                        let (mut bytes, mut chunk) = (Vec::new(), Vec::new());
                        loop {
                            reader(&mut chunk)?;
                            if chunk.is_empty() {
                                return Ok::<_, String>(bytes);
                            }
                            bytes.extend_from_slice(&chunk);
                        }
                    })();
                    match read {
                        Ok(bytes) => bytes,
                        Err(e) => {
                            if e.starts_with("Execution aborted:") {
                                stream.writable = false;
                                break;
                            }
                            had_error = true;
                            stream.report(&format!("rg: {e}\n"), cfg.no_messages);
                            if !stream.writable {
                                break;
                            }
                            continue;
                        }
                    }
                };
                (Some(label.as_str()), bytes, explicit)
            }
            SearchInput::Error(message) => {
                had_error = true;
                if is_rg {
                    stream.report(&message, cfg.no_messages);
                    if !stream.writable {
                        break;
                    }
                } else if !cfg.no_messages {
                    err.push_str(&message);
                }
                continue;
            }
        };
        let show_filename = !cfg.no_filename && (cfg.with_filename || multiple_files || !explicit);
        let nul_off = if !is_rg || cfg.null_data || cfg.binary == RgBinary::Text {
            None
        } else {
            content.iter().position(|&b| b == 0)
        };
        searches += usize::from(!read_failed && !cfg.json_output);
        if nul_off.is_some() && is_rg && cfg.binary == RgBinary::Auto && !explicit {
            continue;
        }
        let mut file_searched = content.len();
        let mut line_offsets = Vec::new();
        let mut offset = 0;
        let binary_records = is_rg && nul_off.is_some();
        let delimiter = |c: &u8| *c == rec_term as u8 || binary_records && *c == 0;
        let lines: Vec<_> = content
            .split_inclusive(delimiter)
            .map(|record| {
                line_offsets.push(offset);
                offset += record.len();
                if record.last().is_some_and(delimiter) {
                    &record[..record.len() - 1]
                } else {
                    record
                }
            })
            .collect();
        let mut match_indices: Vec<(usize, Vec<(usize, usize)>)> = Vec::new();
        let mut multiline_spans: Vec<(usize, usize, usize, usize)> = Vec::new();
        let mut file_submatch_count = 0usize;

        let mut replacements = BTreeMap::new();
        let mut find_spans = |rx: &ZeroRegex, subject: &[u8], offset: usize| {
            match_spans(
                rx,
                subject,
                offset,
                offset + subject.len() == content.len() && !content.ends_with(&[rec_term as u8]),
                is_rg,
                capture,
                replacement.as_deref(),
                &mut replacements,
            )
        };
        let limit = cfg.max_count.unwrap_or(usize::MAX);
        let whole_matches = !binary_records
            && multiline
            && replacement.is_none()
            && !cfg.invert
            && cfg.only_matching
            && !cfg.count_only
            && !cfg.json_output;
        let lf_offsets;
        let source_lines = if whole_matches && is_rg && cfg.null_data {
            lf_offsets = std::iter::once(0)
                .chain(
                    content
                        .iter()
                        .enumerate()
                        .filter_map(|(i, &b)| (b == b'\n').then_some(i + 1)),
                )
                .collect::<Vec<_>>();
            &lf_offsets
        } else {
            &line_offsets
        };
        let mut print_end = lines.len();
        let mut skipped_binary = false;
        let mut context_matches = BTreeMap::new();
        let grouped_matches = replacement.is_some() || cfg.json_output && !cfg.invert;
        if multiline {
            let mut block_end = None;
            let mut blocks = 0;
            for (s, e) in find_spans(&rx, &content, 0) {
                if whole_matches && is_rg {
                    let first = source_lines
                        .partition_point(|&off| off <= s)
                        .saturating_sub(1);
                    let last = source_lines
                        .partition_point(|&off| off <= s.max(e.saturating_sub(1)))
                        .saturating_sub(1);
                    if matched_count >= limit && block_end.is_none_or(|end| first > end) {
                        break;
                    }
                    matched_count +=
                        (last + 1).saturating_sub(first.max(block_end.map_or(0, |end| end + 1)));
                    block_end = Some(last);
                    multiline_spans.push((first, last, s, e));
                    continue;
                }
                if lines.is_empty() || (s == content.len() && content.ends_with(&[rec_term as u8]))
                {
                    continue;
                }
                let first = line_offsets.partition_point(|&off| off <= s) - 1;
                let last =
                    line_offsets.partition_point(|&off| off <= s.max(e.saturating_sub(1))) - 1;
                if block_end.is_none_or(|end| first > end) {
                    if limit == 0
                        || first >= print_end
                        || whole_matches && match_indices.len() >= limit
                    {
                        break;
                    }
                    blocks += 1;
                    if grouped_matches && blocks == limit {
                        print_end = (last + 1).saturating_add(cfg.after_ctx);
                    } else if grouped_matches && blocks > limit {
                        // A trailing context record may itself span several source lines.
                        print_end = print_end.saturating_add(last - first);
                    }
                } else if grouped_matches && blocks >= limit {
                    print_end = print_end.saturating_add(last - block_end.unwrap());
                }
                block_end = Some(last);
                for idx in first..=last {
                    let span = (
                        s.saturating_sub(line_offsets[idx]).min(lines[idx].len()),
                        e.saturating_sub(line_offsets[idx]).min(lines[idx].len()),
                    );
                    if let Some((prev, spans)) = match_indices.last_mut()
                        && *prev == idx
                    {
                        spans.push(span);
                    } else {
                        match_indices.push((idx, vec![span]));
                    }
                }
                multiline_spans.push((first, last, s, e));
            }
        }
        if multiline && (grouped_matches || whole_matches) {
            if !(whole_matches && is_rg) {
                matched_count = match_indices.len();
            }
            file_submatch_count = multiline_spans.len();
        } else {
            let mut projected = std::mem::take(&mut match_indices).into_iter().peekable();
            let trailing = is_rg
                && !cfg.count_only
                && !cfg.quiet
                && !cfg.files_with_matches
                && !cfg.files_without_match;
            let mut batch_end = 0;
            let mut batch_rx = &rx;
            for (idx, line) in lines.iter().enumerate() {
                if idx >= print_end || limit == 0 {
                    break;
                }
                if binary_records
                    && line_offsets[idx] > 0
                    && trailing
                    && !cfg.json_output
                    && (matched_count > 0 || cfg.before_ctx > 0)
                {
                    file_searched = line_offsets[idx];
                    break;
                }
                let spans = if multiline {
                    projected
                        .next_if(|(i, _)| *i == idx)
                        .map(|(_, spans)| spans)
                        .unwrap_or_default()
                } else {
                    let subject = if cfg.crlf {
                        line.strip_suffix(b"\r").unwrap_or(line)
                    } else {
                        line
                    };
                    if idx == batch_end
                        && (cfg.ascii_record_rx.is_some()
                            || matches!(cfg.grep_input, GrepInput::Bounded(_))
                            || cfg.ignore_binary)
                    {
                        // Production dispatches whole batches to the UTF-8 matcher if any record needs it.
                        let batch_size = if cfg.max_count.is_some()
                            || cfg.quiet && !cfg.json_output
                            || cfg.files_with_matches
                            || cfg.files_without_match
                            || binary_records && trailing && !cfg.json_output
                        {
                            1
                        } else {
                            128
                        };
                        batch_end = idx + 1;
                        let mut bytes = line.len();
                        let next_chunk =
                            chunk_ends.partition_point(|&end| end <= line_offsets[idx]);
                        let end = chunk_ends.get(next_chunk).copied().unwrap_or(usize::MAX);
                        while batch_end < lines.len()
                            && batch_end - idx < batch_size
                            && line_offsets[batch_end] < end
                            && bytes < 65536
                            && bytes + lines[batch_end].len() <= 65536
                            && (batch_end + 1 < lines.len() || content.ends_with(&[rec_term as u8]))
                        {
                            bytes += lines[batch_end].len();
                            batch_end += 1;
                        }
                        let batch = &lines[idx..batch_end];
                        if cfg.ignore_binary && batch.iter().any(|row| row.contains(&0)) {
                            skipped_binary = true;
                            print_end = idx;
                            break;
                        }
                        if let GrepInput::Bounded(name) = cfg.grep_input
                            && batch
                                .iter()
                                .any(|row| row.contains(&0) || std::str::from_utf8(row).is_err())
                        {
                            err.push_str(&format!("{name}: bounded regex unsupported: literal patterns and subjects require valid non-NUL UTF-8 bytes\n"));
                            failed_batch = true;
                            had_error = true;
                            print_end = idx;
                            break;
                        }
                        if let Some(record_rx) = &cfg.ascii_record_rx {
                            batch_rx =
                                if batch.iter().all(|row| row.is_ascii() && !row.contains(&0)) {
                                    record_rx
                                } else {
                                    &rx
                                };
                        }
                    }
                    find_spans(batch_rx, subject, line_offsets[idx])
                };
                if !is_rg && matched_count >= limit {
                    continue;
                }
                let inverted_tail = trailing
                    && cfg.invert
                    && matched_count >= limit
                    && idx + 1 == lines.len()
                    && !content.ends_with(&[rec_term as u8]);
                if (spans.is_empty() == cfg.invert) || inverted_tail {
                    if !multiline {
                        file_submatch_count += spans.len();
                    }
                    match_indices.push((idx, spans));
                    matched_count += 1;
                    if matched_count == limit {
                        if !trailing
                            && (is_rg
                                || cfg.after_ctx == 0
                                || cfg.count_only
                                || cfg.quiet
                                || cfg.files_with_matches
                                || cfg.files_without_match)
                        {
                            break;
                        }
                        print_end = (idx + 1).saturating_add(cfg.after_ctx).min(lines.len());
                    }
                    if cfg.quiet && !cfg.stats && !cfg.json_output
                        || !is_rg && (cfg.files_with_matches || cfg.files_without_match)
                    {
                        break;
                    }
                } else if cfg.invert
                    && (cfg.show_column || cfg.json_output)
                    && (cfg.before_ctx > 0 || cfg.after_ctx > 0)
                {
                    context_matches.insert(idx, spans);
                }
            }
            if multiline
                && !cfg.invert
                && let Some((last, _)) = match_indices.last()
            {
                file_submatch_count = multiline_spans.partition_point(|m| m.0 <= *last);
            }
        }

        let found = if is_rg && cfg.files_without_match {
            matched_count == 0
        } else {
            matched_count > 0
        };
        any_match |= found;
        if failed_batch
            && (cfg.count_only || cfg.files_with_matches || cfg.files_without_match || cfg.quiet)
        {
            break;
        }
        if skipped_binary {
            matched_count = 0;
        }
        if cfg.quiet && !cfg.stats && !cfg.json_output {
            if found && is_rg {
                break;
            }
            if found {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: err,
                    exit_code: 0,
                };
            }
            continue;
        }
        if matched_count > 0 && !read_failed && !cfg.json_output {
            searches_with_match += 1;
            total_matched_lines += matched_count;
            total_matches += file_submatch_count;
        }

        if (cfg.stats || cfg.json_output) && !whole_matches {
            let selected_output = !cfg.quiet
                && !cfg.count_only
                && !cfg.files_with_matches
                && !cfg.files_without_match;
            if let Some((limited, _)) = match_indices.get(limit - 1) {
                let stop = limited.saturating_add(if selected_output { cfg.after_ctx } else { 0 });
                if stop < lines.len() {
                    let last = match_indices.last().unwrap().0;
                    let last_selected_end =
                        line_offsets.get(last + 1).copied().unwrap_or(content.len());
                    let stop_offset =
                        if cfg.invert || line_offsets[stop] + lines[stop].len() == content.len() {
                            line_offsets[stop]
                        } else {
                            0
                        };
                    file_searched = file_searched.min(last_selected_end.max(stop_offset));
                }
            }
        }
        if !read_failed && !cfg.json_output {
            bytes_searched += file_searched;
        }
        if cfg.json_output {
            if matched_count == 0 || cfg.quiet {
                continue;
            }
            let path_text = fname.unwrap_or("<stdin>");
            let escaped_path = json_escape_str(path_text);
            if !stream.put(&rg_json_begin(&escaped_path)) {
                break;
            }
            let mut printed = vec![false; lines.len()];
            for (idx, _) in &match_indices {
                let start = idx.saturating_sub(cfg.before_ctx);
                let end = (idx + 1).saturating_add(cfg.after_ctx).min(lines.len());
                for p in start..end {
                    printed[p] = true;
                }
            }
            let match_map: std::collections::BTreeMap<usize, &Vec<(usize, usize)>> =
                match_indices.iter().map(|(i, m)| (*i, m)).collect();
            let (mut next_record, mut blocks) = (0, 0);
            let mut whole_spans = multiline_spans.iter().peekable();
            for (idx, should_print) in printed.iter().take(print_end).enumerate() {
                if !*should_print || idx < next_record {
                    continue;
                }
                let end = line_offsets.get(idx + 1).copied().unwrap_or(content.len());
                let selected = match_map.contains_key(&idx);
                if multiline && selected && !cfg.invert {
                    let base = line_offsets[idx];
                    let mut last = idx;
                    let mut spans = Vec::new();
                    while let Some(&&(first, end, s, e)) = whole_spans.peek() {
                        if first >= print_end
                            || first > last + usize::from(!spans.is_empty() && blocks < limit)
                            || !match_map.contains_key(&first)
                        {
                            break;
                        }
                        if spans.is_empty() || first > last {
                            blocks += 1;
                        }
                        last = end;
                        spans.push((s - base, e - base));
                        whole_spans.next();
                    }
                    next_record = last + 1;
                    let end = line_offsets.get(next_record).copied().unwrap_or(content.len());
                    if !stream.put(&rg_json_record(
                        &escaped_path, &content[base..end], None, idx + 1, base, true, &spans,
                    )) {
                        break 'inputs;
                    }
                    continue;
                }
                let spans = match_map
                    .get(&idx)
                    .copied()
                    .or_else(|| context_matches.get(&idx))
                    .map_or(&[][..], Vec::as_slice);
                let line = lines[idx];
                let ending = (end - line_offsets[idx] > line.len()).then_some(rec_term as u8);
                if !stream.put(&rg_json_record(
                    &escaped_path,
                    line,
                    ending,
                    idx + 1,
                    line_offsets[idx],
                    selected,
                    spans,
                )) {
                    break 'inputs;
                }
            }
            if read_failed {
                continue;
            }
            let file_printed = stream.total - output_start;
            json_bytes_printed += file_printed;
            searches += 1;
            searches_with_match += 1;
            bytes_searched += file_searched;
            total_matched_lines += matched_count;
            total_matches += file_submatch_count;
            if !stream.put(&rg_json_end(
                &escaped_path,
                nul_off,
                file_searched,
                file_printed,
                matched_count,
                file_submatch_count,
            )) {
                break;
            }
            continue;
        }

        if cfg.quiet {
            continue;
        }
        if let Some(off) = nul_off
            && !cfg.files_with_matches
            && !cfg.files_without_match
            && !cfg.count_only
        {
            let prefix = fname
                .filter(|_| show_filename)
                .map(|f| format!("{f}: "))
                .unwrap_or_default();
            if matched_count > 0
                && !stream.put(&format!(
                    "{prefix}binary file matches (found \"\\0\" byte around offset {off})\n"
                ))
            {
                break;
            }
            continue;
        }

        let file_sep = if cfg.null_delim { '\0' } else { '\n' };
        let finish_piece = |piece: &mut String, stream: &mut rg_stream::Output| {
            if !is_rg {
                return true;
            }
            let writable = stream.put(piece);
            piece.clear();
            writable
        };
        if cfg.files_with_matches || cfg.files_without_match {
            if (matched_count > 0) == cfg.files_with_matches
                && let Some(f) = fname
            {
                out.push_str(&rg_style(f, "\x1b[35m", cfg.rg_color));
                out.push(file_sep);
                if !finish_piece(&mut out, &mut stream) {
                    break;
                }
            }
            continue;
        }
        if cfg.count_only {
            let count_val = if !cfg.invert
                && (cfg.count_matches || is_rg && (cfg.only_matching || multiline))
            {
                file_submatch_count
            } else {
                matched_count
            };
            if is_rg && count_val == 0 && !cfg.include_zero {
                continue;
            }
            if show_filename {
                if let Some(f) = fname {
                    let fsep = if cfg.null_delim { '\0' } else { ':' };
                    out.push_str(&format!(
                        "{}{fsep}{count_val}{rec_term}",
                        rg_style(f, "\x1b[35m", cfg.rg_color)
                    ));
                    if !finish_piece(&mut out, &mut stream) {
                        break;
                    }
                    continue;
                }
            }
            out.push_str(&format!("{count_val}{rec_term}"));
            if !finish_piece(&mut out, &mut stream) {
                break;
            }
            continue;
        }

        let use_heading = cfg.heading && show_filename;
        let context = cfg.context;
        let label = fname.unwrap_or(stdin_label);
        let mut first_record = true;
        let mut start_record =
            |out: &mut String, stream: &mut rg_stream::Output, first: usize, last: usize| {
                if !context && !use_heading {
                    return true;
                }
                if first_record && use_heading && !headings.contains(label) {
                    if !headings.is_empty() {
                        out.push('\n');
                        if !finish_piece(out, stream) {
                            return false;
                        }
                    }
                    out.push_str(&rg_style(label, "\x1b[35m", cfg.rg_color));
                    out.push(if cfg.null_delim { '\0' } else { '\n' });
                    if !finish_piece(out, stream) {
                        return false;
                    }
                    headings.insert(label.to_owned());
                } else if context
                    && last_label.as_deref().is_some_and(|previous| {
                        previous != label || (!is_rg && first_record) || first > last_line + 1
                    })
                    && let Some(sep) = &cfg.context_separator
                {
                    out.push_str(sep);
                    out.push(if is_rg { '\n' } else { rec_term });
                    if !finish_piece(out, stream) {
                        return false;
                    }
                }
                if first_record && last_label.as_deref() != Some(label) {
                    last_label = Some(label.to_owned());
                }
                first_record = false;
                last_line = last;
                true
            };
        let line_show_filename = show_filename && !use_heading;

        let emit_text = |out: &mut String,
                         chunk: &[u8],
                         highlight: &[(usize, usize)],
                         selected,
                         count: usize,
                         ending| {
            emit_search_text(
                &cfg,
                out,
                chunk,
                highlight,
                selected,
                count,
                ending,
                replacement.is_some(),
                rec_term,
            )
        };

        if multiline && replacement.is_some() {
            // Adjacent selected records share one replacement buffer. Context keeps
            // its original coordinates even if a replacement changes the line count.
            let mut at = 0;
            let mut previous_end: Option<usize> = None;
            let mut idx = 0;
            let mut blocks = 0;
            while idx < lines.len().min(print_end) {
                let start = at;
                let mut last = idx;
                while at < multiline_spans.len()
                    && multiline_spans[at].0 <= last + usize::from(at > start && blocks < limit)
                {
                    if at == start || multiline_spans[at].0 > last {
                        blocks += 1;
                    }
                    last = multiline_spans[at].1;
                    at += 1;
                }
                let spans = &multiline_spans[start..at];
                let selected = !spans.is_empty();
                if selected {
                    previous_end = Some(last);
                }
                if !selected
                    && !(previous_end.is_some_and(|end| idx - end <= cfg.after_ctx)
                        || multiline_spans
                            .get(at)
                            .is_some_and(|m| m.0 - idx <= cfg.before_ctx))
                {
                    idx += 1;
                    continue;
                }
                if !start_record(&mut out, &mut stream, idx, last) {
                    break 'inputs;
                }
                let base = line_offsets[idx];
                let sep = if selected { ':' } else { '-' };
                let mut emit = |chunk: &[u8],
                                highlight: &[(usize, usize)],
                                line: usize,
                                column: usize,
                                byte: usize,
                                ending: usize| {
                    if line_show_filename && let Some(f) = fname {
                        out.push_str(&rg_style(f, "\x1b[35m", cfg.rg_color));
                        out.push(if cfg.null_delim { '\0' } else { sep });
                    }
                    if cfg.line_number {
                        out.push_str(&format!(
                            "{}{sep}",
                            rg_style(&line.to_string(), "\x1b[32m", cfg.rg_color)
                        ));
                    }
                    if cfg.show_column && selected {
                        out.push_str(&format!(
                            "{}{sep}",
                            rg_style(&column.to_string(), "", cfg.rg_color)
                        ));
                    }
                    if cfg.byte_offset {
                        out.push_str(&format!(
                            "{}{sep}",
                            rg_style(&byte.to_string(), "", cfg.rg_color)
                        ));
                    }
                    if cfg.initial_tab && (line_show_filename || cfg.line_number || cfg.byte_offset)
                    {
                        out.push('\t');
                    }
                    emit_text(&mut out, chunk, highlight, selected, spans.len(), ending);
                    finish_piece(&mut out, &mut stream)
                };
                if !selected {
                    if !emit(lines[idx], &[], idx + 1, 0, base, 1) {
                        break 'inputs;
                    }
                } else if cfg.only_matching {
                    let mut cursor = base;
                    let mut expanded_offset = 0;
                    let mut number = idx + 1;
                    for &(_, _, s, e) in spans {
                        number += content[cursor..s]
                            .iter()
                            .filter(|&&b| b == rec_term as u8)
                            .count();
                        expanded_offset += s - cursor;
                        let rendered = &replacements[&s];
                        for chunk in rendered.split_inclusive(|&b| b == rec_term as u8) {
                            let text = chunk.strip_suffix(&[rec_term as u8]).unwrap_or(chunk);
                            if !text.is_empty()
                                && !emit(
                                    text,
                                    &[(0, text.len())],
                                    number,
                                    expanded_offset + 1,
                                    base + expanded_offset,
                                    0,
                                )
                            {
                                break 'inputs;
                            }
                            number += usize::from(chunk.ends_with(&[rec_term as u8]));
                        }
                        cursor = e;
                        expanded_offset += rendered.len();
                    }
                } else {
                    let end = line_offsets.get(last + 1).copied().unwrap_or(content.len());
                    let relative: Vec<_> = spans
                        .iter()
                        .map(|&(_, _, s, e)| (s - base, e - base))
                        .collect();
                    let rendered =
                        apply_rg_line_replace(&content[base..end], base, &relative, &replacements);
                    let mut highlight = Vec::new();
                    if cfg.rg_color {
                        let (mut previous, mut offset) = (0, 0);
                        for &(s, e) in &relative {
                            offset += s - previous;
                            let end = offset + replacements[&(base + s)].len();
                            highlight.push((offset, end));
                            offset = end;
                            previous = e;
                        }
                    }
                    let column = relative[0].0 + 1;
                    let mut byte = base;
                    if rendered.is_empty() && !emit(b"", &[], idx + 1, column, base, 0) {
                        break 'inputs;
                    }
                    for (i, chunk) in rendered
                        .split_inclusive(|&b| b == rec_term as u8)
                        .enumerate()
                    {
                        let text = chunk.strip_suffix(&[rec_term as u8]).unwrap_or(chunk);
                        let offset = byte - base;
                        let line_highlight: Vec<_> = highlight
                            .iter()
                            .filter_map(|&(s, e)| {
                                let s = s.saturating_sub(offset).min(text.len());
                                let e = e.saturating_sub(offset).min(text.len());
                                (s < e).then_some((s, e))
                            })
                            .collect();
                        if !emit(
                            text,
                            &line_highlight,
                            idx + 1 + i,
                            column,
                            byte,
                            chunk.len() - text.len(),
                        ) {
                            break 'inputs;
                        }
                        byte += chunk.len();
                    }
                }
                idx = last + 1;
            }
            continue;
        }

        if multiline && cfg.only_matching && !cfg.invert {
            for &(fl, ll, s, e) in &multiline_spans {
                let rendered = &content[s..e];
                let line_start = source_lines.get(fl).copied().unwrap_or(0);
                let number = fl
                    + 1
                    + if is_rg && cfg.null_data {
                        line_offsets.partition_point(|&off| off <= s)
                            - line_offsets.partition_point(|&off| off <= line_start)
                    } else {
                        0
                    };
                if !start_record(&mut out, &mut stream, number - 1, number - 1 + ll - fl) {
                    break 'inputs;
                }
                for (chunk_idx, chunk) in rendered.split(|&b| b == rec_term as u8).enumerate() {
                    if chunk.is_empty() {
                        continue;
                    }
                    if line_show_filename {
                        if let Some(f) = fname {
                            let fsep = if cfg.null_delim { '\0' } else { ':' };
                            out.push_str(&format!(
                                "{}{fsep}",
                                rg_style(f, "\x1b[35m", cfg.rg_color)
                            ));
                        }
                    }
                    if cfg.line_number {
                        out.push_str(&format!(
                            "{}:",
                            rg_style(&(number + chunk_idx).to_string(), "\x1b[32m", cfg.rg_color)
                        ));
                    }
                    if cfg.show_column {
                        out.push_str(&format!(
                            "{}:",
                            rg_style(&(s - line_start + 1).to_string(), "", cfg.rg_color)
                        ));
                    }
                    if cfg.byte_offset {
                        out.push_str(&format!("{}:", rg_style(&s.to_string(), "", cfg.rg_color)));
                    }
                    if cfg.initial_tab && (line_show_filename || cfg.line_number || cfg.byte_offset)
                    {
                        out.push('\t');
                    }
                    emit_text(&mut out, chunk, &[(0, chunk.len())], true, 1, 0);
                    if !finish_piece(&mut out, &mut stream) {
                        break 'inputs;
                    }
                }
            }
            if whole_matches && is_rg && !stream.flush() {
                break;
            }
            continue;
        }

        if !is_rg && cfg.only_matching && cfg.invert {
            continue;
        }
        let mut selected = match_indices.iter().peekable();
        let mut previous_match = None;
        for (idx, &line) in lines.iter().take(print_end).enumerate() {
            let matched = selected.next_if(|(i, _)| *i == idx);
            if matched.is_some() {
                previous_match = Some(idx);
            } else if !context
                || !(previous_match.is_some_and(|i| idx - i <= cfg.after_ctx)
                    || selected
                        .peek()
                        .is_some_and(|(i, _)| i - idx <= cfg.before_ctx))
            {
                continue;
            }
            if !start_record(&mut out, &mut stream, idx, idx) {
                break 'inputs;
            }
            if !is_rg && cfg.only_matching && matched.is_none() {
                continue;
            }
            let spans = matched
                .map(|(_, spans)| spans)
                .or_else(|| context_matches.get(&idx))
                .map_or(&[][..], Vec::as_slice);
            let base = line_offsets[idx];
            let ending =
                line_offsets.get(idx + 1).copied().unwrap_or(content.len()) - base - line.len();
            if !render_search_record(
                &cfg,
                &mut out,
                line,
                spans,
                base,
                idx + 1,
                ending,
                matched.is_some(),
                fname.filter(|_| line_show_filename),
                is_rg,
                replacement.is_some(),
                &replacements,
                rec_term,
                |piece| finish_piece(piece, &mut stream),
            ) {
                break 'inputs;
            }
        }
    }

    if stream.writable && cfg.json_output {
        stream.put(&rg_json_summary(
            json_bytes_printed,
            bytes_searched,
            total_matched_lines,
            total_matches,
            searches,
            searches_with_match,
        ));
    } else if stream.writable && cfg.stats {
        let bytes_printed = if cfg.count_only || cfg.files_with_matches || cfg.files_without_match {
            0
        } else {
            stream.total
        };
        stream.put(&rg_stats(
            total_matches,
            total_matched_lines,
            searches_with_match,
            searches,
            bytes_printed,
            bytes_searched,
        ));
    }

    let exit_code = if had_error && !(is_rg && cfg.quiet && any_match) {
        2
    } else if any_match {
        0
    } else {
        1
    };

    if is_rg {
        stream.result.exit_code = if stream.writable && stream.flush() {
            exit_code
        } else {
            2
        };
        return stream.result;
    }
    BuiltinOutcome {
        stdout: out,
        stderr: err,
        exit_code,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FindFollowMode {
    Never,
    RootsOnly,
    Always,
}

#[derive(Clone)]
enum FindPred {
    True,
    False,
    Depth,
    MaxDepth,
    MinDepth,
    Name {
        pat: String,
        ignore_case: bool,
    },
    LinkName {
        pat: String,
        ignore_case: bool,
    },
    Path {
        pat: String,
        ignore_case: bool,
    },
    Regex(Box<ZeroRegex>),
    Type {
        types: Vec<char>,
        opposite_follow: bool,
    },
    Empty,
    Size {
        op: i8,
        count: usize,
        unit: usize,
    },
    Perm {
        mode_kind: char,
        mask: u32,
    },
    Links {
        op: i8,
        count: usize,
    },
    Time {
        op: i8,
        stamp: fn(&crate::vfs::fuse::FuseStat) -> Option<i128>,
        reference_ns: i128,
        unit_ns: i128,
        sub_nanosecond: bool,
    },
    Newer {
        stamp: fn(&crate::vfs::FileStat) -> f64,
        reference_mtime: f64,
    },
    NewerTime(i128),
    SameFile(crate::vfs::EntryIdentity),
    Prune,
    Quit,
    Delete,
    Print {
        null_delim: bool,
    },
    Printf(String),
    FilePrint {
        output: usize,
        null_delim: bool,
    },
    Exec {
        cmd: Vec<String>,
        batch_idx: Option<usize>,
        directory_local: bool,
    },
    Group(Box<FindPred>),
    Not(Box<FindPred>),
    And(Box<FindPred>, Box<FindPred>),
    Or(Box<FindPred>, Box<FindPred>),
    Comma(Box<FindPred>, Box<FindPred>),
}

fn validate_find_regex(pattern: &str) -> Result<(), &'static str> {
    let mut chars = pattern.chars().peekable();
    let mut depth = 0usize;
    while let Some(c) = chars.next() {
        match c {
            '[' => {
                if chars.peek() == Some(&'^') {
                    chars.next();
                }
                // Backslashes are literal here, and an initial ']' is a member.
                let mut first = true;
                loop {
                    let member = chars.next().ok_or(if first {
                        "Invalid regular expression"
                    } else {
                        "Unmatched [, [^, [:, [., or [="
                    })?;
                    if member == ']' && !first {
                        break;
                    }
                    first = false;
                    if member == '[' && matches!(chars.peek(), Some('.' | '=')) {
                        let marker = chars.next().unwrap();
                        let mut bytes = 0;
                        loop {
                            let c = chars.next().ok_or("Unmatched [, [^, [:, [., or [=")?;
                            if c == marker && chars.peek() == Some(&']') {
                                chars.next();
                                break;
                            }
                            bytes += c.len_utf8();
                        }
                        if bytes != 1 {
                            return Err("Invalid collation character");
                        }
                    }
                }
            }
            '\\' => match chars.next().ok_or("Trailing backslash")? {
                // GNU find defaults to escaped groups; bare parentheses and
                // braces are ordinary characters, not malformed ERE operators.
                '(' => depth += 1,
                ')' => depth = depth.checked_sub(1).ok_or("Unmatched ) or \\)")?,
                _ => {}
            },
            _ => {}
        }
    }
    if depth != 0 {
        return Err("Unmatched ( or \\(");
    }
    Ok(())
}

fn parse_find_printf_field(
    chars: &[char],
    i: &mut usize,
) -> Result<(char, usize, Option<usize>, bool), String> {
    *i += 1;
    let start = *i;
    let left = chars.get(*i) == Some(&'-');
    *i += usize::from(left);
    let number = |i: &mut usize| -> Result<usize, String> {
        let mut value = 0usize;
        while let Some(digit) = chars.get(*i).filter(|c| c.is_ascii_digit()) {
            value = value
                .checked_mul(10)
                .and_then(|n| n.checked_add(*digit as usize - '0' as usize))
                .ok_or_else(|| "printf field width or precision is too large".to_string())?;
            *i += 1;
        }
        Ok(value)
    };
    let width = number(i)?;
    let precision = if chars.get(*i) == Some(&'.') {
        *i += 1;
        Some(number(i)?)
    } else {
        None
    };
    let directive = *chars
        .get(*i)
        .ok_or_else(|| "incomplete format directive in -printf".to_string())?;
    if !matches!(
        directive,
        '%' | 'p' | 'f' | 'h' | 'P' | 'H' | 's' | 'd' | 'y' | 'm' | 'M' | 'l' | 'Y' | 'n'
    ) || (*i != start && !matches!(directive, 'p' | 'f' | 'h' | 'P' | 'H' | 'l'))
    {
        return Err("unsupported printf format directive or modifier".to_string());
    }
    *i += 1;
    Ok((directive, width, precision, left))
}

fn validate_find_printf(fmt: &str) -> Result<(), String> {
    let chars: Vec<char> = fmt.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '\\' {
            if i + 1 >= chars.len() {
                return Err("incomplete escape in -printf".to_string());
            }
            match chars[i + 1] {
                'a' | 'b' | 'f' | 'n' | 'r' | 't' | 'v' | '\\' | 'c' => {
                    i += 2;
                }
                '0'..='7' => {
                    i += 2;
                    let mut count = 1;
                    while i < chars.len() && count < 3 && ('0'..='7').contains(&chars[i]) {
                        i += 1;
                        count += 1;
                    }
                }
                _ => {
                    return Err("unsupported printf escape".to_string());
                }
            }
        } else if chars[i] == '%' {
            parse_find_printf_field(&chars, &mut i)?;
        } else {
            i += 1;
        }
    }
    Ok(())
}

fn find_type_char(st: &crate::vfs::FileStat) -> &'static str {
    match st.kind {
        VfsEntryKind::File if (st.mode & 0o170000) == 0o020000 => "c",
        VfsEntryKind::File => "f",
        VfsEntryKind::Directory => "d",
        VfsEntryKind::Symlink => "l",
        VfsEntryKind::Character => "c",
        VfsEntryKind::Fifo => "p",
        VfsEntryKind::Socket => "s",
    }
}

fn render_find_printf(
    fmt: &str,
    entry: &FindEntry<'_>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<String, String> {
    let disp_path = entry.display;
    let st = &entry.stat.metadata;
    let bytes = disp_path.as_bytes();
    let mut end = bytes.len();
    while end > 1 && bytes[end - 1] == b'/' {
        end -= 1;
    }
    let mut slash = end as isize - 1;
    while slash >= 0 && bytes[slash as usize] != b'/' {
        slash -= 1;
    }
    let base = if end == 1 && bytes.first() == Some(&b'/') {
        "/".to_string()
    } else {
        disp_path[(slash + 1) as usize..end].to_string()
    };
    let dir = if slash < 0 {
        ".".to_string()
    } else if slash == 0 {
        "/".to_string()
    } else {
        disp_path[..slash as usize].to_string()
    };
    let type_ch = find_type_char(st);

    let mut out = String::new();
    let memory = budget.alloc_guard.scope();
    let mut output_bytes = 0usize;
    let chars: Vec<char> = fmt.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        budget.tick_loop()?;
        let start = out.len();
        if chars[i] == '\\' && i + 1 < chars.len() {
            match chars[i + 1] {
                'a' => {
                    out.push('\x07');
                    i += 2;
                }
                'b' => {
                    out.push('\x08');
                    i += 2;
                }
                'f' => {
                    out.push('\x0c');
                    i += 2;
                }
                'n' => {
                    out.push('\n');
                    i += 2;
                }
                't' => {
                    out.push('\t');
                    i += 2;
                }
                'r' => {
                    out.push('\r');
                    i += 2;
                }
                'v' => {
                    out.push('\x0b');
                    i += 2;
                }
                '\\' => {
                    out.push('\\');
                    i += 2;
                }
                'c' => break,
                '0'..='7' => {
                    let mut oct = String::new();
                    i += 1;
                    while i < chars.len() && oct.len() < 3 && ('0'..='7').contains(&chars[i]) {
                        oct.push(chars[i]);
                        i += 1;
                    }
                    let val = u8::from_str_radix(&oct, 8).unwrap_or(0);
                    out.push(val as char);
                }
                other => {
                    out.push('\\');
                    out.push(other);
                    i += 2;
                }
            }
        } else if chars[i] == '%' && i + 1 < chars.len() {
            let (directive, width, precision, left) = parse_find_printf_field(&chars, &mut i)?;
            match directive {
                '%' => out.push('%'),
                'p' => out.push_str(disp_path),
                'f' => out.push_str(&base),
                'h' => out.push_str(&dir),
                'P' => out.push_str(entry.relative),
                'H' => out.push_str(entry.root),
                's' => out.push_str(&st.size.to_string()),
                'n' => out.push_str(
                    &st.nlink
                        .ok_or_else(|| format!("ENOTSUP: link count unavailable '{}'", entry.path))?
                        .to_string(),
                ),
                'd' => out.push_str(&entry.depth.to_string()),
                'y' => out.push_str(type_ch),
                'l' => {
                    if st.kind == VfsEntryKind::Symlink {
                        let target = super::fs::read_link_operand(fs, budget, entry.path)
                            .map_err(|error| search_fs_error(&error, "readlink", entry.path))?;
                        out.push_str(&target);
                    }
                }
                'Y' => {
                    let target_type = if st.kind == VfsEntryKind::Symlink {
                        match inspect_search_entry(fs, budget, entry.path, true) {
                            Ok((_, target)) => find_type_char(&target.metadata),
                            Err(error)
                                if error.starts_with("ENOENT:")
                                    || error.starts_with("ENOTDIR:") =>
                            {
                                "N"
                            }
                            Err(error) if error.starts_with("ELOOP:") => "L",
                            Err(error) => return Err(search_fs_error(&error, "stat", entry.path)),
                        }
                    } else {
                        type_ch
                    };
                    out.push_str(target_type);
                }
                'm' => out.push_str(&format!("{:o}", st.mode & 0o7777)),
                'M' => {
                    out.push_str(if type_ch == "f" { "-" } else { type_ch });
                    out.push_str(&super::fs::format_perm_9(st.mode));
                }
                other => {
                    out.push('%');
                    out.push(other);
                }
            }
            let field_bytes = stream_byte_len(&out[start..]);
            let length = precision.unwrap_or(field_bytes).min(field_bytes);
            let padding = width.saturating_sub(length);
            if length.max(width) > budget.remaining_output_bytes().saturating_sub(output_bytes) {
                return Err(budget.record_exceeded(ShellLimits::limit_error(
                    "maxOutputBytes",
                    budget.limits.max_output_bytes,
                )));
            }
            // Precision can split UTF-8: retain the exact bytes in the shell's
            // stream representation. Admit padding before allocating it.
            if padding > 0 {
                // String growth can retain up to twice the requested padding.
                memory
                    .reserve(padding.saturating_mul(2))
                    .map_err(|error| budget.record_exceeded(error))?;
            }
            if length < field_bytes || (!left && padding > 0) {
                let field = stream_string_to_bytes(&out[start..]);
                out.truncate(start);
                if !left {
                    out.extend(std::iter::repeat_n(' ', padding));
                }
                out.push_str(&bytes_to_stream_string(&field[..length]));
            }
            if left {
                out.extend(std::iter::repeat_n(' ', padding));
            }
        } else {
            out.push(chars[i]);
            i += 1;
        }
        let added = stream_byte_len(&out[start..]);
        if added > budget.remaining_output_bytes().saturating_sub(output_bytes) {
            return Err(budget.record_exceeded(ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        output_bytes += added;
    }
    Ok(out)
}

fn parse_size_arg_strict(s: &str) -> Result<(i8, usize, usize), String> {
    if s.is_empty() {
        return Err(format!("find: invalid size '{s}'"));
    }
    let (op, rest) = if let Some(r) = s.strip_prefix('+') {
        (1, r)
    } else if let Some(r) = s.strip_prefix('-') {
        (-1, r)
    } else {
        (0, s)
    };
    let (num_str, mult) = if let Some(n) = rest.strip_suffix('c') {
        (n, 1usize)
    } else if let Some(n) = rest.strip_suffix('w') {
        (n, 2usize)
    } else if let Some(n) = rest.strip_suffix('b') {
        (n, 512usize)
    } else if let Some(n) = rest.strip_suffix('k') {
        (n, 1024usize)
    } else if let Some(n) = rest.strip_suffix('M') {
        (n, 1024 * 1024usize)
    } else if let Some(n) = rest.strip_suffix('G') {
        (n, 1024 * 1024 * 1024usize)
    } else {
        (rest, 512usize)
    };
    if num_str.is_empty() || !num_str.chars().all(|c| c.is_ascii_digit()) {
        return Err(format!("find: invalid size '{s}'"));
    }
    let n = num_str
        .parse::<usize>()
        .map_err(|_| format!("find: invalid size '{s}'"))?;
    Ok((op, n, mult))
}

fn parse_perm_arg_strict(s: &str) -> Result<(char, u32), String> {
    let (kind, rest) = if let Some(r) = s.strip_prefix('-') {
        ('-', r)
    } else if let Some(rest) = s.strip_prefix('/') {
        ('/', rest)
    } else {
        ('=', s)
    };
    if rest.is_empty() {
        return Err(format!("find: invalid mode: '{rest}'"));
    }
    if rest.chars().all(|c| ('0'..='7').contains(&c)) && rest.len() <= 4 {
        let mask = u32::from_str_radix(rest, 8).unwrap_or(0) & 0o7777;
        return Ok((kind, mask));
    }
    if rest.chars().any(|c| c.is_ascii_digit()) {
        return Err(format!("find: invalid mode: '{rest}'"));
    }
    let mut mode = 0u32;
    for clause in rest.split(',') {
        if clause.is_empty() {
            return Err(format!("find: invalid mode: '{rest}'"));
        }
        let bytes = clause.as_bytes();
        let mut i = 0usize;
        let mut who_u = false;
        let mut who_g = false;
        let mut who_o = false;
        while i < bytes.len() && matches!(bytes[i], b'u' | b'g' | b'o' | b'a') {
            match bytes[i] {
                b'u' => who_u = true,
                b'g' => who_g = true,
                b'o' => who_o = true,
                b'a' => {
                    who_u = true;
                    who_g = true;
                    who_o = true;
                }
                _ => {}
            }
            i += 1;
        }
        if !who_u && !who_g && !who_o {
            who_u = true;
            who_g = true;
            who_o = true;
        }
        if i >= bytes.len() {
            return Err(format!("find: invalid mode: '{rest}'"));
        }
        while i < bytes.len() {
            let op = bytes[i];
            if !matches!(op, b'+' | b'-' | b'=') {
                return Err(format!("find: invalid mode: '{rest}'"));
            }
            i += 1;
            let start = i;
            while i < bytes.len() && !matches!(bytes[i], b'+' | b'-' | b'=') {
                i += 1;
            }
            let mut s_bit = false;
            let mut t_bit = false;
            let rwx = match &bytes[start..i] {
                b"u" => (mode >> 6) & 7,
                b"g" => (mode >> 3) & 7,
                b"o" => mode & 7,
                permissions => {
                    let mut rwx = 0;
                    for permission in permissions {
                        match permission {
                            b'r' => rwx |= 4,
                            b'w' => rwx |= 2,
                            b'x' | b'X' => rwx |= 1,
                            b's' => s_bit = true,
                            b't' => t_bit = true,
                            _ => return Err(format!("find: invalid mode: '{rest}'")),
                        }
                    }
                    rwx
                }
            };
            let mut bits = 0u32;
            let mut clear_mask = 0u32;
            if who_u {
                bits |= (rwx << 6) | (if s_bit { 0o4000 } else { 0 });
                clear_mask |= 0o4700;
            }
            if who_g {
                bits |= (rwx << 3) | (if s_bit { 0o2000 } else { 0 });
                clear_mask |= 0o2070;
            }
            if who_o {
                bits |= rwx | (if t_bit { 0o1000 } else { 0 });
                clear_mask |= 0o1007;
            }
            match op {
                b'+' => mode |= bits,
                b'-' => mode &= !bits,
                b'=' => mode = (mode & !clear_mask) | bits,
                _ => {}
            }
        }
    }
    Ok((kind, mode & 0o7777))
}

fn parse_signed_count_strict(raw: &str, err_msg: &str) -> Result<(i8, usize), String> {
    let (op, rest) = if let Some(r) = raw.strip_prefix('+') {
        (1, r)
    } else if let Some(r) = raw.strip_prefix('-') {
        (-1, r)
    } else {
        (0, raw)
    };
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit()) {
        return Err(err_msg.to_string());
    }
    let count = rest.parse::<usize>().map_err(|_| err_msg.to_string())?;
    Ok((op, count))
}

struct FindExecBatch {
    cwd: String,
    words: Vec<String>,
    prefix_len: usize,
    path_bytes: usize,
}

struct FindFileOutput<'a> {
    path: String,
    stream: FuseOutputStream<'a, 'a>,
    result: Result<(), String>,
}

fn finish_find_outputs(
    outputs: Vec<FindFileOutput<'_>>,
    mut result: BuiltinOutcome,
    write: &mut CommandWriter<'_>,
) -> BuiltinOutcome {
    for output in outputs {
        if let Err(error) = run_fuse_future(output.stream.finish(output.result)) {
            write(
                2,
                &format!("find: {error}, output '{}'\n", output.path),
                &mut result,
            );
            if result.exit_code == 0 {
                result.exit_code = 1;
            }
        }
    }
    result
}

struct FindParseContext<'a, 'fs> {
    args: &'a [String],
    idx: usize,
    cwd: &'a str,
    fs: &'fs dyn FuseFileSystem,
    budget: &'fs ExecutionBudget,
    reference_ms: i64,
    timezone: Option<&'a str>,
    follow_mode: FindFollowMode,
    max_depth: Option<usize>,
    min_depth: usize,
    depth_first: bool,
    explicit_depth: bool,
    explicit_action: bool,
    deletes: bool,
    prunes: bool,
    extended_regex: bool,
    files0_from: Option<String>,
    exec_batches: Vec<FindExecBatch>,
    file_outputs: Vec<FindFileOutput<'fs>>,
}

impl<'a, 'fs> FindParseContext<'a, 'fs> {
    fn peek(&self) -> Option<&'a str> {
        self.args.get(self.idx).map(|s| s.as_str())
    }

    fn parse_list(&mut self) -> Result<(FindPred, String), (i32, String)> {
        let (mut left, mut tree) = self.parse_or()?;
        while self.peek() == Some(",") {
            self.idx += 1;
            let (right, r_tree) = self.parse_or()?;
            left = FindPred::Comma(Box::new(left), Box::new(right));
            tree = format!("LIST({tree}, {r_tree})");
        }
        Ok((left, tree))
    }

    fn parse_or(&mut self) -> Result<(FindPred, String), (i32, String)> {
        let (mut left, mut tree) = self.parse_and()?;
        while matches!(self.peek(), Some("-o" | "-or")) {
            self.idx += 1;
            let (right, r_tree) = self.parse_and()?;
            left = FindPred::Or(Box::new(left), Box::new(right));
            tree = format!("OR({tree}, {r_tree})");
        }
        Ok((left, tree))
    }

    fn parse_and(&mut self) -> Result<(FindPred, String), (i32, String)> {
        let (mut left, mut tree) = self.parse_primary()?;
        while let Some(tok) = self.peek() {
            if matches!(tok, ")" | "-o" | "-or" | ",") {
                break;
            }
            if matches!(tok, "-a" | "-and") {
                self.idx += 1;
            }
            let (right, r_tree) = self.parse_primary()?;
            left = FindPred::And(Box::new(left), Box::new(right));
            tree = format!("AND({tree}, {r_tree})");
        }
        Ok((left, tree))
    }

    fn parse_primary(&mut self) -> Result<(FindPred, String), (i32, String)> {
        let Some(tok) = self.peek() else {
            return Err((2, "find: missing expression\n".to_string()));
        };
        if matches!(tok, "!" | "-not") {
            self.idx += 1;
            let (inner, in_tree) = self.parse_primary()?;
            return Ok((FindPred::Not(Box::new(inner)), format!("NOT({in_tree})")));
        }
        if tok == "(" {
            self.idx += 1;
            if self.peek() == Some(")") {
                return Err((2, "find: unsupported expression ')'\n".to_string()));
            }
            let (inner, in_tree) = self.parse_list()?;
            if self.peek() != Some(")") {
                return Err((2, "find: missing ')'\n".to_string()));
            }
            self.idx += 1;
            return Ok((FindPred::Group(Box::new(inner)), in_tree));
        }

        let start = self.idx;
        self.idx += 1;
        let label_for = |args: &[String], s: usize, e: usize| -> String {
            format!(
                "[{}]",
                args[s..e]
                    .iter()
                    .map(|t| format!("\"{}\"", t.replace('\\', "\\\\").replace('"', "\\\"")))
                    .collect::<Vec<_>>()
                    .join(",")
            )
        };
        let take_arg = |this: &mut Self, opt: &str| -> Result<&'a str, (i32, String)> {
            if let Some(v) = this.args.get(this.idx) {
                this.idx += 1;
                Ok(v.as_str())
            } else {
                Err((2, format!("find: {opt} requires an argument\n")))
            }
        };

        let pred = match tok {
            "-true" => FindPred::True,
            "-false" => FindPred::False,
            "-files0-from" => {
                self.files0_from = Some(take_arg(self, tok)?.to_owned());
                FindPred::True
            }
            "-follow" => {
                self.follow_mode = FindFollowMode::Always;
                FindPred::True
            }
            "-depth" | "-d" => {
                self.depth_first = true;
                self.explicit_depth = true;
                FindPred::Depth
            }
            "-maxdepth" | "-mindepth" => {
                let Some(raw) = self.args.get(self.idx).map(|s| s.as_str()) else {
                    return Err((2, format!("find: {tok} requires a number\n")));
                };
                self.idx += 1;
                if raw.is_empty() || !raw.chars().all(|c| c.is_ascii_digit()) {
                    return Err((2, format!("find: invalid number '{raw}'\n")));
                }
                let val = raw
                    .parse::<usize>()
                    .map_err(|_| (2, format!("find: invalid number '{raw}'\n")))?;
                if tok == "-maxdepth" {
                    self.max_depth = Some(val);
                    FindPred::MaxDepth
                } else {
                    self.min_depth = val;
                    FindPred::MinDepth
                }
            }
            "-name" | "-iname" => {
                let pat = take_arg(self, tok)?.to_string();
                FindPred::Name {
                    pat,
                    ignore_case: tok == "-iname",
                }
            }
            "-lname" | "-ilname" => FindPred::LinkName {
                pat: take_arg(self, tok)?.to_string(),
                ignore_case: tok == "-ilname",
            },
            "-path" | "-wholename" | "-ipath" | "-iwholename" => {
                let pat = take_arg(self, tok)?.to_string();
                FindPred::Path {
                    pat,
                    ignore_case: tok.starts_with("-i"),
                }
            }
            "-regextype" => {
                let dialect = take_arg(self, tok)?;
                self.extended_regex = match dialect {
                    "posix-extended" => true,
                    "emacs" => false,
                    _ => {
                        return Err((
                            2,
                            format!("find: unsupported regular expression type '{dialect}'\n"),
                        ));
                    }
                };
                FindPred::True
            }
            "-regex" | "-iregex" => {
                let pat = take_arg(self, tok)?;
                let compile_error = |error: &str| {
                    (
                        1,
                        format!("find: failed to compile regular expression '{pat}': {error}\n"),
                    )
                };
                let ignore_case = tok == "-iregex";
                let mut rx = if self.extended_regex {
                    let parsed =
                        parse_rx_branches(pat, false, RxDialect::SedExtended { ignore_case })
                            .map_err(|error| compile_error(&error.message))?;
                    ZeroRegex::from_branches([parsed], false, false, true)
                } else {
                    validate_find_regex(pat).map_err(compile_error)?;
                    ZeroRegex::new(vec![pat.to_string()], ignore_case, false, false, true)
                };
                if has_unsupported_regex_features(pat) {
                    return Err((2, format!("find: invalid regular expression '{pat}'\n")));
                }
                rx.budget = Some(self.budget.clone());
                FindPred::Regex(Box::new(rx))
            }
            "-type" | "-xtype" => {
                let raw = take_arg(self, tok)?;
                let mut types = Vec::new();
                for part in raw.split(',') {
                    if part.len() != 1 {
                        return Err((2, format!("find: unsupported file type '{raw}'\n")));
                    }
                    let ch = part.chars().next().unwrap();
                    if !matches!(ch, 'f' | 'd' | 'l' | 'c') {
                        return Err((2, format!("find: unsupported file type '{raw}'\n")));
                    }
                    types.push(ch);
                }
                if types.is_empty() {
                    return Err((2, format!("find: unsupported file type '{raw}'\n")));
                }
                FindPred::Type {
                    types,
                    opposite_follow: tok == "-xtype",
                }
            }
            "-empty" => FindPred::Empty,
            "-size" => {
                let raw = take_arg(self, tok)?;
                let (op, count, unit) =
                    parse_size_arg_strict(raw).map_err(|m| (2, format!("{m}\n")))?;
                FindPred::Size { op, count, unit }
            }
            "-perm" => {
                let raw = take_arg(self, tok)?;
                if raw.starts_with('+') && raw.as_bytes().get(1).is_some_and(u8::is_ascii_digit) {
                    return Err((1, format!("find: invalid mode '{raw}'\n")));
                }
                let (mode_kind, mask) =
                    parse_perm_arg_strict(raw).map_err(|m| (2, format!("{m}\n")))?;
                FindPred::Perm { mode_kind, mask }
            }
            "-links" => {
                let raw = take_arg(self, tok)?;
                let (op, count) =
                    parse_signed_count_strict(raw, &format!("find: invalid link count '{raw}'"))
                        .map_err(|m| (2, format!("{m}\n")))?;
                FindPred::Links { op, count }
            }
            "-mtime" | "-mmin" | "-amin" | "-cmin" => {
                let raw = take_arg(self, tok)?;
                let (op, digits) = match raw.as_bytes().first() {
                    Some(b'+') => (1, &raw[1..]),
                    Some(b'-') => (-1, &raw[1..]),
                    _ => (0, raw),
                };
                let (whole, fractional) = digits.split_once('.').unwrap_or((digits, ""));
                if whole.is_empty() && fractional.is_empty() {
                    return Err((2, format!("find: invalid time '{raw}'\n")));
                }
                const MAX_SAFE: i128 = (1 << 53) - 1;
                const LIMIT: i128 = MAX_SAFE * 1_000_000;
                let mut count = 0i128;
                for digit in whole.bytes() {
                    self.budget.tick_loop().map_err(|error| (1, error))?;
                    if !digit.is_ascii_digit() {
                        return Err((2, format!("find: invalid time '{raw}'\n")));
                    }
                    count = count * 10 + i128::from(digit - b'0');
                    if count > MAX_SAFE {
                        return Err((2, format!("find: invalid number '{digits}'\n")));
                    }
                }
                let (unit, adjustment) = if tok == "-mtime" {
                    (
                        86_400_000_000_000,
                        if op == -1 {
                            1_000_000_000
                        } else {
                            86_400_000_000_000
                        },
                    )
                } else {
                    (60_000_000_000, 0)
                };
                // Fold backwards with bounded integers. A sticky remainder
                // retains strict boundaries even below one nanosecond.
                let mut fraction = 0i128;
                let mut sub_nanosecond = false;
                for digit in fractional.bytes().rev() {
                    self.budget.tick_loop().map_err(|error| (1, error))?;
                    if !digit.is_ascii_digit() {
                        return Err((2, format!("find: invalid time '{raw}'\n")));
                    }
                    fraction += i128::from(digit - b'0') * unit;
                    sub_nanosecond |= fraction % 10 != 0;
                    fraction /= 10;
                }
                let offset = count * unit + fraction;
                let reference = i128::from(self.reference_ms) * 1_000_000 - adjustment - offset;
                if offset > LIMIT
                    || offset == LIMIT && sub_nanosecond
                    || reference - i128::from(sub_nanosecond) < -LIMIT
                    || reference + unit > LIMIT
                {
                    return Err((
                        2,
                        format!("find: invalid time '{raw}': comparison is out of range\n"),
                    ));
                }
                FindPred::Time {
                    op,
                    reference_ns: reference,
                    unit_ns: unit,
                    sub_nanosecond,
                    stamp: match tok {
                        "-amin" => |st| st.atime_ns.or(st.mtime_ns),
                        "-cmin" => |st| st.ctime_ns.or(st.mtime_ns),
                        _ => |st| st.mtime_ns,
                    },
                }
            }
            "-newermt" => {
                let raw = take_arg(self, tok)?;
                let now = (
                    self.reference_ms.div_euclid(1000),
                    (self.reference_ms.rem_euclid(1000) * 1_000_000) as u32,
                );
                let (seconds, nanos) =
                    super::coreutils::parse_date_spec_full(raw, self.timezone, now).map_err(|_| {
                        (
                            1,
                            format!("find: I cannot figure out how to interpret '{raw}' as a date or time\n"),
                        )
                    })?;
                FindPred::NewerTime(i128::from(seconds) * 1_000_000_000 + i128::from(nanos))
            }
            "-newer" | "-anewer" => {
                let raw = take_arg(self, tok)?;
                let ref_full = absolute_operand(self.cwd, raw);
                let follow = self.follow_mode != FindFollowMode::Never;
                let st = super::operand_stat(self.fs, self.budget, &ref_full, follow)
                    .or_else(|error| {
                        if follow && (error.starts_with("ENOENT:") || error.starts_with("ENOTDIR:"))
                        {
                            super::operand_stat(self.fs, self.budget, &ref_full, false)
                        } else {
                            Err(error)
                        }
                    })
                    .map(|st| st.metadata)
                    .map_err(|_| {
                        (
                            1,
                            format!(
                                "find: ENOENT: no such file or directory, lstat '{ref_full}'\n"
                            ),
                        )
                    })?;
                FindPred::Newer {
                    stamp: if tok == "-anewer" {
                        |st| st.atime_ms
                    } else {
                        |st| st.mtime_ms
                    },
                    reference_mtime: st.mtime_ms,
                }
            }
            "-samefile" => {
                let raw = take_arg(self, tok)?;
                let path = absolute_operand(self.cwd, raw);
                let follow = self.follow_mode != FindFollowMode::Never;
                let stat = super::operand_stat(self.fs, self.budget, &path, follow)
                    .or_else(|error| {
                        if follow && (error.starts_with("ENOENT:") || error.starts_with("ENOTDIR:"))
                        {
                            super::operand_stat(self.fs, self.budget, &path, false)
                        } else {
                            Err(error)
                        }
                    })
                    .map_err(|error| (1, format!("find: {error}, -samefile '{raw}'\n")))?;
                let identity = stat.metadata.identity.ok_or_else(|| {
                    (
                        1,
                        format!("find: ENOTSUP: file identity unavailable '{path}'\n"),
                    )
                })?;
                FindPred::SameFile(identity)
            }
            "-prune" => {
                self.prunes = true;
                FindPred::Prune
            }
            "-quit" => {
                self.explicit_action = true;
                FindPred::Quit
            }
            "-delete" => {
                self.depth_first = true;
                self.deletes = true;
                self.explicit_action = true;
                FindPred::Delete
            }
            "-print" => {
                self.explicit_action = true;
                FindPred::Print { null_delim: false }
            }
            "-print0" => {
                self.explicit_action = true;
                FindPred::Print { null_delim: true }
            }
            "-fprint" | "-fprint0" => {
                let raw = take_arg(self, tok)?;
                let path = absolute_operand(self.cwd, raw);
                let open = || {
                    let options = OpenFuseOutputOptions {
                        resolution: self.budget.fuse_path_options(&path)?,
                        ..Default::default()
                    };
                    run_fuse_future(FuseOutputStream::open(
                        self.fs,
                        &stream_string_to_bytes(&path),
                        options,
                    ))
                };
                let stream =
                    open().map_err(|error| (1, format!("find: {error}, output '{raw}'\n")))?;
                let output = if let Some(index) = self.file_outputs.iter().position(|output| {
                    output.stream.file().path.entry.ino == stream.file().path.entry.ino
                }) {
                    run_fuse_future(stream.finish(Ok(())))
                        .map_err(|error| (1, format!("find: {error}, output '{raw}'\n")))?;
                    index
                } else {
                    let index = self.file_outputs.len();
                    self.file_outputs.push(FindFileOutput {
                        path,
                        stream,
                        result: Ok(()),
                    });
                    index
                };
                self.explicit_action = true;
                FindPred::FilePrint {
                    output,
                    null_delim: tok == "-fprint0",
                }
            }
            "-printf" => {
                let Some(fmt) = self.args.get(self.idx).cloned() else {
                    return Err((2, "find: -printf requires a format\n".to_string()));
                };
                self.idx += 1;
                validate_find_printf(&fmt).map_err(|m| (2, format!("find: {m}\n")))?;
                self.explicit_action = true;
                FindPred::Printf(fmt)
            }
            "-exec" | "-execdir" => {
                let directory_local = tok == "-execdir";
                let mut cmd_words = Vec::new();
                let mut term: Option<&str> = None;
                while let Some(w) = self.peek() {
                    self.idx += 1;
                    if w == ";" || w == "\\;" || w == "+" {
                        term = Some(w);
                        break;
                    }
                    cmd_words.push(w.to_string());
                }
                let Some(t) = term else {
                    return Err((
                        2,
                        format!("find: {tok} requires a command terminated by ';' or '+'\n"),
                    ));
                };
                if cmd_words.is_empty() {
                    return Err((
                        2,
                        format!("find: {tok} requires a command terminated by ';' or '+'\n"),
                    ));
                }
                self.explicit_action = true;
                if t == "+" {
                    if cmd_words.last().map(|s| s.as_str()) != Some("{}")
                        || cmd_words[..cmd_words.len() - 1]
                            .iter()
                            .any(|s| s.contains("{}"))
                    {
                        return Err((
                            2,
                            format!("find: {tok} requires a command terminated by ';' or '+'\n"),
                        ));
                    }
                    let b_idx = self.exec_batches.len();
                    cmd_words.pop();
                    self.exec_batches.push(FindExecBatch {
                        cwd: self.cwd.to_owned(),
                        prefix_len: cmd_words.len(),
                        words: cmd_words,
                        path_bytes: 0,
                    });
                    FindPred::Exec {
                        cmd: Vec::new(),
                        batch_idx: Some(b_idx),
                        directory_local,
                    }
                } else {
                    FindPred::Exec {
                        cmd: cmd_words,
                        batch_idx: None,
                        directory_local,
                    }
                }
            }
            other => {
                return Err((2, format!("find: unsupported expression '{other}'\n")));
            }
        };

        Ok((pred, label_for(self.args, start, self.idx)))
    }
}

struct FindEvalState<'a, F>
where
    F: FnMut(&[String], &mut String, &mut BTreeMap<String, String>) -> ChildRun,
{
    cwd: &'a mut String,
    env: &'a mut BTreeMap<String, String>,
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    exec_sub: &'a mut F,
    exec_batches: Vec<FindExecBatch>,
    file_outputs: Vec<FindFileOutput<'a>>,
    write: &'a mut CommandWriter<'a>,
    result: BuiltinOutcome,
    quit: bool,
    stopped: bool,
}

impl<F> FindEvalState<'_, F>
where
    F: FnMut(&[String], &mut String, &mut BTreeMap<String, String>) -> ChildRun,
{
    fn emit(&mut self, fd: u32, data: &str) {
        if !(self.write)(fd, data, &mut self.result) {
            self.quit = true;
            self.stopped = true;
        }
    }

    fn collect_child(&mut self, run: ChildRun) -> i32 {
        let out = run.unwrap_or_else(|err| {
            self.quit = true;
            self.stopped = true;
            self.result.exit_code = err.exit_code;
            err
        });
        self.result.stdout.push_str(&out.stdout);
        self.result.stderr.push_str(&out.stderr);
        out.exit_code
    }

    fn print_path(&mut self, path: &str, null: bool) {
        let mut line = String::with_capacity(path.len() + 1);
        line.push_str(path);
        line.push(if null { '\0' } else { '\n' });
        self.emit(1, &line);
    }

    fn flush_batch(&mut self, index: usize) {
        let batch = &mut self.exec_batches[index];
        if batch.words.len() == batch.prefix_len {
            return;
        }
        let res = (self.exec_sub)(&batch.words, &mut batch.cwd.clone(), &mut self.env.clone());
        batch.words.truncate(batch.prefix_len);
        batch.path_bytes = 0;
        if self.collect_child(res) != 0 {
            self.result.exit_code = 1;
        }
    }
}

struct FindEntry<'a> {
    display: &'a str,
    root: &'a str,
    relative: &'a str,
    path: &'a str,
    stat: &'a FuseStat,
    symlink: bool,
    follow: bool,
    depth: usize,
}

fn eval_find_pred<F>(
    pred: &FindPred,
    entry: &FindEntry<'_>,
    pruned: &mut bool,
    state: &mut FindEvalState<'_, F>,
) -> Result<bool, String>
where
    F: FnMut(&[String], &mut String, &mut BTreeMap<String, String>) -> ChildRun,
{
    let disp_path = entry.display;
    let full_path = entry.path;
    let st = &entry.stat.metadata;
    Ok(match pred {
        FindPred::True | FindPred::Depth | FindPred::MaxDepth | FindPred::MinDepth => true,
        FindPred::False => false,
        FindPred::Name { pat, ignore_case } => {
            let base = basename_posix_path(disp_path);
            if *ignore_case {
                glob_match(&pat.to_ascii_lowercase(), &base.to_ascii_lowercase())
            } else {
                glob_match(pat, &base)
            }
        }
        FindPred::LinkName { pat, ignore_case } => {
            if st.kind == VfsEntryKind::Symlink {
                let target = super::fs::read_link_operand(state.fs, state.budget, full_path)
                    .map_err(|error| search_fs_error(&error, "readlink", full_path))?;
                glob_match_full(pat, &target, *ignore_case, false)
            } else {
                false
            }
        }
        FindPred::Path { pat, ignore_case } => {
            if *ignore_case {
                glob_match(&pat.to_ascii_lowercase(), &disp_path.to_ascii_lowercase())
            } else {
                glob_match(pat, disp_path)
            }
        }
        FindPred::Regex(rx) => {
            let matched = rx.is_match(disp_path);
            state.budget.check_exceeded()?;
            matched
        }
        FindPred::Type {
            types,
            opposite_follow,
        } => {
            let (kind, mode) = if *opposite_follow && entry.symlink {
                if entry.follow {
                    (VfsEntryKind::Symlink, 0)
                } else {
                    match inspect_search_entry(state.fs, state.budget, full_path, true) {
                        Ok((_, target)) => (target.metadata.kind, target.metadata.mode),
                        Err(e) if e.starts_with("ENOENT:") || e.starts_with("ENOTDIR:") => {
                            (VfsEntryKind::Symlink, 0)
                        }
                        Err(e) => return Err(search_fs_error(&e, "stat", full_path)),
                    }
                }
            } else {
                (st.kind, st.mode)
            };
            types.iter().any(|t| match t {
                'f' => kind == VfsEntryKind::File && (mode & 0o170000) != 0o020000,
                'c' => {
                    kind == VfsEntryKind::Character
                        || (kind == VfsEntryKind::File && (mode & 0o170000) == 0o020000)
                }
                'd' => kind == VfsEntryKind::Directory,
                'l' => kind == VfsEntryKind::Symlink,
                _ => false,
            })
        }
        FindPred::Empty => match st.kind {
            VfsEntryKind::File => st.size == 0,
            VfsEntryKind::Directory => {
                search_directory(state.fs, state.budget, full_path)?.is_empty()
            }
            _ => false,
        },
        FindPred::Size { op, count, unit } => {
            let actual = if *unit <= 1 {
                st.size
            } else if st.size == 0 {
                0
            } else {
                st.size.div_ceil(*unit as u64)
            };
            match op {
                1 => actual > *count as u64,
                -1 => actual < *count as u64,
                _ => actual == *count as u64,
            }
        }
        FindPred::Perm { mode_kind, mask } => {
            let file_mode = st.mode & 0o7777;
            match mode_kind {
                '-' => (file_mode & *mask) == *mask,
                '/' => *mask == 0 || (file_mode & *mask) != 0,
                _ => file_mode == *mask,
            }
        }
        FindPred::Links { op, count } => {
            let Some(nlinks) = st.nlink else {
                return Err(format!("ENOTSUP: link count unavailable '{full_path}'"));
            };
            match op {
                1 => nlinks > *count,
                -1 => nlinks < *count,
                _ => nlinks == *count,
            }
        }
        FindPred::Time {
            op,
            stamp,
            reference_ns,
            unit_ns,
            sub_nanosecond,
        } => {
            let timestamp = stamp(entry.stat)
                .ok_or_else(|| format!("ENOTSUP: timestamp unavailable '{full_path}'"))?;
            match op {
                1 => timestamp < *reference_ns,
                -1 => timestamp >= reference_ns + i128::from(!sub_nanosecond),
                _ => {
                    timestamp >= reference_ns + i128::from(!sub_nanosecond)
                        && timestamp <= reference_ns + unit_ns - i128::from(*sub_nanosecond)
                }
            }
        }
        FindPred::Newer {
            stamp,
            reference_mtime,
        } => stamp(st) > *reference_mtime,
        FindPred::NewerTime(reference) => entry
            .stat
            .mtime_ns
            .or_else(|| milliseconds_to_nanoseconds(st.mtime_ms))
            .is_some_and(|mtime| mtime > *reference),
        FindPred::SameFile(reference) => {
            let identity = st
                .identity
                .as_ref()
                .ok_or_else(|| format!("ENOTSUP: file identity unavailable '{full_path}'"))?;
            identity == reference
        }
        FindPred::Prune => {
            *pruned = true;
            true
        }
        FindPred::Quit => {
            state.quit = true;
            true
        }
        FindPred::Delete => {
            let base = basename_posix_path(disp_path);
            if base == "." {
                return Ok(true);
            }
            let directory = st.kind == VfsEntryKind::Directory && !entry.symlink;
            let resolution = state.budget.fuse_path_options(full_path)?;
            let raw = stream_string_to_bytes(full_path);
            let result = if directory {
                crate::vfs::fuse_runtime::run_fuse_future(
                    crate::vfs::fuse_runtime::rmdir_fuse_path(state.fs, &raw, None, &resolution),
                )
            } else {
                crate::vfs::fuse_runtime::run_fuse_future(
                    crate::vfs::fuse_runtime::remove_fuse_path(
                        state.fs,
                        &raw,
                        &crate::vfs::fuse_runtime::FuseRemovePathOptions {
                            resolution,
                            ..Default::default()
                        },
                    ),
                )
            };
            if let Err(e) = result {
                let op = if directory { "rmdir" } else { "rm" };
                state.emit(2, &format!("find: {e}, {op} '{full_path}'\n"));
                state.result.exit_code = 1;
                return Ok(false);
            }
            true
        }
        FindPred::Print { null_delim } => {
            state.print_path(disp_path, *null_delim);
            true
        }
        FindPred::FilePrint { output, null_delim } => {
            let mut bytes = stream_string_to_bytes(disp_path);
            bytes.push(if *null_delim { 0 } else { b'\n' });
            let output = &mut state.file_outputs[*output];
            output.result = state
                .budget
                .add_output_bytes(bytes.len())
                .and_then(|()| state.budget.tick_fs_op())
                .and_then(|()| output.stream.push(&bytes));
            if output.result.is_err() {
                state.quit = true;
                state.stopped = true;
            }
            true
        }
        FindPred::Printf(fmt) => {
            let rendered = render_find_printf(fmt, entry, state.fs, state.budget)?;
            state.emit(1, &rendered);
            true
        }
        FindPred::Exec {
            cmd,
            batch_idx,
            directory_local,
        } => {
            let (mut directory, display) = if *directory_local {
                let path = resolve_posix_path(state.cwd, full_path);
                let basename = if path == "/" {
                    ".".to_owned()
                } else {
                    basename_posix_path(&path)
                };
                (
                    crate::vfs::dirname_posix_path(&path),
                    format!("./{basename}"),
                )
            } else {
                (state.cwd.clone(), disp_path.to_owned())
            };
            if let Some(b_idx) = batch_idx {
                let size = stream_byte_len(&display) + 1;
                let batch = &state.exec_batches[*b_idx];
                if batch.cwd != directory
                    || batch.words.len() - batch.prefix_len >= 1000
                    || batch.path_bytes + size > 65536
                {
                    state.flush_batch(*b_idx);
                }
                let batch = &mut state.exec_batches[*b_idx];
                batch.cwd = directory;
                batch.words.push(display);
                batch.path_bytes += size;
                true
            } else {
                let cmd_args: Vec<String> = cmd.iter().map(|w| w.replace("{}", &display)).collect();
                let res = (state.exec_sub)(&cmd_args, &mut directory, &mut state.env.clone());
                state.collect_child(res) == 0
            }
        }
        FindPred::Group(inner) => eval_find_pred(inner, entry, pruned, state)?,
        FindPred::Not(inner) => !eval_find_pred(inner, entry, pruned, state)?,
        FindPred::And(a, b) => {
            eval_find_pred(a, entry, pruned, state)?
                && !state.quit
                && eval_find_pred(b, entry, pruned, state)?
        }
        FindPred::Or(a, b) => {
            eval_find_pred(a, entry, pruned, state)?
                || (!state.quit && eval_find_pred(b, entry, pruned, state)?)
        }
        FindPred::Comma(a, b) => {
            let _ = eval_find_pred(a, entry, pruned, state)?;
            if state.quit {
                return Ok(false);
            }
            eval_find_pred(b, entry, pruned, state)?
        }
    })
}

fn read_find_roots(
    input: &mut CommandInput<'_>,
    source: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    mut visit: impl FnMut(&str) -> Result<bool, String>,
) -> Result<(), String> {
    let mut pending = Vec::new();
    let mut memory = budget.alloc_guard.scope();
    let mut available = budget.limits.max_input_bytes;
    let mut result: Result<bool, String> = Ok(true);
    input.read_operand(source, cwd, fs, budget, false, |chunk| {
        result = (|| {
            budget.tick_iteration()?;
            available = available.checked_sub(chunk.len()).ok_or_else(|| {
                budget.record_exceeded(ShellLimits::limit_error(
                    "maxInputBytes",
                    budget.limits.max_input_bytes,
                ))
            })?;
            let chunk_memory = budget.alloc_guard.scope();
            chunk_memory
                .reserve(chunk.len())
                .map_err(|error| budget.record_exceeded(error))?;
            for part in chunk.split_inclusive(|&byte| byte == 0) {
                let record = part.strip_suffix(b"\0");
                let bytes = record.unwrap_or(part);
                // Cover the byte buffer and lossless stream-string expansion.
                memory
                    .reserve(bytes.len().saturating_mul(8))
                    .map_err(|error| budget.record_exceeded(error))?;
                pending.extend_from_slice(bytes);
                if record.is_some() {
                    let more = visit(&bytes_to_stream_string(&pending))?;
                    pending = Vec::new();
                    memory = budget.alloc_guard.scope();
                    if !more {
                        return Ok(false);
                    }
                }
            }
            Ok(true)
        })();
        matches!(result, Ok(true))
    })?;
    if result? && !pending.is_empty() {
        visit(&bytes_to_stream_string(&pending))?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn cmd_find<F>(
    args: &[String],
    input: CommandInput<'_>,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter<'_>,
    exec_sub: &mut F,
) -> BuiltinOutcome
where
    F: FnMut(&[String], &mut String, &mut String, &mut BTreeMap<String, String>) -> ChildRun,
{
    let mut follow_mode = FindFollowMode::Never;
    let mut debug_tree = false;
    let mut roots = Vec::new();
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "-P" => {
                follow_mode = FindFollowMode::Never;
                idx += 1;
            }
            "-H" => {
                follow_mode = FindFollowMode::RootsOnly;
                idx += 1;
            }
            "-L" => {
                follow_mode = FindFollowMode::Always;
                idx += 1;
            }
            "-D" => {
                idx += 1;
                if idx >= args.len() {
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr: "find: -D requires a debug option\n".to_string(),
                        exit_code: 2,
                    };
                }
                if args[idx] != "tree" {
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!(
                            "find: unsupported debug option '{}' (supported: tree)\n",
                            args[idx]
                        ),
                        exit_code: 2,
                    };
                }
                debug_tree = true;
                idx += 1;
            }
            _ => break,
        }
    }
    if idx < args.len() && args[idx] == "--" {
        idx += 1;
    }
    while idx < args.len() {
        let a = &args[idx];
        if a.starts_with('-') || a == "!" || a == "(" {
            break;
        }
        roots.push(a.clone());
        idx += 1;
    }
    let now_ms = crate::vfs::now_ms() as i64;

    let mut pctx = FindParseContext {
        args,
        idx,
        cwd,
        fs,
        budget,
        reference_ms: now_ms,
        timezone: env.get("TZ").map(String::as_str),
        follow_mode,
        max_depth: None,
        min_depth: 0,
        depth_first: false,
        explicit_depth: false,
        explicit_action: false,
        deletes: false,
        prunes: false,
        extended_regex: false,
        files0_from: None,
        exec_batches: Vec::new(),
        file_outputs: Vec::new(),
    };

    let (pred, tree) = if pctx.idx < args.len() {
        match pctx.parse_list() {
            Ok((p, t)) => {
                if pctx.idx < args.len() {
                    return finish_find_outputs(
                        pctx.file_outputs,
                        BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("find: unexpected expression '{}'\n", args[pctx.idx]),
                            exit_code: 2,
                        },
                        write,
                    );
                }
                (Some(p), t)
            }
            Err((code, msg)) => {
                return finish_find_outputs(
                    pctx.file_outputs,
                    BuiltinOutcome {
                        stdout: String::new(),
                        stderr: msg,
                        exit_code: code,
                    },
                    write,
                );
            }
        }
    } else {
        (None, "true".to_string())
    };

    if pctx.deletes && pctx.prunes && !pctx.explicit_depth {
        return finish_find_outputs(pctx.file_outputs, BuiltinOutcome {
            stdout: String::new(),
            stderr: "find: -delete implies -depth; -prune is ineffective unless -depth is explicitly supplied\n"
                .to_string(),
            exit_code: 1,
        }, write);
    }

    let files0_from = pctx.files0_from;
    let files0_from = files0_from.as_deref();
    if files0_from.is_some() && !roots.is_empty() {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: "find: starting points cannot be combined with -files0-from\n".into(),
            exit_code: 2,
        };
    }
    if files0_from.is_none() && roots.is_empty() {
        roots.push(".".to_string());
    }
    let follow_mode = pctx.follow_mode;
    let max_depth = pctx.max_depth;
    let min_depth = pctx.min_depth;
    let depth_first = pctx.depth_first;
    let explicit_action = pctx.explicit_action;
    let exec_batches = pctx.exec_batches;
    let file_outputs = pctx.file_outputs;

    let source_cwd = cwd.clone();
    let mut empty_input = String::new();
    // Preserve the inherited buffer's identity so child descriptors retain the
    // shared cursor. Only -files0-from - consumes stdin instead of the child.
    let (child_input, mut input) = if files0_from == Some("-") {
        (&mut empty_input, input)
    } else {
        (input.text, CommandInput { text: &mut empty_input, file: None })
    };
    let mut exec_child = |words: &[String], cwd: &mut String, env: &mut BTreeMap<String, String>| {
        exec_sub(words, child_input, cwd, env)
    };

    {
        let mut state = FindEvalState {
            cwd,
            env,
            fs,
            budget,
            exec_sub: &mut exec_child,
            exec_batches,
            file_outputs,
            write,
            result: ok_out(""),
            quit: false,
            stopped: false,
        };

        if debug_tree {
            let rendered_tree = if explicit_action {
                tree
            } else {
                format!("AND({tree}, implicit -print)")
            };
            state.emit(
                2,
                &format!(
                    "find: virtual expression tree (evaluation order; no optimizer)\n{rendered_tree}\n"
                ),
            );
        }

        let mut visit_root = |r: &str| {
            budget.tick_iteration()?;
            if files0_from.is_some() && r.is_empty() {
                state.result.exit_code = 1;
                state.emit(2, "find: -files0-from: invalid zero-length file name\n");
                return Ok(!state.stopped);
            }
            let full = if r.is_empty() || r.starts_with('/') {
                r.to_owned()
            } else {
                format!("{}/{r}", state.cwd.trim_end_matches('/'))
            };
            let mut ancestors = std::collections::BTreeSet::new();
            walk_find(
                r,
                r,
                "",
                &full,
                0,
                min_depth,
                max_depth,
                depth_first,
                follow_mode,
                explicit_action,
                &pred,
                &mut ancestors,
                &mut state,
            );
            Ok(!state.quit && !state.stopped)
        };
        let traversal = if let Some(source) = files0_from {
            read_find_roots(&mut input, source, &source_cwd, fs, budget, &mut visit_root)
        } else {
            let mut result = Ok(());
            for root in &roots {
                match visit_root(root) {
                    Ok(true) => {}
                    Ok(false) => break,
                    Err(error) => {
                        result = Err(error);
                        break;
                    }
                }
            }
            result
        };
        if let Err(error) = traversal {
            state.result.exit_code = 1;
            state.emit(2, &format!("find: {error}\n"));
        }

        for i in 0..state.exec_batches.len() {
            if state.stopped {
                break;
            }
            state.flush_batch(i);
        }
        finish_find_outputs(state.file_outputs, state.result, state.write)
    }
}

#[allow(clippy::too_many_arguments)]
fn walk_find<F>(
    disp: &str,
    root_disp: &str,
    rel: &str,
    full: &str,
    depth: usize,
    min_depth: usize,
    max_depth: Option<usize>,
    depth_first: bool,
    follow_mode: FindFollowMode,
    explicit_action: bool,
    pred: &Option<FindPred>,
    ancestors: &mut std::collections::BTreeSet<String>,
    state: &mut FindEvalState<'_, F>,
) where
    F: FnMut(&[String], &mut String, &mut BTreeMap<String, String>) -> ChildRun,
{
    if state.quit {
        return;
    }
    if let Some(max_d) = max_depth {
        if depth > max_d {
            return;
        }
    }

    let inspect = |follow| inspect_search_entry(state.fs, state.budget, full, follow);
    let report = |error: String, op: &str| {
        if error.starts_with("ELOOP:") && !error.contains(", ") {
            format!("find: ELOOP: too many symbolic links encountered '{full}'\n")
        } else if error.starts_with("ENOTSUP: link count unavailable ")
            || (error.starts_with("EACCES:") && error.contains(", lstat '"))
        {
            format!("find: {error}\n")
        } else {
            let reason = if error.starts_with("ENOENT:") || error.ends_with("(os error 2)") {
                "ENOENT: no such file or directory"
            } else {
                error
                    .split_once(", ")
                    .map_or(error.as_str(), |(reason, _)| reason)
            };
            format!("find: {reason}, {op} '{full}'\n")
        }
    };
    let (mut physical, mut st) = match inspect(false) {
        Ok(entry) => entry,
        Err(e) => {
            state.emit(2, &report(e, "lstat"));
            state.result.exit_code = 1;
            return;
        }
    };
    let symlink = st.metadata.kind == VfsEntryKind::Symlink;
    let follow = follow_mode == FindFollowMode::Always
        || follow_mode == FindFollowMode::RootsOnly && depth == 0;
    if symlink && follow {
        match inspect(true) {
            Ok(entry) => (physical, st) = entry,
            Err(e) if e.starts_with("ENOENT:") => {}
            Err(e) => {
                state.emit(2, &report(e, "stat"));
                state.result.exit_code = 1;
                return;
            }
        }
    }

    let entry = FindEntry {
        display: disp,
        root: root_disp,
        relative: rel,
        path: full,
        stat: &st,
        symlink,
        follow,
        depth,
    };
    let evaluate = |pruned: &mut bool, state: &mut FindEvalState<'_, F>| {
        let result = match pred {
            Some(p) => eval_find_pred(p, &entry, pruned, state),
            None => Ok(true),
        };
        match result {
            Ok(ok) => {
                if ok && !explicit_action {
                    state.print_path(disp, false);
                }
                true
            }
            Err(e) => {
                state.emit(2, &report(e, "readdir"));
                state.result.exit_code = 1;
                false
            }
        }
    };
    let mut pruned = false;
    if !depth_first && depth >= min_depth {
        if !evaluate(&mut pruned, state) {
            return;
        }
        if state.quit {
            return;
        }
    }

    let can_descend = st.metadata.kind == VfsEntryKind::Directory
        && (!pruned || depth_first)
        && max_depth.map(|max_d| depth < max_d).unwrap_or(true);
    if can_descend {
        if ancestors.contains(&physical) {
            state.emit(
                2,
                &format!("find: ELOOP: too many symbolic links encountered '{full}'\n"),
            );
            state.result.exit_code = 1;
            return;
        }
        ancestors.insert(physical.clone());
        let parent = disp.trim_end_matches('/');
        match search_directory(state.fs, state.budget, full) {
            Err(e) => {
                state.emit(2, &report(e, "readdir"));
                state.result.exit_code = 1;
                ancestors.remove(&physical);
                return;
            }
            Ok(entries) => {
                for entry in entries {
                    let e = bytes_to_stream_string(&entry.name);
                    if state.quit {
                        break;
                    }
                    let child_disp = format!("{parent}/{e}");
                    let child_rel = if rel.is_empty() {
                        e.clone()
                    } else {
                        format!("{rel}/{e}")
                    };
                    let child_full = format!("{}/{e}", full.trim_end_matches('/'));
                    walk_find(
                        &child_disp,
                        root_disp,
                        &child_rel,
                        &child_full,
                        depth + 1,
                        min_depth,
                        max_depth,
                        depth_first,
                        follow_mode,
                        explicit_action,
                        pred,
                        ancestors,
                        state,
                    );
                }
            }
        }
        ancestors.remove(&physical);
    }

    if depth_first && depth >= min_depth && !state.quit {
        evaluate(&mut pruned, state);
    }
}

fn format_fd_template(template: &str, path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    let base = basename_posix_path(trimmed);
    let parent = match trimmed.rfind('/') {
        Some(0) => "/".to_string(),
        Some(idx) => trimmed[..idx].to_string(),
        None => ".".to_string(),
    };
    let ext_len = match base.rfind('.') {
        Some(idx) if idx > 0 => base.len() - idx,
        _ => 0,
    };
    let no_ext_path = if ext_len > 0 {
        &trimmed[..trimmed.len() - ext_len]
    } else {
        trimmed
    };
    let no_ext_base = if ext_len > 0 {
        &base[..base.len() - ext_len]
    } else {
        &base
    };

    let mut out = String::new();
    let bytes = template.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if template[i..].starts_with("{{") {
            out.push('{');
            i += 2;
        } else if template[i..].starts_with("}}") {
            out.push('}');
            i += 2;
        } else if template[i..].starts_with("{/.}") {
            out.push_str(no_ext_base);
            i += 4;
        } else if template[i..].starts_with("{//}") {
            out.push_str(&parent);
            i += 4;
        } else if template[i..].starts_with("{/}") {
            out.push_str(&base);
            i += 3;
        } else if template[i..].starts_with("{.}") {
            out.push_str(no_ext_path);
            i += 3;
        } else if template[i..].starts_with("{}") {
            out.push_str(trimmed);
            i += 2;
        } else {
            let ch = template[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn count_fd_placeholders(s: &str) -> usize {
    let mut count = 0usize;
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if s[i..].starts_with("{{") || s[i..].starts_with("}}") {
            i += 2;
        } else if s[i..].starts_with("{/.}") || s[i..].starts_with("{//}") {
            count += 1;
            i += 4;
        } else if s[i..].starts_with("{/}") || s[i..].starts_with("{.}") {
            count += 1;
            i += 3;
        } else if s[i..].starts_with("{}") {
            count += 1;
            i += 2;
        } else {
            let ch = s[i..].chars().next().unwrap();
            i += ch.len_utf8();
        }
    }
    count
}

fn has_fd_placeholder(s: &str) -> bool {
    count_fd_placeholders(s) > 0
}

fn parse_fd_size_spec(spec: &str) -> Option<(char, f64)> {
    let (op, rest) = match spec.as_bytes().first() {
        Some(b'+') => ('+', &spec[1..]),
        Some(b'-') => ('-', &spec[1..]),
        _ => ('=', spec),
    };
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    let count = rest[..digits].parse::<f64>().ok()?;
    let unit = rest[digits..].to_ascii_lowercase();
    let (power, base) = match unit.as_bytes() {
        b"b" => (0, 1.0_f64),
        [prefix, suffix @ ..] => {
            let power = b"kmgt".iter().position(|c| c == prefix)? as i32 + 1;
            let base = match suffix {
                b"" | b"b" => 1000.0,
                b"i" | b"ib" => 1024.0,
                _ => return None,
            };
            (power, base)
        }
        _ => return None,
    };
    Some((op, count * base.powi(power)))
}

fn parse_fd_type_char(s: &str) -> Option<char> {
    match s {
        "f" | "file" => Some('f'),
        "d" | "dir" | "directory" => Some('d'),
        "l" | "symlink" => Some('l'),
        "x" | "executable" => Some('x'),
        "e" | "empty" => Some('e'),
        _ => None,
    }
}

fn parse_fd_time_ms(spec: &str, now: f64) -> Option<f64> {
    if let Some(epoch) = spec.strip_prefix('@') {
        let ms = super::js_number(epoch, 0.0) * 1000.0;
        return ms.is_finite().then_some(ms);
    }
    let count = spec
        .bytes()
        .take_while(|b| b.is_ascii_digit() || *b == b'.')
        .count();
    let (number, rest) = spec.split_at(count);
    if number.starts_with(|c: char| c.is_ascii_digit()) && !number.ends_with('.') {
        let multiplier = match rest.trim_start().to_ascii_lowercase().as_str() {
            "ms" => Some(1.0),
            "s" | "sec" | "second" | "seconds" => Some(1_000.0),
            "m" | "min" | "minute" | "minutes" => Some(60_000.0),
            "h" | "hour" | "hours" => Some(3_600_000.0),
            "d" | "day" | "days" => Some(86_400_000.0),
            "w" | "week" | "weeks" => Some(604_800_000.0),
            _ => None,
        };
        if let Some(scale) = multiplier {
            return Some(now - number.parse::<f64>().ok()? * scale);
        }
    }
    let date = spec.trim();
    if date
        .get(..4)
        .is_some_and(|year| year.bytes().all(|b| b.is_ascii_digit()))
        && date.as_bytes().get(4) == Some(&b'-')
    {
        let (sec, ns, _) = super::coreutils::parse_absolute_date_spec(date, None).ok()?;
        return Some((sec * 1000 + i64::from(ns / 1_000_000)) as f64);
    }
    None
}

#[derive(Clone, Copy, PartialEq)]
enum FdMode {
    Regex,
    Fixed,
    Glob,
}

enum FdPattern {
    Regex(ZeroRegex),
    Fixed(String),
    Glob(FdGlob),
}

struct FdConfig {
    extensions: Vec<String>,
    types: Vec<char>,
    min_depth: usize,
    max_depth: Option<usize>,
    max_results: Option<usize>,
    excludes: Vec<FdGlob>,
    sizes: Vec<(char, f64)>,
    changed_within_ms: Option<f64>,
    changed_before_ms: Option<f64>,
    show_hidden: bool,
    respect_ignore: bool,
    no_ignore_vcs: bool,
    require_git: bool,
    follow: bool,
    full_path: bool,
    absolute_path: bool,
    fold_subject: bool,
    prune: bool,
    patterns: Vec<FdPattern>,
}

fn cmd_fd<F>(
    args: &[String],
    cwd: &mut String,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter<'_>,
    exec_sub: &mut F,
) -> BuiltinOutcome
where
    F: FnMut(&[String], &mut String) -> ChildRun,
{
    if args.iter().any(|arg| crate::vfs::stream_utf8(arg).is_err()) {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: "fd: The encoded data was not valid for encoding utf-8\n".into(),
            exit_code: 1,
        };
    }
    let mut extensions: Vec<String> = Vec::new();
    let mut types: Vec<char> = Vec::new();
    let mut min_depth = 1usize;
    let mut max_depth: Option<usize> = None;
    let mut max_results: Option<usize> = None;
    let mut excludes: Vec<String> = Vec::new();
    let mut size_specs = Vec::new();
    let mut changed_within = None;
    let mut changed_before = None;
    let mut show_hidden = false;
    let mut respect_ignore = true;
    let mut no_ignore_vcs = false;
    let mut no_ignore_parent = false;
    let mut custom_ignore_files: Vec<String> = Vec::new();
    let mut require_git = true;
    let mut unrestricted = 0usize;
    let mut follow = false;
    let mut full_path = false;
    let mut absolute_path = false;
    let mut print0 = false;
    let mut quiet = false;
    let mut list_details = false;
    let mut strip_cwd_prefix = false;
    let mut mode = FdMode::Regex;
    let mut case_override: Option<bool> = None;
    let mut prune = false;
    let mut format_tpl: Option<String> = None;
    let mut path_separator: Option<String> = None;
    let mut base_dir: Option<String> = None;
    let mut exec_cmd: Vec<String> = Vec::new();
    let mut exec_batch = false;
    let mut has_exec = false;
    let mut and_patterns: Vec<String> = Vec::new();
    let mut operands: Vec<String> = Vec::new();
    let mut search_paths: Vec<String> = Vec::new();

    let usage_err = |msg: &str| BuiltinOutcome {
        stdout: String::new(),
        stderr: format!("fd: {msg}\n"),
        exit_code: 2,
    };

    let mut help = false;
    let mut version = false;
    let mut argv = args.iter();
    while let Some(arg) = argv.next() {
        if arg == "--" {
            operands.extend(argv.cloned());
            break;
        }
        if arg == "-" || !arg.starts_with('-') {
            operands.push(arg.clone());
            continue;
        }
        let long = arg.starts_with("--");
        let mut flags = &arg[if long { 2 } else { 1 }..];
        while !flags.is_empty() {
            let (flag, inline) = if long {
                let option = flags;
                flags = "";
                option
                    .split_once('=')
                    .map_or((option, None), |(k, v)| (k, Some(v)))
            } else {
                let n = flags.chars().next().unwrap().len_utf8();
                let (short, rest) = flags.split_at(n);
                flags = rest;
                (
                    match short {
                        "c" => "color",
                        "C" => "base-directory",
                        "H" => "hidden",
                        "I" => "no-ignore",
                        "u" => "unrestricted",
                        "L" => "follow",
                        "g" => "glob",
                        "F" => "fixed-strings",
                        "s" => "case-sensitive",
                        "i" => "ignore-case",
                        "p" => "full-path",
                        "a" => "absolute-path",
                        "0" => "print0",
                        "q" => "quiet",
                        "l" => "list-details",
                        "d" => "max-depth",
                        "e" => "extension",
                        "t" => "type",
                        "E" => "exclude",
                        "S" => "size",
                        "1" => "one",
                        "h" => "help",
                        "V" => "version",
                        "x" => "exec",
                        "X" => "exec-batch",
                        other => other,
                    },
                    None,
                )
            };
            if matches!(flag, "exec" | "exec-batch") {
                if has_exec {
                    return usage_err("execution modes cannot be combined");
                }
                has_exec = true;
                exec_batch = flag == "exec-batch";
                exec_cmd.extend(argv.by_ref().take_while(|arg| arg.as_str() != ";").cloned());
                if exec_cmd.is_empty() {
                    return usage_err("execution command is required");
                }
                break;
            }
            let takes_value = matches!(
                flag,
                "search-path"
                    | "ignore-file"
                    | "path-separator"
                    | "and"
                    | "extension"
                    | "type"
                    | "exclude"
                    | "max-depth"
                    | "min-depth"
                    | "exact-depth"
                    | "max-results"
                    | "size"
                    | "changed-within"
                    | "changed-before"
                    | "format"
                    | "color"
                    | "base-directory"
            );
            let value = if takes_value {
                if let Some(value) = inline {
                    value
                } else if !flags.is_empty() {
                    std::mem::take(&mut flags)
                } else if let Some(value) = argv.next().filter(|v| !v.is_empty()) {
                    value
                } else {
                    return usage_err(&format!("option --{flag} requires a value"));
                }
            } else if inline.is_some() {
                return usage_err(&format!("option --{flag} does not take a value"));
            } else {
                ""
            };
            match flag {
                "help" => help = true,
                "version" => version = true,
                "hidden" => show_hidden = true,
                "no-ignore" => respect_ignore = false,
                "no-ignore-vcs" => no_ignore_vcs = true,
                "no-ignore-parent" => no_ignore_parent = true,
                "require-git" => require_git = true,
                "no-require-git" => require_git = false,
                "unrestricted" => unrestricted += 1,
                "no-hidden" => {
                    show_hidden = false;
                    unrestricted = 0;
                }
                "ignore" => {
                    respect_ignore = true;
                    unrestricted = 0;
                }
                "follow" => follow = true,
                "prune" => prune = true,
                "glob" => mode = FdMode::Glob,
                "fixed-strings" => mode = FdMode::Fixed,
                "ignore-case" => case_override = Some(true),
                "case-sensitive" => case_override = Some(false),
                "full-path" => full_path = true,
                "absolute-path" => absolute_path = true,
                "strip-cwd-prefix" => strip_cwd_prefix = true,
                "print0" => print0 = true,
                "quiet" | "has-results" => quiet = true,
                "list-details" => list_details = true,
                "one" => max_results = Some(1),
                "max-depth" | "min-depth" | "exact-depth" | "max-results" => {
                    let Some(count) = value
                        .parse::<u64>()
                        .ok()
                        .filter(|n| *n < (1 << 53) && value.bytes().all(|b| b.is_ascii_digit()))
                    else {
                        return usage_err(&format!("invalid count '{value}'"));
                    };
                    let count = usize::try_from(count).unwrap_or(usize::MAX);
                    if flag == "max-results" {
                        if count == 0 {
                            return usage_err("--max-results must be greater than zero");
                        }
                        max_results = Some(count);
                    } else {
                        if flag != "min-depth" {
                            max_depth = Some(count);
                        }
                        if flag != "max-depth" {
                            min_depth = count;
                        }
                    }
                }
                "type" => match parse_fd_type_char(value) {
                    Some(kind) => types.push(kind),
                    None => return usage_err(&format!("invalid file type '{value}'")),
                },
                "color" => {
                    if !matches!(value, "never" | "auto" | "always") {
                        return usage_err("invalid color mode");
                    }
                }
                "size" => size_specs.push(value),
                "extension" => extensions.push(value.trim_start_matches('.').to_lowercase()),
                "exclude" => excludes.push(value.to_owned()),
                "and" => and_patterns.push(value.to_owned()),
                "search-path" => search_paths.push(value.to_owned()),
                "ignore-file" => custom_ignore_files.push(value.to_owned()),
                "format" => format_tpl = Some(value.to_owned()),
                "path-separator" => path_separator = Some(value.to_owned()),
                "base-directory" => base_dir = Some(value.to_owned()),
                "changed-within" => changed_within = Some(value),
                "changed-before" => changed_before = Some(value),
                _ => return usage_err(&format!("unrecognized option '--{flag}'")),
            }
        }
    }

    if !search_paths.is_empty() && operands.len() > 1 {
        return usage_err("search-path cannot be combined with positional roots");
    }

    if has_exec && (format_tpl.is_some() || list_details) {
        return usage_err("execution cannot be combined with formatting");
    }
    if exec_batch {
        let total_ph: usize = exec_cmd.iter().map(|w| count_fd_placeholders(w)).sum();
        if total_ph > 1 {
            return usage_err("batch execution accepts only one placeholder");
        }
    }
    if version {
        return ok_out("fd (safe-bash)\n");
    }
    if help {
        return ok_out(
            "Usage: fd [OPTIONS] [PATTERN] [PATH ...]\nPatterns: -g --glob, -F --fixed-strings, -s --case-sensitive, -i --ignore-case, -p --full-path, --and PATTERN\nFilters: -e EXT, -t TYPE, -E GLOB, -d DEPTH, --min-depth N, --exact-depth N, -S SIZE\n         --changed-within TIME, --changed-before TIME, -1, --max-results N, -q\nTraversal: --search-path PATH, --prune, --ignore-file PATH\nVisibility: -H/--no-hidden, -I/--ignore, --no-ignore-vcs, --no-ignore-parent, -u, -L\nOutput: -c/--color WHEN, -0, -a, -l, --format FORMAT\n        -x COMMAND ... ;, -X COMMAND ... ;\n",
        );
    }
    let mut sizes = Vec::new();
    for value in size_specs {
        let Some(size) = parse_fd_size_spec(value) else {
            return usage_err(&format!("invalid size '{value}'"));
        };
        sizes.push(size);
    }
    let mut now = None;
    let mut cutoff = |spec: &str| {
        parse_fd_time_ms(spec, *now.get_or_insert_with(crate::vfs::now_ms))
            .ok_or_else(|| usage_err(&format!("invalid time '{spec}'")))
    };
    let changed_within_ms = match changed_within.map(&mut cutoff).transpose() {
        Ok(value) => value,
        Err(error) => return error,
    };
    let changed_before_ms = match changed_before.map(cutoff).transpose() {
        Ok(value) => value,
        Err(error) => return error,
    };

    if !operands.is_empty() {
        and_patterns.insert(0, operands.remove(0));
    }
    and_patterns.retain(|p| !p.is_empty());

    let mut roots = if !search_paths.is_empty() {
        search_paths
    } else if !operands.is_empty() {
        operands
    } else {
        vec![".".to_string()]
    };
    if roots.is_empty() {
        roots.push(".".to_string());
    }

    let ignore_case = case_override.unwrap_or_else(|| {
        !and_patterns
            .iter()
            .any(|p| p.chars().any(char::is_uppercase))
    });
    let fold_subject = ignore_case && mode != FdMode::Regex;

    let effective_cwd = match &base_dir {
        Some(b) => absolute_operand(cwd, b),
        None => cwd.clone(),
    };

    if base_dir.is_some() {
        match super::operand_stat(fs, budget, &effective_cwd, true).map(|st| st.metadata) {
            Ok(st) if st.kind == VfsEntryKind::Directory => {}
            Ok(_) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!(
                        "fd: {}: not a directory\n",
                        base_dir.as_deref().unwrap_or("")
                    ),
                    exit_code: 1,
                };
            }
            Err(e) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("fd: {}: {e}\n", base_dir.as_deref().unwrap_or("")),
                    exit_code: 1,
                };
            }
        }
    }

    let mut rules = Vec::new();
    for name in &custom_ignore_files {
        let path = absolute_operand(&effective_cwd, name);
        match IgnoreFile::read(fs, budget, &path, &effective_cwd, 3) {
            Ok(file) => rules.push(file),
            Err(error) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("fd: {}\n", error.message()),
                    exit_code: 1,
                };
            }
        }
    }
    let explicit_rules = rules.len();

    let mut patterns = Vec::new();
    for source in and_patterns {
        let source = if fold_subject {
            source.to_lowercase()
        } else {
            source
        };
        let pattern = match mode {
            FdMode::Fixed => Ok(FdPattern::Fixed(source)),
            FdMode::Glob => FdGlob::compile(&source, GlobSyntax::Search).map(FdPattern::Glob),
            FdMode::Regex => {
                let (pattern, insensitive) = if let Some(p) = source.strip_prefix("(?i)") {
                    (p, true)
                } else if let Some(p) = source.strip_prefix("(?-i)") {
                    (p, false)
                } else {
                    (source.as_str(), ignore_case)
                };
                parse_rx_branches(
                    pattern,
                    false,
                    RxDialect::Jq(if insensitive { "i" } else { "" }),
                )
                .map(|parsed| {
                    FdPattern::Regex(ZeroRegex::from_branches([parsed], false, false, false))
                })
                .map_err(|error| error.message)
            }
        };
        match pattern {
            Ok(pattern) => patterns.push(pattern),
            Err(error) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("fd: {error}\n"),
                    exit_code: 1,
                };
            }
        }
    }
    let excludes = match excludes
        .iter()
        .map(|pattern| FdGlob::compile(pattern, GlobSyntax::Ignore))
        .collect::<Result<Vec<_>, _>>()
    {
        Ok(globs) => globs,
        Err(error) => {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("fd: {error}\n"),
                exit_code: 1,
            };
        }
    };
    let cfg = FdConfig {
        extensions,
        types,
        min_depth,
        max_depth,
        max_results,
        excludes,
        sizes,
        changed_within_ms,
        changed_before_ms,
        show_hidden: show_hidden || unrestricted >= 2,
        respect_ignore: respect_ignore && unrestricted == 0,
        no_ignore_vcs,
        require_git,
        follow,
        full_path,
        absolute_path,
        fold_subject,
        prune,
        patterns,
    };

    let format_entry_display = |raw_disp: &str, prefix_cwd: bool| -> String {
        let mut disp = raw_disp.to_string();
        if !strip_cwd_prefix
            && prefix_cwd
            && (has_exec || print0 || list_details)
            && !disp.starts_with('/')
            && !disp.starts_with("./")
            && !disp.starts_with("../")
        {
            disp = format!("./{disp}");
        }
        if let Some(ref psep) = path_separator {
            disp = disp.replace('/', psep);
        }
        disp
    };

    let mut sub_cwd = effective_cwd.clone();
    let mut invoke = |paths: &[String], result: &mut BuiltinOutcome| {
        let mut words = Vec::new();
        let mut substituted = false;
        if list_details {
            words.extend(["ls".to_owned(), "-ld".to_owned()]);
        } else {
            for word in &exec_cmd {
                if has_fd_placeholder(word) {
                    substituted = true;
                    words.extend(paths.iter().map(|p| format_fd_template(word, p)));
                } else {
                    words.push(format_fd_template(word, ""));
                }
            }
        }
        if !substituted {
            words.extend_from_slice(paths);
        }
        let run = exec_sub(&words, &mut sub_cwd);
        let stopped = run.is_err();
        let child = run.unwrap_or_else(std::convert::identity);
        result.stdout.push_str(&child.stdout);
        result.stderr.push_str(&child.stderr);
        if child.exit_code != 0 {
            result.exit_code = 1;
        }
        stopped
    };

    let mut result = ok_out("");
    let mut pending = Vec::new();
    let mut found = 0;
    let mut stopped = false;
    let mut visit = |entry: Result<(&str, bool, bool), String>| -> bool {
        match entry {
            Err(e) => {
                result.exit_code = 1;
                stopped = !write(2, &format!("fd: {e}\n"), &mut result);
            }
            Ok((item, is_dir, prefix_cwd)) => {
                found += 1;
                if quiet {
                    return true;
                }
                let mut disp = format_entry_display(item, prefix_cwd);
                if exec_batch || list_details {
                    pending.push(disp);
                } else if has_exec {
                    stopped = invoke(std::slice::from_ref(&disp), &mut result);
                } else {
                    let dir_sep = path_separator.as_deref().unwrap_or("/");
                    if let Some(fmt) = &format_tpl {
                        disp = format_fd_template(fmt, &disp);
                    } else if is_dir {
                        disp.push_str(dir_sep);
                    }
                    disp.push(if print0 { '\0' } else { '\n' });
                    stopped = !write(1, &disp, &mut result);
                }
                if cfg.max_results.is_some_and(|max| found >= max) {
                    return true;
                }
            }
        }
        stopped
    };

    'roots: for r in &roots {
        rules.truncate(explicit_rules);
        let full = if r == "." {
            effective_cwd.clone()
        } else {
            absolute_operand(&effective_cwd, r)
        };
        let resolved = match inspect_search_entry(fs, budget, &full, true) {
            Ok((resolved, st)) if st.metadata.kind == VfsEntryKind::Directory => resolved,
            Ok(_) => {
                if visit(Err(format!("search path '{r}' is not a directory"))) {
                    break;
                }
                continue;
            }
            Err(e) => {
                if visit(Err(e)) {
                    break;
                }
                continue;
            }
        };
        let mut git_start = (!cfg.require_git).then_some(0);
        if cfg.respect_ignore && (!no_ignore_parent || (cfg.require_git && !cfg.no_ignore_vcs)) {
            let logical = resolve_posix_path("/", &full);
            let parents = search_parents(&resolved, &logical);
            for (dir, base) in parents.iter().rev() {
                if cfg.require_git
                    && !cfg.no_ignore_vcs
                    && rg_ignore::repository_marker(fs, budget, dir)
                {
                    git_start = Some(rules.len());
                }
                if !no_ignore_parent
                    && let Err(e) = IgnoreFile::load(
                        &mut rules,
                        fs,
                        budget,
                        dir,
                        base,
                        None,
                        cfg.no_ignore_vcs || git_start.is_none(),
                    )
                {
                    if visit(Err(e.message())) {
                        break 'roots;
                    }
                    continue 'roots;
                }
            }
        }
        let prefix_cwd = r == ".";
        let label = if prefix_cwd { "" } else { r };
        match walk_fd(
            label,
            "",
            &full,
            0,
            prefix_cwd,
            &cfg,
            &mut rules,
            git_start,
            fs,
            budget,
            &mut std::collections::BTreeSet::new(),
            &mut visit,
        ) {
            Ok(true) => break,
            Err(error) => {
                if visit(Err(error)) {
                    break;
                }
            }
            Ok(false) => {}
        }
    }

    if quiet && !stopped {
        result.exit_code = i32::from(found == 0);
    }
    if !stopped && !pending.is_empty() {
        invoke(&pending, &mut result);
    }
    result
}

#[allow(clippy::too_many_arguments)]
fn walk_fd(
    disp: &str,
    rel: &str,
    full: &str,
    depth: usize,
    prefix_cwd: bool,
    cfg: &FdConfig,
    rules: &mut Vec<IgnoreFile>,
    mut git_start: Option<usize>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    ancestors: &mut std::collections::BTreeSet<String>,
    visit: &mut dyn FnMut(Result<(&str, bool, bool), String>) -> bool,
) -> Result<bool, String> {
    if let Some(max_d) = cfg.max_depth {
        if depth > max_d {
            return Ok(false);
        }
    }
    let follow = cfg.follow || depth == 0;
    let entry = inspect_search_entry(fs, budget, full, follow).or_else(|e| {
        if follow && e.starts_with("ENOENT:") {
            inspect_search_entry(fs, budget, full, false)
        } else {
            Err(e)
        }
    });
    let (path, st) = match entry {
        Ok(entry) => entry,
        Err(e) => return Ok(visit(Err(e))),
    };
    let st = st.metadata;
    let is_dir = st.kind == VfsEntryKind::Directory;
    let canonical = if cfg.follow && is_dir {
        if ancestors.contains(&path) {
            return Ok(false);
        }
        Some(path)
    } else {
        None
    };

    let mut matched_here = false;
    if depth > 0 {
        let logical = resolve_posix_path("/", full);
        let base = basename_posix_path(disp);
        if !cfg.show_hidden && base.starts_with('.') {
            return Ok(false);
        }
        if cfg
            .excludes
            .iter()
            .any(|ex| ex.matches(rel, is_dir, true) || ex.matches(&base, is_dir, true))
        {
            return Ok(false);
        }
        if IgnoreFile::ignored(rules, &logical, is_dir, git_start) {
            return Ok(false);
        }

        if depth >= cfg.min_depth {
            let mut matches = true;
            if !cfg.types.is_empty() {
                let ordinary: Vec<char> = cfg
                    .types
                    .iter()
                    .copied()
                    .filter(|&c| c != 'e' && c != 'x')
                    .collect();
                let wants_exec = cfg.types.contains(&'x');
                let wants_empty = cfg.types.contains(&'e');

                if !ordinary.is_empty() || wants_exec {
                    let ord_ok = ordinary.iter().any(|&t| match t {
                        'f' => st.kind == VfsEntryKind::File && (st.mode & 0o170000) != 0o020000,
                        'd' => st.kind == VfsEntryKind::Directory,
                        'l' => st.kind == VfsEntryKind::Symlink,
                        _ => false,
                    });
                    let exec_ok =
                        wants_exec && st.kind == VfsEntryKind::File && (st.mode & 0o111) != 0;
                    matches = ord_ok || exec_ok;
                }
                if matches && wants_empty {
                    matches = match st.kind {
                        VfsEntryKind::File => st.size == 0,
                        VfsEntryKind::Directory => search_directory(fs, budget, full)
                            .map(|entries| entries.is_empty())
                            .unwrap_or(false),
                        _ => false,
                    };
                }
            }

            if matches && !cfg.sizes.is_empty() {
                if st.kind != VfsEntryKind::File {
                    matches = false;
                } else {
                    let size = st.size as f64;
                    for &(op, target) in &cfg.sizes {
                        let ok = match op {
                            '+' => size >= target,
                            '-' => size <= target,
                            _ => size == target,
                        };
                        if !ok {
                            matches = false;
                            break;
                        }
                    }
                }
            }

            if matches && let Some(min_ms) = cfg.changed_within_ms {
                if st.mtime_ms <= min_ms {
                    matches = false;
                }
            }
            if matches && let Some(max_ms) = cfg.changed_before_ms {
                if st.mtime_ms >= max_ms {
                    matches = false;
                }
            }

            if matches && !cfg.extensions.is_empty() {
                let lower = base.to_lowercase();
                matches = cfg
                    .extensions
                    .iter()
                    .any(|ext| lower.len() > ext.len() + 1 && lower.ends_with(&format!(".{ext}")));
            }

            if matches && !cfg.patterns.is_empty() {
                let subject = if cfg.full_path { &logical } else { &base };
                let folded;
                let subject = if cfg.fold_subject {
                    folded = subject.to_lowercase();
                    &folded
                } else {
                    subject
                };
                matches = cfg.patterns.iter().all(|pattern| match pattern {
                    FdPattern::Fixed(needle) => subject.contains(needle),
                    FdPattern::Glob(glob) => glob.matches(subject, false, false),
                    FdPattern::Regex(regex) => regex.is_match(subject),
                });
            }

            if matches {
                matched_here = true;
                if visit(Ok((
                    if cfg.absolute_path { &logical } else { disp },
                    is_dir,
                    prefix_cwd,
                ))) {
                    return Ok(true);
                }
            }
        }
    }

    if cfg.prune && matched_here {
        return Ok(false);
    }

    if is_dir {
        if let Some(max_d) = cfg.max_depth {
            if depth >= max_d {
                return Ok(false);
            }
        }
        let mut entries = match search_directory(fs, budget, full) {
            Err(e) => {
                return Ok(visit(Err(if e.starts_with("ENOENT:") {
                    format!("ENOENT: no such file or directory, realpath '{full}'")
                } else {
                    e
                })));
            }
            Ok(entries) => entries
                .into_iter()
                .map(|e| bytes_to_stream_string(&e.name))
                .collect::<Vec<_>>(),
        };
        if cfg.require_git && entries.iter().any(|name| name == ".git") {
            git_start = Some(rules.len());
        }
        if cfg.respect_ignore
            && let Err(error) = IgnoreFile::load(
                rules,
                fs,
                budget,
                full,
                &resolve_posix_path("/", full),
                Some(entries.as_slice()),
                cfg.no_ignore_vcs || git_start.is_none(),
            )
        {
            return match error {
                RuleError::Read(e) => Ok(visit(Err(e))),
                RuleError::Pattern(e) => Err(e),
            };
        }
        let inherited = rules.len();
        entries.sort_unstable_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        if let Some(path) = &canonical {
            ancestors.insert(path.clone());
        }
        for e in entries {
            if !cfg.show_hidden && e.starts_with('.') {
                continue;
            }
            let child_disp = if disp.is_empty() {
                e.clone()
            } else if disp.ends_with('/') {
                format!("{disp}{e}")
            } else {
                format!("{disp}/{e}")
            };
            let child_rel = if rel.is_empty() {
                e.clone()
            } else {
                format!("{rel}/{e}")
            };
            let child_full = format!("{}/{e}", full.trim_end_matches('/'));
            if walk_fd(
                &child_disp,
                &child_rel,
                &child_full,
                depth + 1,
                prefix_cwd,
                cfg,
                rules,
                git_start,
                fs,
                budget,
                ancestors,
                visit,
            )? {
                return Ok(true);
            }
            rules.truncate(inherited);
        }
        if let Some(path) = canonical {
            ancestors.remove(&path);
        }
    }
    Ok(false)
}

fn xargs_display(value: &str) -> String {
    if !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'/' | b'-'))
    {
        return value.to_string();
    }
    let has_ctrl = value
        .chars()
        .any(|c| (c as u32) < 32 || ((c as u32) >= 127 && (c as u32) <= 159));
    if has_ctrl {
        let mut out = String::from("$'");
        for c in value.chars() {
            let code = c as u32;
            if c == '\'' || c == '\\' {
                out.push('\\');
                out.push(c);
            } else if code < 32 || (127..=159).contains(&code) {
                out.push_str(&format!("\\{:03o}", code));
            } else {
                out.push(c);
            }
        }
        out.push('\'');
        return out;
    }
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn parse_xargs_delim_strict(raw: &str) -> Result<char, String> {
    if raw.is_empty() {
        return Err("xargs: invalid delimiter".to_string());
    }
    let ch = match raw {
        "\\n" => '\n',
        "\\t" => '\t',
        "\\r" => '\r',
        "\\0" => '\0',
        "\\\\" => '\\',
        _ => {
            if let Some(hex) = raw.strip_prefix("\\x") {
                if hex.is_empty() || hex.len() > 2 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Err("xargs: invalid delimiter".to_string());
                }
                let b = u8::from_str_radix(hex, 16)
                    .map_err(|_| "xargs: invalid delimiter".to_string())?;
                if b > 127 {
                    return Err("xargs: invalid delimiter".to_string());
                }
                b as char
            } else if let Some(oct) = raw.strip_prefix('\\') {
                if oct.is_empty() || oct.len() > 3 || !oct.chars().all(|c| ('0'..='7').contains(&c))
                {
                    return Err("xargs: invalid delimiter".to_string());
                }
                let b = u8::from_str_radix(oct, 8)
                    .map_err(|_| "xargs: invalid delimiter".to_string())?;
                if b > 127 {
                    return Err("xargs: invalid delimiter".to_string());
                }
                b as char
            } else {
                let mut chars = raw.chars();
                let Some(first) = chars.next() else {
                    return Err("xargs: invalid delimiter".to_string());
                };
                if chars.next().is_some() || (first as u32) > 127 {
                    return Err("xargs: invalid delimiter".to_string());
                }
                first
            }
        }
    };
    Ok(ch)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum XargsDelimMode {
    Whitespace,
    Null,
    Custom(char),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum XargsBatchMode {
    Default,
    MaxArgs,
    MaxLines,
    Replace,
}

fn cmd_xargs<F>(
    args: &[String],
    input: CommandInput,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    exec_sub: &mut F,
) -> BuiltinOutcome
where
    F: FnMut(
        &[String],
        &mut String,
        &mut String,
        &mut BTreeMap<String, String>,
        ChildIo,
    ) -> ChildRun,
{
    let CommandInput { text: stdin, file } = input;
    let mut delim_mode = XargsDelimMode::Whitespace;
    let mut batch_mode = XargsBatchMode::Default;
    let mut max_args: Option<usize> = None;
    let mut max_lines: Option<usize> = None;
    let mut max_bytes = usize::MAX;
    let mut eof_marker: Option<String> = None;
    let mut arg_file: Option<String> = None;
    let mut replace_str: Option<String> = None;
    let mut no_run_if_empty = false;
    let mut verbose = false;
    let mut exit_on_size = false;
    let mut slot_var: Option<String> = None;
    let mut cmd_words: Vec<String> = Vec::new();
    let mut end_of_opts = false;

    let usage_err = |msg: &str| BuiltinOutcome {
        stdout: String::new(),
        stderr: format!("xargs: {msg}\n"),
        exit_code: 2,
    };

    let parse_pos_int = |val: &str| -> Option<usize> {
        if val.is_empty() || !val.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let n = val.parse::<usize>().ok()?;
        if n == 0 { None } else { Some(n) }
    };

    let parse_size = |val: &str| {
        if val == "Infinity" {
            Some(usize::MAX)
        } else {
            parse_pos_int(val)
        }
    };

    let is_valid_ident = |s: &str| -> bool {
        let mut chars = s.chars();
        let Some(first) = chars.next() else {
            return false;
        };
        if !(first.is_ascii_alphabetic() || first == '_') {
            return false;
        }
        chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
    };

    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if cmd_words.is_empty() && !end_of_opts && a == "--" {
            end_of_opts = true;
            i += 1;
            continue;
        }
        if cmd_words.is_empty() && !end_of_opts && a.starts_with("--") && a.len() > 2 {
            let (opt_name, inline_val) = match a.split_once('=') {
                Some((k, v)) => (k, Some(v)),
                None => (a.as_str(), None),
            };
            let take_val = |inline: Option<&str>, idx: &mut usize| -> Option<String> {
                if let Some(v) = inline {
                    Some(v.to_string())
                } else if *idx + 1 < args.len() {
                    *idx += 1;
                    Some(args[*idx].clone())
                } else {
                    None
                }
            };
            match opt_name {
                "--null" | "--no-run-if-empty" | "--verbose" | "--exit" => {
                    if inline_val.is_some() {
                        return usage_err(&format!("option '{opt_name}' does not take a value"));
                    }
                    match opt_name {
                        "--null" => delim_mode = XargsDelimMode::Null,
                        "--no-run-if-empty" => no_run_if_empty = true,
                        "--verbose" => verbose = true,
                        "--exit" => exit_on_size = true,
                        _ => {}
                    }
                }
                "--replace" => {
                    let repl = match inline_val {
                        None => "{}".to_string(),
                        Some(v) if !v.is_empty() => v.to_string(),
                        Some(_) => return usage_err("replacement string cannot be empty"),
                    };
                    replace_str = Some(repl);
                    batch_mode = XargsBatchMode::Replace;
                }
                "--max-lines" => {
                    let n = match inline_val {
                        None => 1usize,
                        Some(v) => {
                            let Some(parsed) = parse_pos_int(v) else {
                                return usage_err(&format!("invalid number '{v}'"));
                            };
                            parsed
                        }
                    };
                    max_lines = Some(n);
                    batch_mode = XargsBatchMode::MaxLines;
                }
                "--eof" => {
                    let v = inline_val.unwrap_or("");
                    if v.is_empty() {
                        eof_marker = None;
                    } else {
                        eof_marker = Some(v.to_string());
                    }
                }
                "--max-args" => {
                    let Some(v) = take_val(inline_val, &mut i) else {
                        return usage_err("missing value for --max-args");
                    };
                    let Some(n) = parse_pos_int(&v) else {
                        return usage_err(&format!("invalid number '{v}'"));
                    };
                    max_args = Some(n);
                    if !(batch_mode == XargsBatchMode::Replace && n == 1) {
                        batch_mode = XargsBatchMode::MaxArgs;
                    }
                }
                "--max-chars" => {
                    let Some(v) = take_val(inline_val, &mut i) else {
                        return usage_err("missing value for --max-chars");
                    };
                    let Some(n) = parse_size(&v) else {
                        return usage_err(&format!("invalid number '{v}'"));
                    };
                    max_bytes = n;
                }
                "--max-procs" => {
                    let Some(v) = take_val(inline_val, &mut i) else {
                        return usage_err("missing value for --max-procs");
                    };
                    if v.is_empty() || !v.chars().all(|c| c.is_ascii_digit()) {
                        return usage_err(&format!("invalid number '{v}'"));
                    }
                }
                "--delimiter" => {
                    let Some(v) = take_val(inline_val, &mut i) else {
                        return usage_err("missing value for --delimiter");
                    };
                    let Ok(ch) = parse_xargs_delim_strict(&v) else {
                        return usage_err("delimiter must be one ASCII byte");
                    };
                    delim_mode = XargsDelimMode::Custom(ch);
                }
                "--arg-file" => {
                    let Some(v) = take_val(inline_val, &mut i) else {
                        return usage_err("missing value for --arg-file");
                    };
                    if v.is_empty() {
                        return usage_err("invalid --arg-file value");
                    }
                    arg_file = Some(v);
                }
                "--process-slot-var" => {
                    let Some(v) = take_val(inline_val, &mut i) else {
                        return usage_err("missing value for --process-slot-var");
                    };
                    if !is_valid_ident(&v) {
                        return usage_err("invalid environment variable name");
                    }
                    slot_var = Some(v);
                }
                _ => return usage_err(&format!("unrecognized option '{opt_name}'")),
            }
            i += 1;
            continue;
        }
        if cmd_words.is_empty() && !end_of_opts && a.starts_with('-') && a.len() > 1 {
            let chars: Vec<char> = a[1..].chars().collect();
            let mut ci = 0usize;
            while ci < chars.len() {
                match chars[ci] {
                    '0' => delim_mode = XargsDelimMode::Null,
                    'r' => no_run_if_empty = true,
                    't' => verbose = true,
                    'x' => exit_on_size = true,
                    'i' => {
                        let repl = if ci + 1 < chars.len() {
                            chars[ci + 1..].iter().collect::<String>()
                        } else {
                            "{}".to_string()
                        };
                        replace_str = Some(repl);
                        batch_mode = XargsBatchMode::Replace;
                        break;
                    }
                    'l' => {
                        let n = if ci + 1 < chars.len() {
                            let rest: String = chars[ci + 1..].iter().collect();
                            let Some(parsed) = parse_pos_int(&rest) else {
                                return usage_err(&format!("invalid number '{rest}'"));
                            };
                            parsed
                        } else {
                            1usize
                        };
                        max_lines = Some(n);
                        batch_mode = XargsBatchMode::MaxLines;
                        break;
                    }
                    'e' => {
                        if ci + 1 < chars.len() {
                            let rest: String = chars[ci + 1..].iter().collect();
                            eof_marker = Some(rest);
                        } else {
                            eof_marker = None;
                        }
                        break;
                    }
                    'n' | 'L' | 's' | 'P' | 'E' | 'a' | 'I' | 'd' => {
                        let flag = chars[ci];
                        let val = if ci + 1 < chars.len() {
                            chars[ci + 1..].iter().collect::<String>()
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return usage_err(&format!("missing argument for -{flag}"));
                        };
                        match flag {
                            'n' => {
                                let Some(n) = parse_pos_int(&val) else {
                                    return usage_err(&format!("invalid number '{val}'"));
                                };
                                max_args = Some(n);
                                if !(batch_mode == XargsBatchMode::Replace && n == 1) {
                                    batch_mode = XargsBatchMode::MaxArgs;
                                }
                            }
                            'L' => {
                                let Some(n) = parse_pos_int(&val) else {
                                    return usage_err(&format!("invalid number '{val}'"));
                                };
                                max_lines = Some(n);
                                batch_mode = XargsBatchMode::MaxLines;
                            }
                            's' => {
                                let Some(n) = parse_size(&val) else {
                                    return usage_err(&format!("invalid number '{val}'"));
                                };
                                max_bytes = n;
                            }
                            'P' => {
                                if val.is_empty() || !val.chars().all(|c| c.is_ascii_digit()) {
                                    return usage_err(&format!("invalid number '{val}'"));
                                }
                            }
                            'E' => {
                                if val.is_empty() {
                                    eof_marker = None;
                                } else {
                                    eof_marker = Some(val);
                                }
                            }
                            'a' => {
                                if val.is_empty() {
                                    return usage_err("invalid -a value");
                                }
                                arg_file = Some(val);
                            }
                            'I' => {
                                if val.is_empty() {
                                    return usage_err("replacement string cannot be empty");
                                }
                                replace_str = Some(val);
                                batch_mode = XargsBatchMode::Replace;
                            }
                            'd' => {
                                let Ok(ch) = parse_xargs_delim_strict(&val) else {
                                    return usage_err("delimiter must be one ASCII byte");
                                };
                                delim_mode = XargsDelimMode::Custom(ch);
                            }
                            _ => {}
                        }
                        break;
                    }
                    other => return usage_err(&format!("invalid option -- '{other}'")),
                }
                ci += 1;
            }
            i += 1;
            continue;
        }
        cmd_words.push(a.clone());
        i += 1;
    }

    if cmd_words.is_empty() {
        cmd_words.push("echo".to_string());
    }

    let base_bytes: usize = cmd_words.iter().map(|w| stream_byte_len(w) + 1).sum();
    if base_bytes >= max_bytes {
        return usage_err("initial arguments exceed command size limit");
    }
    let mut out = String::new();
    let mut err = String::new();
    if delim_mode != XargsDelimMode::Whitespace
        && eof_marker.as_deref().is_some_and(|s| !s.is_empty())
    {
        err.push_str("xargs: warning: the -E option has no effect if -0 or -d is used.\n\n");
        eof_marker = None;
    }

    let input_buf = if let Some(ref af) = arg_file {
        let p = absolute_operand(cwd, af);
        match super::collect_operand(fs, budget, &p) {
            Ok(b) => bytes_to_stream_string(&b),
            Err(_) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("xargs: ENOENT: no such file or directory, readStream '{p}'\n"),
                    exit_code: 1,
                };
            }
        }
    } else {
        if let Some(source) = file {
            if let Err(e) = source
                .materialize(stdin)
                .and_then(|()| source.position.borrow_mut().consume(0))
            {
                return BuiltinOutcome {
                    stdout: out,
                    stderr: format!("{err}xargs: {e}\n"),
                    exit_code: 1,
                };
            }
            source.unread.borrow_mut().clear();
        }
        std::mem::take(stdin)
    };
    let input_str = input_buf.as_str();

    if matches!(delim_mode, XargsDelimMode::Custom(d) if d != '\0')
        && input_str.contains('\0')
    {
        err.push_str("xargs: NUL in non-NUL-delimited input\n");
        return BuiltinOutcome {
            stdout: out,
            stderr: err,
            exit_code: 2,
        };
    }

    let mut first_batch = true;
    let mut run_batch = |invoke: &[String],
                         out: &mut String,
                         err: &mut String,
                         exit_code: &mut i32|
     -> Option<i32> {
        let mut before = if std::mem::take(&mut first_batch) {
            std::mem::take(err)
        } else {
            String::new()
        };
        if verbose {
            let trace = invoke
                .iter()
                .map(|w| xargs_display(w))
                .collect::<Vec<_>>()
                .join(" ");
            before.push_str(&trace);
            before.push('\n');
        }
        let prev_slot = if let Some(ref sv) = slot_var {
            let old = env.get(sv).cloned();
            env.insert(sv.clone(), "0".to_string());
            Some((sv.clone(), old))
        } else {
            None
        };
        let io = ChildIo::Inherit {
            stderr_before: &before,
        };
        let result = if arg_file.is_some() {
            exec_sub(invoke, stdin, cwd, env, io)
        } else {
            let res = exec_sub(invoke, &mut String::new(), cwd, env, io);
            if let Some(source) = file {
                stdin.clone_from(&source.unread.borrow());
            }
            res
        };
        if let Some((sv, old)) = prev_slot {
            if let Some(val) = old {
                env.insert(sv, val);
            } else {
                env.remove(&sv);
            }
        }
        let res = match result {
            Ok(res) => res,
            Err(failed) => {
                out.push_str(&failed.stdout);
                err.push_str(&failed.stderr);
                return Some(failed.exit_code);
            }
        };
        out.push_str(&res.stdout);
        err.push_str(&res.stderr);
        if res.exit_code == 255 {
            return Some(124);
        }
        if res.exit_code != 0 {
            *exit_code = 123;
        }
        None
    };

    let mut parsed_items = Vec::new();
    let mut exit_code = 0;
    match delim_mode {
        XargsDelimMode::Null => {
            parsed_items = parse_xargs_delimited_items(
                input_str,
                '\0',
                batch_mode == XargsBatchMode::Replace,
            );
        }
        XargsDelimMode::Custom(d) => {
            parsed_items = parse_xargs_delimited_items(
                input_str,
                d,
                batch_mode == XargsBatchMode::Replace,
            );
        }
        XargsDelimMode::Whitespace => {
            if let Err(msg) = parse_xargs_whitespace_items(
                input_str,
                batch_mode == XargsBatchMode::Replace,
                batch_mode == XargsBatchMode::MaxLines,
                eof_marker.as_deref(),
                &mut parsed_items,
                &mut err,
            ) {
                err.push_str(&format!("xargs: {msg}\n"));
                exit_code = 1;
            }
        }
    }

    if parsed_items.is_empty() {
        if exit_code != 0 || no_run_if_empty || batch_mode == XargsBatchMode::Replace {
            return BuiltinOutcome {
                stdout: out,
                stderr: err,
                exit_code,
            };
        }
        if let Some(abort_code) = run_batch(&cmd_words, &mut out, &mut err, &mut exit_code) {
            exit_code = abort_code;
        }
        return BuiltinOutcome {
            stdout: out,
            stderr: err,
            exit_code,
        };
    }

    match batch_mode {
        XargsBatchMode::Replace => {
            let repl = replace_str.as_deref().unwrap_or("{}");
            for (item, _) in parsed_items {
                let item_len = stream_byte_len(&item);
                if delim_mode != XargsDelimMode::Whitespace && item_len >= max_bytes {
                    err.push_str("xargs: single argument exceeds command size limit\n");
                    return BuiltinOutcome {
                        stdout: out,
                        stderr: err,
                        exit_code: 2,
                    };
                }
                let mut invoke = vec![cmd_words[0].clone()];
                let expanded_len = cmd_words[1..]
                    .iter()
                    .fold(stream_byte_len(&cmd_words[0]) + 1, |size, word| {
                        let matches = word.matches(repl).count();
                        let literal = stream_byte_len(word) - matches * stream_byte_len(repl);
                        size.saturating_add(literal + 1)
                            .saturating_add(matches.saturating_mul(item_len))
                    });
                if expanded_len > max_bytes {
                    err.push_str("xargs: expanded arguments exceed command size limit\n");
                    return BuiltinOutcome {
                        stdout: out,
                        stderr: err,
                        exit_code: 2,
                    };
                }
                invoke.extend(cmd_words[1..].iter().map(|word| word.replace(repl, &item)));
                if let Some(abort_code) = run_batch(&invoke, &mut out, &mut err, &mut exit_code) {
                    return BuiltinOutcome {
                        stdout: out,
                        stderr: err,
                        exit_code: abort_code,
                    };
                }
            }
        }
        _ => {
            let max_args = if batch_mode == XargsBatchMode::MaxArgs {
                max_args
            } else {
                None
            };
            let max_lines = if batch_mode == XargsBatchMode::MaxLines {
                max_lines
            } else {
                None
            };
            let mut items = parsed_items.into_iter().peekable();
            let mut batch = cmd_words.clone();
            let mut bytes = base_bytes;
            let mut lines = 0;
            while let Some((item, line)) = items.next() {
                let size = stream_byte_len(&item) + 1;
                if size > max_bytes - base_bytes {
                    err.push_str("xargs: single argument exceeds command size limit\n");
                    return BuiltinOutcome {
                        stdout: out,
                        stderr: err,
                        exit_code: 2,
                    };
                }
                if size > max_bytes - bytes {
                    if exit_on_size || max_lines.is_some() {
                        err.push_str("xargs: command size limit exceeded\n");
                        return BuiltinOutcome {
                            stdout: out,
                            stderr: err,
                            exit_code: 2,
                        };
                    }
                    if let Some(code) = run_batch(&batch, &mut out, &mut err, &mut exit_code) {
                        return BuiltinOutcome {
                            stdout: out,
                            stderr: err,
                            exit_code: code,
                        };
                    }
                    bytes = base_bytes;
                    batch.truncate(cmd_words.len());
                }
                bytes += size;
                batch.push(item);
                if items.peek().is_none_or(|(_, next)| *next != line) {
                    lines += 1;
                }
                if Some(batch.len() - cmd_words.len()) == max_args
                    || Some(lines) == max_lines
                    || items.peek().is_none()
                {
                    if let Some(code) = run_batch(&batch, &mut out, &mut err, &mut exit_code) {
                        return BuiltinOutcome {
                            stdout: out,
                            stderr: err,
                            exit_code: code,
                        };
                    }
                    bytes = base_bytes;
                    lines = 0;
                    batch.truncate(cmd_words.len());
                }
            }
        }
    }

    BuiltinOutcome {
        stdout: out,
        stderr: err,
        exit_code,
    }
}

fn parse_xargs_delimited_items(
    input: &str,
    delim: char,
    replace_mode: bool,
) -> Vec<(String, usize)> {
    if input.is_empty() {
        return Vec::new();
    }
    let parts: Vec<&str> = input.split(delim).collect();
    let end = if input.ends_with(delim) {
        parts.len().saturating_sub(1)
    } else {
        parts.len()
    };
    let mut out = Vec::new();
    for (idx, &raw) in parts[..end].iter().enumerate() {
        let mut item = raw.to_string();
        if delim == '\n' && item.ends_with('\r') {
            item.pop();
        }
        if replace_mode && item.is_empty() {
            continue;
        }
        out.push((item, idx + 1));
    }
    out
}

fn parse_xargs_whitespace_items(
    input: &str,
    replace_mode: bool,
    line_mode: bool,
    eof_marker: Option<&str>,
    out: &mut Vec<(String, usize)>,
    err: &mut String,
) -> Result<(), String> {
    let mut token = String::new();
    let mut in_token = false;
    let mut truncated = false;
    let mut warned = false;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut line_id = 1usize;
    let mut line_tokens: Vec<String> = Vec::new();
    let mut line_has_blank = false;

    let flush_line = |line_tokens: &mut Vec<String>,
                      out: &mut Vec<(String, usize)>,
                      line_id: &mut usize,
                      line_has_blank: &mut bool|
     -> bool {
        if line_tokens.is_empty() {
            *line_has_blank = false;
            return false;
        }
        if let Some(eof) = eof_marker {
            if !replace_mode {
                if let Some(pos) = line_tokens.iter().position(|t| t == eof) {
                    for t in line_tokens.drain(..pos) {
                        out.push((t, *line_id));
                    }
                    line_tokens.clear();
                    return true;
                }
            } else if line_tokens.len() == 1 && line_tokens[0] == eof {
                line_tokens.clear();
                return true;
            }
        }
        if line_mode && *line_has_blank {
            *line_has_blank = false;
            return false;
        }
        for t in line_tokens.drain(..) {
            out.push((t, *line_id));
        }
        *line_id += 1;
        *line_has_blank = false;
        false
    };

    for ch in input.chars() {
        if ch == '\0' {
            truncated = true;
            if !warned {
                err.push_str("xargs: WARNING: a NUL character occurred in the input.  It cannot be passed through in the argument list.  Did you mean to use the --null option?\n");
                warned = true;
            }
        }
        if escaped {
            if ch == '\n' {
                escaped = false;
                continue;
            }
            if !truncated {
                token.push(ch);
            }
            in_token = true;
            escaped = false;
            line_has_blank = false;
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
                in_token = true;
            } else if ch == '\n' {
                break;
            } else {
                if !truncated {
                    token.push(ch);
                }
                in_token = true;
            }
            line_has_blank = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            in_token = true;
            line_has_blank = false;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            in_token = true;
            line_has_blank = false;
            continue;
        }
        if ch == '\n' {
            if in_token {
                let finished = std::mem::take(&mut token);
                in_token = false;
                if !replace_mode || !finished.is_empty() || truncated {
                    line_tokens.push(finished);
                }
                truncated = false;
            }
            if flush_line(
                &mut line_tokens,
                out,
                &mut line_id,
                &mut line_has_blank,
            ) {
                return Ok(());
            }
            continue;
        }
        if ch == ' ' || ch == '\t' {
            if replace_mode {
                if in_token && !truncated {
                    token.push(ch);
                }
            } else {
                if in_token {
                    line_tokens.push(std::mem::take(&mut token));
                    in_token = false;
                    truncated = false;
                }
                line_has_blank = true;
            }
            continue;
        }
        if !truncated {
            token.push(ch);
        }
        in_token = true;
        line_has_blank = false;
    }

    if quote.is_none() && in_token {
        if !replace_mode || !token.is_empty() || truncated {
            line_tokens.push(token);
        }
    }
    line_has_blank = false;
    let _ = flush_line(
        &mut line_tokens,
        out,
        &mut line_id,
        &mut line_has_blank,
    );
    if quote.is_some() {
        Err("unmatched quote".to_string())
    } else {
        Ok(())
    }
}

#[cfg(test)]
#[path = "search_find_time_tests.rs"]
mod find_time_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vfs::MemoryVfs;
    use crate::vfs::fuse::{FuseAttributes, FuseCreateFlag};
    use crate::vfs::fuse_runtime::{
        FuseMkdirPathOptions, mkdir_fuse_path, run_fuse_future, setattr_fuse_path,
        symlink_fuse_path,
    };

    #[test]
    fn find_root_records_retain_non_utf8_bytes() {
        use crate::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
        let fs = MemoryVfs::new().fuse();
        let bytes = b"/\xff\xc3\xa9\0/line\nbreak\0/\xfe";
        run_fuse_future(write_fuse_file(&fs, b"/roots", bytes, &Default::default())).unwrap();
        let budget = ExecutionBudget::default();
        // MemoryVfs requires UTF-8 names; verify raw records at the traversal boundary.
        for source in ["/roots", "-"] {
            let mut text = bytes_to_stream_string(bytes);
            let mut roots = Vec::new();
            read_find_roots(
                &mut CommandInput {
                    text: &mut text,
                    file: None,
                },
                source,
                "/",
                &fs,
                &budget,
                |root| {
                    roots.push(stream_string_to_bytes(root));
                    Ok(true)
                },
            )
            .unwrap();
            assert_eq!(
                roots,
                [b"/\xff\xc3\xa9".to_vec(), b"/line\nbreak".to_vec(), b"/\xfe".to_vec()]
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }

    fn mkdir(fs: &dyn FuseFileSystem, path: &str) -> Result<Option<Vec<u8>>, String> {
        run_fuse_future(mkdir_fuse_path(
            fs,
            &stream_string_to_bytes(path),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
    }

    fn write_file(fs: &dyn FuseFileSystem, path: &str, bytes: &[u8]) -> Result<(), String> {
        mkdir(fs, &crate::vfs::dirname_posix_path(path))?;
        super::super::write_operand(
            fs,
            &ExecutionBudget::default(),
            path,
            bytes,
            FuseCreateFlag::Write,
        )
    }

    #[test]
    fn find_printf_preserves_link_count_precision() {
        let fs = MemoryVfs::new().fuse();
        let mut stat = fs.getattr(fs.root(), None, &Default::default()).unwrap();
        for (format, count, expected) in [
            ("%n", Some(0), Ok("0".to_owned())),
            ("%n", Some(2), Ok("2".to_owned())),
            ("%n", Some(usize::MAX), Ok(usize::MAX.to_string())),
            (
                "%n",
                None,
                Err("ENOTSUP: link count unavailable '/'".to_owned()),
            ),
            ("%%n", None, Ok("%n".to_owned())),
            ("done\\c%n", None, Ok("done".to_owned())),
            ("%p:%y", None, Ok("/:d".to_owned())),
        ] {
            stat.metadata.nlink = count;
            let entry = FindEntry {
                display: "/",
                root: "/",
                relative: "",
                path: "/",
                stat: &stat,
                symlink: false,
                follow: false,
                depth: 0,
            };
            assert_eq!(
                render_find_printf(format, &entry, &fs, &ExecutionBudget::default()),
                expected,
                "{format}: {count:?}",
            );
        }
    }

    #[test]
    fn re2_assertions_and_control_escapes() {
        for (pattern, subject, expected) in [
            (r"\B", "", vec![(0, 0)]),
            (r"\B", "a", vec![]),
            (r"foo\B", "foox", vec![(0, 3)]),
            (r"foo\B", "foo!", vec![]),
            (r"\B", "é", vec![(0, 0), (2, 2)]),
            (r"\Aabc", "abc", vec![(0, 3)]),
            (r"\Aabc", "xabc", vec![]),
            (r"(?m:\Aabc)", "\nabc", vec![]),
            (r"\A\z", "", vec![(0, 0)]),
            (r"\\A", r"\A", vec![(0, 2)]),
            (r"\a", "\x07", vec![(0, 1)]),
            (r"\f", "\x0c", vec![(0, 1)]),
            (r"\v", "\x0b", vec![(0, 1)]),
            (r"[\a\f\v]", "\x07\x0c\x0b", vec![(0, 1), (1, 2), (2, 3)]),
            (r"\a|\f|\v", "afv", vec![]),
        ] {
            assert_eq!(
                ZeroRegex::yq(pattern).unwrap().find_all(subject),
                expected,
                "{pattern} on {subject}"
            );
        }
    }

    #[test]
    fn re2_nested_repetitions_preserve_path_priority() {
        for (pattern, subject, expected) in [
            ("(a*?)*?b+", "aaabbb", vec![Some("aaabbb"), Some("aaa")]),
            ("(?U:(a*)*)b+", "aaabbb", vec![Some("aaabbb"), Some("aaa")]),
            ("((a)?b)+", "abb", vec![Some("abb"), Some("b"), Some("a")]),
        ] {
            let regex = ZeroRegex::yq(pattern).unwrap();
            let mut actual = None;
            regex.scan(subject.as_bytes(), true, |start, end, caps| {
                actual = Some(
                    std::iter::once(Some((start, end)))
                        .chain(caps.iter().copied())
                        .map(|span| span.map(|(a, b)| &subject[a..b]))
                        .collect::<Vec<_>>(),
                );
                false
            });
            assert_eq!(actual, Some(expected), "{pattern} on {subject}");
        }
    }

    #[test]
    fn re2_syntax_keeps_cpp_and_go_differences() {
        // C++ RE2 parse.cc (2da0056814cf180480a19f5cf811e7e1c054bf6d):
        // ParseEscape, ParseInteger, RepetitionWalker, IsValidCaptureName.
        for (pattern, cpp, go) in [
            (r"\é", false, true),
            (r"[\é]", false, true),
            (r"\_", true, true),
            ("(?P<Δ>a)", true, false),
            ("(?P<1>a)", true, true),
            ("(?P<·>a)", false, false),
            ("a{1000000000}", true, false),
            ("a{1001}", false, false),
            ("(?:a{1000}){0}{2}", false, false),
            ("(?:(?:a{1000}){0}){2}", false, true),
        ] {
            assert_eq!(
                ZeroRegex::re2(pattern, &mut (128 * 1024 * 1024))
                    .unwrap()
                    .is_some(),
                cpp,
                "RE2 {pattern}"
            );
            assert_eq!(ZeroRegex::yq(pattern).is_ok(), go, "Go {pattern}");
        }
        assert!(ZeroRegex::re2("a", &mut 0).is_none());
    }

    #[test]
    fn re2_shorthands_flags_and_empty_matches() {
        for (pattern, subject, expected) in [
            (r"\s", "\x0b", vec![]),
            (r"[\s]", "\x0b", vec![]),
            (r"\S", "\x0b", vec![(0, 1)]),
            (r"(?i)\w", "Kſ", vec![(0, 3), (3, 5)]),
            (r"(?i)[\W]", "Kſ!", vec![(5, 6)]),
            (r"a(?i){2}", "Aa aa", vec![(3, 5)]),
            (r"a*", "aaé", vec![(0, 2), (4, 4)]),
            (r"a*?", "aé", vec![(0, 0), (1, 1), (3, 3)]),
        ] {
            let mut work = 128 * 1024 * 1024;
            let regex = ZeroRegex::re2(pattern, &mut work).unwrap().unwrap();
            let actual: Vec<_> = regex
                .office_matches(subject, true, false, &mut work)
                .unwrap()
                .into_iter()
                .map(|spans| spans[0].unwrap())
                .collect();
            assert_eq!(actual, expected, "RE2 {pattern} on {subject}");
            let go: Vec<_> = ZeroRegex::yq(pattern)
                .unwrap()
                .office_matches(subject, true, false, &mut work)
                .unwrap()
                .into_iter()
                .map(|spans| spans[0].unwrap())
                .collect();
            assert_eq!(go, expected, "Go {pattern} on {subject}");
        }
    }

    #[test]
    fn re2_reference_captures() {
        let cases = include_str!("../../tests/fixtures/re2-repeat-captures.tsv");
        let mut failures = 0;
        for line in cases.lines().filter(|line| !line.starts_with('#')) {
            let mut parts = line.split('\t');
            let pattern = parts.next().unwrap();
            let subject = parts.next().unwrap();
            let expected: Vec<_> = parts.map(|v| (v != "NONE").then_some(v)).collect();
            let expected = (expected != vec![Some("NO_MATCH")]).then_some(expected);
            let mut work = 128 * 1024 * 1024;
            let native = ZeroRegex::re2(pattern, &mut work)
                .unwrap()
                .unwrap()
                .office_matches(subject, false, false, &mut work)
                .unwrap()
                .pop()
                .map(|spans| {
                    spans
                        .into_iter()
                        .map(|span| span.map(|(a, b)| &subject[a..b]))
                        .collect::<Vec<_>>()
                });
            assert_eq!(native, expected, "RE2 {pattern} on {subject}");
            let regex = ZeroRegex::yq(pattern).unwrap();
            let mut actual = None;
            regex.scan(subject.as_bytes(), true, |start, end, caps| {
                actual = Some(
                    std::iter::once(Some((start, end)))
                        .chain(caps.iter().copied())
                        .map(|span| span.map(|(a, b)| &subject[a..b]))
                        .collect::<Vec<_>>(),
                );
                false
            });
            if actual != expected {
                if failures < 30 {
                    eprintln!("{pattern:?} {subject:?}: {actual:?} expected {expected:?}");
                }
                failures += 1;
            }
        }
        assert_eq!(failures, 0);
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn search_preserves_option_values_binary_stops_and_pattern_bytes() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (script, code, stdout, stderr) in [
            ("grep --colour -c a <<< a", 0, "1\n", ""),
            ("grep -e --colour <<< --colour", 0, "--colour\n", ""),
            ("grep -e -1 <<< -C1", 1, "", ""),
            ("grep -A -23 a <<< a", 2, "", "grep: -23: invalid context length argument\n"),
            ("grep -m0 x ''", 1, "", ""),
            ("printf 'a\\ninvalid\\0\\n' | grep a", 0, "", "grep: (standard input): binary file matches\n"),
            ("printf 'a\\ninvalid\\0\\n' | grep -n a", 0, "", "grep: (standard input): binary file matches\n"),
            ("printf 'é\\nxé\\n' | grep é", 0, "é\nxé\n", ""),
            ("printf 'aaa\\n' | grep -Eo 'a++'", 0, "aaa\n", ""),
            ("printf 'a\\n' | grep -Ex '(a?)++'", 2, "", "grep: unsupported ERE profile at 9: nullable captured repetition\n"),
            ("printf 'a\\n' | grep -o 'a*\\+'", 2, "", "grep: unsupported ERE profile at 4: nullable captured repetition\n"),
            ("printf 'abc\\n' | sed 's/[a-\\d]/x/g'", 0, "xxx\n", ""),
        ] {
            let result = shell.exec(script).unwrap();
            assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()),
                (code, stdout, stderr), "{script}");
        }
    }

    #[test]
    fn failed_search_stream_does_not_publish_a_count_or_finished_file_stats() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for script in [
            "grep -m2 -c hit",
            "rg -m2 --stats hit",
            "rg -m2 -c --stats hit",
            "rg -m2 --json hit",
        ] {
            let bytes = if script.ends_with("--json hit") {
                b"hit\0partial"
            } else {
                b"hit\npartial"
            };
            let chunks = [Ok(bytes.to_vec()), Err("input failed".into())];
            let r = shell.exec_with_stream(script, chunks.into_iter()).unwrap();
            assert_eq!(r.exit_code, 2, "{script}");
            assert!(r.stderr.contains("input failed"), "{script}");
            if script.starts_with("grep") {
                assert_eq!(r.stdout, "");
            } else if script.ends_with("--json hit") {
                assert!(
                    r.stdout.contains("\"type\":\"match\"")
                        && !r.stdout.contains("\"type\":\"end\"")
                );
                assert!(r.stdout.contains("\"searches\":0"));
            } else {
                assert_eq!(
                    r.stdout.lines().next(),
                    Some(if script.contains(" -c ") { "" } else { "hit" })
                );
                assert!(
                    r.stdout
                        .contains("0 files searched\n0 bytes printed\n0 bytes searched\n")
                );
            }
        }
    }

    #[test]
    fn rg_keeps_text_printed_before_a_later_binary_chunk() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let chunks = ["hit\nx\n", "n\0hit\ny\n", "later\n"];
        let r = shell
            .exec_with_stream(
                "rg -m2 -n -C1 hit",
                chunks.map(|c| Ok(c.as_bytes().to_vec())).into_iter(),
            )
            .unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                0,
                "1:hit\n2-x\nbinary file matches (found \"\\0\" byte around offset 7)\n",
                ""
            )
        );
    }

    #[test]
    fn limited_search_leaves_later_chunks_for_the_next_command() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for search in ["grep", "rg"] {
            let chunks = [
                "no\nhi",
                "t\nctx\n",
                "omit\nbefore\nhit\n",
                "ctx2\nextra\n",
                "later\n",
            ];
            let result = shell
                .exec_with_stream(
                    &format!("{search} -n -B1 -A1 -m2 hit; cat"),
                    chunks.map(|s| Ok(s.as_bytes().to_vec())).into_iter(),
                )
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (
                    0,
                    "1-no\n2:hit\n3-ctx\n--\n5-before\n6:hit\n7-ctx2\nlater\n",
                    ""
                ),
                "{search}"
            );
            let chunks = [Ok(b"hit\n".to_vec()), Err("read beyond match limit".into())];
            let result = shell
                .exec_with_stream(&format!("{search} -c -A2 -m1 hit"), chunks.into_iter())
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "1\n", ""),
                "{search}"
            );
        }
    }

    #[test]
    fn rg_unicode_case_and_word_matching_preserves_grep_profiles() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (script, expected, code) in [
            (
                "printf 'z\\na\\nb\\nA\\nB\\nÉ\\nb' | rg -Un '(?i:é)'",
                "6:É\n",
                0,
            ),
            ("echo 🦊a | rg -ob '\\B'", "0:\n", 0),
            ("echo éa | rg -ob '\\B'", "2:\n", 0),
            ("echo éa | rg -ob '\\b'", "0:\n3:\n", 0),
            ("echo é | rg -ob '()'", "0:\n1:\n2:\n", 0),
            ("echo 🦊a | rg -ob 'a*'", "0:\n1:\n2:\n3:\n4:a\n", 0),
            ("echo É | rg -Fi é", "É\n", 0),
            ("echo É | rg -i '(?-i:é)'", "", 1),
            ("printf 'K ſ ς\\n' | rg -io '(k|s|σ)'", "K\nſ\nς\n", 0),
            ("printf 'K ſ\\n' | rg -io '[a-z]'", "K\nſ\n", 0),
            ("echo É | grep -Fi é", "", 1),
            ("printf 'éh h\\n' | grep -wo h", "h\nh\n", 0),
        ] {
            let result = shell.exec(script).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (code, expected, ""),
                "{script}"
            );
        }
        for (args, input, expected, code) in [
            ("-o '\\w+'", "héllo wörld\n", "héllo\nwörld\n", 0),
            ("-w h", "héllo\n", "", 1),
            ("-Fw h", "héllo\n", "", 1),
            ("-w h", "éh\n", "", 1),
            ("-w héllo", "héllo\n", "héllo\n", 0),
            ("-Fw é", "é\n", "é\n", 0),
            ("-o '\\bh\\b'", "héllo\n", "", 1),
            ("-o '\\bhéllo\\b'", "héllo\n", "héllo\n", 0),
            ("-o 'é\\Bz'", "éz\n", "éz\n", 0),
            (
                "-o '\\w+'",
                "中文 e\u{0301} ١ a\u{200c}b a\u{203f}b 𐐀\n",
                "中文\ne\u{0301}\n١\na\u{200c}b\na\u{203f}b\n𐐀\n",
                0,
            ),
            ("-o '[\\w]+'", "héllo🦊wörld\n", "héllo\nwörld\n", 0),
            ("-o '\\W+'", "héllo🦊wörld\n", "🦊\n", 0),
            ("-o '[^\\w]+'", "héllo🦊wörld\n", "🦊\n", 0),
            ("-bo '\\b\\w+\\b'", "é 𐐀\n", "0:é\n3:𐐀\n", 0),
            ("-w h", "𐐀h h𐐀 e\u{0301}h h\u{0301}\n", "", 1),
            ("-w h", "🦊h🦊\n", "🦊h🦊\n", 0),
        ] {
            let script = format!("printf '%s' '{input}' | rg {args}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (code, expected, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn optimized_search_refuses_exhausted_budget_before_reporting_matches() {
        for pattern in [
            "hit",
            "[a-z]+:str",
            "(?i:hit)",
            "(hit|miss)$",
            r"\b\w+\b",
            "(?i:é)",
            r"\p{Greek}+",
            r"\P{Greek}+",
        ] {
            let parsed = parse_rx_branches(
                pattern,
                false,
                RxDialect::Rg {
                    flags: Default::default(),
                    dot_nul: false,
                    line_terminator: '\n',
                },
            )
            .unwrap();
            let rx = ZeroRegex::for_search(vec![parsed], false, false, false, false);
            let result = rx.scan_bounded(b"hit hit a:str", true, |_| None, |_, _, _| {
                panic!("an exhausted scan must not emit a match");
            });
            assert_eq!(result, None, "{pattern}");
        }
    }

    #[test]
    fn optimized_search_checks_the_budget_between_matches() {
        for pattern in [
            "hit",
            "[a-z]+:str",
            "[0-9]+",
            "(?i:hit)",
            r"\w+",
            r"\p{Greek}+",
            r"\P{Greek}+",
        ] {
            let parsed = parse_rx_branches(
                pattern,
                false,
                RxDialect::Rg {
                    flags: Default::default(),
                    dot_nul: false,
                    line_terminator: '\n',
                },
            )
            .unwrap();
            let rx = ZeroRegex::for_search(vec![parsed], false, false, false, false);
            let visited = std::cell::Cell::new(false);
            let result = rx.scan_bounded(
                "hit HIT hit a:str b:str 12 34 α β".as_bytes(),
                false,
                |_| (!visited.get()).then_some(()),
                |_, _, _| { assert!(!visited.replace(true)); true },
            );
            assert!(visited.get(), "{pattern}");
            assert_eq!(result, None, "{pattern}");
        }
    }

    #[test]
    fn ascii_literal_offsets_ignore_invalid_bytes_without_joining_adjacent_fragments() {
        let rx = super::ZeroRegex::new(vec!["aba".into()], false, true, false, false);
        let data = b"\xffab\xfeaba\x80ababa\xff";
        let mut spans = Vec::new();
        assert!(rx.scan(data, false, |a, b, _| {
            spans.push((a, b));
            true
        }));
        assert_eq!(spans, [(4, 7), (8, 11)]);
        let mut first = Vec::new();
        assert!(rx.scan(data, false, |a, b, _| {
            first.push((a, b));
            false
        }));
        assert_eq!(first, [(4, 7)]);
    }

    #[test]
    fn rg_presence_preserves_split_records_and_binary_chunk_detection() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (input, matches) in [
            (&b"no\r\nhi\nt\n"[..], false),
            (b"miss\nhit", true),
            (b"\xffhit\r\n", true),
            (b"hi\0t\n", false),
        ] {
            for split in 1..input.len() {
                let r = shell
                    .exec_with_stream(
                        "rg -qF hit",
                        [Ok(input[..split].to_vec()), Ok(input[split..].to_vec())].into_iter(),
                    )
                    .unwrap();
                assert_eq!(
                    (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                    (i32::from(!matches), "", "")
                );
            }
        }
        let r = shell
            .exec_with_stream(
                "rg -qF hit",
                [Ok(b"hit".to_vec()), Err("incomplete record".into())].into_iter(),
            )
            .unwrap();
        assert_ne!(r.exit_code, 0);
    }

    #[test]
    fn grep_presence_handles_binary_and_split_records_in_order() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        // Recorded published-command results for every split: -I checks NULs
        // in each complete input chunk before selecting a matching record.
        for (bytes, hit, selected_splits) in [
            (&b"skip\n\xffne\0edle\nmiss\n"[..], false, &[][..]),
            (&b"\xff\0skip\nneedle\n"[..], true, &[][..]),
            (&b"skip\nneedle\n\0later\n"[..], true, &[12][..]),
            (&b"skip\nnee\ndle"[..], false, &[][..]),
            (&b"skip\n\xffneedle"[..], true, &[][..]),
        ] {
            for split in 1..bytes.len() {
                for (cmd, expected) in [
                    ("grep -aq needle", hit),
                    ("grep -q needle", hit),
                    ("grep -Iq needle", selected_splits.contains(&split)),
                ] {
                    let r = shell
                        .exec_with_stream(
                            cmd,
                            [Ok(bytes[..split].to_vec()), Ok(bytes[split..].to_vec())].into_iter(),
                        )
                        .unwrap();
                    assert_eq!(
                        (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                        (i32::from(!expected), "", ""),
                        "{cmd}: {bytes:?} at {split}"
                    );
                }
            }
        }
    }

    #[test]
    fn grep_presence_keeps_split_literals_and_validates_records_in_order() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for input in ["λhit\nmiss\n", "miss\nhi\nt\n", "miss\nhit"] {
            let bytes = input.as_bytes();
            for split in 1..bytes.len() {
                for (flag, stdout) in [("-q", ""), ("-l", "(standard input)\n")] {
                    let r = shell
                        .exec_with_stream(
                            &format!("grep {flag} hit"),
                            [Ok(bytes[..split].to_vec()), Ok(bytes[split..].to_vec())].into_iter(),
                        )
                        .unwrap();
                    let hit = input.contains("hit");
                    assert_eq!(
                        (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                        (i32::from(!hit), if hit { stdout } else { "" }, ""),
                        "{input:?} split={split}"
                    );
                }
            }
        }
    }

    #[test]
    fn whole_word_literals_preserve_boundaries_and_overlapping_candidates() {
        for search in [
            RxSearch::Longest,
            RxSearch::BytewiseLongest,
            RxSearch::Rg {
                empty_pattern: false,
                binary_text: true,
                word_assertions: true,
            },
        ] {
            for pattern in ["ab", "K", "_", "@ @", "é", ""] {
                for fold in [false, true] {
                    let mut rx = ZeroRegex::new(vec![pattern.into()], fold, true, true, false);
                    rx.search = search;
                    let mut reference = rx.clone();
                    reference.literal = None;
                    reference.ascii_folded_literal = None;
                    for text in [
                        b"ab_AB ab!AB".as_slice(),
                        b"x@ @ @",
                        "éabK k Kſ é".as_bytes(),
                        b"_\0ab\xffAB_",
                        b"",
                    ] {
                        let spans = |rx: &ZeroRegex| {
                            let mut hits = Vec::new();
                            rx.scan(text, false, |s, e, _| {
                                hits.push((s, e));
                                true
                            });
                            hits
                        };
                        assert_eq!(spans(&rx), spans(&reference), "{pattern:?} {text:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn folded_literals_match_the_interpreter_at_original_byte_offsets() {
        for pattern in ["aA", "DoG", "K", "s", "a.b", "a+", "(a)", "aa|b", ""] {
            let rx = ZeroRegex::new(vec![pattern.into()], true, false, false, false);
            let mut reference = rx.clone();
            reference.ascii_folded_literal = None;
            for text in [
                b"aAaAa DOG dog".as_slice(),
                "İKſ é AA DOG".as_bytes(),
                b"aA\xffAa\0dOg",
                b"",
            ] {
                let spans = |matcher: &ZeroRegex| {
                    let mut hits = Vec::new();
                    matcher.scan(text, true, |s, e, caps| {
                        hits.push((s, e, caps.to_vec()));
                        true
                    });
                    hits
                };
                assert_eq!(spans(&rx), spans(&reference), "{pattern:?} {text:?}");
            }
        }
    }

    #[test]
    fn separated_runs_agree_with_vm_on_offsets_bounds_and_overlaps() {
        for pattern in [
            r"[0-9]+\.[0-9]+",
            "[0-9]{2,3}x[0-9]{1,3}?",
            "[a-z]{2}[0-9]{2}",
            "[a-z]+?_[a-z]+",
            "[a-z]+xx[a-z]+",
            "[ab]+[bc]+",
            "(?i)[a-z]+X[a-z]+",
            "[ab]+_[ab]*",
        ] {
            let parsed = parse_rx_branches(
                pattern,
                false,
                RxDialect::Rg {
                    flags: Default::default(),
                    dot_nul: false,
                    line_terminator: '\n',
                },
            )
            .unwrap();
            let mut rx = ZeroRegex::for_search(vec![parsed], false, false, false, false);
            for mode in [
                RxSearch::Longest,
                RxSearch::Rg {
                    empty_pattern: false,
                    binary_text: true,
                    word_assertions: true,
                },
            ] {
                rx.search = mode;
                let mut reference = rx.clone();
                reference.separated_runs = None;
                for text in [
                    b"012345x1234 1.2.3 123.456 9..7".as_slice(),
                    b"aa_bb_cc xxabc12 ab1xy99",
                    b"abxxabXab aaaxxxxx ab_",
                    "λ1234x7é abc22".as_bytes(),
                    b"a\xffb_aa\0abc99",
                ] {
                    let spans = |r: &ZeroRegex| {
                        let mut out = Vec::new();
                        r.scan(text, true, |s, e, _| {
                            out.push((s, e));
                            true
                        });
                        out
                    };
                    assert_eq!(spans(&rx), spans(&reference), "{pattern}");
                }
            }
        }
    }

    #[test]
    fn run_prefix_candidates_preserve_vm_results_and_captures() {
        for (pattern, accelerated) in [
            (r"[0-9]+(\.[0-9]+)+", true),
            (r"[0-9]{1,3}(\.[0-9]{1,2}?){2,3}?", true),
            ("[a-z]+(?:_[a-z]+)+Z", true),
            ("[0-9]{2}-[0-9]{2}-[0-9]{2}", true),
            ("[a-z]+(_[ab]+x)+?", true),
            ("[a-z]+(_[ab]+|X)+", false),
            ("[a-z]+(_[ab]+)?", false),
            ("[a-z]+(x[ab]+)+", false),
        ] {
            let parsed = parse_rx_branches(
                pattern,
                false,
                RxDialect::Rg {
                    flags: Default::default(),
                    dot_nul: false,
                    line_terminator: '\n',
                },
            )
            .unwrap();
            let mut rx = ZeroRegex::for_search(vec![parsed], false, false, false, false);
            assert_eq!(rx.separated_runs.is_some(), accelerated, "{pattern}");
            for mode in [
                RxSearch::Longest,
                RxSearch::Rg {
                    empty_pattern: false,
                    binary_text: true,
                    word_assertions: true,
                },
            ] {
                rx.search = mode;
                let mut vm = rx.clone();
                vm.separated_runs = None;
                for text in [
                    b"12345.67.890.13 12.3.4.5 12-34-56".as_slice(),
                    b"aa_bbZ xx_abx_abx aa_bcx a_bb_ccZ",
                    "λ543.21.0é".as_bytes(),
                    b"12.\xff34.5.6\0",
                ] {
                    let spans = |r: &ZeroRegex| {
                        let mut out = Vec::new();
                        r.scan(text, true, |s, e, c| {
                            out.push((s, e, c.to_vec()));
                            true
                        });
                        out
                    };
                    assert_eq!(spans(&rx), spans(&vm), "{pattern}");
                }
            }
        }
    }

    #[test]
    fn identifier_candidates_match_vm_for_start_bytes_and_optional_tails() {
        for pattern in [
            r"[a-z_][a-z_0-9]*\(",
            r"[a-z_][a-z_0-9]*\.[a-z_][a-z_0-9]*",
            r"[a-z_][a-z_0-9]*\.[a-z_][a-z_0-9]*\(",
            r"[a-z]+\.[a-z]+\(",
            "[a-z]+:[ab]+a",
            "[0-9]+:[a-z]+?!",
            "[a-z][a-z0-9]*(_[a-z]+)+",
            "[0-9]+:[a-z][a-z0-9]*",
            "[a-z][ab]*x",
            "[a-z]*x",
            "[a-z][a-z0-9]*?[a-z]",
            "[a-z][a-z0-9]*[0-9]",
            "[0-9]{2}:[a-z][a-z0-9]*?",
        ] {
            let parsed = parse_rx_branches(
                pattern,
                false,
                RxDialect::Rg {
                    flags: Default::default(),
                    dot_nul: false,
                    line_terminator: '\n',
                },
            )
            .unwrap();
            let mut rx = ZeroRegex::for_search(vec![parsed], false, false, false, false);
            for mode in [
                RxSearch::Longest,
                RxSearch::Rg {
                    empty_pattern: false,
                    binary_text: true,
                    word_assertions: true,
                },
            ] {
                rx.search = mode;
                let mut vm = rx.clone();
                vm.separated_runs = None;
                vm.class_run = None;
                for text in [
                    b"123foo2.bar3.baz 123( 99a2( 12:a23 12:2a 9_b2__c 7foo.bar4( a.b.c( 12:ababa!"
                        .as_slice(),
                    b"abx abcx .a.b 09.a1 9_9.__0",
                    "λ0foo(é123.abc __42.x0".as_bytes(),
                    b"a1.\xff2b.a9\0",
                ] {
                    let spans = |r: &ZeroRegex| {
                        let mut out = Vec::new();
                        r.scan(text, true, |s, e, c| {
                            out.push((s, e, c.to_vec()));
                            true
                        });
                        out
                    };
                    assert_eq!(spans(&rx), spans(&vm), "{pattern}");
                }
            }
        }
    }

    #[test]
    fn padded_separators_preserve_bounds_whitespace_and_captures() {
        for (pattern, fast) in [
            (r"[a-z]+\s*=\s*[0-9]+", true),
            ("[a-z]+ *= *[0-9]+", true),
            (r"[a-z]+[ \t]{1,2}==[ \t]?[0-9]{1,3}?", true),
            ("[a-z]+( *= *[0-9]+)+", true),
            ("[ab]+a*= *[0-9]+", false),
            ("[a-z]+ *= *[ 0-9]+", false),
            ("[a-z]+ *=+[0-9]+", false),
            ("[ab]+_=[0-9]+", true),
        ] {
            let parsed = parse_rx_branches(
                pattern,
                false,
                RxDialect::Rg {
                    flags: Default::default(),
                    dot_nul: false,
                    line_terminator: '\n',
                },
            )
            .unwrap();
            let mut rx = ZeroRegex::for_search(vec![parsed], false, false, false, false);
            assert_eq!(rx.separated_runs.is_some(), fast, "{pattern}");
            for mode in [
                RxSearch::Longest,
                RxSearch::Rg {
                    empty_pattern: false,
                    binary_text: true,
                    word_assertions: true,
                },
            ] {
                rx.search = mode;
                let mut reference = rx.clone();
                reference.separated_runs = None;
                for text in [
                    b"a=001 ab   = 12345= 7 x \t==\t9876 z    == 12".as_slice(),
                    b"a \n=\r12 x=b==  9 _=8 aa_=7 a =\xff0",
                    "λab = 1éa\u{a0}=3".as_bytes(),
                ] {
                    let spans = |r: &ZeroRegex| {
                        let mut out = Vec::new();
                        r.scan(text, true, |s, e, c| {
                            out.push((s, e, c.to_vec()));
                            true
                        });
                        out
                    };
                    assert_eq!(spans(&rx), spans(&reference), "{pattern}");
                }
            }
        }
    }

    #[test]
    fn literal_operands_preserve_alternative_order_and_capture_spans() {
        for (pattern, fast) in [
            (r"[a-z]+\s*:\s*str", true),
            (r"[a-z]+\s*:\s*(str|s|int)", true),
            (r"\b[a-z]+\s*:\s*str\b", true),
            (r"\B[a-z]+\s*:\s*str", true),
            (r"[a-z]+\s*:\s*str(ing)?", true),
            (r"\b[a-z]+:[0-9]+", true),
            ("[a-z]+:(s|str)+r?", true),
            ("[a-z]+: {1,2}(bool|int){2}", true),
            ("[a-z]+(: *str)+", true),
            ("[a-z]+s*:str", false),
            ("[a-z]+:s*(str|int)", false),
            ("[a-z]+: *(|int)", false),
        ] {
            let parsed = parse_rx_branches(
                pattern,
                false,
                RxDialect::Rg {
                    flags: Default::default(),
                    dot_nul: false,
                    line_terminator: '\n',
                },
            )
            .unwrap();
            let mut rx = ZeroRegex::for_search(vec![parsed], false, false, false, false);
            assert_eq!(rx.separated_runs.is_some(), fast, "{pattern}");
            for mode in [
                RxSearch::Longest,
                RxSearch::Rg {
                    empty_pattern: false,
                    binary_text: true,
                    word_assertions: true,
                },
            ] {
                rx.search = mode;
                let mut vm = rx.clone();
                vm.separated_runs = None;
                for text in [
                    b"z:str:str a :  intbool ab:\tstr a:    int xy:strstrr 0ab: string x:123"
                        .as_slice(),
                    b"as:str a:ssstr foo: str\xffbar:\nint",
                    "λfoo: stréabc:int".as_bytes(),
                ] {
                    let spans = |r: &ZeroRegex| {
                        let mut out = Vec::new();
                        r.scan(text, true, |s, e, c| {
                            out.push((s, e, c.to_vec()));
                            true
                        });
                        out
                    };
                    assert_eq!(spans(&rx), spans(&vm), "{pattern}");
                }
            }
        }
    }

    #[test]
    fn ascii_class_runs_preserve_greediness_offsets_and_longest_matches() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (cmd, expected) in [
            ("rg -bo '[0-9]{2,3}'", "2:123\n5:45\n10:67\n"),
            ("rg -bo '[0-9]{2,3}?'", "2:12\n4:34\n10:67\n"),
            ("grep -Ebo '[0-9]{2}'", "2:12\n4:34\n10:67\n"),
            ("rg -bo -r '$1' '[0-9]{2}(x)'", "10:x\n"),
            ("rg -bow '[0-9]{2,5}'", ""),
            ("rg -bow 'λ[0-9]{2,5}'", "0:λ12345\n"),
        ] {
            let r = shell
                .exec_with_stream(cmd, [Ok("λ12345 é67x".as_bytes().to_vec())].into_iter())
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (i32::from(expected.is_empty()), expected, ""),
                "{cmd}"
            );
        }
    }

    #[test]
    fn grouped_and_interior_literals_keep_capture_spans_and_empty_branches() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (cmd, expected) in [
            (r"rg -bo -r '$1' '((ab)|abc)'", "2:ab\n7:ab\n"),
            (r"rg -bo -r '$1' '[x ](ab|abc)'", "1:ab\n5:ab\n"),
            ("rg -bo '^ *x(ab|abc)'", "0: xab\n"),
            ("grep -Eo '(ab|abc)'", "abc\nab\n"),
            ("rg -c '((z|)|foo)'", "2\n"),
            (r"rg -c -e 'abc' -e '[z]*\b'", "2\n"),
        ] {
            let r = shell
                .exec_with_stream(cmd, [Ok(b" xabc  ab\nzzz\n".to_vec())].into_iter())
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{cmd}"
            );
        }
    }

    #[test]
    fn grep_and_rg_prefixes_preserve_record_boundaries_and_match_order() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (cmd, expected) in [
            ("grep -Eio 'do|dog'", "Dog\ndog\nDO\n"),
            (r"rg -io '\bdo|\bdog'", "Do\nDO\n"),
            (r"rg -io '\Bdo|^missing'", "do\n"),
            ("rg -x -e Dog -e DO", "DO\n"),
            ("grep -Eio 'x?|Dog'", "Dog\ndog\n"),
        ] {
            let r = shell
                .exec_with_stream(cmd, [Ok(b"Dog hotdog\nDO\n".to_vec())].into_iter())
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{cmd}"
            );
        }
    }

    #[test]
    fn rg_folded_candidates_keep_original_capture_text_and_scoped_case() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let r = shell
            .exec_with_stream(
                "rg -i -bo -r '$1!' 'aa(?-i:(B))|zz'",
                [Ok("λAAAb aaB aab ZZ".as_bytes().to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "7:B!\n14:!\n", "")
        );
    }

    #[test]
    fn rg_candidate_positions_keep_overlaps_captures_and_offsets() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let input = "λaaab aab bb ab abx xab".as_bytes();
        for (cmd, expected) in [
            ("rg -bo 'aab|ab'", "3:aab\n7:aab\n14:ab\n17:ab\n22:ab\n"),
            ("rg -bo -r '$1!' 'aa(b)|zz'", "3:b!\n6:b!\n"),
            ("rg -bow 'ab|bb'", "11:bb\n14:ab\n"),
            ("rg -bo 'abx|ab'", "4:ab\n8:ab\n14:ab\n17:abx\n22:ab\n"),
        ] {
            let r = shell
                .exec_with_stream(cmd, [Ok(input.to_vec())].into_iter())
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{cmd}"
            );
        }
    }

    #[test]
    fn required_literals_preserve_alternatives_and_optional_matches() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let input = "nothing\nλTODO\nfiXme\nFIXME!\nbar\nend\nfrom typing import List\n".as_bytes();
        for (pattern, expected) in [
            ("TODO|FIXME", "2:λTODO\n4:FIXME!\n"),
            ("TODO|(?i:fixme)", "2:λTODO\n3:fiXme\n4:FIXME!\n"),
            ("TODO|foo?bar|bar", "2:λTODO\n5:bar\n"),
            ("TODO|x?end", "2:λTODO\n6:end\n"),
            (
                "from typing import (Any|List)",
                "7:from typing import List\n",
            ),
        ] {
            for split in 1..input.len() {
                let chunks = [Ok(input[..split].to_vec()), Ok(input[split..].to_vec())];
                let result = shell
                    .exec_with_stream(&format!("rg -n '{pattern}'"), chunks.into_iter())
                    .unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, expected, ""),
                    "{pattern} split {split}"
                );
            }
        }
    }

    #[test]
    fn rg_negative_chunks_keep_record_numbers_offsets_and_partial_matches() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let input = "skip\n\nhit\nskip\nλ\nhit".as_bytes();
        for split in 0..=input.len() {
            for script in ["rg -n -b 'hit'", "rg -n -b '^hit$'"] {
                let chunks = [Ok(input[..split].to_vec()), Ok(input[split..].to_vec())];
                let result = shell
                    .exec_with_stream(
                        script,
                        chunks
                            .into_iter()
                            .filter(|chunk| chunk.as_ref().is_ok_and(|v| !v.is_empty())),
                    )
                    .unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, "3:6:hit\n6:18:hit\n", ""),
                    "{script} at byte {split}"
                );
            }
        }
    }

    #[test]
    fn rg_confirms_candidate_records_across_reads() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (pattern, data, status) in [
            (
                "from (Any|List)$",
                b"no\nfrom Else\r\nfrom Any\r\n".as_slice(),
                0,
            ),
            ("from (Any|List)$", b"no\nfrom\n Any\nfrom Any!\n", 1),
            (r"\b[a-z]+\s*:\s*str\b", b"no\nword:strx\na : str\n", 0),
            (r"\b[a-z]+\s*:\s*str\b", b"no\na:\nstr\n", 1),
        ] {
            for split in 1..data.len() {
                let parts = [Ok(data[..split].to_vec()), Ok(data[split..].to_vec())];
                let result = shell
                    .exec_with_stream(&format!("rg --crlf -l '{pattern}'"), parts.into_iter())
                    .unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (status, if status == 0 { "<stdin>\n" } else { "" }, ""),
                    "{pattern} at {split}"
                );
            }
        }
    }

    #[test]
    fn quiet_and_filename_searches_stop_at_the_decisive_chunk() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (script, expected, status) in [
            ("grep -q hit", "", 0),
            ("grep -l hit", "(standard input)\n", 0),
            ("grep -L hit", "", 0),
            ("rg -q hit", "", 0),
            ("rg -l hit", "<stdin>\n", 0),
            ("rg --files-without-match hit", "", 1),
        ] {
            let chunks = [
                Ok(b"no\nhi".to_vec()),
                Ok(b"t\nignored\n".to_vec()),
                Err("read beyond the match".into()),
            ];
            let result = shell.exec_with_stream(script, chunks.into_iter()).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (status, expected, ""),
                "{script}"
            );
        }
        for (script, first, expected) in [
            ("rg -q hit; cat", b"hit\0rest".as_slice(), "later"),
            ("grep -qv other; cat", b"hit\nrest", "later"),
            ("grep -qI hit; cat", b"bad\0record\n", "later"),
            ("rg -q --crlf '^hit$'; cat", b"hit\r\n", "later"),
        ] {
            let chunks = [Ok(first.to_vec()), Ok(b"later".to_vec())];
            let result = shell.exec_with_stream(script, chunks.into_iter()).unwrap();
            assert_eq!(
                (result.stdout.as_str(), result.stderr.as_str()),
                (expected, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn rg_pattern_files_and_stdin_use_strict_utf8_and_preserve_blank_patterns() {
        let (mut shell, memory) = crate::shell::Shell::with_memory_fs();
        let fs = memory.fuse();
        write_file(&fs, "/rows", b"alpha\nbeta\n").unwrap();
        for (bytes, output, code) in [
            (b"".as_slice(), "", 1),
            (b"\n", "alpha\nbeta\n", 0),
            (b"none\n\n", "alpha\nbeta\n", 0),
            ("\u{feff}alpha\r".as_bytes(), "alpha\n", 0),
            (b"\xff", "", 2),
        ] {
            write_file(&fs, "/patterns", bytes).unwrap();
            for file in ["/patterns", "-"] {
                let r = shell
                    .exec_with_stream(
                        &format!("rg -f {file} /rows"),
                        std::iter::once(Ok(bytes.to_vec())),
                    )
                    .unwrap();
                assert_eq!(
                    (r.exit_code, r.stdout.as_str()),
                    (code, output),
                    "{file}: {bytes:?}"
                );
                assert_eq!(
                    r.stderr,
                    if code == 2 {
                        format!("rg: pattern file '{file}' is not UTF-8\n")
                    } else {
                        String::new()
                    }
                );
            }
        }
    }

    #[test]
    fn rg_rejects_nul_patterns_in_the_bounded_matcher_before_opening_targets() {
        let (mut shell, memory) = crate::shell::Shell::with_memory_fs();
        let fs = memory.fuse();
        write_file(&fs, "/lit", b"a\0b").unwrap();
        write_file(&fs, "/expr", b"a.\0b").unwrap();
        write_file(&fs, "/rows", b"a\0b\n").unwrap();
        for (args, expected) in [
            (
                "-f /lit",
                "bounded regex unsupported: rg literal patterns require non-NUL Unicode scalars for UTF-8",
            ),
            (
                "-f /expr",
                "unsupported ERE profile at 2: expected non-NUL Unicode scalars",
            ),
            (
                "-F -f /expr",
                "bounded regex unsupported: rg literal patterns require non-NUL Unicode scalars for UTF-8",
            ),
        ] {
            let result = shell.exec(&format!("rg {args} /absent")).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr),
                (2, format!("rg: {expected}\n"))
            );
            let quiet = shell
                .exec(&format!("rg --no-messages {args} /absent"))
                .unwrap();
            assert_eq!((quiet.exit_code, quiet.stderr.as_str()), (2, ""));
        }
        assert_eq!(shell.exec("rg -a -f /lit /rows").unwrap().stdout, "a\0b\n");
    }

    #[test]
    fn unit_is_known_command_and_which_parity() {
        assert!(is_known_command("op"));
        assert!(is_known_command("gh"));
        assert!(is_known_command("sqlite3"));
        assert!(is_known_command("bzip2"));
        assert!(is_known_command("xz"));
        assert!(is_known_command("zstd"));
        assert!(!is_known_command("definitely_not_a_cmd"));

        let vfs = MemoryVfs::new().fuse();
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let which_out = try_run_search_command(
            "which",
            &args(&["op", "gh", "sqlite3"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            },
        )
        .unwrap();
        assert_eq!(which_out.exit_code, 0);
        assert_eq!(which_out.stdout, "/bin/op\n/bin/gh\n/bin/sqlite3\n");
    }

    #[test]
    fn rg_resolves_parent_after_following_the_operand_symlink() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/work/real/child").unwrap();
        write_file(&fs, "/work/real/needle", b"target\n").unwrap();
        write_file(&fs, "/work/needle", b"decoy\n").unwrap();
        run_fuse_future(symlink_fuse_path(
            &fs,
            b"real/child",
            b"/work/alias",
            &Default::default(),
        ))
        .unwrap();
        let result = try_run_search_command(
            "rg",
            &args(&["target", "alias/../needle"]),
            "",
            &mut "/work".to_owned(),
            &mut BTreeMap::new(),
            &fs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "target\n", "")
        );
    }

    #[test]
    fn discovered_ignore_files_use_the_resolved_search_parent() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/work/real/child").unwrap();
        write_file(&fs, "/work/real/tree/drop", b"").unwrap();
        write_file(&fs, "/work/real/tree/keep", b"").unwrap();
        write_file(&fs, "/work/real/.ignore", b"/tree/drop\n").unwrap();
        run_fuse_future(symlink_fuse_path(
            &fs,
            b"real/child",
            b"/work/alias",
            &Default::default(),
        ))
        .unwrap();
        for (command, argv) in [
            ("rg", vec!["--files", "alias/../tree"]),
            ("fd", vec!["-tf", ".", "alias/../tree"]),
        ] {
            let result = try_run_search_command(
                command,
                &args(&argv),
                "",
                &mut "/work".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "alias/../tree/keep\n", ""),
                "{command}"
            );
        }
    }

    #[test]
    fn fd_ignore_rules_keep_their_base_and_source_priority() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/work/.git").unwrap();
        mkdir(&fs, "/work/sub").unwrap();
        for (path, data) in [
            (".fdignore", "!sub/pinned\n/local\n"),
            ("sub/.gitignore", "pinned\nignored\n"),
            ("rules", "sub/drop\n"),
            ("local", ""),
            ("sub/local", ""),
            ("sub/pinned", ""),
            ("sub/ignored", ""),
            ("sub/drop", ""),
        ] {
            write_file(&fs, &format!("/work/{path}"), data.as_bytes()).unwrap();
        }
        for (flags, stdout) in [
            ("-tf", "rules\nsub/local\nsub/pinned\n"),
            ("-Itf", "local\nrules\nsub/ignored\nsub/local\nsub/pinned\n"),
        ] {
            let r = try_run_search_command(
                "fd",
                &args(&[flags, "--ignore-file", "rules"]),
                "",
                &mut "/work".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, stdout, ""),
                "{flags}"
            );
        }
    }

    #[test]
    fn fd_counted_unrestricted_profile() {
        let fs = MemoryVfs::new().fuse();
        for dir in ["/work/src", "/work/blocked"] {
            mkdir(&fs, dir).unwrap();
        }
        for (path, data) in [
            (".ignore", "*.tmp\nblocked/\n"),
            ("keep.tmp", ""),
            ("src/.ignore", "!keep.tmp\n"),
            ("src/keep.tmp", ""),
            ("blocked/secret", ""),
            (".hidden", ""),
        ] {
            write_file(&fs, &format!("/work/{path}"), data.as_bytes()).unwrap();
        }
        let visible = "blocked/secret\nkeep.tmp\nsrc/keep.tmp\n";
        let all = ".hidden\n.ignore\nblocked/secret\nkeep.tmp\nsrc/.ignore\nsrc/keep.tmp\n";
        for (flags, expected) in [
            ("", "src/keep.tmp\n"),
            ("-u", visible),
            ("--unrestricted", visible),
            ("-uu", all),
            ("-u -u", all),
            ("--unrestricted --unrestricted", all),
            ("-u --unrestricted", all),
            ("--unrestricted -u", all),
            ("-uuu", all),
            ("-H -u", all),
            ("-I", visible),
            ("--no-ignore", visible),
            ("-uu --no-hidden", "src/keep.tmp\n"),
            ("-uu --ignore", "src/keep.tmp\n"),
            (
                "-H -uu --ignore",
                ".hidden\n.ignore\nsrc/.ignore\nsrc/keep.tmp\n",
            ),
            ("-I -uu --no-hidden", visible),
            ("--no-hidden -uu", all),
            ("--ignore -u", visible),
            ("-u --ignore -u", visible),
            (
                "-uu -E blocked",
                ".hidden\n.ignore\nkeep.tmp\nsrc/.ignore\nsrc/keep.tmp\n",
            ),
        ] {
            let mut opts: Vec<&str> = flags.split_whitespace().collect();
            opts.extend(["-t", "f"]);
            let r = try_run_search_command(
                "fd",
                &args(&opts),
                "",
                &mut "/work".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{flags}"
            );
        }
    }

    #[test]
    fn fd_gitignore_outside_repositories_is_opt_in() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/work/sub").unwrap();
        write_file(&fs, "/work/sub/.gitignore", b"needle\n").unwrap();
        write_file(&fs, "/work/sub/needle", b"").unwrap();
        for (marker, opts, expected) in [
            (false, vec!["needle", "sub"], "sub/needle\n"),
            (false, vec!["--no-require-git", "needle", "sub"], ""),
            (true, vec!["--no-ignore-parent", "needle", "sub"], ""),
        ] {
            if marker {
                write_file(&fs, "/work/.git", b"gitdir: elsewhere\n").unwrap();
            }
            let r = try_run_search_command(
                "fd",
                &args(&opts),
                "",
                &mut "/work".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{opts:?}"
            );
        }
    }

    #[test]
    fn fd_bad_nested_rule_stops_only_that_root() {
        let fs = MemoryVfs::new().fuse();
        for dir in ["/w/a", "/w/b", "/w/c", "/v"] {
            mkdir(&fs, dir).unwrap();
        }
        for path in ["/w/a/good", "/w/b/bad", "/w/c/later", "/v/second"] {
            write_file(&fs, path, b"").unwrap();
        }
        write_file(&fs, "/w/b/.ignore", b"x{").unwrap();
        let r = try_run_search_command(
            "fd",
            &args(&["-tf", "", ".", "/v"]),
            "",
            &mut "/w".to_owned(),
            &mut BTreeMap::new(),
            &fs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                1,
                "a/good\n/v/second\n",
                "fd: invalid glob: unclosed glob brace\n"
            )
        );
    }

    #[test]
    fn fd_ignore_read_errors_report_the_file_and_preserve_preceding_matches() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/work/z").unwrap();
        for path in ["a", "z/a", "z/.ignore"] {
            write_file(&fs, &format!("/work/{path}"), b"").unwrap();
        }
        run_fuse_future(setattr_fuse_path(
            &fs,
            "/work/z/.ignore".as_bytes(),
            &FuseAttributes {
                mode: Some(0),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        for (opts, stdout, stderr) in [
            (
                vec!["-tf"],
                "a\n",
                "fd: EACCES: permission denied, readFile '/work/z/.ignore'\n",
            ),
            (
                vec!["--ignore-file", "absent"],
                "",
                "fd: ENOENT: no such file or directory, readFile '/work/absent'\n",
            ),
            (
                vec!["--ignore-file", "z"],
                "",
                "fd: EISDIR: illegal operation on a directory, readFile '/work/z'\n",
            ),
        ] {
            let r = try_run_search_command(
                "fd",
                &args(&opts),
                "",
                &mut "/work".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (1, stdout, stderr)
            );
        }
    }

    #[test]
    fn fd_compiles_patterns_in_the_last_selected_mode_and_matches_absolute_paths() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/w/b").unwrap();
        for name in ["AÄ.txt", "aä.txt", "a.X", "b/a.x", "b/b.x"] {
            write_file(&fs, &format!("/w/{name}"), b"").unwrap();
        }
        for (argv, stdout, stderr) in [
            (vec!["-gp", "*.x"], "", ""),
            (vec!["-gp", "**/*.x"], "a.X\nb/a.x\nb/b.x\n", ""),
            (vec!["-gp", "b/{a,b}.x"], "", ""),
            (vec!["-gp", "/w/b/{a,b}.x"], "b/a.x\nb/b.x\n", ""),
            (vec!["-Fg", "*.X"], "a.X\n", ""),
            (vec!["-gF", "*.X"], "", ""),
            (vec!["-F", "ä"], "AÄ.txt\naä.txt\n", ""),
            (vec!["-F", "Ä"], "AÄ.txt\n", ""),
            (vec!["(?i)A.X"], "a.X\nb/a.x\n", ""),
            (vec!["(?-i)a.x"], "b/a.x\n", ""),
            (vec!["(?=a)"], "AÄ.txt\na.X\naä.txt\nb/a.x\n", ""),
            (vec!["["], "", "fd: unterminated bracket expression\n"),
            (
                vec!["-g", "["],
                "",
                "fd: invalid glob: unclosed glob character class\n",
            ),
        ] {
            let r = try_run_search_command(
                "fd",
                &args(&argv),
                "",
                &mut "/w".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (i32::from(!stderr.is_empty()), stdout, stderr),
                "{argv:?}"
            );
        }
    }

    #[test]
    fn fd_glob_classes_preserve_literal_backslashes_and_portable_diagnostics() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/w").unwrap();
        for name in [r"\", "n", "z"] {
            write_file(&fs, &format!("/w/{name}"), b"").unwrap();
        }
        for (pattern, stdout, stderr) in [
            (r"[\n]", "\\\nn\n", ""),
            (r"[^\]", "n\nz\n", ""),
            ("^?a[z-a]", "", "fd: invalid ERE at 8: descending range\n"),
            (
                "[a-[]",
                "",
                "fd: invalid ERE at 4: nonliteral range endpoint\n",
            ),
            (
                "[ü]",
                "",
                "fd: unsupported ERE profile at 1: only non-NUL ASCII in the C/POSIX profile\n",
            ),
            (
                "**é",
                "",
                "fd: unsupported ERE profile at 0: only non-NUL ASCII in the C/POSIX profile\n",
            ),
            (
                "[[:digit:]]",
                "",
                "fd: invalid ERE at 1: unclosed bracket expression\n",
            ),
            (
                "[[:madeup:]]",
                "",
                "fd: invalid ERE at 2: unknown character class\n",
            ),
            (
                "[[.a.]]",
                "",
                "fd: unsupported ERE profile at 2: collating or equivalence element\n",
            ),
        ] {
            let r = try_run_search_command(
                "fd",
                &args(&["-Ig", pattern]),
                "",
                &mut "/w".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (i32::from(!stderr.is_empty()), stdout, stderr),
                "{pattern}"
            );
        }
    }

    #[test]
    fn fd_exclude_globs_match_components_directories_and_alternatives() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/work/sub/deep").unwrap();
        for name in ["keep", "sub/item.txt", "sub/deep/item.log"] {
            write_file(&fs, &format!("/work/{name}"), b"").unwrap();
        }
        for (glob, stdout, stderr) in [
            ("sub/*.{txt,log}", "keep\nsub/deep/item.log\n", ""),
            ("/sub/**/item.[lt]*", "keep\n", ""),
            ("keep/", "keep\nsub/deep/item.log\nsub/item.txt\n", ""),
            ("sub/deep/", "keep\nsub/item.txt\n", ""),
            ("a{", "", "fd: invalid glob: unclosed glob brace\n"),
        ] {
            let r = try_run_search_command(
                "fd",
                &args(&["-Itf", "-E", glob]),
                "",
                &mut "/work".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (r.stdout.as_str(), r.stderr.as_str(), r.exit_code),
                (stdout, stderr, i32::from(!stderr.is_empty())),
                "{glob}"
            );
        }
    }

    #[test]
    fn fd_limits_results_in_javascript_filename_order() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/work").unwrap();
        for file in ["\u{e000}", "😀"] {
            write_file(&fs, &format!("/work/{file}"), b"").unwrap();
        }
        let result = try_run_search_command(
            "fd",
            &args(&["-1"]),
            "",
            &mut "/work".to_owned(),
            &mut BTreeMap::new(),
            &fs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(result.stdout, "😀\n");
    }

    #[test]
    fn fd_aliases_share_operand_parsing_and_validate_flags_before_help() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/w").unwrap();
        for name in ["a.txt", "b.c"] {
            write_file(&fs, &format!("/w/{name}"), b"").unwrap();
        }
        for (argv, stdout, error) in [
            (vec!["--one"], "a.txt\n", ""),
            (vec!["--format="], "\n\n", ""),
            (vec!["-S", "bad", "-V"], "fd (safe-bash)\n", ""),
            (
                vec!["--threads", "1"],
                "",
                "unrecognized option '--threads'",
            ),
            (vec!["--help", "-j"], "", "unrecognized option '--j'"),
            (
                vec!["--unknown="],
                "",
                "option --unknown does not take a value",
            ),
            (
                vec!["--change-older-than", "@0"],
                "",
                "unrecognized option '--change-older-than'",
            ),
            (vec!["-tc"], "", "invalid file type 'c'"),
            (vec!["-t", " f "], "", "invalid file type ' f '"),
            (vec!["--max-depth=4294967296"], "a.txt\nb.c\n", ""),
            (
                vec!["--max-depth=9007199254740992"],
                "",
                "invalid count '9007199254740992'",
            ),
            (vec!["-d=2"], "", "invalid count '=2'"),
            (vec!["-e"], "", "option --extension requires a value"),
        ] {
            let r = try_run_search_command(
                "fd",
                &args(&argv),
                "",
                &mut "/w".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            let stderr = if error.is_empty() {
                String::new()
            } else {
                format!("fd: {error}\n")
            };
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr),
                (if error.is_empty() { 0 } else { 2 }, stdout, stderr),
                "{argv:?}"
            );
        }
    }

    #[test]
    fn fd_keeps_explicit_root_spelling_and_always_marks_directories() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/w/d_").unwrap();
        write_file(&fs, "/w/d_/a", b"").unwrap();
        for (opts, stdout) in [
            (vec!["--strip-cwd-prefix", "", "./d_"], "./d_/a\n"),
            (vec!["-0", "--strip-cwd-prefix", "", "./d_"], "./d_/a\0"),
            (vec!["--format={}", "", "d_//"], "d_//a\n"),
            (vec!["--path-separator=_"], "d__\nd__a\n"),
        ] {
            let r = try_run_search_command(
                "fd",
                &args(&opts),
                "",
                &mut "/w".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!((r.exit_code, r.stdout.as_str()), (0, stdout), "{opts:?}");
        }
    }

    #[test]
    fn fd_size_units_do_not_depend_on_pointer_width() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/work").unwrap();
        write_file(&fs, "/work/needle", &[0; 1024]).unwrap();
        for (spec, code, output) in [
            ("1KiB", 0, "needle\n"),
            ("1KB", 0, ""),
            ("-1TB", 0, "needle\n"),
            ("+1Ti", 0, ""),
            ("-18446744073709551616B", 0, "needle\n"),
            ("1024", 2, ""),
            (" 1kib", 2, ""),
        ] {
            let result = try_run_search_command(
                "fd",
                &args(&["-S", spec, "needle"]),
                "",
                &mut "/work".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str()),
                (code, output),
                "{spec}: {}",
                result.stderr
            );
        }
    }

    #[test]
    fn fd_compares_modification_times_at_exclusive_cutoffs() {
        let fs = MemoryVfs::new().fuse();
        mkdir(&fs, "/work").unwrap();
        write_file(&fs, "/work/needle", b"").unwrap();
        run_fuse_future(setattr_fuse_path(
            &fs,
            "/work/needle".as_bytes(),
            &FuseAttributes {
                mtime_ns: Some(1000 * 1_000_000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        for (flag, spec, code, output) in [
            ("--changed-before", "@1", 0, ""),
            ("--changed-within", "@1", 0, ""),
            ("--changed-before", "@1.001", 0, "needle\n"),
            ("--changed-within", "@-0.5", 0, "needle\n"),
            (
                "--changed-before",
                "1970-01-01T01:00:01.001+01:00",
                0,
                "needle\n",
            ),
            ("--changed-before", "999999999999999999999999weeks", 0, ""),
            ("--changed-before", "1.25 MS", 0, "needle\n"),
            ("--changed-before", "1hrs", 2, ""),
        ] {
            let result = try_run_search_command(
                "fd",
                &args(&[flag, spec, "needle"]),
                "",
                &mut "/work".to_owned(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str()),
                (code, output),
                "{flag} {spec}: {}",
                result.stderr
            );
        }
    }

    #[test]
    fn fd_follow_skips_active_directory_cycles_and_keeps_independent_aliases() {
        let fs = MemoryVfs::new().fuse();
        write_file(&fs, "/work/tree/file", b"ok").unwrap();
        run_fuse_future(symlink_fuse_path(
            &fs,
            "tree".as_bytes(),
            "/work/alias".as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(
            &fs,
            "..".as_bytes(),
            "/work/tree/back".as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(
            &fs,
            ".".as_bytes(),
            "/work/tree/self".as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for (argv, expected) in [
            (vec!["-LI", "-d4"], "alias/\nalias/file\ntree/\ntree/file\n"),
            (vec!["-I", "-tl"], "alias\ntree/back\ntree/self\n"),
            (vec!["-I", "-tf", ".", "alias"], "alias/file\n"),
        ] {
            let r = try_run_search_command(
                "fd",
                &args(&argv),
                "",
                &mut "/work".into(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |_, _, _, _| unreachable!(),
            )
            .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, "")
            );
        }
    }

    #[test]
    fn find_execdir_batches_by_parent_and_isolates_child_state() {
        let fs = MemoryVfs::new().fuse();
        for path in ["/work/a/one", "/work/a/two", "/work/b/one"] {
            write_file(&fs, path, b"").unwrap();
        }
        for terminator in [";", "+"] {
            let mut cwd = "/work".to_owned();
            let mut env = BTreeMap::from([("MARK".to_owned(), "parent".to_owned())]);
            let mut calls = Vec::new();
            let result = try_run_search_command(
                "find",
                &args(&[
                    "a/../a", "b", "-type", "f", "-execdir", "process", "{}", terminator,
                ]),
                "",
                &mut cwd,
                &mut env,
                &fs,
                &ExecutionBudget::default(),
                |argv, _, cwd, env| {
                    assert_eq!(env["MARK"], "parent");
                    calls.push((cwd.clone(), argv[1..].to_vec()));
                    *cwd = "/".into();
                    env.insert("MARK".into(), "child".into());
                    BuiltinOutcome { stdout: String::new(), stderr: String::new(), exit_code: 0 }
                },
            )
            .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let expected = if terminator == "+" {
                vec![
                    ("/work/a".into(), args(&["./one", "./two"])),
                    ("/work/b".into(), args(&["./one"])),
                ]
            } else {
                vec![
                    ("/work/a".into(), args(&["./one"])),
                    ("/work/a".into(), args(&["./two"])),
                    ("/work/b".into(), args(&["./one"])),
                ]
            };
            assert_eq!(calls, expected);
            assert_eq!(cwd, "/work");
            assert_eq!(env["MARK"], "parent");
        }
    }

    #[test]
    fn find_flushes_exec_batches_at_the_path_count_and_byte_boundaries() {
        let fs = MemoryVfs::new().fuse();
        for (path, count, first) in [
            ("a".to_owned(), 1001, 1000),
            ("é".repeat(63) + "x", 513, 512),
        ] {
            write_file(&fs, &format!("/{path}"), b"").unwrap();
            let mut words = vec![path; count];
            words.extend(args(&["-exec", "process", "{}", "+"]));
            let mut batches = Vec::new();
            let result = try_run_search_command(
                "find",
                &words,
                "",
                &mut "/".into(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |argv, _, _, _| {
                    batches.push(argv.len() - 1);
                    BuiltinOutcome {
                        stdout: format!("{}\n", argv.len() - 1),
                        stderr: String::new(),
                        exit_code: i32::from(batches.len() == 1),
                    }
                },
            )
            .unwrap();
            assert_eq!(batches, [first, 1]);
            assert_eq!(
                (result.exit_code, result.stdout),
                (1, format!("{first}\n1\n"))
            );
        }
    }

    #[test]
    fn xargs_size_limits_distinguish_initial_arguments_records_and_expanded_batches() {
        let fs = MemoryVfs::new().fuse();
        for (options, input, output, error) in [
            ("-s Infinity echo", "abc", "abc\n", ""),
            (
                "-s 5 echo",
                "abc",
                "",
                "initial arguments exceed command size limit",
            ),
            (
                "-s 8 echo",
                "abc",
                "",
                "single argument exceeds command size limit",
            ),
            ("-s 9 echo", "abc def", "abc\ndef\n", ""),
            ("-s 9 -x echo", "abc def", "", "command size limit exceeded"),
            (
                "-s 9 -L1 echo",
                "abc def",
                "",
                "command size limit exceeded",
            ),
            (
                "-s 9 -L1 echo",
                "abc\ntoolong",
                "abc\n",
                "single argument exceeds command size limit",
            ),
            (
                "-s 11 -I{} echo {}{}",
                "abc",
                "",
                "expanded arguments exceed command size limit",
            ),
            ("-s 12 -I{} echo {}{}", "abc", "abcabc\n", ""),
            (
                "-s 8 -0 -I{} echo",
                "abc\ndef\n",
                "",
                "single argument exceeds command size limit",
            ),
            ("-s 7 -0 echo", "\u{e0ff}", "\u{e0ff}\n", ""),
        ] {
            let result = try_run_search_command(
                "xargs",
                &args(&options.split_whitespace().collect::<Vec<_>>()),
                input,
                &mut "/".into(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |words, _, _, _| ok_out(&format!("{}\n", words[1..].join(" "))),
            )
            .unwrap();
            let stderr = if error.is_empty() {
                String::new()
            } else {
                format!("xargs: {error}\n")
            };
            assert_eq!(
                (result.exit_code, result.stdout.as_str(), result.stderr),
                (if error.is_empty() { 0 } else { 2 }, output, stderr),
                "{options}"
            );
        }
    }

    #[test]
    fn xargs_replaces_only_initial_arguments() {
        let fs = MemoryVfs::new().fuse();
        for (operands, expected) in [
            (vec![], vec!["echo"]),
            (vec!["show"], vec!["show"]),
            (vec!["show", "literal"], vec!["show", "literal"]),
            (vec!["show{}", "{}x{}"], vec!["show{}", "abcxabc"]),
        ] {
            let mut words = args(&["-I{}"]);
            words.extend(args(&operands));
            let mut invocations = Vec::new();
            let result = try_run_search_command(
                "xargs",
                &words,
                "abc\n",
                &mut "/".into(),
                &mut BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
                |words, _, _, _| {
                    invocations.push(words.to_vec());
                    ok_out("")
                },
            )
            .unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(invocations, vec![expected]);
        }
    }

    #[test]
    fn unit_grep_rg_find_fd_and_xargs() {
        let vfs = MemoryVfs::new().fuse();
        mkdir(&vfs, "/work/sub").unwrap();
        write_file(&vfs, "/work/a.txt", b"alpha:10\nbeta:20\nALPHA:30\n").unwrap();
        write_file(
            &vfs,
            "/work/sub/b.rs",
            b"fn main() { println!(\"beta\"); }\n",
        )
        .unwrap();

        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();

        let grep_out = try_run_search_command(
            "grep",
            &args(&["-i", "-n", "^alpha", "a.txt"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(grep_out.exit_code, 0);
        assert_eq!(grep_out.stdout, "1:alpha:10\n3:ALPHA:30\n");

        let rg_out = try_run_search_command(
            "rg",
            &args(&["--files", "/work"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(rg_out.exit_code, 0);
        assert!(rg_out.stdout.contains("/work/a.txt"));
        assert!(rg_out.stdout.contains("/work/sub/b.rs"));

        let find_out = try_run_search_command(
            "find",
            &args(&["/work", "-name", "*.rs"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(find_out.exit_code, 0);
        assert_eq!(find_out.stdout, "/work/sub/b.rs\n");

        let xargs_out = try_run_search_command(
            "xargs",
            &args(&["-n", "2", "echo"]),
            "one two three",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |sub_words, _, _, _| BuiltinOutcome {
                stdout: format!("{}\n", sub_words[1..].join(" ")),
                stderr: String::new(),
                exit_code: 0,
            },
        )
        .unwrap();
        assert_eq!(xargs_out.exit_code, 0);
        assert_eq!(xargs_out.stdout, "one two\nthree\n");
    }

    #[test]
    fn unit_rg_count_invert_and_find_maxdepth() {
        let vfs = MemoryVfs::new().fuse();
        mkdir(&vfs, "/work/a/b").unwrap();
        write_file(
            &vfs,
            "/work/a/top.txt",
            b"match_me\nskip_me\nmatch_me_too\n",
        )
        .unwrap();
        write_file(&vfs, "/work/a/b/deep.txt", b"match_me\n").unwrap();
        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();

        let rg_c = try_run_search_command(
            "rg",
            &args(&["-c", "match_me", "/work/a/top.txt"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            },
        )
        .unwrap();
        assert_eq!(rg_c.exit_code, 0);
        assert!(rg_c.stdout.trim().ends_with("2"));

        let find_d1 = try_run_search_command(
            "find",
            &args(&["/work/a", "-maxdepth", "1", "-name", "*.txt"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            },
        )
        .unwrap();
        assert_eq!(find_d1.exit_code, 0);
        assert_eq!(find_d1.stdout.trim(), "/work/a/top.txt");
    }

    #[test]
    fn unit_fd_extension_filter_and_fgrep_fixed_strings() {
        let vfs = MemoryVfs::new().fuse();
        mkdir(&vfs, "/repo/pkg").unwrap();
        write_file(&vfs, "/repo/pkg/lib.ts", b"a.b*c\nplain\n").unwrap();
        write_file(&vfs, "/repo/pkg/readme.md", b"docs\n").unwrap();
        let mut cwd = "/repo".to_string();
        let mut env = BTreeMap::new();

        let fd_out = try_run_search_command(
            "fd",
            &args(&["-e", "ts", ".", "/repo"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(fd_out.exit_code, 0);
        assert!(fd_out.stdout.contains("lib.ts") && !fd_out.stdout.contains("readme.md"));

        let fgrep_out = try_run_search_command(
            "fgrep",
            &args(&["a.b*c", "/repo/pkg/lib.ts"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(fgrep_out.exit_code, 0);
        assert_eq!(
            fgrep_out.stdout,
            "a.b*c
"
        );
    }

    #[test]
    fn unit_grep_context_rg_replace_find_prune_printf_fd_placeholders_and_xargs_eof() {
        let vfs = MemoryVfs::new().fuse();
        mkdir(&vfs, "/work/keep").unwrap();
        mkdir(&vfs, "/work/skip").unwrap();
        write_file(&vfs, "/work/keep/mod.ts", b"id=42 name=alice\n").unwrap();
        write_file(&vfs, "/work/skip/ign.ts", b"id=99 name=bob\n").unwrap();
        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();

        let grep_ctx = try_run_search_command(
            "grep",
            &args(&["-C", "1", "HIT"]),
            "L1\nHIT1\nL3\nL4\nL5\nHIT2\nL7\n",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(grep_ctx.exit_code, 0);
        assert_eq!(grep_ctx.stdout, "L1\nHIT1\nL3\n--\nL5\nHIT2\nL7\n");

        let rg_repl = try_run_search_command(
            "rg",
            &args(&[
                "-N",
                "id=([0-9]+) name=([a-z]+)",
                "-r",
                "$2:$1",
                "/work/keep/mod.ts",
            ]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(rg_repl.exit_code, 0);
        assert_eq!(rg_repl.stdout, "alice:42\n");

        let find_pf = try_run_search_command(
            "find",
            &args(&[
                "/work", "-name", "skip", "-prune", "-o", "-type", "f", "-printf", "%f:%y\\n",
            ]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(find_pf.exit_code, 0);
        assert_eq!(find_pf.stdout, "mod.ts:f\n");

        let fd_exec = try_run_search_command(
            "fd",
            &args(&["-e", "ts", ".", "/work/keep", "-x", "echo", "{/}|{/.}"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |sub_words, _, _, _| BuiltinOutcome {
                stdout: format!("{}\n", sub_words[1..].join(" ")),
                stderr: String::new(),
                exit_code: 0,
            },
        )
        .unwrap();
        assert_eq!(fd_exec.exit_code, 0);
        assert_eq!(fd_exec.stdout, "mod.ts|mod\n");

        let xargs_eof = try_run_search_command(
            "xargs",
            &args(&["-E", "STOP", "echo"]),
            "alpha beta STOP gamma\n",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |sub_words, _, _, _| BuiltinOutcome {
                stdout: format!("{}\n", sub_words[1..].join(" ")),
                stderr: String::new(),
                exit_code: 0,
            },
        )
        .unwrap();
        assert_eq!(xargs_eof.exit_code, 0);
        assert_eq!(xargs_eof.stdout, "alpha beta\n");
    }

    #[test]
    fn unit_grep_byte_offsets_group_separator_and_find_perm_prune() {
        let vfs = MemoryVfs::new().fuse();
        mkdir(&vfs, "/work/keep").unwrap();
        mkdir(&vfs, "/work/vendor").unwrap();
        write_file(&vfs, "/work/pats.txt", b"WARN\nFATAL\n").unwrap();
        write_file(&vfs, "/work/keep/run.sh", b"123456").unwrap();
        run_fuse_future(setattr_fuse_path(
            &vfs,
            "/work/keep/run.sh".as_bytes(),
            &FuseAttributes {
                mode: Some(0o755),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        write_file(&vfs, "/work/vendor/skip.sh", b"999").unwrap();
        run_fuse_future(setattr_fuse_path(
            &vfs,
            "/work/vendor/skip.sh".as_bytes(),
            &FuseAttributes {
                mode: Some(0o755),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();

        let grep_res = try_run_search_command(
            "grep",
            &args(&[
                "-n",
                "-b",
                "-C",
                "1",
                "--group-separator====",
                "-f",
                "/work/pats.txt",
            ]),
            "INFO boot\nWARN disk\nINFO steady\nINFO gap\nINFO idle\nFATAL crash\nINFO done\n",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(grep_res.exit_code, 0);
        assert!(
            grep_res
                .stdout
                .contains("===\n5-41-INFO idle\n6:51:FATAL crash\n")
        );

        let find_res = try_run_search_command(
            "find",
            &args(&[
                "/work", "-name", "vendor", "-prune", "-o", "-type", "f", "-perm", "755",
                "-printf", "%f|%s\\n",
            ]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(find_res.exit_code, 0);
        assert_eq!(find_res.stdout, "run.sh|6\n");
    }

    #[test]
    fn unit_search_diagnostics_help_version_and_ripgrep_config_match_typescript() {
        let vfs = MemoryVfs::new().fuse();
        mkdir(&vfs, "/work").unwrap();
        write_file(&vfs, "/work/rg.conf", b"# comment\n--ignore-case\n").unwrap();
        write_file(&vfs, "/work/data.txt", b"HELLO\nworld\n").unwrap();
        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();

        let rg_v = try_run_search_command(
            "rg",
            &args(&["-V"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(rg_v.exit_code, 0);
        assert_eq!(rg_v.stdout, "rg (safe-bash bounded implementation)\n");

        let rg_ver = try_run_search_command(
            "rg",
            &args(&["--version"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(rg_ver.exit_code, 0);
        assert!(
            rg_ver
                .stdout
                .starts_with("rg (safe-bash bounded implementation)\nRegex engine:")
        );

        env.insert(
            "RIPGREP_CONFIG_PATH".to_string(),
            "/work/rg.conf".to_string(),
        );
        let rg_cfg = try_run_search_command(
            "rg",
            &args(&["hello", "/work/data.txt"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(rg_cfg.exit_code, 0);
        assert_eq!(rg_cfg.stdout, "HELLO\n");

        let rg_nocfg = try_run_search_command(
            "rg",
            &args(&["--no-config", "hello", "/work/data.txt"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(rg_nocfg.exit_code, 1);
        env.remove("RIPGREP_CONFIG_PATH");

        let fd_v = try_run_search_command(
            "fd",
            &args(&["-V"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(fd_v.exit_code, 0);
        assert_eq!(fd_v.stdout, "fd (safe-bash)\n");

        let grep_s = try_run_search_command(
            "grep",
            &args(&["-s", "HELLO", "/work/data.txt", "/work/missing.txt"]),
            "",
            &mut cwd,
            &mut env,
            &vfs,
            &ExecutionBudget::default(),
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(grep_s.exit_code, 2);
        assert_eq!(grep_s.stdout, "/work/data.txt:HELLO\n");
        assert_eq!(grep_s.stderr, "");
    }
}
