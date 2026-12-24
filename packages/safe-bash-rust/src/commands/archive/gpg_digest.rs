use super::{ChecksumInputs, err_out, ok_out};
use crate::commands::CommandWriter;
use crate::shell::builtins::BuiltinOutcome;

pub(super) fn run(
    args: &[String],
    colons: bool,
    inputs: &mut ChecksumInputs,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let Some((name, files)) = args.split_first() else {
        return err_out("usage: gpg [options] --print-md algo [files]\n", 2);
    };
    let (algorithm, id, bits) = match name.to_ascii_lowercase().as_str() {
        "md5" => ("md5", 1, 128),
        "sha1" => ("sha1", 2, 160),
        "ripemd160" => ("ripemd160", 3, 160),
        "sha256" => ("sha256", 8, 256),
        "sha384" => ("sha384", 9, 384),
        "sha512" => ("sha512", 10, 512),
        "sha224" => ("sha224", 11, 224),
        "sha3-224" => ("sha3", 312, 224),
        "sha3-256" => ("sha3", 313, 256),
        "sha3-384" => ("sha3", 314, 384),
        "sha3-512" => ("sha3", 315, 512),
        "blake2b_512" => ("blake2b", 318, 512),
        "blake2b_384" => ("blake2b", 319, 384),
        "blake2b_256" => ("blake2b", 320, 256),
        "blake2b_160" => ("blake2b", 321, 160),
        "sm3" => ("sm3", 326, 256),
        "sha512_256" => ("sha512/256", 327, 256),
        "sha512_224" => ("sha512/224", 328, 224),
        "crc32" => ("crc32b", 302, 32),
        _ => return err_out(&format!("gpg: invalid hash algorithm '{name}'\n"), 2),
    };
    let mut result = ok_out("");
    for index in 0..files.len().max(1) {
        let file = files.get(index).map(String::as_str);
        // GnuPG treats a listed '-' as a filename; only absent operands use stdin.
        let source = match file {
            Some("-") => "./-",
            Some(path) => path,
            None => "-",
        };
        let hex = match inputs.digest(source, algorithm, bits) {
            Ok((decimal, _)) if algorithm == "crc32b" => {
                format!("{:08X}", decimal.parse::<u32>().expect("CRC32 checksum"))
            }
            Ok((hex, _)) => hex.to_ascii_uppercase(),
            Err(error) => {
                result.exit_code = 2;
                let message = if error.starts_with("ENOENT:") {
                    "No such file or directory"
                } else {
                    &error
                };
                if !write(
                    2,
                    &format!("gpg: {}: {message}\n", file.unwrap_or("[stdin]")),
                    &mut result,
                ) {
                    break;
                }
                continue;
            }
        };
        let output = if colons {
            let mut label = String::new();
            for byte in file.unwrap_or("").bytes() {
                if byte <= 32 || byte > 127 || matches!(byte, b':' | b'%') {
                    label.push_str(&format!("%{byte:02X}"));
                } else {
                    label.push(byte as char);
                }
            }
            format!("{label}:{id}:{hex}:\n")
        } else {
            let mut output = file.map(|name| format!("{name}: ")).unwrap_or_default();
            let mut indent = output.len();
            if indent > 40 {
                output.push('\n');
                indent = 0;
            }
            let mut column = indent;
            let group = match hex.len() {
                32 => 2,
                40 => 4,
                _ => 8,
            };
            for offset in (0..hex.len()).step_by(group) {
                if offset > 0 {
                    if column + group + usize::from(group == 8) > 79 {
                        output.push('\n');
                        output.push_str(&" ".repeat(indent));
                        column = indent;
                    } else {
                        output.push(' ');
                        column += 1;
                    }
                    if group < 8 && offset == hex.len() / 2 {
                        output.push(' ');
                        column += 1;
                    }
                }
                output.push_str(&hex[offset..offset + group]);
                column += group;
            }
            output.push('\n');
            output
        };
        if !write(1, &output, &mut result) {
            break;
        }
    }
    result
}
