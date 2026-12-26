use crate::shell::builtins::BuiltinOutcome;
use safe_bash_byte_codec_engine::quote::{Style, quote};
use std::collections::BTreeMap;

fn validate_size(mode: &str) -> Result<(), &'static str> {
    let signed = mode.starts_with('+');
    let mode = mode.strip_prefix('+').unwrap_or(mode);
    let end = mode.bytes().take_while(u8::is_ascii_digit).count();
    if end == 0 && (signed || mode.is_empty()) {
        return Err("");
    }
    let size = if end == 0 {
        Some(1)
    } else {
        mode[..end].parse::<u64>().ok()
    };
    // Invalid suffixes preserve the decimal parser's overflow reason.
    let invalid_suffix = if size.is_none() {
        ": Numerical result out of range"
    } else {
        ""
    };
    let suffix = &mode[end..];
    let multiplier = if suffix.is_empty() {
        1
    } else {
        let first = suffix.as_bytes()[0];
        let Some(power) = b"KMGTPEZYRQ"
            .iter()
            .position(|&c| c == if first == b'k' { b'K' } else { first })
        else {
            return Err(invalid_suffix);
        };
        let base: u128 = match &suffix[1..] {
            "" | "iB" => 1024,
            "B" => 1000,
            _ => return Err(invalid_suffix),
        };
        base.pow(power as u32 + 1)
    };
    // Validate only: virtual streams never allocate the requested buffer.
    if size
        .and_then(|size| u128::from(size).checked_mul(multiplier))
        .is_some_and(|size| size <= u128::from(u64::MAX))
    {
        Ok(())
    } else {
        Err(": Value too large for defined data type")
    }
}

pub(super) fn command<'a>(
    args: &'a [String],
    env: &BTreeMap<String, String>,
) -> Result<&'a [String], BuiltinOutcome> {
    let fail = |message: String, usage: bool| BuiltinOutcome {
        stdout: String::new(),
        stderr: if usage {
            format!("stdbuf: {message}\nTry 'stdbuf --help' for more information.\n")
        } else {
            format!("stdbuf: {message}\n")
        },
        exit_code: 125,
    };
    let mut offset = 0;
    let mut has_mode = false;
    while let Some(arg) = args.get(offset) {
        if arg == "--" {
            offset += 1;
            break;
        }
        if arg == "-" || !arg.starts_with('-') {
            break;
        }
        let (option, attached) = arg
            .split_once('=')
            .map_or((arg.as_str(), None), |(key, value)| (key, Some(value)));
        if let Some(information) = ["--help", "--version"]
            .into_iter()
            .find(|name| option.len() > 2 && name.starts_with(option))
        {
            if attached.is_some() {
                return Err(fail(
                    format!("option '{information}' doesn't allow an argument"),
                    true,
                ));
            }
            return Err(BuiltinOutcome {
                stdout: if information == "--help" {
                    "Usage: stdbuf OPTION... COMMAND [ARG]...
Validate buffering modes and run COMMAND; virtual streams are unchanged.

Mandatory arguments to long options are mandatory for short options too.
  -i, --input=MODE   request standard input stream buffering
  -o, --output=MODE  request standard output stream buffering
  -e, --error=MODE   request standard error stream buffering
      --help        display this help and exit
      --version     output version information and exit

If MODE is 'L' the corresponding stream is requested to be line buffered.
This option is invalid with standard input.
If MODE is '0' the corresponding stream is requested to be unbuffered.
Otherwise MODE requests a fully buffered stream with a size of MODE bytes.
MODE is a number which may be followed by one of the following suffixes:
KB 1000, K 1024, MB 1000*1000, M 1024*1024, and so on for G,T,P,E,Z,Y,R,Q.
Binary prefixes can be used, too: KiB=K, MiB=M, and so on.

Exit status:
  125  if stdbuf itself fails
  126  if COMMAND is found but cannot be invoked
  127  if COMMAND cannot be found
  otherwise the exit status of COMMAND
"
                } else {
                    concat!("stdbuf (safe-bash) ", env!("CARGO_PKG_VERSION"), "\n")
                }
                .into(),
                stderr: String::new(),
                exit_code: 0,
            });
        }
        let (stream, mode) = if let Some(prefix) = option.strip_prefix("--") {
            let name = ["input", "output", "error"]
                .into_iter()
                .find(|name| !prefix.is_empty() && name.starts_with(prefix));
            let Some(name) = name else {
                return Err(fail(format!("unrecognized option '{arg}'"), true));
            };
            (
                name.as_bytes()[0],
                attached.or_else(|| {
                    offset += 1;
                    args.get(offset).map(String::as_str)
                }),
            )
        } else {
            let stream = arg.as_bytes()[1];
            if !matches!(stream, b'i' | b'o' | b'e') {
                return Err(fail(
                    format!("invalid option -- '{}'", arg[1..].chars().next().unwrap()),
                    true,
                ));
            }
            (
                stream,
                if arg.len() == 2 {
                    offset += 1;
                    args.get(offset).map(String::as_str)
                } else {
                    Some(&arg[2..])
                },
            )
        };
        let Some(mode) = mode else {
            return Err(fail(
                if arg.starts_with("--") {
                    format!("option '{arg}' requires an argument")
                } else {
                    format!("option requires an argument -- '{}'", &arg[1..])
                },
                true,
            ));
        };
        let mode = mode.trim_start_matches([' ', '\t', '\n', '\r', '\u{b}', '\u{c}']);
        if mode.starts_with('L') && stream == b'i' {
            return Err(fail("line buffering stdin is meaningless".into(), true));
        }
        if mode != "L"
            && let Err(reason) = validate_size(mode)
        {
            let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
                .into_iter()
                .find_map(|key| env.get(key).filter(|value| !value.is_empty()))
                .map_or("C", String::as_str)
                .to_ascii_lowercase();
            let quoted = if locale.contains("utf-8") || locale.contains("utf8") {
                format!("'{mode}'")
            } else {
                quote(
                    &crate::vfs::stream_string_to_bytes(mode),
                    Style::Diagnostic,
                    false,
                )
            };
            return Err(fail(format!("invalid mode {quoted}{reason}"), false));
        }
        has_mode = true;
        offset += 1;
    }
    if offset == args.len() {
        return Err(fail("missing operand".into(), true));
    }
    if !has_mode {
        return Err(fail(
            "you must specify a buffering mode option".into(),
            true,
        ));
    }
    Ok(&args[offset..])
}
