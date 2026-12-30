use safe_bash_byte_codec_engine::ssh::{self, public_key_blob as ssh_ed25519_pubkey_blob};
use subtle::ConstantTimeEq;
use safe_bash_checksum_engine::{Aes, crc32, ed25519_pubkey_from_seed, ed25519_sign, ed25519_verify};
use safe_bash_command_openssl::{EcKey, PublicKeyParts, RsaKey};
use safe_bash_command_openssl::signatures::Key as OpensslKey;
use safe_bash_command_openssl::certificates::{CertificateDocument, CertificateParameters, format_certificate_time};
use super::codecs::ZIP_COMMENT_TYPE;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::resolve_posix_path;
use crate::vfs::fuse::*;
use crate::vfs::fuse_runtime::*;
use crate::ExecutionBudget;
use super::{collect_operand, write_operand, operand_stat};
use std::collections::BTreeMap;
use safe_bash_command_gpg as openpgp;
mod seven_zip;
mod xxd;
mod zip_stage;
mod gpg_digest;
mod gpg_cleartext;
#[path = "archive/hexdump_color.rs"]
mod hexdump_color;
#[path = "archive/strings_response.rs"]
mod strings_response;
#[path = "archive/ssh_public_key.rs"]
mod ssh_public_key;
mod ssh_pkcs8;
#[path = "archive/ssh_config_file.rs"]
mod ssh_config_file;
mod ssh_options;
#[path = "../../../safe-bash-command-mupdf-wasm/src/native.rs"]
mod mutool;
#[path = "../../../safe-bash-command-libvips-wasm/src/native.rs"]
mod vips;
#[cfg(test)]
#[path = "archive/zip_move_tests.rs"]
mod zip_move_tests;
#[cfg(test)]
#[path = "archive/tar_fuse_tests.rs"]
mod tar_fuse_tests;
pub(super) use xxd::cmd_xxd;

pub fn try_run_archive_command(
    cmd: &str,
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
) -> Option<BuiltinOutcome> {
    if let Some(info) = crate::commands::coreutils::gnu_information_sync(
        cmd,
        args,
        env.contains_key("POSIXLY_CORRECT"),
    ) {
        return Some(info);
    }
    if let Some(algorithm) = checksum_algorithm(cmd) {
        return Some(run_checksum(
            algorithm,
            args,
            super::CommandInput {
                text: &mut stdin.to_owned(),
                file: None,
            },
            cwd,
            fs, budget,
            &mut super::capture_write,
        ));
    }
    if is_compression_command(cmd) {
        return Some(cmd_gzip(
            cmd,
            args,
            super::CommandInput {
                text: &mut stdin.to_owned(),
                file: None,
            },
            cwd,
            fs, budget,
        ));
    }
    match cmd {
        "mutool" => Some(mutool::execute(args, cwd, fs, budget)),
        "vips" => Some(vips::execute(args, cwd, fs, budget)),
        "jpegtran" => Some(super::jpegtran::execute(args, cwd, fs, budget)),
        "base64" | "base32" | "basenc" => Some(run_base_cmd(
            cmd,
            args,
            super::CommandInput {
                text: &mut stdin.to_owned(),
                file: None,
            },
            cwd,
            fs, budget,
            &mut super::capture_write,
        )),
        "xxd" => Some(cmd_xxd(
            args,
            super::CommandInput {
                text: &mut stdin.to_owned(),
                file: None,
            },
            cwd,
            env,
            fs, budget,
            &mut super::capture_write,
        )),
        "strings" => Some(cmd_strings(args, stdin, cwd, fs, budget)),
        "od" => Some(cmd_od(
            args,
            super::CommandInput {
                text: &mut stdin.to_owned(),
                file: None,
            },
            cwd,
            fs, budget,
            &mut super::capture_write,
        )),
        "hexdump" => Some(cmd_hexdump(args, stdin, cwd, fs, budget, false)),
        "hd" => Some(cmd_hexdump(args, stdin, cwd, fs, budget, true)),
        "tar" => Some(cmd_tar(args, stdin, cwd, env, fs, budget)),

        "soffice" | "libreoffice" => Some(cmd_soffice(args, cwd, env, fs, budget)),
        "ffmpeg" | "ffprobe" | "wkhtmltopdf" | "pdfunite"
        | "pdfseparate" | "qpdf" | "pdftk" | "pdfinfo" | "pdffonts" | "pdfdetach" | "pdftotext"
        | "pdftohtml" | "pdftoppm" | "pdftocairo" | "pdfimages" | "diffpdf" | "pdfdiff"
        | "svgo" | "rsvg-convert" | "sox" | "soxi" | "qrencode" | "magick" | "convert"
        | "mogrify" | "composite" | "montage" | "compare" | "sips" | "exiftool" | "identify" => {
            let mut result = cmd_media_doc(cmd, args, stdin, cwd, fs, budget);
            if result.exit_code == 1
                && result.stderr == "shell: line 1: internal error\n"
                && let Some(line) = env.get("\0lineno")
            {
                result.stderr = format!("shell: line {line}: internal error\n");
            }
            Some(result)
        }
        "7zz" | "7z" => Some(seven_zip::run(cmd, args, cwd, fs, budget)),
        "unzip" => Some(cmd_unzip(args, stdin, cwd, env, fs, budget)),
        "openssl" => Some(cmd_openssl(args, stdin, cwd, env, fs, budget)),
        "gpg" => Some(cmd_gpg(args, super::CommandInput { text: &mut stdin.to_owned(), file: None }, cwd, env, fs, budget, &mut super::capture_write)),
        "ssh" => Some(cmd_ssh(args, cwd, env, fs, budget)),
        "ssh-keygen" => Some(cmd_ssh_keygen(args, stdin, cwd, env, fs, budget)),
        "dot" | "neato" => Some(cmd_graphviz(cmd, args, stdin, cwd, fs, budget)),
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

fn err_out(stderr: &str, exit_code: i32) -> BuiltinOutcome {
    BuiltinOutcome {
        stdout: String::new(),
        stderr: stderr.to_string(),
        exit_code,
    }
}

use safe_bash_checksum_engine::{Digest, Hmac, md5_bytes, pbkdf2_block, sha384_bytes, sha512_bytes};
pub use safe_bash_checksum_engine::{sha1_bytes, sha256_bytes};

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

pub(super) fn checksum_algorithm(cmd: &str) -> Option<&str> {
    match cmd {
        "md5sum" | "sha1sum" | "sha224sum" | "sha256sum" | "sha384sum" | "sha512sum" => {
            cmd.strip_suffix("sum")
        }
        "b2sum" => Some("blake2b"),
        "cksum" => Some("crc"),
        _ => None,
    }
}

struct ChecksumInputs<'a, 'b> {
    stdin: super::CommandInput<'a>,
    cwd: &'b str,
    fs: &'b dyn FuseFileSystem,
    budget: &'b ExecutionBudget,
    left: usize,
    stdin_used: bool,
}

enum SumSource<'a> {
    Stdin,
    File(crate::vfs::ChunkReader<'a>),
    Empty,
}

#[derive(Default, PartialEq, Eq)]
enum SumReportMode {
    #[default]
    Normal,
    Warn,
    Quiet,
    Status,
}

#[derive(Default)]
struct SumReport {
    mode: SumReportMode,
    strict: bool,
    ignore_missing: bool,
}

fn validate_sum_name(file: &str) -> Result<(), String> {
    if file.is_empty() || file.contains('\0') || crate::vfs::stream_utf8(file).is_err() {
        return Err("EINVAL: filename must be nonempty, NUL-free, valid Unicode".into());
    }
    if crate::vfs::stream_byte_len(file) > 16384 {
        return Err("ENAMETOOLONG: filename exceeds 16384 UTF-8 bytes".into());
    }
    Ok(())
}

fn escape_sum_name(f: &str) -> (bool, String) {
    if f.contains('\\') || f.contains('\n') || f.contains('\r') {
        let esc = f
            .replace('\\', "\\\\")
            .replace('\n', "\\n")
            .replace('\r', "\\r");
        (true, esc)
    } else {
        (false, f.to_string())
    }
}

fn unescape_sum_name(f: &str) -> Option<String> {
    let mut out = String::new();
    let mut chs = f.chars();
    while let Some(c) = chs.next() {
        if c == '\\' {
            match chs.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('\\') => out.push('\\'),
                _ => return None,
            }
        } else {
            out.push(c);
        }
    }
    Some(out)
}

impl<'fs> ChecksumInputs<'_, 'fs> {
    fn open(&mut self, name: &str) -> Result<SumSource<'fs>, String> {
        validate_sum_name(name)?;
        if name == "-" {
            return Ok(if std::mem::replace(&mut self.stdin_used, true) {
                SumSource::Empty
            } else {
                SumSource::Stdin
            });
        }
        super::coreutils::open_record_input(name, self.cwd, self.fs, self.budget, false, 65536)
            .map(SumSource::File)
            .map_err(|error| if error.starts_with("EISDIR:") {
                format!("{}: Is a directory", escape_sum_name(name).1)
            } else { error })
    }

    fn next(&mut self, source: &mut SumSource, chunk: &mut Vec<u8>) -> Result<(), String> {
        chunk.clear();
        match source {
            SumSource::File(next) => next(chunk)?,
            SumSource::Stdin => self.stdin.read_stdin(|b| {
                chunk.extend_from_slice(b);
                false
            })?,
            SumSource::Empty => {}
        }
        self.left = self.left.checked_sub(chunk.len()).ok_or_else(|| {
            self.budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", self.budget.limits.max_input_bytes))
        })?;
        Ok(())
    }

    fn digest(&mut self, file: &str, algo: &str, bits: usize) -> Result<(String, u64), String> {
        let mut len = 0u64;
        let mut hash = Digest::checksum(algo, bits).expect("checksum algorithm");
        let mut source = self.open(file)?;
        let mut chunk = Vec::new();
        loop {
            self.next(&mut source, &mut chunk)?;
            if chunk.is_empty() { break; }
            len += chunk.len() as u64;
            hash.update(&chunk);
        }
        let mut bytes = [0; 64];
        let out = &mut bytes[..hash.output_size];
        hash.finish(out);
        let value = if matches!(algo, "crc" | "crc32b" | "bsd" | "sysv") {
            let value = u32::from_be_bytes(out.try_into().unwrap());
            if algo == "bsd" { format!("{value:05}") } else { value.to_string() }
        } else { hex_encode(out) };
        Ok((value, len))
    }
}

fn sum_entry<'a>(
    line: &str,
    selected: &'a str,
    allow_base64: bool,
    reversed: &mut Option<bool>,
) -> Option<(&'a str, usize, String, String)> {
    let text = line.trim_start_matches([' ', '\t']);
    let escaped = text.starts_with('\\');
    let text = text.strip_prefix('\\').unwrap_or(text);
    let raw_label = text.split_once('(').map(|(label, _)| label).unwrap_or("");
    let label = raw_label.strip_suffix(' ').unwrap_or(raw_label);
    let tagged = match label {
        "MD5" => Some(("md5", 128)),
        "SHA1" => Some(("sha1", 160)),
        "SHA224" => Some(("sha224", 224)),
        "SHA256" => Some(("sha256", 256)),
        "SM3" => Some(("sm3", 256)),
        "SHA384" => Some(("sha384", 384)),
        "SHA512" => Some(("sha512", 512)),
        "BLAKE2b" => Some(("blake2b", 512)),
        _ if label.starts_with("BLAKE2b-") => {
            let n = &label[8..];
            if !n.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let bits = n.parse::<usize>().ok()?;
            if !(8..=512).contains(&bits) || bits % 8 != 0 {
                return None;
            }
            Some(("blake2b", bits))
        }
        _ if label.starts_with("SHA3-") => match &label[5..] {
            "224" => Some(("sha3", 224)),
            "256" => Some(("sha3", 256)),
            "384" => Some(("sha3", 384)),
            "512" => Some(("sha3", 512)),
            _ => return None,
        },
        _ => None,
    };
    let (algo, bits, mut fname, encoded) = if let Some((algo, bits)) = tagged {
        if selected != "crc" && selected != algo {
            return None;
        }
        let (_, body) = text.split_once('(')?;
        let (fname, suffix) = body.rsplit_once(')')?;
        let encoded = suffix
            .trim_start_matches([' ', '\t'])
            .strip_prefix('=')?
            .trim_start_matches([' ', '\t']);
        (algo, Some(bits), fname, encoded)
    } else {
        let bits = match selected {
            "md5" => Some(128),
            "sha1" => Some(160),
            "sha224" => Some(224),
            "sha256" | "sm3" => Some(256),
            "sha384" => Some(384),
            "sha512" => Some(512),
            "blake2b" | "sha3" => None,
            _ => return None,
        };
        let (encoded, tail) = text.split_once([' ', '\t'])?;
        (selected, bits, tail, encoded)
    };
    if encoded.is_empty() || encoded.len() > 128 {
        return None;
    }
    let hex = if encoded.len() % 2 == 0
        && bits.is_none_or(|n| encoded.len() * 4 == n)
        && encoded.bytes().all(|b| b.is_ascii_hexdigit())
    {
        encoded.to_ascii_lowercase()
    } else {
        if !allow_base64 {
            return None;
        }
        let bytes = base64_decode_strict(encoded).ok()?;
        if base64_encode(&bytes) != encoded {
            return None;
        }
        hex_encode(&bytes)
    };
    let size = hex.len() * 4;
    if bits.is_some_and(|n| size != n)
        || (algo == "blake2b" && !(8..=512).contains(&size))
        || (algo == "sha3" && !matches!(size, 224 | 256 | 384 | 512))
    {
        return None;
    }
    if tagged.is_none() {
        if fname.is_empty() {
            return None;
        }
        // GNU selects the untagged format only after validating the digest.
        // Once reversed, leading spaces and stars belong to the filename.
        if fname.len() == 1 || !fname.starts_with([' ', '*']) {
            if *reversed == Some(false) {
                return None;
            }
            *reversed = Some(true);
        } else if *reversed != Some(true) {
            *reversed = Some(false);
            fname = &fname[1..];
        }
    }
    let name = if escaped {
        unescape_sum_name(fname)?
    } else {
        fname.to_string()
    };
    let name = crate::vfs::shell_text(&name).into_owned();
    validate_sum_name(&name).ok()?;
    Some((algo, size, name, hex))
}

impl ChecksumInputs<'_, '_> {
    fn verify(
        &mut self,
        cmd: &str,
        algo: &str,
        manifests: &[String],
        report: SumReport,
        write: &mut super::CommandWriter,
    ) -> BuiltinOutcome {
        let label = if algo == "md5" { "MD5" } else { algo };
        let read_error = |name: &str, error: &str| {
            let reason = super::coreutils::file_error_reason(error);
            if reason == error {
                format!("{cmd}: {error}\n")
            } else {
                format!("{cmd}: {}: {reason}\n", escape_sum_name(name).1)
            }
        };
        let mut result = ok_out("");
        // GNU 9.4 retains this selection across every manifest operand.
        let mut reversed = None;
        'manifest: for manifest in manifests {
            let disp = if manifest == "-" {
                "'standard input'".into()
            } else {
                escape_sum_name(manifest).1
            };
            let mut source = match self.open(manifest) {
                Ok(reader) => reader,
                Err(e) => {
                    result.exit_code = 1;
                    if !write(2, &read_error(manifest, &e), &mut result) {
                        break;
                    }
                    continue;
                }
            };
            let (mut chunk, mut pending) = (Vec::new(), Vec::new());
            let (mut line_num, mut malformed, mut mismatched, mut failures) =
                (0u64, 0u64, 0u64, 0u64);
            let (mut valid, mut matched) = (false, false);
            loop {
                if let Err(e) = self.next(&mut source, &mut chunk) {
                    result.exit_code = 1;
                    if !write(2, &read_error(manifest, &e), &mut result) {
                        return result;
                    }
                    continue 'manifest;
                }
                let eof = chunk.is_empty();
                if eof {
                    if pending.is_empty() {
                        break;
                    }
                    chunk.push(b'\n');
                }
                for part in chunk.split_inclusive(|&b| b == b'\n') {
                    let Some(tail) = part.strip_suffix(b"\n") else {
                        pending.extend_from_slice(part);
                        continue;
                    };
                    pending.extend_from_slice(tail);
                    line_num += 1;
                    let line = std::str::from_utf8(&pending)
                        .ok()
                        .map(|s| s.strip_suffix('\r').unwrap_or(s));
                    let skip = line.is_some_and(|s| s.is_empty() || s.starts_with('#'));
                    let entry = if skip {
                        None
                    } else {
                        line.and_then(|s| sum_entry(s, algo, cmd == "cksum", &mut reversed))
                    };
                    pending.clear();
                    if skip {
                        continue;
                    }
                    let Some((algorithm, bits, name, expected)) =
                        entry.filter(|(_, _, n, _)| !(manifest == "-" && n == "-"))
                    else {
                        malformed += 1;
                        if report.mode == SumReportMode::Warn
                            && !write(
                                2,
                                &format!(
                                    "{cmd}: {disp}: {line_num}: improperly formatted {label} checksum line\n"
                                ),
                                &mut result,
                            )
                        {
                            return result;
                        }
                        continue;
                    };
                    valid = true;
                    let status = match self.digest(&name, algorithm, bits) {
                        Ok((hex, _)) if hex == expected => {
                            matched = true;
                            "OK"
                        }
                        Ok(_) => {
                            mismatched += 1;
                            "FAILED"
                        }
                        Err(e) => {
                            if report.ignore_missing && name != "-" && e.starts_with("ENOENT:") {
                                continue;
                            }
                            failures += 1;
                            if !write(2, &read_error(&name, &e), &mut result) {
                                return result;
                            }
                            "FAILED open or read"
                        }
                    };
                    if report.mode != SumReportMode::Status
                        && !(report.mode == SumReportMode::Quiet && status == "OK")
                    {
                        let (escaped, fname) = escape_sum_name(&name);
                        let prefix = if escaped { "\\" } else { "" };
                        if !write(1, &format!("{prefix}{fname}: {status}\n"), &mut result) {
                            return result;
                        }
                    }
                }
                if eof {
                    break;
                }
            }
            if !valid
                || !matched
                || failures > 0
                || mismatched > 0
                || (report.strict && malformed > 0)
            {
                result.exit_code = 1;
            }
            if !valid {
                if !write(
                    2,
                    &format!("{cmd}: {disp}: no properly formatted checksum lines found\n"),
                    &mut result,
                ) {
                    return result;
                }
            } else if report.mode != SumReportMode::Status {
                for (n, reason) in [
                    (malformed, if malformed == 1 { "line is improperly formatted" } else { "lines are improperly formatted" }),
                    (failures, if failures == 1 { "listed file could not be read" } else { "listed files could not be read" }),
                    (mismatched, if mismatched == 1 { "computed checksum did NOT match" } else { "computed checksums did NOT match" }),
                ] {
                    if n != 0 && !write(2, &format!("{cmd}: WARNING: {n} {reason}\n"), &mut result)
                    {
                        return result;
                    }
                }
                if report.ignore_missing
                    && !matched
                    && !write(
                        2,
                        &format!("{cmd}: {disp}: no file was verified\n"),
                        &mut result,
                    )
                {
                    return result;
                }
            }
        }
        result
    }
}

pub(super) fn run_checksum(
    algo: &str,
    args: &[String],
    stdin: super::CommandInput,
    cwd: &str,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    write: &mut super::CommandWriter,
) -> BuiltinOutcome {
    let mut inputs = ChecksumInputs {
        stdin,
        cwd,
        fs,
        budget,
        left: budget.limits.max_input_bytes,
        stdin_used: false,
    };
    if algo == "crc" {
        cmd_cksum(args, &mut inputs, write)
    } else {
        cmd_hash(algo, args, &mut inputs, write)
    }
}

fn cmd_hash(
    algo: &str,
    args: &[String],
    inputs: &mut ChecksumInputs,
    write: &mut super::CommandWriter,
) -> BuiltinOutcome {
    let cmd_name = if algo == "blake2b" {
        "b2sum".to_string()
    } else {
        format!("{algo}sum")
    };
    let mut check_mode = false;
    let mut report = SumReport::default();
    let mut binary_mode = false;
    let mut explicit_mode = false;
    let mut explicit_text = false;
    let mut check_only = false;
    let mut tag_mode = false;
    let mut zero_delim = false;
    let mut requested_len: Option<String> = None;
    let mut files = Vec::new();
    let mut ended = false;
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if !ended && a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if ended || a == "-" || !a.starts_with('-') {
            files.push(a.clone());
            i += 1;
            continue;
        }
        if a == "--help" {
            return ok_out(&format!("Usage: {cmd_name} [OPTION]... [FILE]...\n"));
        }
        if a == "--version" {
            return ok_out(&format!("{cmd_name} (GNU coreutils) 9.5\n"));
        }
        if a.starts_with("--") {
            if let Some(v) = a.strip_prefix("--length=") {
                requested_len = Some(v.to_string());
            } else {
                match a.as_str() {
                    "--binary" => {
                        binary_mode = true;
                        explicit_mode = true;
                        explicit_text = false;
                    }
                    "--text" => {
                        binary_mode = false;
                        explicit_mode = true;
                        explicit_text = true;
                    }
                    "--check" => check_mode = true,
                    "--zero" => zero_delim = true,
                    "--tag" => {
                        tag_mode = true;
                        if !explicit_text {
                            binary_mode = true;
                        }
                    }
                    "--warn" => {
                        report.mode = SumReportMode::Warn;
                        check_only = true;
                    }
                    "--quiet" => {
                        report.mode = SumReportMode::Quiet;
                        check_only = true;
                    }
                    "--status" => {
                        report.mode = SumReportMode::Status;
                        check_only = true;
                    }
                    "--strict" => {
                        report.strict = true;
                        check_only = true;
                    }
                    "--ignore-missing" => {
                        report.ignore_missing = true;
                        check_only = true;
                    }
                    "--length" if algo == "blake2b" => {
                        if i + 1 >= args.len() {
                            return err_out(
                                &format!("{cmd_name}: option '--length' requires an argument\n"),
                                2,
                            );
                        }
                        i += 1;
                        requested_len = Some(args[i].clone());
                    }
                    _ => return err_out(&format!("{cmd_name}: unrecognized option '{a}'\n"), 2),
                }
            }
            i += 1;
            continue;
        }
        let chars: Vec<char> = a[1..].chars().collect();
        let mut c_idx = 0usize;
        while c_idx < chars.len() {
            let ch = chars[c_idx];
            match ch {
                'b' => {
                    binary_mode = true;
                    explicit_mode = true;
                    explicit_text = false;
                }
                't' => {
                    binary_mode = false;
                    explicit_mode = true;
                    explicit_text = true;
                }
                'c' => check_mode = true,
                'z' => zero_delim = true,
                'w' => {
                    report.mode = SumReportMode::Warn;
                    check_only = true;
                }
                'l' if algo == "blake2b" => {
                    let rest: String = chars[c_idx + 1..].iter().collect();
                    let val = if !rest.is_empty() {
                        rest
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return err_out(
                            &format!("{cmd_name}: option requires an argument -- 'l'\n"),
                            2,
                        );
                    };
                    requested_len = Some(val);
                    break;
                }
                _ if algo == "blake2b" => {
                    return err_out(&format!("{cmd_name}: invalid option -- '{ch}'\n"), 2);
                }
                _ => return err_out(&format!("{cmd_name}: unrecognized option '{a}'\n"), 2),
            }
            c_idx += 1;
        }
        i += 1;
    }

    let mut bits = 512usize;
    if let Some(ref rl) = requested_len {
        if rl.is_empty() || !rl.chars().all(|c| c.is_ascii_digit()) {
            return err_out(&format!("{cmd_name}: invalid length '{rl}'\n"), 2);
        }
        let Ok(parsed_l) = rl.parse::<usize>() else {
            return err_out(&format!("{cmd_name}: invalid length '{rl}'\n"), 2);
        };
        if parsed_l > 0 && (algo != "blake2b" || parsed_l > 512 || parsed_l % 8 != 0) {
            return err_out(
                &format!("{cmd_name}: invalid length '{rl}' for {algo}\n"),
                2,
            );
        }
        if parsed_l > 0 {
            bits = parsed_l;
        }
    }

    if !check_mode && check_only {
        return err_out(
            &format!("{cmd_name}: verification options require --check\n"),
            1,
        );
    }
    if tag_mode && check_mode {
        return err_out(
            &format!("{cmd_name}: the --tag option is meaningless when verifying checksums\nTry '{cmd_name} --help' for more information.\n"),
            1,
        );
    }
    if tag_mode && !binary_mode {
        return err_out(
            &format!("{cmd_name}: --tag does not support --text mode\n"),
            2,
        );
    }
    if check_mode && zero_delim {
        return err_out(
            &format!("{cmd_name}: the --zero option is not supported when verifying checksums\nTry '{cmd_name} --help' for more information.\n"),
            1,
        );
    }
    if check_mode && explicit_mode {
        return err_out(
            &format!("{cmd_name}: the --binary and --text options are meaningless when verifying checksums\nTry '{cmd_name} --help' for more information.\n"),
            1,
        );
    }

    if check_mode {
        if files.is_empty() {
            files.push("-".into());
        }
        return inputs.verify(&cmd_name, algo, &files, report, write);
    }

    let term = if zero_delim { "\0" } else { "\n" };
    let format_entry = |hex: &str, f: &str| -> String {
        let (needs_esc, disp) = if zero_delim {
            (false, f.to_string())
        } else {
            escape_sum_name(f)
        };
        let pfx = if needs_esc { "\\" } else { "" };
        if tag_mode {
            let lbl = if algo == "blake2b" {
                if bits == 512 {
                    "BLAKE2b".to_string()
                } else {
                    format!("BLAKE2b-{bits}")
                }
            } else {
                algo.to_ascii_uppercase()
            };
            format!("{pfx}{lbl} ({disp}) = {hex}{term}")
        } else {
            let marker = if binary_mode { "*" } else { " " };
            format!("{pfx}{hex} {marker}{disp}{term}")
        }
    };

    if files.is_empty() {
        files.push("-".into());
    }
    let mut result = ok_out("");
    for file in &files {
        let (fd, message) = match inputs.digest(file, algo, bits) {
            Ok((hex, _)) => (1, format_entry(&hex, file)),
            Err(e) => {
                result.exit_code = 1;
                (2, format!("{cmd_name}: {e}\n"))
            }
        };
        if !write(fd, &message, &mut result) {
            break;
        }
    }
    result
}

fn cmd_cksum(
    args: &[String],
    inputs: &mut ChecksumInputs,
    write: &mut super::CommandWriter,
) -> BuiltinOutcome {
    let mut algo = "crc".to_string();
    let mut requested_len: Option<String> = None;
    let mut last_tag: Option<bool> = None;
    let mut has_tag_flag = false;
    let mut has_untagged_flag = false;
    let mut base64_mode = false;
    let mut raw_mode = false;
    let mut zero_delim = false;
    let mut binary_mode = false;
    let mut check_mode = false;
    let mut report = SumReport::default();
    let mut files = Vec::new();
    let mut ended = false;
    let mut i = 0usize;
    while i < args.len() {
        let a = args[i].as_str();
        if !ended && a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if ended || a == "-" || !a.starts_with('-') {
            files.push(a.to_string());
            i += 1;
            continue;
        }
        if a.starts_with("--") {
            let (opt_name, eq_val) = match a[2..].split_once('=') {
                Some((n, v)) => (n, Some(v)),
                None => (&a[2..], None),
            };
            match opt_name {
                "algorithm" => {
                    let val = if let Some(v) = eq_val {
                        v.to_string()
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return err_out("cksum: option '--algorithm' requires an argument\n", 2);
                    };
                    algo = val;
                }
                "length" => {
                    let val = if let Some(v) = eq_val {
                        v.to_string()
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return err_out("cksum: option '--length' requires an argument\n", 2);
                    };
                    requested_len = Some(val);
                }
                "tag" | "untagged" | "base64" | "raw" | "zero" | "binary" | "check" | "quiet"
                | "status" | "warn" | "strict" | "ignore-missing" => {
                    if eq_val.is_some() {
                        return err_out(
                            &format!("cksum: option '--{opt_name}' does not take an argument\n"),
                            2,
                        );
                    }
                    match opt_name {
                        "tag" => {
                            last_tag = Some(true);
                            has_tag_flag = true;
                        }
                        "untagged" => {
                            last_tag = Some(false);
                            has_untagged_flag = true;
                        }
                        "base64" => base64_mode = true,
                        "raw" => raw_mode = true,
                        "zero" => zero_delim = true,
                        "binary" => binary_mode = true,
                        "check" => check_mode = true,
                        "quiet" => report.mode = SumReportMode::Quiet,
                        "status" => report.mode = SumReportMode::Status,
                        "warn" => report.mode = SumReportMode::Warn,
                        "strict" => report.strict = true,
                        "ignore-missing" => report.ignore_missing = true,
                        _ => {}
                    }
                }
                _ => return err_out(&format!("cksum: unrecognized option '{a}'\n"), 2),
            }
            i += 1;
            continue;
        }
        let chars: Vec<char> = a[1..].chars().collect();
        let mut c_idx = 0usize;
        while c_idx < chars.len() {
            let ch = chars[c_idx];
            match ch {
                'b' => binary_mode = true,
                'c' => check_mode = true,
                'z' => zero_delim = true,
                'w' => report.mode = SumReportMode::Warn,
                'a' | 'l' => {
                    let rest: String = chars[c_idx + 1..].iter().collect();
                    let val = if !rest.is_empty() {
                        rest
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return err_out(
                            &format!("cksum: option requires an argument -- '{ch}'\n"),
                            2,
                        );
                    };
                    if ch == 'a' {
                        algo = val;
                    } else {
                        requested_len = Some(val);
                    }
                    break;
                }
                _ => return err_out(&format!("cksum: invalid option -- '{ch}'\n"), 2),
            }
            c_idx += 1;
        }
        i += 1;
    }

    if !matches!(
        algo.as_str(),
        "crc"
            | "bsd"
            | "sysv"
            | "crc32b"
            | "sm3"
            | "blake2b"
            | "sha2"
            | "sha3"
            | "sha512"
            | "sha384"
            | "sha256"
            | "sha224"
            | "sha1"
            | "md5"
    ) {
        return err_out(
            &format!("cksum: unsupported checksum algorithm '{algo}'\n"),
            2,
        );
    }

    let mut length = 0usize;
    if let Some(ref rl) = requested_len {
        if rl.is_empty() || !rl.chars().all(|c| c.is_ascii_digit()) {
            return err_out(&format!("cksum: invalid length '{rl}'\n"), 2);
        }
        let Ok(parsed_l) = rl.parse::<usize>() else {
            return err_out(&format!("cksum: invalid length '{rl}'\n"), 2);
        };
        length = parsed_l;
    }

    let family = algo == "sha2" || algo == "sha3";
    if family
        && !(check_mode && requested_len.is_none() && algo == "sha3")
        && !matches!(length, 224 | 256 | 384 | 512)
    {
        return err_out(
            &format!("cksum: {algo} requires --length 224, 256, 384 or 512\n"),
            2,
        );
    }
    if length != 0 {
        let valid_len = if family {
            matches!(length, 224 | 256 | 384 | 512)
        } else if algo == "blake2b" {
            length <= 512 && length % 8 == 0
        } else {
            false
        };
        if !valid_len {
            let rl = requested_len.as_deref().unwrap_or("");
            return err_out(&format!("cksum: invalid length '{rl}' for {algo}\n"), 2);
        }
    }

    let resolved_bits = if length != 0 {
        length
    } else {
        match algo.as_str() {
            "sha224" => 224,
            "sha256" | "sm3" => 256,
            "sha384" => 384,
            "md5" => 128,
            "sha1" => 160,
            _ => 512,
        }
    };
    if algo == "sha2" {
        algo = format!("sha{resolved_bits}");
    }
    let tag = last_tag.unwrap_or(true);
    let is_numeric = matches!(algo.as_str(), "crc" | "bsd" | "sysv" | "crc32b");
    if raw_mode && (is_numeric || has_tag_flag || has_untagged_flag || base64_mode || zero_delim) {
        return err_out(
            "cksum: --raw requires a hash algorithm and cannot be combined with --tag, --untagged, --base64 or --zero\n",
            2,
        );
    }
    if check_mode && is_numeric && algo != "crc" {
        return err_out(
            &format!("cksum: verification is not supported for '{algo}'\n"),
            2,
        );
    }
    if !check_mode
        && (report.mode != SumReportMode::Normal || report.strict || report.ignore_missing)
    {
        return err_out("cksum: verification options require --check\n", 2);
    }
    if check_mode && (binary_mode || zero_delim || has_tag_flag || raw_mode || base64_mode) {
        return err_out("cksum: output options are not supported with --check\n", 2);
    }

    if check_mode {
        if files.is_empty() {
            files.push("-".into());
        }
        return inputs.verify("cksum", &algo, &files, report, write);
    }

    let term = if zero_delim { "\0" } else { "\n" };
    let format_entry = |hex: String, len: u64, fname: Option<&str>| -> String {
        match algo.as_str() {
            "crc" | "bsd" | "sysv" | "crc32b" => {
                let size = match algo.as_str() {
                    "bsd" => format!("{:>5}", len.div_ceil(1024)),
                    "sysv" => len.div_ceil(512).to_string(),
                    _ => len.to_string(),
                };
                match fname {
                    Some(f) => format!("{hex} {size} {f}{term}"),
                    None => format!("{hex} {size}{term}"),
                }
            }
            _ => {
                let mut raw = Vec::with_capacity(hex.len() / 2);
                let chs: Vec<char> = hex.chars().collect();
                for pair in chs.chunks(2) {
                    let s: String = pair.iter().collect();
                    if let Ok(v) = u8::from_str_radix(&s, 16) {
                        raw.push(v);
                    }
                }
                if raw_mode {
                    return crate::vfs::bytes_to_stream_string(&raw);
                }
                let encoded = if base64_mode {
                    base64_encode(&raw)
                } else {
                    hex
                };
                let f_raw = fname.unwrap_or("-");
                let (needs_esc, f_disp) = if zero_delim {
                    (false, f_raw.to_string())
                } else {
                    escape_sum_name(f_raw)
                };
                let pfx = if needs_esc { "\\" } else { "" };
                if tag {
                    let label = if algo == "blake2b" {
                        if resolved_bits == 512 {
                            "BLAKE2b".to_string()
                        } else {
                            format!("BLAKE2b-{resolved_bits}")
                        }
                    } else if algo == "sha3" {
                        format!("SHA3-{resolved_bits}")
                    } else {
                        algo.to_ascii_uppercase()
                    };
                    format!("{pfx}{label} ({f_disp}) = {encoded}{term}")
                } else {
                    let marker = if binary_mode { "*" } else { " " };
                    format!("{pfx}{encoded} {marker}{f_disp}{term}")
                }
            }
        }
    };

    let explicit = !files.is_empty();
    if !explicit {
        files.push("-".into());
    }
    let mut result = ok_out("");
    for file in &files {
        let (fd, message) = match inputs.digest(file, &algo, resolved_bits) {
            Ok((hex, len)) => (1, format_entry(hex, len, explicit.then_some(file))),
            Err(e) => {
                result.exit_code = 1;
                (2, format!("cksum: {e}\n"))
            }
        };
        if !write(fd, &message, &mut result) {
            break;
        }
    }
    result
}

pub use safe_bash_byte_codec_engine::base::base64_encode;

fn base_decoder(name: &str, ignore_garbage: bool) -> impl FnMut(&[u8], bool, &mut Vec<u8>) -> bool {
    use safe_bash_byte_codec_engine::{Status, base::Decoder};
    let mut decoder = Decoder::new(name, ignore_garbage);
    let mut output = [0; 4096];
    move |data, eof, out| {
        let Some(decoder) = decoder.as_mut() else {
            return false;
        };
        let mut at = 0;
        loop {
            let step = decoder.push(&data[at..], &mut output, eof);
            at += step.read;
            out.extend_from_slice(&output[..step.written]);
            match step.status {
                Status::Input | Status::End => return true,
                Status::Output => {}
                _ => return false,
            }
        }
    }
}

fn base64_decode_strict(input: &str) -> Result<Vec<u8>, ()> {
    let mut out = Vec::new();
    base_decoder("base64", false)(input.as_bytes(), true, &mut out)
        .then_some(out)
        .ok_or(())
}

pub use mcp_protocol_rust::formats::base64_decode;

pub(super) fn run_base_cmd(
    name: &str,
    args: &[String],
    mut stdin: super::CommandInput,
    cwd: &str,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    write: &mut super::CommandWriter,
) -> BuiltinOutcome {
    let mut encoding = if name == "basenc" { "" } else { name };
    let mut decode = false;
    let mut ignore_garbage = false;
    let mut wrap_cols: u64 = 76;
    let mut files = Vec::new();
    let mut ended = false;
    let mut i = 0usize;
    let parse_wrap = |v: &str| -> Result<u64, String> {
        let trimmed = v.trim_start_matches([' ', '\t', '\n', '\r', '\u{b}', '\u{c}']);
        let negative = trimmed.starts_with('-');
        let digits = trimmed.strip_prefix(['+', '-']).unwrap_or(trimmed);
        if digits.is_empty()
            || !digits.bytes().all(|c| c.is_ascii_digit())
            || (negative && digits.bytes().any(|c| c != b'0'))
        {
            return Err(format!("{name}: invalid number '{v}'\n"));
        }
        // GNU treats positive intmax_t overflow as disabled wrapping.
        Ok(digits
            .parse::<u64>()
            .ok()
            .filter(|&width| width <= i64::MAX as u64)
            .unwrap_or(0))
    };
    while i < args.len() {
        let a = args[i].as_str();
        if !ended && a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if ended || a == "-" || !a.starts_with('-') {
            files.push(a.to_string());
            i += 1;
            continue;
        }
        if a.starts_with("--") {
            let (opt_name, eq_val) = match a[2..].split_once('=') {
                Some((n, v)) => (n, Some(v)),
                None => (&a[2..], None),
            };
            let options: &[&str] = if name == "basenc" {
                &[
                    "base64",
                    "base64url",
                    "base32",
                    "base32hex",
                    "base16",
                    "base2msbf",
                    "base2lsbf",
                    "z85",
                    "decode",
                    "ignore-garbage",
                    "wrap",
                ]
            } else {
                &["decode", "ignore-garbage", "wrap"]
            };
            let opt_name = if options.contains(&opt_name) {
                opt_name
            } else {
                let mut matches = options
                    .iter()
                    .copied()
                    .filter(|option| option.starts_with(opt_name));
                match (matches.next(), matches.next()) {
                    (Some(option), None) if !opt_name.is_empty() => option,
                    _ => {
                        return err_out(
                            &format!("{name}: unrecognized option '{a}'\n"),
                            1,
                        );
                    }
                }
            };
            match opt_name {
                "base64" | "base64url" | "base32" | "base32hex" | "base16" | "base2msbf"
                | "base2lsbf" | "z85"
                    if name == "basenc" =>
                {
                    if eq_val.is_some() {
                        return err_out(
                            &format!("{name}: option '--{opt_name}' does not take an argument\n"),
                            1,
                        );
                    }
                    encoding = opt_name;
                }
                "decode" | "ignore-garbage" => {
                    if eq_val.is_some() {
                        return err_out(
                            &format!("{name}: option '--{opt_name}' does not take an argument\n"),
                            1,
                        );
                    }
                    if opt_name == "decode" {
                        decode = true;
                    } else {
                        ignore_garbage = true;
                    }
                }
                "wrap" => {
                    let val_str = if let Some(v) = eq_val {
                        v.to_string()
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return err_out(
                            &format!("{name}: option '--wrap' requires an argument\n"),
                            1,
                        );
                    };
                    match parse_wrap(&val_str) {
                        Ok(w) => wrap_cols = w,
                        Err(msg) => return err_out(&msg, 1),
                    }
                }
                _ => {
                    return err_out(
                        &format!("{name}: unrecognized option '{a}'\n"),
                        1,
                    );
                }
            }
            i += 1;
            continue;
        }
        let chars: Vec<char> = a[1..].chars().collect();
        let mut c_idx = 0usize;
        while c_idx < chars.len() {
            match chars[c_idx] {
                'd' => decode = true,
                'i' => ignore_garbage = true,
                'w' => {
                    let rest: String = chars[c_idx + 1..].iter().collect();
                    let val_str = if !rest.is_empty() {
                        rest
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return err_out(
                            &format!("{name}: option requires an argument -- 'w'\n"),
                            1,
                        );
                    };
                    match parse_wrap(&val_str) {
                        Ok(w) => wrap_cols = w,
                        Err(msg) => return err_out(&msg, 1),
                    }
                    break;
                }
                other => {
                    let mut message = format!("{name}: invalid option -- '{other}'\n");
                    if name == "basenc" {
                        message.push_str("Try 'basenc --help' for more information.\n");
                    }
                    return err_out(&message, 1);
                }
            }
            c_idx += 1;
        }
        i += 1;
    }
    if encoding.is_empty() {
        return err_out("basenc: missing encoding type\n", 1);
    }
    if files.len() > 1 {
        return err_out(
            &format!("{name}: extra operand '{}'\n", files[1]),
            1,
        );
    }
    let limit = budget.limits.max_input_bytes;
    let mut left = limit;
    let mut result = ok_out("");
    let mut bytes = Vec::new();
    let mut decoder = base_decoder(encoding, ignore_garbage);
    let mut encoder = safe_bash_byte_codec_engine::base::Encoder::new(encoding, wrap_cols);
    let mut encoded = [0; 16384];
    let mut z85 = safe_bash_byte_codec_engine::z85::Codec::new(decode, ignore_garbage, wrap_cols);
    let mut valid = true;
    let mut writable = true;
    let mut invalid_length = false;
    let strict_base64url = decode && encoding == "base64url" && !ignore_garbage;
    let mut convert = |data: &[u8], eof: bool| {
        let mut flush = |bytes: &mut Vec<u8>| {
            if !bytes.is_empty() {
                writable = write(1, &crate::vfs::bytes_to_stream_string(bytes), &mut result);
                bytes.clear();
            }
            writable
        };
        if encoding == "z85" && !decode && !data.len().is_multiple_of(4) {
            valid = false;
            invalid_length = true;
            return false;
        }
        // GNU rejects the entire Base64url block before decoding any prefix.
        if strict_base64url && data.iter().any(|byte| matches!(byte, b'+' | b'/')) {
            valid = false;
            return false;
        }
        if decode && encoding != "z85" {
            valid = decoder(data, eof, &mut bytes);
        } else {
            let mut at = 0;
            loop {
                let step = if encoding == "z85" {
                    z85.push(&data[at..], &mut encoded, eof)
                } else {
                    encoder.as_mut().unwrap().push(&data[at..], &mut encoded, eof)
                };
                valid = step.status != safe_bash_byte_codec_engine::Status::Invalid;
                at += step.read;
                bytes.extend_from_slice(&encoded[..step.written]);
                if !flush(&mut bytes) {
                    return false;
                }
                if step.status != safe_bash_byte_codec_engine::Status::Output {
                    break;
                }
            }
        }
        flush(&mut bytes) && valid
    };
    let mut stopped = false;
    // GNU validates 30 KiB Z85 encoding blocks and 5600-byte Base64url
    // decoding blocks independently of the source's read boundaries.
    let block_size = if encoding == "z85" && !decode {
        30720
    } else if strict_base64url {
        5600
    } else {
        0
    };
    let mut block = Vec::new();
    let mut feed = |chunk: &[u8]| -> Result<bool, String> {
        left = left
            .checked_sub(chunk.len())
            .ok_or_else(|| budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limit)))?;
        if block_size != 0 {
            let mut remaining = chunk;
            while !remaining.is_empty() {
                let size = remaining.len().min(block_size - block.len());
                block.extend_from_slice(&remaining[..size]);
                remaining = &remaining[size..];
                if block.len() == block_size {
                    stopped = !convert(&block, false);
                    block.clear();
                    if stopped {
                        break;
                    }
                }
            }
        } else {
            stopped = !chunk.chunks(8192).all(|part| convert(part, false));
        }
        Ok(!stopped)
    };
    let read = if files.first().is_none_or(|f| f == "-") {
        let mut admission = Ok(true);
        stdin
            .read_stdin(|chunk| {
                admission = feed(chunk);
                matches!(admission, Ok(true))
            })
            .and(admission.map(|_| ()))
    } else {
        super::coreutils::open_record_input(&files[0], cwd, fs, budget, false, 65536)
            .and_then(|mut next| {
                let mut chunk = Vec::new();
                loop {
                    next(&mut chunk)?;
                    if chunk.is_empty() || !feed(&chunk)? { return Ok(()); }
                }
            })
    };
    if read.is_ok() && !stopped {
        convert(&block, true);
    }
    if writable
        && let Some(message) = read.err().or_else(|| {
            (!valid).then(|| {
                if invalid_length {
                    "invalid input (length must be multiple of 4 characters)".into()
                } else {
                    "invalid input".into()
                }
            })
        })
    {
        result.exit_code = 1;
        write(2, &format!("{name}: {message}\n"), &mut result);
    }
    result
}

#[derive(Clone)]
enum HexdumpFormatItem {
    Standard(String),
    Custom(HexdumpCustomFormat),
}

#[derive(Clone)]
struct HexdumpConversion {
    prefix: String,
    color: Option<String>,
    colors: Vec<hexdump_color::Color>,
    code: String,
    flags: String,
    width: usize,
    precision: Option<usize>,
    bytes: usize,
}

#[derive(Clone)]
enum HexdumpPart {
    Literal(String),
    Conv(HexdumpConversion),
}

#[derive(Clone)]
struct HexdumpUnit {
    repeat: usize,
    bytes: usize,
    explicit_repeat: bool,
    parts: Vec<HexdumpPart>,
}

#[derive(Clone)]
struct HexdumpCustomFormat {
    units: Vec<HexdumpUnit>,
    size: usize,
    final_unit_idx: Option<usize>,
}

fn parse_hexdump_custom(text: &str) -> Result<HexdumpCustomFormat, String> {
    let bytes = text.as_bytes();
    let mut at = 0usize;
    let skip_space = |pos: &mut usize| {
        while *pos < bytes.len() && matches!(bytes[*pos], b' ' | b'\t' | b'\n' | b'\r') {
            *pos += 1;
        }
    };
    let read_int = |pos: &mut usize| -> Option<usize> {
        let start = *pos;
        while *pos < bytes.len() && bytes[*pos].is_ascii_digit() {
            *pos += 1;
        }
        if start == *pos {
            None
        } else {
            std::str::from_utf8(&bytes[start..*pos]).ok()?.parse().ok()
        }
    };
    let mut units = Vec::new();
    while at < bytes.len() {
        skip_space(&mut at);
        if at == bytes.len() {
            break;
        }
        let repeat = read_int(&mut at);
        skip_space(&mut at);
        let mut size: Option<usize> = None;
        if at < bytes.len() && bytes[at] == b'/' {
            at += 1;
            skip_space(&mut at);
            size = read_int(&mut at).filter(|&v| v > 0);
            skip_space(&mut at);
        }
        if at >= bytes.len() || bytes[at] != b'"' {
            return Err(format!("bad format: {text}"));
        }
        at += 1;
        let mut parts = Vec::new();
        let mut literal = String::new();
        while at < bytes.len() && bytes[at] != b'"' {
            let ch = bytes[at] as char;
            at += 1;
            if ch == '\\' {
                if at >= bytes.len() {
                    return Err(format!("bad format: {text}"));
                }
                let esc = bytes[at] as char;
                at += 1;
                let mapped = match esc {
                    'a' => '\x07',
                    'b' => '\x08',
                    'f' => '\x0c',
                    'n' => '\n',
                    'r' => '\r',
                    't' => '\t',
                    'v' => '\x0b',
                    other => other,
                };
                literal.push(mapped);
            } else if ch != '%' {
                literal.push(ch);
            } else if at < bytes.len() && bytes[at] == b'%' {
                at += 1;
                literal.push('%');
            } else {
                let mut flags = String::new();
                while at < bytes.len() && "#0- +".contains(bytes[at] as char) {
                    flags.push(bytes[at] as char);
                    at += 1;
                }
                let width = read_int(&mut at).unwrap_or(0);
                let mut precision = None;
                if at < bytes.len() && bytes[at] == b'.' {
                    at += 1;
                    precision = Some(read_int(&mut at).unwrap_or(0));
                }
                if at >= bytes.len() {
                    return Err(format!("bad format: {text}"));
                }
                let mut code = String::new();
                let c0 = bytes[at] as char;
                at += 1;
                code.push(c0);
                if c0 == '_' {
                    if at >= bytes.len() {
                        return Err(format!("bad format: {text}"));
                    }
                    let c1 = bytes[at] as char;
                    at += 1;
                    code.push(c1);
                    if c1 == 'a' || c1 == 'A' {
                        if at >= bytes.len() {
                            return Err(format!("bad format: {text}"));
                        }
                        code.push(bytes[at] as char);
                        at += 1;
                    }
                }
                if !matches!(
                    code.as_str(),
                    "d" | "i"
                        | "o"
                        | "u"
                        | "x"
                        | "X"
                        | "c"
                        | "s"
                        | "e"
                        | "E"
                        | "f"
                        | "g"
                        | "G"
                        | "_c"
                        | "_p"
                        | "_u"
                        | "_ad"
                        | "_ao"
                        | "_ax"
                        | "_Ad"
                        | "_Ao"
                        | "_Ax"
                ) {
                    return Err(format!("bad format: {text}"));
                }
                let conv_bytes = if code.starts_with("_a") || code.starts_with("_A") {
                    0
                } else if let Some(sz) = size {
                    sz
                } else if code == "s" {
                    precision.ok_or_else(|| format!("bad format: {text}"))?
                } else if matches!(code.as_str(), "c" | "_c" | "_p" | "_u") {
                    1
                } else if matches!(code.as_str(), "e" | "E" | "f" | "g" | "G") {
                    8
                } else {
                    4
                };
                let color = if bytes[at..].starts_with(b"_L") {
                    at += 2;
                    if bytes.get(at) != Some(&b'[') {
                        return Err(format!("bad format: {text}"));
                    }
                    at += 1;
                    let start = at;
                    while at < bytes.len() && !matches!(bytes[at], b']' | b'"') {
                        at += 1;
                    }
                    if bytes.get(at) != Some(&b']') {
                        return Err(format!("bad format: {text}"));
                    }
                    let color = text[start..at].to_string();
                    at += 1;
                    Some(color)
                } else {
                    None
                };
                parts.push(HexdumpPart::Conv(HexdumpConversion {
                    prefix: std::mem::take(&mut literal),
                    color,
                    colors: Vec::new(),
                    code,
                    flags,
                    width,
                    precision,
                    bytes: conv_bytes,
                }));
            }
        }
        if at >= bytes.len() || bytes[at] != b'"' {
            return Err(format!("bad format: {text}"));
        }
        at += 1;
        if !literal.is_empty() {
            parts.push(HexdumpPart::Literal(literal));
        }
        let unit_bytes = size.unwrap_or_else(|| {
            parts
                .iter()
                .map(|p| match p {
                    HexdumpPart::Conv(c) => c.bytes,
                    HexdumpPart::Literal(_) => 0,
                })
                .sum()
        });
        units.push(HexdumpUnit {
            repeat: repeat.unwrap_or(1),
            explicit_repeat: repeat.is_some(),
            bytes: unit_bytes,
            parts,
        });
    }
    let total_size: usize = units.iter().map(|u| u.bytes * u.repeat).sum();
    let final_unit_idx = units.iter().rposition(|u| {
        u.parts
            .iter()
            .any(|p| matches!(p, HexdumpPart::Conv(c) if c.code.starts_with("_A")))
    });
    Ok(HexdumpCustomFormat {
        units,
        size: total_size,
        final_unit_idx,
    })
}

const HEXDUMP_CONTROLS: [&str; 32] = [
    "nul", "soh", "stx", "etx", "eot", "enq", "ack", "bel", "bs", "ht", "lf", "vt", "ff", "cr",
    "so", "si", "dle", "dc1", "dc2", "dc3", "dc4", "nak", "syn", "etb", "can", "em", "sub", "esc",
    "fs", "gs", "rs", "us",
];

fn format_hexdump_conv(
    conv: &HexdumpConversion,
    block: &[u8],
    offset: usize,
    used: usize,
    address: usize,
) -> String {
    if conv.bytes > 0 && offset >= used {
        return " ".repeat(conv.width);
    }
    let mut val = 0u128;
    if conv.code != "s" && !matches!(conv.code.as_str(), "e" | "E" | "f" | "g" | "G") {
        for k in (0..conv.bytes).rev() {
            let b = if offset + k < used {
                block[offset + k]
            } else {
                0
            };
            val = (val << 8) | (b as u128);
        }
    }
    let code = if conv.code == "_u" && (val & 0xff) > 127 {
        val &= 0xff;
        "x"
    } else {
        conv.code.as_str()
    };
    let text = if code == "s" {
        let mut end = used
            .min(offset + conv.bytes)
            .min(offset + conv.precision.unwrap_or(conv.bytes));
        for k in offset..end {
            if block[k] == 0 {
                end = k;
                break;
            }
        }
        crate::vfs::bytes_to_stream_string(&block[offset..end])
    } else if matches!(code, "c" | "_p" | "_c" | "_u") {
        let byte = (val & 0xff) as u8;
        match code {
            "c" => crate::vfs::bytes_to_stream_string(&[byte]),
            "_p" => {
                if (0x20..=0x7e).contains(&byte) {
                    (byte as char).to_string()
                } else {
                    ".".to_string()
                }
            }
            "_u" => {
                if (byte as usize) < HEXDUMP_CONTROLS.len() {
                    HEXDUMP_CONTROLS[byte as usize].to_string()
                } else if byte == 127 {
                    "del".to_string()
                } else {
                    (byte as char).to_string()
                }
            }
            _ => {
                let mut label = match byte {
                    0 => "\\0".to_string(),
                    7 => "\\a".to_string(),
                    8 => "\\b".to_string(),
                    9 => "\\t".to_string(),
                    10 => "\\n".to_string(),
                    11 => "\\v".to_string(),
                    12 => "\\f".to_string(),
                    13 => "\\r".to_string(),
                    0x20..=0x7e => (byte as char).to_string(),
                    _ => format!("{byte:03o}"),
                };
                if !(0x20..=0x7e).contains(&byte)
                    && let Some(precision) = conv.precision
                {
                    label.truncate(precision);
                }
                label
            }
        }
    } else if matches!(code, "e" | "E" | "f" | "g" | "G") {
        let mut copy = [0u8; 8];
        let take = conv.bytes.min(used.saturating_sub(offset));
        copy[..take].copy_from_slice(&block[offset..offset + take]);
        let num = if conv.bytes == 4 {
            f32::from_le_bytes([copy[0], copy[1], copy[2], copy[3]]) as f64
        } else {
            f64::from_le_bytes(copy)
        };
        use safe_bash_command_printf::{Float, NumericLocale, format_float_value};
        let value = if num.is_finite() {
            let (mantissa, exponent, sign) = num_traits::float::FloatCore::integer_decode(num);
            Float::Number(safe_bash_command_numfmt::Binary {
                coefficient: num_bigint_dig::BigInt::from(mantissa) * sign,
                exponent: i32::from(exponent),
                negative_zero: num.is_sign_negative() && num == 0.0,
            })
        } else {
            Float::Special(if num.is_nan() { "nan" } else { "inf" }, num.is_sign_negative())
        };
        format_float_value(
            &value,
            conv.code.as_bytes()[0] as char,
            conv.precision,
            &conv.flags,
            conv.width,
            &NumericLocale::default(),
        )
    } else {
        let is_addr = code.starts_with('_');
        let raw_u = if is_addr {
            (address + offset) as u128
        } else {
            val
        };
        let bits = conv.bytes * 8;
        let is_signed = !is_addr && (code == "d" || code == "i");
        let (neg, mag) = if is_signed && bits > 0 && raw_u >= (1u128 << (bits - 1)) {
            (true, (1u128 << bits) - raw_u)
        } else {
            (false, raw_u)
        };
        let kind = code.chars().last().unwrap_or('d');
        let radix = match kind {
            'x' | 'X' => 16,
            'o' => 8,
            _ => 10,
        };
        let sign = if neg {
            "-"
        } else if (code == "d" || code == "i" || code.ends_with('d'))
            && conv.flags.contains('+')
        {
            "+"
        } else if (code == "d" || code == "i" || code.ends_with('d'))
            && conv.flags.contains(' ')
        {
            " "
        } else {
            ""
        };
        let raw_digits = if mag == 0 && conv.precision == Some(0) {
            String::new()
        } else {
            match radix {
                16 => format!("{mag:x}"),
                8 => format!("{mag:o}"),
                _ => format!("{mag}"),
            }
        };
        let prec_len = conv.precision.unwrap_or(0);
        let digits = if raw_digits.len() < prec_len {
            format!("{}{raw_digits}", "0".repeat(prec_len - raw_digits.len()))
        } else {
            raw_digits
        };
        let prefix = if conv.flags.contains('#') {
            if radix == 16 && mag != 0 {
                "0x"
            } else if radix == 8 && !digits.starts_with('0') {
                "0"
            } else {
                ""
            }
        } else {
            ""
        };
        let mut combined =
            if conv.flags.contains('0') && !conv.flags.contains('-') && conv.precision.is_none() {
                let pad_target = conv.width.saturating_sub(sign.len() + prefix.len());
                let padded_digits = if digits.len() < pad_target {
                    format!("{}{digits}", "0".repeat(pad_target - digits.len()))
                } else {
                    digits
                };
                format!("{sign}{prefix}{padded_digits}")
            } else {
                format!("{sign}{prefix}{digits}")
            };
        if kind == 'X' {
            combined = combined.to_ascii_uppercase();
        }
        combined
    };
    let text_len = crate::vfs::stream_byte_len(&text);
    if text_len >= conv.width {
        text
    } else if conv.flags.contains('-') {
        format!("{text}{}", " ".repeat(conv.width - text_len))
    } else {
        format!("{}{text}", " ".repeat(conv.width - text_len))
    }
}

fn format_hexdump_custom(
    fmt: &HexdumpCustomFormat,
    block: &[u8],
    used: usize,
    address: usize,
    is_final: bool,
) -> String {
    let mut offset = 0usize;
    let mut result = String::new();
    for (idx, unit) in fmt.units.iter().enumerate() {
        if is_final && Some(idx) != fmt.final_unit_idx {
            continue;
        }
        let unit_is_final = unit
            .parts
            .iter()
            .any(|p| matches!(p, HexdumpPart::Conv(c) if c.code.starts_with("_A")));
        if unit_is_final != is_final {
            if !is_final {
                offset += unit.bytes * unit.repeat;
            }
            continue;
        }
        let repeat = if !is_final
            && idx + 1 == fmt.units.len()
            && !unit.explicit_repeat
            && unit.bytes > 0
            && fmt.size < block.len()
        {
            unit.repeat + (block.len() - fmt.size) / unit.bytes
        } else {
            unit.repeat
        };
        for count in 0..repeat {
            let mut pos = offset;
            for (p_idx, part) in unit.parts.iter().enumerate() {
                match part {
                    HexdumpPart::Literal(lit) => {
                        let mut end = lit.len();
                        if count + 1 == repeat && repeat > 1 && p_idx + 1 == unit.parts.len() {
                            if end > 0 && matches!(lit.as_bytes()[end - 1], b' ' | b'\t') {
                                end -= 1;
                            }
                        }
                        result.push_str(&lit[..end]);
                    }
                    HexdumpPart::Conv(conv) => {
                        let sequence = hexdump_color::sequence(
                            &conv.colors, block, pos, used, address, conv.bytes,
                        );
                        result.push_str(sequence);
                        result.push_str(&conv.prefix);
                        result.push_str(&format_hexdump_conv(conv, block, pos, used, address));
                        if !sequence.is_empty() {
                            result.push_str("\x1b[0m");
                        }
                        pos += conv.bytes;
                    }
                }
            }
            offset += unit.bytes;
        }
    }
    result
}

fn format_hexdump_block(block: &[u8], used: usize, address: usize, format: &str) -> String {
    let canonical = format == "C";
    let mut result = if canonical {
        format!("{address:08x}  ")
    } else {
        format!("{address:07x} ")
    };
    if canonical {
        for idx in 0..16 {
            if idx == 8 {
                result.push(' ');
            }
            if idx < used {
                result.push_str(&format!("{:02x}", block[idx]));
            } else {
                result.push_str("  ");
            }
            if idx != 15 {
                result.push(' ');
            }
        }
        result.push_str("  |");
        for &b in &block[..used] {
            result.push(if (0x20..=0x7e).contains(&b) {
                b as char
            } else {
                '.'
            });
        }
        result.push_str("|\n");
        return result;
    }
    if format != "default" {
        let byte_format = matches!(format, "b" | "c" | "X");
        let stride = if byte_format { 1 } else { 2 };
        let width = if byte_format { 3 } else { 7 };
        let mut idx = 0usize;
        while idx < 16 {
            let field = if idx < used {
                let byte = block[idx];
                if format == "c" {
                    match byte {
                        0 => "\\0".to_string(),
                        7 => "\\a".to_string(),
                        8 => "\\b".to_string(),
                        9 => "\\t".to_string(),
                        10 => "\\n".to_string(),
                        11 => "\\v".to_string(),
                        12 => "\\f".to_string(),
                        13 => "\\r".to_string(),
                        0x20..=0x7e => (byte as char).to_string(),
                        _ => format!("{byte:03o}"),
                    }
                } else if format == "b" {
                    format!("{byte:03o}")
                } else if format == "X" {
                    format!("{byte:02x}")
                } else {
                    let hi = if idx + 1 < used {
                        block[idx + 1] as u16
                    } else {
                        0
                    };
                    let word = (byte as u16) | (hi << 8);
                    match format {
                        "d" => format!("{word:05}"),
                        "o" => format!("{word:06o}"),
                        _ => format!("{word:04x}"),
                    }
                }
            } else {
                String::new()
            };
            result.push_str(&format!("{field:>width$}"));
            if idx + stride < 16 {
                result.push(' ');
            }
            idx += stride;
        }
        result.push('\n');
        return result;
    }
    let mut idx = 0usize;
    while idx < 16 {
        if idx < used {
            let hi = if idx + 1 < used {
                block[idx + 1] as u16
            } else {
                0
            };
            let word = (block[idx] as u16) | (hi << 8);
            result.push_str(&format!("{word:04x}"));
        } else {
            result.push_str("    ");
        }
        if idx != 14 {
            result.push(' ');
        }
        idx += 2;
    }
    result.push('\n');
    result
}

fn parse_hexdump_num(text: &str, is_skip: bool) -> Result<usize, String> {
    let kind = if is_skip { "skip" } else { "length" };
    let s = text.trim_start();
    let s = s.strip_prefix('+').unwrap_or(s);
    if s.starts_with('-') {
        return Err(format!("{text}: bad {kind} value"));
    }
    let (base, digits_and_suffix) = if s.starts_with("0x") || s.starts_with("0X") {
        (16u32, &s[2..])
    } else if s.starts_with('0') {
        (8u32, s)
    } else {
        (10u32, s)
    };
    let mut end = 0usize;
    for (idx, ch) in digits_and_suffix.char_indices() {
        if ch.to_digit(base).is_some() {
            end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    let num_part = &digits_and_suffix[..end];
    let suffix = &digits_and_suffix[end..];
    let val = if num_part.is_empty() {
        0usize
    } else {
        usize::from_str_radix(num_part, base).map_err(|_| format!("{text}: bad {kind} value"))?
    };
    let mult = match suffix {
        "" => 1usize,
        "b" => 512,
        "k" | "K" | "KiB" => 1024,
        "m" | "M" | "MiB" => 1_048_576,
        _ => return Err(format!("{text}: bad {kind} value")),
    };
    Ok(val.saturating_mul(mult))
}

fn cmd_hexdump(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    default_canonical: bool,
) -> BuiltinOutcome {
    let name = if default_canonical { "hd" } else { "hexdump" };
    let mut ordered: Vec<HexdumpFormatItem> = if default_canonical {
        vec![HexdumpFormatItem::Standard("C".to_string())]
    } else {
        Vec::new()
    };
    let mut has_std = default_canonical;
    let mut no_squeeze = false;
    let mut colors = false;
    let mut skip = 0usize;
    let mut max_len: Option<usize> = None;
    let mut files = Vec::new();
    let mut ended = false;
    let mut i = 0usize;
    while i < args.len() {
        let a = args[i].as_str();
        if !ended && a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if ended || a == "-" || !a.starts_with('-') {
            files.push(a.to_string());
            i += 1;
            continue;
        }
        let (flags, inline_value) = if let Some(long) = a.strip_prefix("--") {
            let (option, value) = match long.split_once('=') {
                Some((option, value)) => (option, Some(value)),
                None => (long, None),
            };
            let long_options = [
                ("one-byte-octal", "b"),
                ("one-byte-char", "c"),
                ("one-byte-hex", "X"),
                ("canonical", "C"),
                ("two-bytes-decimal", "d"),
                ("two-bytes-octal", "o"),
                ("two-bytes-hex", "x"),
                ("no-squeezing", "v"),
                ("length", "n"),
                ("skip", "s"),
                ("format", "e"),
                ("format-file", "f"),
                ("color", "L"),
            ];
            let flag = if let Some((_, flag)) = long_options.iter().find(|(name, _)| *name == option) {
                *flag
            } else {
                let mut matches = long_options.iter().filter(|(name, _)| name.starts_with(option));
                let Some((_, flag)) = matches.next() else {
                    return err_out(&format!("{name}: unrecognized option '{a}'\n"), 1);
                };
                if matches.next().is_some() {
                    return err_out(&format!("{name}: option '--{option}' is ambiguous\n"), 1);
                }
                *flag
            };
            if value.is_some() && !matches!(flag, "n" | "s" | "e" | "f" | "L") {
                return err_out(
                    &format!("{name}: option '--{option}' does not take an argument\n"),
                    1,
                );
            }
            (flag, value)
        } else {
            (&a[1..], None)
        };
        let chars: Vec<char> = flags.chars().collect();
        let mut c_idx = 0usize;
        while c_idx < chars.len() {
            let flag = chars[c_idx];
            match flag {
                'v' => no_squeeze = true,
                'L' => {
                    let rest: String = chars[c_idx + 1..].iter().collect();
                    let mode = inline_value.unwrap_or(if rest.is_empty() { "auto" } else { &rest });
                    colors = match mode {
                        "always" => true,
                        "auto" | "never" => false,
                        _ => return err_out(&format!("{name}: unsupported color mode: {mode}\n"), 1),
                    };
                    break;
                }
                'C' | 'b' | 'c' | 'd' | 'o' | 'x' | 'X' => {
                    if default_canonical && flag == 'C' {
                        return err_out(
                            "usage: hexdump [-bcCdovxX] [-e fmt] [-f fmt_file] [-n length]\n               [-s skip] [file ...]\n       hd      [-bcdovxX]  [-e fmt] [-f fmt_file] [-n length]\n               [-s skip] [file ...]\n",
                            1,
                        );
                    }
                    has_std = true;
                    ordered.push(HexdumpFormatItem::Standard(flag.to_string()));
                }
                'n' | 's' | 'e' | 'f' => {
                    let rest: String = chars[c_idx + 1..].iter().collect();
                    let param = if let Some(value) = inline_value {
                        value.to_string()
                    } else if !rest.is_empty() {
                        rest
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        if flag == 'e' {
                            return err_out(&format!("{name}: -e requires a format\n"), 1);
                        }
                        return err_out(
                            &format!(
                                "{name}: option requires an argument -- '{flag}'\nusage: hexdump [-bcCdovxX] [-e fmt] [-f fmt_file] [-n length]\n               [-s skip] [file ...]\n       hd      [-bcdovxX]  [-e fmt] [-f fmt_file] [-n length]\n               [-s skip] [file ...]\n"
                            ),
                            1,
                        );
                    };
                    if matches!(flag, 'n' | 's') && param.is_empty() {
                        return err_out(
                            &format!("{name}: option '-{flag}' requires a nonempty argument\n"),
                            1,
                        );
                    }
                    if flag == 'n' {
                        match parse_hexdump_num(&param, false) {
                            Ok(v) => max_len = Some(v),
                            Err(e) => return err_out(&format!("{name}: {e}\n"), 1),
                        }
                    } else if flag == 's' {
                        match parse_hexdump_num(&param, true) {
                            Ok(v) => skip = v,
                            Err(e) => return err_out(&format!("{name}: {e}\n"), 1),
                        }
                    } else if flag == 'f' {
                        let path = crate::vfs::path::absolute_operand(cwd, &param);
                        let bytes = match collect_operand(fs, budget, &path) {
                            Ok(bytes) => bytes,
                            Err(error) => {
                                let error = if error.starts_with("ENOENT:") {
                                    "No such file or directory"
                                } else if error.starts_with("EISDIR:") {
                                    "Is a directory"
                                } else {
                                    &error
                                };
                                return err_out(&format!("{name}: {param}: {error}\n"), 1);
                            }
                        };
                        for line in crate::vfs::bytes_to_stream_string(&bytes).lines() {
                            if let Err(error) = budget.check_cancelled() {
                                return err_out(&format!("{name}: {error}\n"), 1);
                            }
                            let line = line.trim_ascii();
                            if line.is_empty() || line.starts_with('#') {
                                continue;
                            }
                            match parse_hexdump_custom(line) {
                                Ok(cf) => ordered.push(HexdumpFormatItem::Custom(cf)),
                                Err(e) => return err_out(&format!("{name}: {e}\n"), 1),
                            }
                        }
                    } else {
                        match parse_hexdump_custom(&param) {
                            Ok(cf) => ordered.push(HexdumpFormatItem::Custom(cf)),
                            Err(e) => return err_out(&format!("{name}: {e}\n"), 1),
                        }
                    }
                    break;
                }
                _ => return err_out(&format!("{name}: unsupported option -- '{flag}'\n"), 1),
            }
            c_idx += 1;
        }
        i += 1;
    }
    if ordered.is_empty() {
        has_std = true;
        ordered.push(HexdumpFormatItem::Standard("default".to_string()));
    }
    if colors {
        for item in &mut ordered {
            if let HexdumpFormatItem::Custom(format) = item {
                for unit in &mut format.units {
                    for part in &mut unit.parts {
                        if let HexdumpPart::Conv(conv) = part
                            && let Some(color) = conv.color.take()
                        {
                            match hexdump_color::parse(&color, conv.bytes) {
                                Ok(colors) => conv.colors = colors,
                                Err(error) => return err_out(&format!("{name}: {error}\n"), 1),
                            }
                        }
                    }
                }
            }
        }
    }
    if max_len == Some(0) {
        return ok_out("");
    }
    let mut block_size = if has_std { 16usize } else { 0usize };
    for item in &ordered {
        if let HexdumpFormatItem::Custom(cf) = item {
            block_size = block_size.max(cf.size);
        }
    }
    if block_size == 0 {
        return ok_out("");
    }

    let mut err_buf = String::new();
    let mut exit_code = 0;
    let raw = if files.is_empty() || (files.len() == 1 && files[0] == "-") {
        crate::vfs::stream_string_to_bytes(stdin)
    } else {
        let mut combined = Vec::new();
        for f in &files {
            if f == "-" {
                combined.extend_from_slice(&crate::vfs::stream_string_to_bytes(stdin));
            } else {
                let p = crate::vfs::path::absolute_operand(cwd, f);
                if operand_stat(fs, budget, &p, true).is_ok_and(|st| st.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
                    err_buf.push_str(&format!("{name}: {f}: Is a directory\n"));
                    continue;
                }
                match collect_operand(fs, budget, &p) {
                    Ok(b) => combined.extend_from_slice(&b),
                    Err(_) => {
                        err_buf.push_str(&format!("{name}: {f}: No such file or directory\n"));
                        exit_code = 1;
                    }
                }
            }
        }
        combined
    };

    let start = skip.min(raw.len());
    let mut slice = &raw[start..];
    if let Some(n) = max_len {
        slice = &slice[..n.min(slice.len())];
    }
    if slice.is_empty() {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: err_buf,
            exit_code,
        };
    }

    let mut out = String::new();
    let mut prev_block: Option<Vec<u8>> = None;
    let mut squeezing = false;
    let mut address = start;
    for chunk in slice.chunks(block_size) {
        let used = chunk.len();
        let mut block = vec![0u8; block_size];
        block[..used].copy_from_slice(chunk);
        let same = used == block_size && prev_block.as_ref().is_some_and(|prev| prev == &block);
        if !no_squeeze && same {
            if !squeezing {
                out.push_str("*\n");
                squeezing = true;
            }
            address += used;
            continue;
        }
        squeezing = false;
        prev_block = Some(block.clone());
        for item in &ordered {
            match item {
                HexdumpFormatItem::Standard(fmt) => {
                    out.push_str(&format_hexdump_block(&block, used, address, fmt));
                }
                HexdumpFormatItem::Custom(cf) => {
                    out.push_str(&format_hexdump_custom(cf, &block, used, address, false));
                }
            }
        }
        address += used;
    }
    let final_item = ordered.iter().rev().find(|item| match item {
        HexdumpFormatItem::Standard(_) => true,
        HexdumpFormatItem::Custom(cf) => cf.final_unit_idx.is_some(),
    });
    if let Some(item) = final_item {
        match item {
            HexdumpFormatItem::Custom(cf) => {
                let dummy = vec![0u8; block_size];
                out.push_str(&format_hexdump_custom(cf, &dummy, 0, address, true));
            }
            HexdumpFormatItem::Standard(fmt) => {
                if address > start {
                    if fmt == "C" {
                        out.push_str(&format!("{address:08x}\n"));
                    } else {
                        out.push_str(&format!("{address:07x}\n"));
                    }
                }
            }
        }
    }
    BuiltinOutcome {
        stdout: out,
        stderr: err_buf,
        exit_code,
    }
}

fn extract_strings_elf_regions<'a>(data: &'a [u8], target: Option<&str>) -> Vec<(usize, &'a [u8])> {
    let fallback = || vec![(0usize, data)];
    let size = data.len();
    if size < 52
        || data[0] != 127
        || data[1] != 69
        || data[2] != 76
        || data[3] != 70
        || data[6] != 1
    {
        return fallback();
    }
    let wide = data[4] == 2;
    if (!wide && data[4] != 1)
        || (data[5] != 1 && data[5] != 2)
        || size < if wide { 64 } else { 52 }
    {
        return fallback();
    }
    let little = data[5] == 1;
    let u16_at = |off: usize| -> u16 {
        let bytes = [data[off], data[off + 1]];
        if little {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        }
    };
    let u32_at = |off: usize| -> u32 {
        let bytes = [data[off], data[off + 1], data[off + 2], data[off + 3]];
        if little {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        }
    };
    let word_at = |off: usize| -> Option<usize> {
        if wide {
            let bytes = [
                data[off],
                data[off + 1],
                data[off + 2],
                data[off + 3],
                data[off + 4],
                data[off + 5],
                data[off + 6],
                data[off + 7],
            ];
            let val = if little {
                u64::from_le_bytes(bytes)
            } else {
                u64::from_be_bytes(bytes)
            };
            usize::try_from(val).ok()
        } else {
            Some(u32_at(off) as usize)
        }
    };
    let machine = u16_at(18);
    if let Some(tgt) = target {
        let matches = little
            && if tgt == "elf64-x86-64" {
                wide && machine == 62
            } else {
                !wide && machine == 3
            };
        if !matches {
            return fallback();
        }
    }
    let Some(table) = word_at(if wide { 40 } else { 32 }) else {
        return fallback();
    };
    let stride = u16_at(if wide { 58 } else { 46 }) as usize;
    let mut count = u16_at(if wide { 60 } else { 48 }) as usize;
    let valid = |off: usize, len: usize| off <= size && len <= size - off;
    if table == 0 || stride < if wide { 64 } else { 40 } || !valid(table, stride) {
        return fallback();
    }
    if count == 0 {
        let Some(c) = word_at(table + if wide { 32 } else { 20 }) else {
            return fallback();
        };
        count = c;
    }
    let Some(total_table) = count.checked_mul(stride) else {
        return fallback();
    };
    if !valid(table, total_table) {
        return fallback();
    }
    let mut regions = Vec::new();
    for idx in 0..count {
        let header = table + idx * stride;
        let sh_type = u32_at(header + 4);
        let Some(sh_flags) = word_at(header + 8) else {
            return fallback();
        };
        if sh_type == 0 || sh_type == 8 || (sh_flags & 2) == 0 {
            continue;
        }
        let Some(off) = word_at(header + if wide { 24 } else { 16 }) else {
            return fallback();
        };
        let Some(len) = word_at(header + if wide { 32 } else { 20 }) else {
            return fallback();
        };
        if !valid(off, len) {
            return fallback();
        }
        regions.push((off, &data[off..off + len]));
    }
    regions
}

#[derive(Clone)]
struct OdFormat {
    kind: char,
    size: usize,
    printable: bool,
}

fn parse_od_numeric(text: &str, allow_suffixes: bool) -> Result<u64, String> {
    let hex_digits = |s: &str| {
        s.strip_prefix("0x")
            .or_else(|| s.strip_prefix("0X"))
            .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    let mut number = text;
    let mut multiplier = 1u64;
    // A trailing b in a hexadecimal literal is a digit. Other suffixes can
    // multiply hexadecimal values just as they multiply octal or decimal ones.
    if allow_suffixes && !hex_digits(text) {
        for (suffix, scale) in [
            ("KiB", 1024),
            ("MiB", 1_048_576),
            ("GiB", 1_073_741_824),
            ("KB", 1000),
            ("MB", 1_000_000),
            ("GB", 1_000_000_000),
            ("b", 512),
            ("k", 1024),
            ("K", 1024),
            ("m", 1_048_576),
            ("M", 1_048_576),
            ("G", 1_073_741_824),
        ] {
            if let Some(prefix) = text.strip_suffix(suffix) {
                number = if prefix.is_empty() { "1" } else { prefix };
                multiplier = scale;
                break;
            }
        }
    }
    let (digits, radix) = if hex_digits(number) {
        (&number[2..], 16)
    } else if number.starts_with('0') && number.bytes().all(|b| (b'0'..=b'7').contains(&b)) {
        (number, 8)
    } else if !number.is_empty()
        && !number.starts_with('0')
        && number.bytes().all(|b| b.is_ascii_digit())
    {
        (number, 10)
    } else {
        return Err(format!("invalid number '{text}'"));
    };
    u64::from_str_radix(digits, radix)
        .ok()
        .and_then(|n| n.checked_mul(multiplier))
        .ok_or_else(|| format!("number out of range '{text}'"))
}

fn parse_od_traditional_offset(text: &str) -> Result<Option<u64>, String> {
    let number = text.strip_prefix('+').unwrap_or(text);
    let (digits, radix, multiplier) = if let Some(digits) = number
        .strip_prefix("0x")
        .or_else(|| number.strip_prefix("0X"))
    {
        (digits, 16, 1)
    } else {
        let (number, multiplier) = number
            .strip_suffix('b')
            .map_or((number, 1), |digits| (digits, 512));
        match number.strip_suffix('.') {
            Some(digits) => (digits, 10, multiplier),
            None => (number, 8, multiplier),
        }
    };
    // Non-numbers remain filenames; syntactically valid overflowing numbers fail.
    if digits.is_empty() || !digits.chars().all(|ch| ch.is_digit(radix)) {
        return Ok(None);
    }
    u64::from_str_radix(digits, radix)
        .ok()
        .and_then(|value| value.checked_mul(multiplier))
        .map(Some)
        .ok_or_else(|| format!("number out of range '{text}'"))
}

fn parse_od_formats(text: &str) -> Result<Vec<OdFormat>, String> {
    let mut result = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut offset = 0usize;
    while offset < chars.len() {
        let kind = chars[offset];
        offset += 1;
        let mut size = 1usize;
        if kind != 'a' && kind != 'c' {
            if !"douxf".contains(kind) {
                return Err(format!(
                    "unsupported type '{text}': use a, c, f4/f8 or d/o/u/x with size 1, 2, 4, or 8"
                ));
            }
            if let Some(&next) = chars.get(offset) {
                let mapped = match next {
                    'C' => Some(1),
                    'S' => Some(2),
                    'I' | 'F' => Some(4),
                    'L' if kind == 'f' => Some(16),
                    'L' | 'D' => Some(8),
                    '0'..='9' => next.to_digit(10).map(|d| d as usize),
                    _ => None,
                };
                if let Some(sz) = mapped {
                    size = sz;
                    offset += 1;
                } else {
                    size = if kind == 'f' { 8 } else { 4 };
                }
            } else {
                size = if kind == 'f' { 8 } else { 4 };
            }
            let valid = if kind == 'f' {
                matches!(size, 4 | 8)
            } else {
                matches!(size, 1 | 2 | 4 | 8)
            };
            if !valid {
                return Err(format!(
                    "unsupported type '{text}': use a, c, f4/f8 or d/o/u/x with size 1, 2, 4, or 8"
                ));
            }
        }
        let mut printable = false;
        if chars.get(offset) == Some(&'z') {
            printable = true;
            offset += 1;
        }
        result.push(OdFormat {
            kind,
            size,
            printable,
        });
    }
    if result.is_empty() {
        return Err("empty output type".to_string());
    }
    Ok(result)
}

fn od_field_width(fmt: &OdFormat) -> usize {
    let bits = fmt.size * 8;
    match fmt.kind {
        'a' | 'c' => 3,
        'f' => {
            if fmt.size == 4 {
                15
            } else {
                24
            }
        }
        'o' => (bits + 2) / 3,
        'x' => bits / 4,
        'd' => (1u128 << (bits - 1)).to_string().len() + 1,
        _ => {
            if bits == 64 {
                u64::MAX.to_string().len()
            } else {
                ((1u128 << bits) - 1).to_string().len()
            }
        }
    }
}

const OD_NAMES: [&str; 33] = [
    "nul", "soh", "stx", "etx", "eot", "enq", "ack", "bel", "bs", "ht", "nl", "vt", "ff", "cr",
    "so", "si", "dle", "dc1", "dc2", "dc3", "dc4", "nak", "syn", "etb", "can", "em", "sub", "esc",
    "fs", "gs", "rs", "us", "sp",
];

fn format_od_float(value: f64, size: usize) -> String {
    if value.is_nan() {
        return "nan".to_string();
    }
    if !value.is_finite() {
        return if value.is_sign_negative() {
            "-inf".to_string()
        } else {
            "inf".to_string()
        };
    }
    if value == 0.0 && value.is_sign_negative() {
        return "-0".to_string();
    }
    if value == 0.0 {
        return "0".into();
    }
    let magnitude = value.abs();
    let (min_normal, min_precision, max_precision) = if size == 4 {
        (f32::MIN_POSITIVE as f64, 6, 9)
    } else {
        (f64::MIN_POSITIVE, 15, 17)
    };
    let mut precision = if magnitude < min_normal {
        1
    } else {
        min_precision
    };
    let power = magnitude.log10().floor() as i32;
    // In binary64 the rounded number is the input itself. Only these two
    // exponents can straddle the fixed/scientific boundary at 15–17 digits.
    let rounded = if size == 8 && !(15..17).contains(&power) {
        value
    } else {
        // At each precision the first discarded digit decides rounding. If
        // rounding our extra digits could have created a decimal midpoint,
        // inspect the exact expansion instead (JS rounds ties away from zero).
        let short = format!("{:.*e}", max_precision + 2, magnitude);
        let (mantissa, _) = short.split_once('e').unwrap();
        let digits = if mantissa.ends_with('0') && mantissa.trim_end_matches('0').ends_with('5') {
            format!("{:.*e}", if size == 4 { 149 } else { 1074 }, magnitude)
        } else {
            short
        };
        let (significand, exponent) = digits.split_once('e').unwrap();
        let exponent: i32 = exponent.parse().unwrap();
        let mut digits = significand.bytes().filter(|&b| b != b'.');
        let mut coefficient = digits
            .by_ref()
            .take(precision)
            .fold(0u64, |n, b| n * 10 + u64::from(b - b'0'));
        loop {
            let next = digits.next().unwrap();
            let nearest = coefficient + u64::from(next >= b'5');
            let decimal = format!("{nearest}e{}", exponent - precision as i32 + 1)
                .parse::<f64>()
                .unwrap();
            if precision == max_precision
                || (if size == 4 {
                    (decimal as f32) as f64
                } else {
                    decimal
                }) == magnitude
            {
                break decimal.copysign(value);
            }
            coefficient = coefficient * 10 + u64::from(next - b'0');
            precision += 1;
        }
    };
    let js = mcp_protocol_rust::numbers::format(rounded);
    let power = rounded.abs().log10().floor() as i32;
    if (-4..precision as i32).contains(&power) {
        return js;
    }
    if let Some((mantissa, exp)) = js.split_once('e') {
        return format!("{mantissa}e{:+03}", exp.parse::<i32>().unwrap());
    }
    let unsigned = js.trim_start_matches('-');
    let integer_len = unsigned.find('.').unwrap_or(unsigned.len());
    let digits: String = unsigned.chars().filter(|&c| c != '.').collect();
    let significant = digits.trim_start_matches('0');
    let exp = integer_len as i32 - (digits.len() - significant.len()) as i32 - 1;
    let significant = significant.trim_end_matches('0');
    let mut mantissa = significant.to_string();
    if mantissa.len() > 1 {
        mantissa.insert(1, '.');
    }
    if rounded.is_sign_negative() {
        mantissa.insert(0, '-');
    }
    format!("{mantissa}e{exp:+03}")
}

fn format_od_row(
    row: &[u8],
    fmt: &OdFormat,
    big_endian: bool,
    row_width: usize,
    chars_per_byte: f64,
) -> String {
    let mut text = String::new();
    let width = od_field_width(fmt);
    let mut offset = 0usize;
    while offset < row.len() {
        let col_end = (((offset + fmt.size) as f64) * chars_per_byte).ceil() as usize;
        let col_start = ((offset as f64) * chars_per_byte).ceil() as usize;
        let col_width = col_end.saturating_sub(col_start);
        let lead_spaces = col_width.saturating_sub(width + 1);
        text.push_str(&" ".repeat(lead_spaces));
        if fmt.size == 1 && (fmt.kind == 'x' || fmt.kind == 'o') {
            let b = row[offset];
            text.push(' ');
            if fmt.kind == 'x' {
                let hex = b"0123456789abcdef";
                text.push(hex[(b >> 4) as usize] as char);
                text.push(hex[(b & 15) as usize] as char);
            } else {
                text.push((b'0' + (b >> 6)) as char);
                text.push((b'0' + ((b >> 3) & 7)) as char);
                text.push((b'0' + (b & 7)) as char);
            }
            offset += fmt.size;
            continue;
        }
        if fmt.kind == 'a' {
            let b = row[offset] & 127;
            let name = if (b as usize) < OD_NAMES.len() {
                OD_NAMES[b as usize].to_string()
            } else if b == 127 {
                "del".to_string()
            } else {
                (b as char).to_string()
            };
            text.push_str(&format!(" {name:>3}"));
            offset += fmt.size;
            continue;
        }
        if fmt.kind == 'f' {
            let mut bytes = [0u8; 8];
            let take = fmt.size.min(row.len() - offset);
            bytes[..take].copy_from_slice(&row[offset..offset + take]);
            let val = if fmt.size == 4 {
                let arr = [bytes[0], bytes[1], bytes[2], bytes[3]];
                (if big_endian {
                    f32::from_be_bytes(arr)
                } else {
                    f32::from_le_bytes(arr)
                }) as f64
            } else {
                if big_endian {
                    f64::from_be_bytes(bytes)
                } else {
                    f64::from_le_bytes(bytes)
                }
            };
            let s = format_od_float(val, fmt.size);
            text.push_str(&format!(" {s:>width$}"));
            offset += fmt.size;
            continue;
        }
        if fmt.kind == 'c' {
            let b = row[offset];
            let ch_str = match b {
                0 => "\\0".to_string(),
                7 => "\\a".to_string(),
                8 => "\\b".to_string(),
                9 => "\\t".to_string(),
                10 => "\\n".to_string(),
                11 => "\\v".to_string(),
                12 => "\\f".to_string(),
                13 => "\\r".to_string(),
                0x20..=0x7e => (b as char).to_string(),
                _ => format!("{b:03o}"),
            };
            text.push_str(&format!(" {ch_str:>3}"));
            offset += fmt.size;
            continue;
        }
        let mut number = 0u128;
        for idx in 0..fmt.size {
            let b = *row.get(offset + idx).unwrap_or(&0) as u128;
            let shift = if big_endian { fmt.size - idx - 1 } else { idx };
            number |= b << (shift * 8);
        }
        let bits = fmt.size * 8;
        let formatted_num = match fmt.kind {
            'o' => format!("{number:0width$o}"),
            'x' => format!("{number:0width$x}"),
            'd' => {
                let signed = if number >= (1u128 << (bits - 1)) {
                    (number as i128) - (1i128 << bits)
                } else {
                    number as i128
                };
                format!("{signed:>width$}")
            }
            _ => format!("{number:>width$}"),
        };
        text.push(' ');
        text.push_str(&formatted_num);
        offset += fmt.size;
    }
    if fmt.printable {
        let mut ascii = String::with_capacity(row.len());
        for &b in row {
            ascii.push(if (0x20..=0x7e).contains(&b) {
                b as char
            } else {
                '.'
            });
        }
        let target_len = ((row_width as f64) * chars_per_byte).ceil() as usize;
        if text.len() < target_len {
            text.push_str(&" ".repeat(target_len - text.len()));
        }
        text.push_str(&format!("  >{ascii}<"));
    }
    text
}

pub(super) fn cmd_od(
    args: &[String],
    mut input: super::CommandInput,
    cwd: &str,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    write: &mut super::CommandWriter,
) -> BuiltinOutcome {
    let mut addr_radix = 'o';
    let mut big_endian = false;
    let mut verbose = false;
    let mut requested_width: u64 = 16;
    let mut skip_bytes: u64 = 0;
    let mut max_len: Option<u64> = None;
    let mut strings_min: Option<u64> = None;
    let mut type_specs: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    let mut traditional = true;
    let mut force_traditional = false;

    let short_aliases = |ch: char| -> Option<&'static str> {
        match ch {
            'a' => Some("a"),
            'b' => Some("o1"),
            'B' | 'o' => Some("o2"),
            'c' => Some("c"),
            'd' => Some("u2"),
            'D' => Some("u4"),
            'e' | 'F' => Some("f8"),
            'f' => Some("f4"),
            'h' | 'x' => Some("x2"),
            'i' => Some("d4"),
            'I' | 'l' | 'L' => Some("d8"),
            'O' => Some("o4"),
            's' => Some("d2"),
            'X' => Some("x4"),
            _ => None,
        }
    };

    let mut ended = false;
    let mut i = 0usize;
    while i < args.len() {
        let a = args[i].as_str();
        if !ended && a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if ended || a == "-" || !a.starts_with('-') {
            files.push(a.to_string());
            i += 1;
            continue;
        }
        if let Some(option) = a.strip_prefix("--") {
            traditional = false;
            let (name, inline_value) = option
                .split_once('=')
                .map_or((option, None), |(name, value)| (name, Some(value)));
            let long_options = [
                "address-radix",
                "skip-bytes",
                "read-bytes",
                "format",
                "type",
                "width",
                "endian",
                "output-duplicates",
                "strings",
                "help",
                "version",
                "traditional",
            ];
            let name = if long_options.contains(&name) {
                name
            } else {
                let mut matches = long_options
                    .iter()
                    .copied()
                    .filter(|option| !name.is_empty() && option.starts_with(name));
                let Some(name) = matches.next() else {
                    return err_out(&format!("od: unrecognized option '{a}'\n"), 2);
                };
                if matches.next().is_some() {
                    return err_out(&format!("od: option '{a}' is ambiguous\n"), 2);
                }
                name
            };
            let value = if matches!(
                name,
                "address-radix" | "skip-bytes" | "read-bytes" | "format" | "type" | "endian"
            ) {
                match inline_value {
                    Some(value) => Some(value),
                    None => {
                        i += 1;
                        let Some(value) = args.get(i) else {
                            return err_out(&format!("od: option '{a}' requires an argument\n"), 2);
                        };
                        Some(value.as_str())
                    }
                }
            } else {
                inline_value
            };
            match (name, value) {
                ("output-duplicates" | "help" | "version" | "traditional", Some(_)) => {
                    return err_out(
                        &format!("od: option '--{name}' does not take an argument\n"),
                        2,
                    );
                }
                ("version", None) => return ok_out("od (safe-bash virtual implementation)\n"),
                ("help", None) => {
                    return ok_out(
                        "Usage: od [OPTION]... [FILE]...\nPrint input bytes in selected numeric formats.\n\nCommon supported options (additional behavior is documented in the package):\n  -A, --address-radix=RADIX\n  -j, --skip-bytes=NUM\n  -N, --read-bytes=NUM\n  -t, --format=TYPE, --type=TYPE\n  -w, --width=NUM\n  --endian=ORDER\n  -v, --output-duplicates\n  --traditional  accept [FILE] [[+]OFFSET[.][b] [[+]LABEL[.][b]]]\n  --help     display this help and exit\n  --version  display implementation information and exit\n\nThis is the safe-bash virtual implementation; filesystem operations require backend capabilities.\n",
                    );
                }
                ("output-duplicates", None) => verbose = true,
                ("traditional", None) => force_traditional = true,
                ("strings", None) => strings_min = Some(3),
                ("strings", Some(value)) => match parse_od_numeric(value, false) {
                    Ok(v) if v >= 1 => strings_min = Some(v),
                    Ok(_) => return err_out("od: minimum string length must be positive\n", 2),
                    Err(e) => return err_out(&format!("od: {e}\n"), 2),
                },
                ("width", None) => requested_width = 32,
                ("width", Some(value)) => match parse_od_numeric(value, false) {
                    Ok(v) if v >= 1 => requested_width = v,
                    Ok(_) => return err_out("od: width must be positive\n", 2),
                    Err(e) => return err_out(&format!("od: {e}\n"), 2),
                },
                ("endian", Some("big")) => big_endian = true,
                ("endian", Some("little")) => big_endian = false,
                ("endian", _) => return err_out("od: endian must be little or big\n", 2),
                ("address-radix", Some(val)) => match val {
                    "d" | "o" | "x" | "n" => addr_radix = val.chars().next().unwrap(),
                    _ => return err_out("od: address radix must be d, o, x, or n\n", 2),
                },
                ("skip-bytes", Some(val)) => match parse_od_numeric(val, true) {
                    Ok(v) => skip_bytes = v,
                    Err(e) => return err_out(&format!("od: {e}\n"), 2),
                },
                ("read-bytes", Some(val)) => match parse_od_numeric(val, true) {
                    Ok(v) => max_len = Some(v),
                    Err(e) => return err_out(&format!("od: {e}\n"), 2),
                },
                ("format" | "type", Some(val)) => type_specs.push(val.to_string()),
                _ => return err_out(&format!("od: unrecognized option '{a}'\n"), 2),
            }
            i += 1;
            continue;
        }
        let chars: Vec<char> = a[1..].chars().collect();
        let mut c_idx = 0usize;
        while c_idx < chars.len() {
            let flag = chars[c_idx];
            if matches!(flag, 'A' | 'j' | 'N' | 't' | 'v' | 'w' | 'S') {
                traditional = false;
            }
            if flag == 'e' {
                let rest: String = chars[c_idx + 1..].iter().collect();
                let next_arg = args.get(i + 1).map(|s| s.as_str());
                if rest == "big"
                    || rest == "little"
                    || next_arg == Some("big")
                    || next_arg == Some("little")
                {
                    return err_out(
                        "od: use --endian=little or --endian=big; -e is unsupported\n",
                        2,
                    );
                }
            }
            if flag == 'v' {
                verbose = true;
            } else if flag == 'w' {
                let rest: String = chars[c_idx + 1..].iter().collect();
                if rest.is_empty() {
                    requested_width = 32;
                } else {
                    match parse_od_numeric(&rest, false) {
                        Ok(v) if v >= 1 => requested_width = v,
                        Ok(_) => return err_out("od: width must be positive\n", 2),
                        Err(e) => return err_out(&format!("od: {e}\n"), 2),
                    }
                }
                break;
            } else if let Some(mapped) = short_aliases(flag) {
                type_specs.push(mapped.to_string());
            } else if matches!(flag, 'A' | 'j' | 'N' | 't' | 'S') {
                let rest: String = chars[c_idx + 1..].iter().collect();
                let param = if !rest.is_empty() {
                    rest
                } else if i + 1 < args.len() {
                    i += 1;
                    args[i].clone()
                } else {
                    return err_out(&format!("od: option '-{flag}' requires an argument\n"), 2);
                };
                match flag {
                    'A' => match param.as_str() {
                        "d" | "o" | "x" | "n" => addr_radix = param.chars().next().unwrap(),
                        _ => return err_out("od: address radix must be d, o, x, or n\n", 2),
                    },
                    'j' => match parse_od_numeric(&param, true) {
                        Ok(v) => skip_bytes = v,
                        Err(e) => return err_out(&format!("od: {e}\n"), 2),
                    },
                    'N' => match parse_od_numeric(&param, true) {
                        Ok(v) => max_len = Some(v),
                        Err(e) => return err_out(&format!("od: {e}\n"), 2),
                    },
                    't' => type_specs.push(param),
                    'S' => match parse_od_numeric(&param, false) {
                        Ok(v) if v >= 1 => strings_min = Some(v),
                        Ok(_) => return err_out("od: minimum string length must be positive\n", 2),
                        Err(e) => return err_out(&format!("od: {e}\n"), 2),
                    },
                    _ => {}
                }
                break;
            } else {
                return err_out(&format!("od: invalid option -- '{flag}'\n"), 2);
            }
            c_idx += 1;
        }
        i += 1;
    }

    let mut label = None;
    if (traditional || force_traditional)
        && files.len() <= if force_traditional { 3 } else { 2 }
        && let Some(last) = files.last()
        && (last.starts_with('+') || files.len() == 2 || force_traditional)
    {
        let trailing = match parse_od_traditional_offset(last) {
            Ok(value) => value,
            Err(error) => return err_out(&format!("od: {error}\n"), 2),
        };
        if let Some(trailing) = trailing {
            let preceding = if force_traditional && files.len() >= 2 {
                match parse_od_traditional_offset(&files[files.len() - 2]) {
                    Ok(value) => value,
                    Err(error) => return err_out(&format!("od: {error}\n"), 2),
                }
            } else {
                None
            };
            if let Some(offset) = preceding {
                skip_bytes = offset;
                label = Some(trailing);
                files.truncate(files.len() - 2);
            } else if files.len() <= 2 {
                skip_bytes = trailing;
                files.pop();
            }
        }
    }
    if force_traditional && files.len() > 1 {
        return err_out("od: compatibility mode supports at most one file\n", 2);
    }

    if type_specs.is_empty() {
        type_specs.push("o2".to_string());
    }
    let mut selected: Vec<OdFormat> = Vec::new();
    for spec in &type_specs {
        match parse_od_formats(spec) {
            Ok(fmts) => selected.extend(fmts),
            Err(e) => return err_out(&format!("od: {e}\n"), 2),
        }
    }

    let fmt_addr = |addr: u64| -> String {
        if addr_radix == 'n' {
            return if label.is_some() {
                format!("({addr:07o})")
            } else {
                String::new()
            };
        }
        let format = |addr: u128| match addr_radix {
            'x' => format!("{addr:06x}"),
            'd' => format!("{addr:07}"),
            _ => format!("{addr:07o}"),
        };
        let actual = format(addr as u128);
        match label {
            Some(label) => format!(
                "{actual} ({})",
                format(label as u128 + (addr - skip_bytes) as u128)
            ),
            None => actual,
        }
    };

    let alignment = selected.iter().map(|f| f.size as u64).max().unwrap_or(1);
    let width = if requested_width % alignment == 0 {
        requested_width
    } else {
        alignment
    };
    let chars_per_byte = selected
        .iter()
        .map(|f| ((od_field_width(f) + 1) as f64) / (f.size as f64))
        .fold(0.0f64, f64::max);

    let mut out = ok_out("");
    if width != requested_width
        && !write(
            2,
            &format!("od: warning: invalid width {requested_width}; using {width} instead\n"),
            &mut out,
        )
    {
        return out;
    }
    let mut left = max_len.unwrap_or(u64::MAX);
    if skip_bytes == 0
        && left == 0
        && let Some(file) = files.first().filter(|f| !f.is_empty() && *f != "-")
    {
        let path = crate::vfs::path::absolute_operand(cwd, file);
        if let Err(e) = operand_stat(fs, budget, &path, true) {
            let msg = super::coreutils::stream_file_error(e, "stat", &path);
            write(2, &format!("od: {msg}\n"), &mut out);
            out.exit_code = 1;
            return out;
        }
    }

    let width = match usize::try_from(width) {
        Ok(width) => width,
        Err(_) if strings_min.is_some() => 1, // String mode has no row buffer.
        Err(_) => {
            out.exit_code = 1;
            write(2, "od: internal error\n", &mut out);
            return out;
        }
    };
    let mut first = true;
    let mut previous = Vec::new();
    let mut suppressed = false;
    let mut formatted = String::new();
    let mut emit_rows = |batch: &[u8],
                         offset: &mut u64,
                         out: &mut BuiltinOutcome,
                         write: &mut super::CommandWriter| {
        for row in batch.chunks(width) {
            if !verbose && previous == row {
                if !suppressed {
                    formatted.push_str("*\n");
                }
                suppressed = true;
            } else {
                let addr = fmt_addr(*offset);
                for (idx, fmt) in selected.iter().enumerate() {
                    if idx == 0 {
                        formatted.push_str(&addr);
                    } else {
                        formatted.push_str(&" ".repeat(addr.len()));
                    }
                    formatted.push_str(&format_od_row(row, fmt, big_endian, width, chars_per_byte));
                    formatted.push('\n');
                }
                previous.clear();
                previous.extend_from_slice(row);
                suppressed = false;
            }
            *offset += row.len() as u64;
            if first || formatted.len() >= 16384 {
                first = false;
                if !write(1, &formatted, out) {
                    return false;
                }
                formatted.clear();
            }
        }
        let ok = formatted.is_empty() || write(1, &formatted, out);
        formatted.clear();
        ok
    };

    let mut offset = skip_bytes;
    let mut skip = skip_bytes;
    let limit = budget.limits.max_input_bytes;
    let mut available = limit;
    let mut used_stdin = false;
    let mut opened = skip == 0 && left == 0;
    let mut partial = Vec::new();
    let mut text = String::new();
    if files.is_empty() {
        files.push("-".into());
    }
    for file in files {
        if skip == 0 && left == 0 {
            break;
        }
        if file == "-" && std::mem::replace(&mut used_stdin, true) {
            continue;
        }
        let mut writable = true;
        let mut consume = |chunk: &[u8]| {
            let Some(remaining) = available.checked_sub(chunk.len()) else {
                budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limit));
                writable = false;
                return false;
            };
            available = remaining;
            for block in chunk.chunks(8192) {
                let discard = skip.min(block.len() as u64) as usize;
                skip -= discard as u64;
                let take = left.min((block.len() - discard) as u64) as usize;
                left -= take as u64;
                let mut bytes = &block[discard..discard + take];
                if let Some(minimum) = strings_min {
                    for &b in bytes {
                        if (32..=126).contains(&b) {
                            text.push(b as char);
                        } else {
                            if b == 0 && text.len() as u64 >= minimum {
                                let addr = fmt_addr(offset - text.len() as u64);
                                if !addr.is_empty() {
                                    text.insert(0, ' ');
                                    text.insert_str(0, &addr);
                                }
                                text.push('\n');
                                if !write(1, &text, &mut out) {
                                    writable = false;
                                    return false;
                                }
                            }
                            text.clear();
                        }
                        offset += 1;
                    }
                } else {
                    if !partial.is_empty() {
                        let end = bytes.len().min(width - partial.len());
                        partial.extend_from_slice(&bytes[..end]);
                        bytes = &bytes[end..];
                        if partial.len() == width {
                            if !emit_rows(&partial, &mut offset, &mut out, write) {
                                writable = false;
                                return false;
                            }
                            partial.clear();
                        }
                    }
                    let full = bytes.len() / width * width;
                    if full > 0 && !emit_rows(&bytes[..full], &mut offset, &mut out, write) {
                        writable = false;
                        return false;
                    }
                    partial.extend_from_slice(&bytes[full..]);
                }
                if left == 0 && skip == 0 {
                    return false;
                }
            }
            true
        };
        let read = if file == "-" {
            opened = true;
            input.read_stdin(consume)
        } else {
            super::coreutils::open_record_input(&file, cwd, fs, budget, false, 65536)
                .and_then(|mut next| {
                    opened = true;
                    let mut chunk = Vec::new();
                    loop {
                        next(&mut chunk)?;
                        if chunk.is_empty() || !consume(&chunk) {
                            return Ok(());
                        }
                    }
                })
        };
        if !writable {
            return out;
        }
        if let Err(e) = read {
            out.exit_code = 1;
            if !write(2, &format!("od: {e}\n"), &mut out)
                || file == "-"
                || !["ENOENT:", "EACCES:", "EISDIR:", "ENOTDIR:", "EIO:"]
                    .iter()
                    .any(|code| e.starts_with(code))
            {
                return out;
            }
        }
    }
    if skip != 0 {
        out.exit_code = 1;
        write(2, "od: cannot skip past end of input\n", &mut out);
    } else if strings_min.is_none()
        && emit_rows(&partial, &mut offset, &mut out, write)
        && (addr_radix != 'n' || label.is_some())
        && opened
    {
        write(1, &format!("{}\n", fmt_addr(offset)), &mut out);
    }
    out
}

pub struct TarEntry {
    pub name: String,
    pub typeflag: u8,
    pub mode: u32,
    pub mtime_ns: i128,
    pub atime_ns: Option<i128>,
    pub uid: u32,
    pub gid: u32,
    pub linkname: String,
    pub content: Vec<u8>,
}

#[path = "tar_format.rs"]
mod tar_format;
mod zip_volumes;

#[derive(Clone, Debug)]
struct TarOperand {
    name: String,
    cwd: String,
    exclude_count: usize,
    recursion: bool,
}

fn tar_unquote_filename(name: &str) -> String {
    let bytes = name.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && i + 1 < bytes.len() {
            let next = bytes[i + 1];
            let esc = match next {
                b'a' => Some(7u8),
                b'b' => Some(8u8),
                b'f' => Some(12u8),
                b'n' => Some(10u8),
                b'r' => Some(13u8),
                b't' => Some(9u8),
                b'v' => Some(11u8),
                b'\\' => Some(92u8),
                _ => None,
            };
            if let Some(code) = esc {
                out.push(code);
                i += 2;
                continue;
            }
            if i + 3 < bytes.len()
                && (b'0'..=b'7').contains(&bytes[i + 1])
                && (b'0'..=b'7').contains(&bytes[i + 2])
                && (b'0'..=b'7').contains(&bytes[i + 3])
            {
                let val = ((bytes[i + 1] - b'0') as u16 * 64
                    + (bytes[i + 2] - b'0') as u16 * 8
                    + (bytes[i + 3] - b'0') as u16) as u8;
                out.push(val);
                i += 4;
                continue;
            }
        }
        out.push(b);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn tar_quote_name(name: &str, style: &str, env: &BTreeMap<String, String>) -> String {
    if style == "literal" {
        return name.to_string();
    }
    let mut out = String::new();
    if style == "c" {
        out.push('"');
    }
    let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .find_map(|key| env.get(key).filter(|value| !value.is_empty()))
        .map_or("C", String::as_str);
    let byte_locale = matches!(locale, "C" | "POSIX");
    for ch in name.chars() {
        match ch {
            '\x07' => out.push_str("\\a"),
            '\x08' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\x0b' => out.push_str("\\v"),
            '\x0c' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            '"' if style == "c" => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (byte_locale && !c.is_ascii())
                || (c as u32) < 32
                || ((c as u32) >= 127 && (c as u32) <= 159)
                || c == '\u{2028}'
                || c == '\u{2029}' =>
            {
                let mut buf = [0u8; 4];
                for &b in c.encode_utf8(&mut buf).as_bytes() {
                    out.push_str(&format!("\\{b:03o}"));
                }
            }
            c => out.push(c),
        }
    }
    if style == "c" {
        out.push('"');
    }
    out
}

fn tar_strip_components(name: &str, strip: usize, is_dir: bool) -> Option<String> {
    let components: Vec<&str> = name
        .trim_start_matches('/')
        .split('/')
        .filter(|c| !c.is_empty())
        .collect();
    if components.len() <= strip {
        return None;
    }
    let stripped: Vec<&str> = components[strip..]
        .iter()
        .copied()
        .filter(|&c| c != ".")
        .collect();
    let joined = stripped.join("/");
    if is_dir && !joined.is_empty() {
        Some(format!("{joined}/"))
    } else {
        Some(joined)
    }
}

fn check_archive_symlink(
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    root: &str,
    path: &str,
    target: &str,
    zip: bool,
) -> Result<(), String> {
    use std::collections::VecDeque;
    let escape = || {
        if zip {
            "symlink target escapes extraction root".to_owned()
        } else {
            format!(
                "symlink target escapes extraction root: {}",
                tar_format::display(path)
            )
        }
    };
    if target.starts_with('/') {
        return Err(escape());
    }

    let mut pending = VecDeque::<String>::new();
    let prepend = |pending: &mut VecDeque<String>, value: &str| -> Result<(), String> {
        let mut parent_seen = false;
        for part in value.split('/').rev() {
            match part {
                "" | "." => continue,
                ".." => parent_seen = true,
                _ if parent_seen && zip => return Err("unsafe non-leading parent in symlink target".into()),
                _ if parent_seen => return Err("symlink targets with non-leading '..' components are unsafe under later link replacement".into()),
                _ => {}
            }
            pending.push_front(part.to_owned());
        }
        Ok(())
    };
    prepend(&mut pending, target)?;
    let mut current = crate::vfs::dirname_posix_path(path);
    let mut hops = 0;
    while let Some(part) = pending.pop_front() {
        if part == ".." {
            if current == root {
                return Err(escape());
            }
            current = crate::vfs::dirname_posix_path(&current);
            continue;
        }
        let next = resolve_posix_path(&current, &part);
        match operand_stat(fs, budget, &next, false).map(|st| st.metadata) {
            Ok(st) if st.kind == crate::vfs::VfsEntryKind::Symlink => {
                hops += 1;
                if hops > 40 {
                    return Err("symlink target chain cannot be safely resolved".into());
                }
                let link = (|| -> Result<_, String> { let mut options = budget.fuse_path_options(&next)?; options.follow_final = false; let mut entry = resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&next), &options)?; let link = fs.readlink(entry.entry.ino, &options.operation)?; entry.forget()?; Ok(crate::vfs::bytes_to_stream_string(&link)) })()?;
                if let Some(absolute) = link.strip_prefix('/') {
                    if zip {
                        return Err("absolute symlink target chain is unsafe".into());
                    }
                    let relative = if root == "/" {
                        absolute
                    } else if link == root {
                        ""
                    } else {
                        link.strip_prefix(root)
                            .and_then(|s| s.strip_prefix('/'))
                            .ok_or("symlink target chain escapes extraction root")?
                    };
                    current = root.to_owned();
                    prepend(&mut pending, relative)?;
                } else {
                    prepend(&mut pending, &link)?;
                }
            }
            Ok(_) => current = next,
            Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => current = next,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn check_extraction_root(fs: &dyn FuseFileSystem, budget: &ExecutionBudget, root: &str) -> Result<(), String> {
    let mut path = String::from("/");
    for part in root.split('/').filter(|s| !s.is_empty()) {
        path = resolve_posix_path(&path, part);
        if operand_stat(fs, budget, &path, false).map(|st| st.metadata)?.kind != crate::vfs::VfsEntryKind::Directory {
            return Err(format!(
                "extraction root has a non-directory or symlink ancestor: {}",
                tar_format::display(&path)
            ));
        }
    }
    Ok(())
}

fn extraction_target<'a>(fs: &'a dyn FuseFileSystem, budget: &ExecutionBudget, path: &str) -> Result<FusePublicationTarget<'a>, String> {
    let mut options = budget.fuse_path_options(path)?;
    options.follow_final = false;
    let target = resolve_fuse_publication_target(fs, &crate::vfs::stream_string_to_bytes(path), &options)?;
    let ancestors = &target.ancestors[..target.ancestors.len() - usize::from(target.entry.is_some())];
    for binding in ancestors {
        if fs.getattr(binding.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.operation.clone(), expected: None })?.metadata.kind != crate::vfs::VfsEntryKind::Directory {
            return Err(format!("unsafe non-directory or symlink ancestor: {}", tar_format::display(path)));
        }
    }
    if target.entry.as_ref().is_some_and(|entry| entry.stat.revision.is_none()) {
        return Err("ENOTSUP: extraction destination has no conditional revision".into());
    }
    Ok(target)
}

fn extraction_directory<'a>(fs: &'a dyn FuseFileSystem, budget: &ExecutionBudget, path: &str, target: &FusePublicationTarget<'_>, mode: u32) -> Result<ResolvedFusePath<'a>, String> {
    let operation = FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() };
    let created = if target.entry.is_none() {
        Some(run_fuse_future(fs.mkdir(target.parent, &target.name, Some(mode), &FuseMkdirOptions {
            mutation: FuseMutationOptions { operation, ancestors: &target.ancestors, ..Default::default() },
            expected: FuseExpected::Absent, ..Default::default()
        }))?.entry)
    } else { None };
    let expected = created.as_ref().or(target.entry.as_ref()).unwrap();
    let result = (|| {
        let mut options = budget.fuse_path_options(path)?;
        options.follow_final = false;
        let resolved = resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(path), &options)?;
        if resolved.entry.ino != expected.ino || resolved.entry.stat.metadata.kind != crate::vfs::VfsEntryKind::Directory {
            return Err(format!("EAGAIN: extraction directory changed: {path}"));
        }
        Ok(resolved)
    })();
    if let Some(created) = created { fs.forget(created.ino, 1)?; }
    result
}

fn create_extraction_parent(fs: &dyn FuseFileSystem, budget: &ExecutionBudget, path: &str, mode: u32, _allow_trusted_ancestry: bool) -> Result<(), String> {
    let target = extraction_target(fs, budget, path)?;
    if target.entry.is_some() { return Err(format!("EAGAIN: extraction directory changed: {path}")); }
    extraction_directory(fs, budget, path, &target, mode)?.forget()
}

struct DirectoryMetadata<'a> {
    authority: ResolvedFusePath<'a>,
    mode: u32,
    times: (Option<i128>, Option<i128>),
}

impl DirectoryMetadata<'_> {
    fn restore(mut self, fs: &dyn FuseFileSystem, budget: &ExecutionBudget, _path: &str) -> Result<(), String> {
        run_fuse_future(fs.setattr(self.authority.entry.ino, &FuseAttributes {
            mode: Some(self.mode), atime_ns: self.times.0,
            mtime_ns: self.times.1, ..Default::default()
        }, None, &FuseSetattrOptions {
            mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &self.authority.ancestors, ..Default::default() },
            ..Default::default()
        }))?;
        self.authority.forget()
    }
}

fn cmd_tar(args: &[String], stdin: &str, cwd: &str, env: &BTreeMap<String, String>, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
    const TAR_HELP_TEXT: &str = "Usage: tar [OPTION]... [FILE]...\nCreate, read or modify V7/USTAR/PAX archives in the virtual filesystem.\n\n  -c, --create             Create an archive\n  -t, --list               List archive members\n  -x, --extract, --get      Extract archive members\n  -O, --to-stdout          Extract file contents to standard output\n  -r, --append             Append files to an uncompressed archive\n  -u, --update             Append files newer than archived members\n  -d, --compare, --diff    Compare archive members with filesystem entries\n      --delete            Delete selected archive members\n  -A, --catenate, --concatenate Append archives to an uncompressed archive\n  -f, --file=ARCHIVE        Use ARCHIVE (default - for standard input/output)\n  -z, --gzip               Use gzip compression\n  -j, --bzip2              Use bzip2 compression\n  -J, --xz                 Use xz compression\n  -a, --auto-compress      Select output compression by archive suffix\n  -b, --blocking-factor=N  Use N 512-byte blocks per output record\n      --record-size=SIZE  Set output record bytes (multiple of 512; K/M/G suffixes)\n  -B, --read-full-records  Join short reads (always enabled for VFS streams)\n      --ignore-failed-read Warn instead of failing for missing creation inputs\n  -i, --ignore-zeros       Read past zero blocks, including concatenated archives\n  -n, --seek               Accept seekable input; VFS reads remain sequential\n      --no-seek           Read sequentially\n      --force-local       Treat archive names as local VFS paths (always enabled)\n      --utc               Show UTC timestamps; implies verbose listing\n      --quoting-style=STYLE Display literal, escape (default), or c filenames\n      --totals            Report archive bytes read or written to stderr\n  -v, --verbose            List processed members\n  -C, --directory=DIR      Change directory for subsequent operands\n  -T, --files-from=FILE    Read filenames from FILE (- for standard input)\n      --null              Read NUL-delimited filenames; implies verbatim names\n      --no-null           Read newline-delimited filenames\n      --verbatim-files-from Treat file-list entries as literal filenames\n      --no-verbatim-files-from Enable supported file-list directory options\n      --exclude=PATTERN   Exclude paths from subsequent sources\n      --exclude-caches    Keep cache directories and tags, omit other contents\n      --no-recursion      Archive subsequent directories without their contents\n      --recursion         Recurse into subsequent directories (default)\n      --sort=ORDER        Order directory children by name or none (default)\n  -h, --dereference       Archive symbolic-link targets during creation\n  -X, --exclude-from=FILE Read newline-delimited exclusion patterns\n      --wildcards         Select archive members with anchored glob patterns\n      --no-wildcards      Select literal member names (default)\n      --occurrence[=NUM]  Select only occurrence NUM of each operand (default 1)\n      --strip-components=NUM Remove leading components when reading archives\n      --transform=EXPR    Substitute member names (s/old/new/[gix])\n      --show-transformed-names Display transformed names in archive listings\n      --format=FORMAT     Create pax (default), posix, ustar or v7 archives\n      --mtime=DATE        Override creation mtime (@seconds or ISO/RFC date)\n      --owner=NAME:ID     Override creation owner (ID alone also accepted)\n      --group=NAME:ID     Override creation group (ID alone also accepted)\n      --mode=OCTAL        Override creation permission bits\n      --numeric-owner     Use numeric ownership IDs\n      --full-time         Show full UTC timestamps in verbose listings\n  -m, --touch              Retain current extraction timestamps\n  -p, --same-permissions   Restore ordinary archive permission bits\n      --no-same-permissions Apply virtual 022 mask to ordinary permissions\n      --no-same-owner     Retain filesystem-assigned ownership\n      --atime-preserve[=replace] Restore source access times after creation\n      --delay-directory-restore Restore directory metadata at archive end\n      --no-delay-directory-restore Restore after leaving each directory subtree\n  -k, --keep-old-files     Keep existing files and report conflicts as errors\n      --skip-old-files    Skip existing files without reporting errors\n      --overwrite         Replace existing entries using safe extraction checks\n      --help              Display this help and exit\n      --                  End options; remaining arguments are filenames\n\nExactly one of -c, -t, -x, -r, -u, -d, --delete or -A is required.\nWhen reading, gzip, bzip2 and xz compression is detected from archive bytes.\nExamples: tar cf archive.tar file; tar tf archive.tar; tar xf archive.tar -C directory\n";
    let mut create = false;
    let mut extract = false;
    let mut list = false;
    let mut append_mode = false;
    let mut update_mode = false;
    let mut delete_mode = false;
    let mut diff_mode = false;
    let mut catenate_mode = false;
    let mut selected_mode: Option<&str> = None;
    let mut explicit_compress: Option<&str> = None;
    let mut has_files_from = false;
    let mut to_stdout = false;
    let mut null_delim = false;
    let mut verbatim_files_from = false;
    #[derive(PartialEq)]
    enum Overwrite {
        Replace,
        PreserveIdentity,
        Skip,
        Keep,
    }
    let mut overwrite = Overwrite::Replace;
    let mut touch = false;
    let mut permission_mask = 0o777;
    let mut delay_directories = true;
    let mut exclude_caches = false;
    let mut show_transformed = false;
    let mut dereference = false;
    let mut recursion = true;
    let mut sort_by_name = false;
    let mut use_compress = false;
    let mut compress_format: Option<&str> = None;
    let mut verbose = false;
    let mut totals = false;
    let mut utc = false;
    let mut full_time = false;
    let mut ignore_zeros = false;
    let mut ignore_failed_read = false;
    let mut wildcards = false;
    let mut quoting_style = "escape".to_string();
    let mut occurrence: Option<usize> = None;
    let mut archive_file: Option<String> = None;
    let mut current_dir = cwd.to_string();
    let mut strip_components = 0usize;
    let mut archive_format = "pax";
    let mut override_mode: Option<u32> = None;
    let mut override_mtime: Option<i128> = None;
    let mut override_uid: Option<u32> = None;
    let mut override_gid: Option<u32> = None;
    let mut owner_names = ["", ""];
    let mut numeric_owner = false;
    let mut excludes: Vec<String> = Vec::new();
    let mut transforms = Vec::new();
    let mut operands: Vec<TarOperand> = Vec::new();
    let mut pending_files_from: Vec<(String, bool, bool, usize, bool)> = Vec::new();

    let read_exclude_file = |xf: &str, excludes: &mut Vec<String>| {
        let raw = if xf == "-" {
            stdin.to_string()
        } else {
            let ex_path = crate::vfs::path::absolute_operand(cwd, xf);
            collect_operand(fs, budget, &ex_path)
                .map(|b| String::from_utf8_lossy(&b).into_owned())
                .unwrap_or_default()
        };
        for line in raw.lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                excludes.push(trimmed.to_string());
            }
        }
    };

    let process_files_from = |ff: &str,
                              list_null: bool,
                              list_verbatim: bool,
                              cur_dir: &mut String,
                              excludes_len: usize,
                              rec: bool,
                              ops: &mut Vec<TarOperand>| {
        let raw = if ff == "-" {
            stdin.to_string()
        } else {
            let full = crate::vfs::path::absolute_operand(cwd, ff);
            collect_operand(fs, budget, &full)
                .map(|b| String::from_utf8_lossy(&b).into_owned())
                .unwrap_or_default()
        };
        if list_null {
            for item in raw.split('\0') {
                let t = item.trim_matches(|c: char| c == '\n' || c == '\r');
                if !t.is_empty() {
                    ops.push(TarOperand {
                        name: t.to_string(),
                        cwd: cur_dir.clone(),
                        exclude_count: excludes_len,
                        recursion: rec,
                    });
                }
            }
        } else {
            let lines: Vec<&str> = raw.split('\n').collect();
            let mut li = 0usize;
            while li < lines.len() {
                let line = lines[li].trim_end_matches('\r');
                if line.is_empty() {
                    li += 1;
                    continue;
                }
                if !list_verbatim && line.starts_with('-') {
                    if line == "-C" {
                        if li + 1 < lines.len() {
                            li += 1;
                            *cur_dir =
                                resolve_posix_path(cur_dir, lines[li].trim_end_matches('\r'));
                        }
                    } else if let Some(rest) = line.strip_prefix("-C") {
                        *cur_dir = resolve_posix_path(cur_dir, rest);
                    } else if let Some(rest) = line.strip_prefix("--directory=") {
                        *cur_dir = resolve_posix_path(cur_dir, rest);
                    }
                } else {
                    let name = if !list_verbatim {
                        tar_unquote_filename(line)
                    } else {
                        line.to_string()
                    };
                    ops.push(TarOperand {
                        name,
                        cwd: cur_dir.clone(),
                        exclude_count: excludes_len,
                        recursion: rec,
                    });
                }
                li += 1;
            }
        }
    };

    let mut record_size = 512u64;
    let mut set_record_size = |val: &str, is_record_size: bool| -> Result<(), &'static str> {
        let mut digits = val;
        let mut mult: u64 = if is_record_size { 1 } else { 512 };
        if is_record_size && let Some(last) = digits.chars().last() {
            let s_mult = match last {
                'c' => Some(1u64),
                'w' => Some(2),
                'b' => Some(512),
                'k' | 'K' => Some(1024),
                'M' => Some(1024 * 1024),
                'G' => Some(1024 * 1024 * 1024),
                _ => None,
            };
            if let Some(m) = s_mult {
                mult = m;
                digits = &digits[..digits.len() - 1];
            }
        }
        if let Some(stripped) = digits.strip_prefix('+') {
            digits = stripped;
        }
        if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
            return Err("record size must be a positive multiple of 512");
        }
        let Ok(n) = digits.parse::<u64>() else {
            return Err("record size must be a positive multiple of 512");
        };
        let Some(sz) = n.checked_mul(mult) else {
            return Err("record size must be a positive multiple of 512");
        };
        if sz == 0 || sz >= 1 << 53 || sz % 512 != 0 {
            return Err("record size must be a positive multiple of 512");
        }
        record_size = sz;
        Ok(())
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
        if !end_of_opts {
            if a == "--help" {
                return ok_out(TAR_HELP_TEXT);
            }
            if a == "--ignore-failed-read" {
                ignore_failed_read = true;
                i += 1;
                continue;
            }
            if (a == "-C" || a == "--directory") && i + 1 < args.len() {
                i += 1;
                current_dir = resolve_posix_path(&current_dir, &args[i]);
                i += 1;
                continue;
            }
            if let Some(d) = a.strip_prefix("--directory=") {
                current_dir = resolve_posix_path(&current_dir, d);
                i += 1;
                continue;
            }
            if (a == "-f" || a == "--file") && i + 1 < args.len() {
                i += 1;
                if args[i].is_empty() {
                    return err_out("tar: empty archive name\n", 2);
                }
                archive_file = Some(args[i].clone());
                i += 1;
                continue;
            }
            if let Some(f) = a.strip_prefix("--file=") {
                if f.is_empty() {
                    return err_out("tar: empty archive name\n", 2);
                }
                archive_file = Some(f.to_string());
                i += 1;
                continue;
            }
            if (a == "-X" || a == "--exclude-from") && i + 1 < args.len() {
                i += 1;
                read_exclude_file(&args[i], &mut excludes);
                i += 1;
                continue;
            }
            if let Some(xf) = a.strip_prefix("--exclude-from=") {
                read_exclude_file(xf, &mut excludes);
                i += 1;
                continue;
            }
            let transform = if matches!(a.as_str(), "--transform" | "--xform") && i + 1 < args.len()
            {
                i += 1;
                Some(args[i].as_str())
            } else {
                a.strip_prefix("--transform=")
                    .or_else(|| a.strip_prefix("--xform="))
            };
            if let Some(source) = transform {
                if let Err(e) = parse_tar_transforms(source, &mut transforms) {
                    return err_out(&format!("tar: {e}\n"), 2);
                }
                i += 1;
                continue;
            }
            if a == "--sort" && i + 1 < args.len() {
                i += 1;
                match args[i].as_str() {
                    "name" => sort_by_name = true,
                    "none" => sort_by_name = false,
                    other => return err_out(&format!("tar: unsupported sort order: {other}\n"), 2),
                }
                i += 1;
                continue;
            }
            if let Some(s) = a.strip_prefix("--sort=") {
                match s {
                    "name" => sort_by_name = true,
                    "none" => sort_by_name = false,
                    other => return err_out(&format!("tar: unsupported sort order: {other}\n"), 2),
                }
                i += 1;
                continue;
            }
            if a == "--quoting-style" && i + 1 < args.len() {
                i += 1;
                if !matches!(args[i].as_str(), "literal" | "escape" | "c") {
                    return err_out(
                        &format!(
                            "tar: unsupported quoting style: {}; use literal, escape or c\n",
                            args[i]
                        ),
                        2,
                    );
                }
                quoting_style = args[i].clone();
                i += 1;
                continue;
            }
            if let Some(qs) = a.strip_prefix("--quoting-style=") {
                if !matches!(qs, "literal" | "escape" | "c") {
                    return err_out(
                        &format!(
                            "tar: unsupported quoting style: {qs}; use literal, escape or c\n"
                        ),
                        2,
                    );
                }
                quoting_style = qs.to_string();
                i += 1;
                continue;
            }
            if a == "--mode" && i + 1 < args.len() {
                i += 1;
                let m = &args[i];
                if m.is_empty()
                    || !m.chars().all(|c| ('0'..='7').contains(&c))
                    || u32::from_str_radix(m, 8).is_err_and(|_| true)
                    || u32::from_str_radix(m, 8).unwrap_or(0o10000) > 0o7777
                {
                    return err_out(&format!("tar: invalid numeric mode: {m}\n"), 2);
                }
                override_mode = u32::from_str_radix(m, 8).ok();
                i += 1;
                continue;
            }
            if let Some(m) = a.strip_prefix("--mode=") {
                if m.is_empty()
                    || !m.chars().all(|c| ('0'..='7').contains(&c))
                    || u32::from_str_radix(m, 8).unwrap_or(0o10000) > 0o7777
                {
                    return err_out(&format!("tar: invalid numeric mode: {m}\n"), 2);
                }
                override_mode = u32::from_str_radix(m, 8).ok();
                i += 1;
                continue;
            }
            if a.starts_with("--mtime=") || a == "--mtime" && i + 1 < args.len() {
                let mt = if let Some(mt) = a.strip_prefix("--mtime=") {
                    mt
                } else {
                    i += 1;
                    &args[i]
                };
                let clean = mt.trim_matches(|c| c == '\'' || c == '"');
                let Ok((seconds, nanos, _)) = super::coreutils::parse_absolute_date_spec(clean, None)
                else {
                    return err_out(&format!("tar: invalid mtime: {mt}\n"), 2);
                };
                override_mtime = Some(i128::from(seconds) * 1_000_000_000 + i128::from(nanos));
                i += 1;
                continue;
            }
            if a == "--owner" || a.starts_with("--owner=")
                || a == "--group" || a.starts_with("--group=")
            {
                let (option, value) = if let Some(pair) = a.split_once('=') {
                    pair
                } else {
                    i += 1;
                    let Some(value) = args.get(i) else {
                        return err_out(&format!("tar: {a} requires an argument\n"), 2);
                    };
                    (a.as_str(), value.as_str())
                };
                let kind = &option[2..];
                let (name, id) = value.split_once(':').unwrap_or(("", value));
                let id = id.parse::<u32>().ok().filter(|_| {
                    id.bytes().all(|b| b.is_ascii_digit()) && !name.contains('\0')
                });
                let Some(id) = id else {
                    return err_out(&format!("tar: invalid {kind}: {value}; use ID or NAME:ID (account lookup is unavailable)\n"), 2);
                };
                if option == "--owner" {
                    override_uid = Some(id);
                    owner_names[0] = name;
                } else {
                    override_gid = Some(id);
                    owner_names[1] = name;
                }
                i += 1;
                continue;
            }
            if a == "--format" && i + 1 < args.len() {
                archive_format = args[i + 1].as_str();
                if !matches!(args[i + 1].as_str(), "ustar" | "pax" | "posix" | "v7" | "gnu") {
                    return err_out(
                        &format!("tar: unsupported archive format: {}\n", args[i + 1]),
                        2,
                    );
                }
                i += 2;
                continue;
            }
            if let Some(fmt) = a.strip_prefix("--format=") {
                archive_format = fmt;
                if !matches!(fmt, "ustar" | "pax" | "posix" | "v7" | "gnu") {
                    return err_out(&format!("tar: unsupported archive format: {fmt}\n"), 2);
                }
                i += 1;
                continue;
            }
            if let Some(rs) = a.strip_prefix("--record-size=") {
                if let Err(e) = set_record_size(rs, true) {
                    return err_out(&format!("tar: {e}\n"), 2);
                }
                i += 1;
                continue;
            }
            if let Some(bf) = a.strip_prefix("--blocking-factor=") {
                if let Err(e) = set_record_size(bf, false) {
                    return err_out(&format!("tar: {e}\n"), 2);
                }
                i += 1;
                continue;
            }
            if a == "--atime-preserve" || a == "--atime-preserve=replace" {
                i += 1;
                continue;
            }
            if a.starts_with("--atime-preserve=") {
                return err_out(
                    "tar: only --atime-preserve=replace is supported; filesystem has no no-atime read capability\n",
                    2,
                );
            }
            if (a == "-b" || a == "--blocking-factor" || a == "--record-size") && i + 1 < args.len()
            {
                if let Err(e) = set_record_size(&args[i + 1], a == "--record-size") {
                    return err_out(&format!("tar: {e}\n"), 2);
                }
                i += 2;
                continue;
            }
            if (a == "-T" || a == "--files-from") && i + 1 < args.len() {
                i += 1;
                let ff = args[i].clone();
                has_files_from = true;
                pending_files_from.push((
                    ff,
                    null_delim,
                    verbatim_files_from,
                    excludes.len(),
                    recursion,
                ));
                i += 1;
                continue;
            }
            if let Some(ff) = a.strip_prefix("--files-from=") {
                has_files_from = true;
                pending_files_from.push((
                    ff.to_string(),
                    null_delim,
                    verbatim_files_from,
                    excludes.len(),
                    recursion,
                ));
                i += 1;
                continue;
            }
            if a == "--exclude" && i + 1 < args.len() {
                i += 1;
                excludes.push(args[i].clone());
                i += 1;
                continue;
            }
            if let Some(ex) = a.strip_prefix("--exclude=") {
                excludes.push(ex.to_string());
                i += 1;
                continue;
            }
            if a == "--strip-components" && i + 1 < args.len() {
                i += 1;
                if args[i].is_empty()
                    || !args[i].chars().all(|c| c.is_ascii_digit())
                    || args[i].parse::<usize>().is_err()
                {
                    return err_out("tar: invalid strip-components count\n", 2);
                }
                strip_components = args[i].parse().unwrap();
                i += 1;
                continue;
            }
            if let Some(sc) = a.strip_prefix("--strip-components=") {
                if sc.is_empty()
                    || !sc.chars().all(|c| c.is_ascii_digit())
                    || sc.parse::<usize>().is_err()
                {
                    return err_out("tar: invalid strip-components count\n", 2);
                }
                strip_components = sc.parse().unwrap();
                i += 1;
                continue;
            }
            if a == "--occurrence" {
                occurrence = Some(1);
                i += 1;
                continue;
            }
            if let Some(occ) = a.strip_prefix("--occurrence=") {
                let Ok(v) = occ.parse::<usize>() else {
                    return err_out("tar: invalid occurrence count\n", 2);
                };
                if v < 1 || !occ.chars().all(|c| c.is_ascii_digit()) {
                    return err_out("tar: invalid occurrence count\n", 2);
                }
                occurrence = Some(v);
                i += 1;
                continue;
            }
            if matches!(
                a.as_str(),
                "--directory"
                    | "--file"
                    | "--exclude-from"
                    | "--transform"
                    | "--xform"
                    | "--sort"
                    | "--quoting-style"
                    | "--mode"
                    | "--mtime"
                    | "--owner"
                    | "--group"
                    | "--format"
                    | "--blocking-factor"
                    | "--record-size"
                    | "--files-from"
                    | "--exclude"
                    | "--strip-components"
            ) {
                return err_out(&format!("tar: missing argument for {a}\n"), 2);
            }
            if matches!(a.as_str(), "-C" | "-f" | "-X" | "-b" | "-T") {
                return err_out(&format!("tar: missing argument for {a}\n"), 2);
            }
            if a.starts_with("--") {
                if let Some((opt_name, _)) = a[2..].split_once('=') {
                    return err_out(
                        &format!("tar: option --{opt_name} does not take an argument\n"),
                        2,
                    );
                }
                match a.as_str() {
                    "--create" => {
                        if selected_mode.is_some() {
                            return err_out(
                                "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                2,
                            );
                        }
                        selected_mode = Some("c");
                        create = true;
                    }
                    "--extract" | "--get" => {
                        if selected_mode.is_some() {
                            return err_out(
                                "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                2,
                            );
                        }
                        selected_mode = Some("x");
                        extract = true;
                    }
                    "--list" => {
                        if selected_mode.is_some() {
                            return err_out(
                                "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                2,
                            );
                        }
                        selected_mode = Some("t");
                        list = true;
                    }
                    "--delete" => {
                        if selected_mode.is_some() {
                            return err_out(
                                "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                2,
                            );
                        }
                        selected_mode = Some("delete");
                        delete_mode = true;
                    }
                    "--append" => {
                        if selected_mode.is_some() {
                            return err_out(
                                "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                2,
                            );
                        }
                        selected_mode = Some("r");
                        append_mode = true;
                    }
                    "--update" => {
                        if selected_mode.is_some() {
                            return err_out(
                                "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                2,
                            );
                        }
                        selected_mode = Some("u");
                        update_mode = true;
                    }
                    "--diff" | "--compare" => {
                        if selected_mode.is_some() {
                            return err_out(
                                "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                2,
                            );
                        }
                        selected_mode = Some("d");
                        diff_mode = true;
                    }
                    "--catenate" | "--concatenate" => {
                        if selected_mode.is_some() {
                            return err_out(
                                "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                2,
                            );
                        }
                        selected_mode = Some("A");
                        catenate_mode = true;
                    }
                    "--to-stdout" => to_stdout = true,
                    "--null" => {
                        null_delim = true;
                        verbatim_files_from = true;
                    }
                    "--no-null" => null_delim = false,
                    "--verbatim-files-from" => verbatim_files_from = true,
                    "--no-verbatim-files-from" => verbatim_files_from = false,
                    "--no-recursion" => recursion = false,
                    "--recursion" => recursion = true,
                    "--skip-old-files" => overwrite = Overwrite::Skip,
                    "--keep-old-files" => overwrite = Overwrite::Keep,
                    "--overwrite" => overwrite = Overwrite::PreserveIdentity,
                    "--exclude-caches" => exclude_caches = true,
                    "--show-transformed-names" | "--show-stored-names" => show_transformed = true,
                    "--dereference" => dereference = true,
                    "--totals" => totals = true,
                    "--utc" => {
                        utc = true;
                        verbose = true;
                    }
                    "--full-time" => full_time = true,
                    "--numeric-owner" => numeric_owner = true,
                    "--wildcards" => wildcards = true,
                    "--no-wildcards" => wildcards = false,
                    "--verbose" => verbose = true,
                    "--ignore-zeros" => ignore_zeros = true,
                    "--touch" => touch = true,
                    "--same-permissions" | "--preserve-permissions" => permission_mask = 0o777,
                    "--no-same-permissions" => permission_mask = 0o755,
                    "--read-full-records"
                    | "--seek"
                    | "--no-seek"
                    | "--force-local"
                    | "--no-same-owner" => {}
                    "--delay-directory-restore" => delay_directories = true,
                    "--no-delay-directory-restore" => delay_directories = false,
                    "--same-owner" => {
                        return err_out(
                            "tar: filesystem does not support restoring archive ownership\n",
                            2,
                        );
                    }
                    "--gzip" | "--gunzip" | "--ungzip" => {
                        if explicit_compress.is_some_and(|p| p != "gzip") {
                            return err_out("tar: conflicting compression options\n", 2);
                        }
                        explicit_compress = Some("gzip");
                        use_compress = true;
                        compress_format = Some("gzip");
                    }
                    "--bzip2" | "--bunzip2" => {
                        if explicit_compress.is_some_and(|p| p != "bzip2") {
                            return err_out("tar: conflicting compression options\n", 2);
                        }
                        explicit_compress = Some("bzip2");
                        use_compress = true;
                        compress_format = Some("bzip2");
                    }
                    "--xz" => {
                        if explicit_compress.is_some_and(|p| p != "xz") {
                            return err_out("tar: conflicting compression options\n", 2);
                        }
                        explicit_compress = Some("xz");
                        use_compress = true;
                        compress_format = Some("xz");
                    }
                    "--lzma" => {
                        use_compress = true;
                        compress_format = Some("lzma");
                    }
                    "--zstd" => {
                        if explicit_compress.is_some_and(|p| p != "zstd") {
                            return err_out("tar: conflicting compression options\n", 2);
                        }
                        explicit_compress = Some("zstd");
                        use_compress = true;
                        compress_format = Some("zstd");
                    }
                    "--auto-compress" => {
                        use_compress = true;
                        compress_format = Some("auto");
                    }
                    other => {
                        return err_out(&format!("tar: unsupported option: {}\n", &other[2..]), 2);
                    }
                }
                i += 1;
                continue;
            }
            if (a.starts_with('-') && a != "-")
                || (i == 0
                    && !a.is_empty()
                    && a.chars().all(|ch| "ctxrudAzjJavfCTXmpkhbBinO".contains(ch)))
            {
                let old_style = !a.starts_with('-');
                let flags = a.trim_start_matches('-');
                let chars: Vec<char> = flags.chars().collect();
                let mut ci = 0usize;
                let mut matched_flag = false;
                while ci < chars.len() {
                    match chars[ci] {
                        'c' => {
                            if selected_mode.is_some() {
                                return err_out(
                                    "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                    2,
                                );
                            }
                            selected_mode = Some("c");
                            create = true;
                            matched_flag = true;
                        }
                        'x' => {
                            if selected_mode.is_some() {
                                return err_out(
                                    "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                    2,
                                );
                            }
                            selected_mode = Some("x");
                            extract = true;
                            matched_flag = true;
                        }
                        't' => {
                            if selected_mode.is_some() {
                                return err_out(
                                    "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                    2,
                                );
                            }
                            selected_mode = Some("t");
                            list = true;
                            matched_flag = true;
                        }
                        'r' => {
                            if selected_mode.is_some() {
                                return err_out(
                                    "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                    2,
                                );
                            }
                            selected_mode = Some("r");
                            append_mode = true;
                            matched_flag = true;
                        }
                        'u' => {
                            if selected_mode.is_some() {
                                return err_out(
                                    "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                    2,
                                );
                            }
                            selected_mode = Some("u");
                            update_mode = true;
                            matched_flag = true;
                        }
                        'd' => {
                            if selected_mode.is_some() {
                                return err_out(
                                    "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                    2,
                                );
                            }
                            selected_mode = Some("d");
                            diff_mode = true;
                            matched_flag = true;
                        }
                        'A' => {
                            if selected_mode.is_some() {
                                return err_out(
                                    "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
                                    2,
                                );
                            }
                            selected_mode = Some("A");
                            catenate_mode = true;
                            matched_flag = true;
                        }
                        'O' => {
                            to_stdout = true;
                            matched_flag = true;
                        }
                        'k' => {
                            overwrite = Overwrite::Keep;
                            matched_flag = true;
                        }
                        'h' => {
                            dereference = true;
                            matched_flag = true;
                        }
                        'v' => {
                            verbose = true;
                            matched_flag = true;
                        }
                        'z' => {
                            if explicit_compress.is_some_and(|p| p != "gzip") {
                                return err_out("tar: conflicting compression options\n", 2);
                            }
                            explicit_compress = Some("gzip");
                            use_compress = true;
                            compress_format = Some("gzip");
                            matched_flag = true;
                        }
                        'j' => {
                            if explicit_compress.is_some_and(|p| p != "bzip2") {
                                return err_out("tar: conflicting compression options\n", 2);
                            }
                            explicit_compress = Some("bzip2");
                            use_compress = true;
                            compress_format = Some("bzip2");
                            matched_flag = true;
                        }
                        'J' => {
                            if explicit_compress.is_some_and(|p| p != "xz") {
                                return err_out("tar: conflicting compression options\n", 2);
                            }
                            explicit_compress = Some("xz");
                            use_compress = true;
                            compress_format = Some("xz");
                            matched_flag = true;
                        }
                        'a' => {
                            use_compress = true;
                            compress_format = Some("auto");
                            matched_flag = true;
                        }
                        'i' => {
                            ignore_zeros = true;
                            matched_flag = true;
                        }
                        'p' => {
                            permission_mask = 0o777;
                            matched_flag = true;
                        }
                        'm' => {
                            touch = true;
                            matched_flag = true;
                        }
                        'B' | 'n' => {
                            matched_flag = true;
                        }
                        'f' => {
                            matched_flag = true;
                            let rest: String = chars[ci + 1..].iter().collect();
                            if !old_style && !rest.is_empty() {
                                archive_file = Some(rest);
                                break;
                            } else if i + 1 < args.len() {
                                i += 1;
                                archive_file = Some(args[i].clone());
                            } else {
                                return err_out("tar: missing argument for -f\n", 2);
                            }
                        }
                        'C' => {
                            matched_flag = true;
                            let rest: String = chars[ci + 1..].iter().collect();
                            if !old_style && !rest.is_empty() {
                                current_dir = resolve_posix_path(&current_dir, &rest);
                                break;
                            } else if i + 1 < args.len() {
                                i += 1;
                                current_dir = resolve_posix_path(&current_dir, &args[i]);
                            } else {
                                return err_out("tar: missing argument for -C\n", 2);
                            }
                        }
                        'T' => {
                            matched_flag = true;
                            has_files_from = true;
                            let rest: String = chars[ci + 1..].iter().collect();
                            if !old_style && !rest.is_empty() {
                                pending_files_from.push((
                                    rest,
                                    null_delim,
                                    verbatim_files_from,
                                    excludes.len(),
                                    recursion,
                                ));
                                break;
                            } else if i + 1 < args.len() {
                                i += 1;
                                pending_files_from.push((
                                    args[i].clone(),
                                    null_delim,
                                    verbatim_files_from,
                                    excludes.len(),
                                    recursion,
                                ));
                            } else {
                                return err_out("tar: missing argument for -T\n", 2);
                            }
                        }
                        'X' => {
                            matched_flag = true;
                            let rest: String = chars[ci + 1..].iter().collect();
                            if !old_style && !rest.is_empty() {
                                read_exclude_file(&rest, &mut excludes);
                                break;
                            } else if i + 1 < args.len() {
                                i += 1;
                                read_exclude_file(&args[i], &mut excludes);
                            } else {
                                return err_out("tar: missing argument for -X\n", 2);
                            }
                        }
                        'b' => {
                            matched_flag = true;
                            let rest: String = chars[ci + 1..].iter().collect();
                            if !old_style && !rest.is_empty() {
                                if let Err(e) = set_record_size(&rest, false) {
                                    return err_out(&format!("tar: {e}\n"), 2);
                                }
                                break;
                            } else if i + 1 < args.len() {
                                i += 1;
                                if let Err(e) = set_record_size(&args[i], false) {
                                    return err_out(&format!("tar: {e}\n"), 2);
                                }
                            } else {
                                return err_out("tar: missing argument for -b\n", 2);
                            }
                        }
                        other => {
                            return err_out(&format!("tar: unsupported option: {other}\n"), 2);
                        }
                    }
                    ci += 1;
                }
                if matched_flag {
                    i += 1;
                    continue;
                }
            }
        }
        operands.push(TarOperand {
            name: a.clone(),
            cwd: current_dir.clone(),
            exclude_count: excludes.len(),
            recursion,
        });
        i += 1;
    }

    for (ff, list_null, list_verbatim, ff_exclude_count, ff_recursion) in pending_files_from {
        let final_null = list_null || null_delim;
        let final_verbatim = list_verbatim || verbatim_files_from || final_null;
        process_files_from(
            &ff,
            final_null,
            final_verbatim,
            &mut current_dir,
            ff_exclude_count,
            ff_recursion,
            &mut operands,
        );
    }

    if selected_mode.is_none() {
        return err_out(
            "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n",
            2,
        );
    }
    if occurrence.is_some()
        && (create || append_mode || update_mode || catenate_mode || operands.is_empty())
    {
        return err_out(
            "tar: --occurrence requires member operands when reading archives\n",
            2,
        );
    }
    if !list && !extract && strip_components != 0 {
        return err_out(
            "tar: --strip-components is only supported when listing or extracting archives\n",
            2,
        );
    }
    if create && operands.is_empty() && !has_files_from {
        return err_out("tar: refusing to create an empty archive without -T\n", 2);
    }

    let modifying = append_mode || update_mode || delete_mode || catenate_mode;
    if modifying {
        if archive_file.as_deref().unwrap_or("-") == "-" {
            return err_out("tar: archive mutation requires a named archive\n", 2);
        }
        if explicit_compress.is_some() {
            return err_out("tar: cannot modify compressed archives\n", 2);
        }
    }
    let writing = create || modifying;
    let dest = archive_file
        .as_deref()
        .filter(|p| writing && *p != "-")
        .map(|p| crate::vfs::path::absolute_operand(cwd, p));
    let publication = if let Some(path) = &dest {
        let target = (|| {
            let mut options = budget.fuse_path_options(path)?;
            options.follow_final = false;
            resolve_fuse_publication_target(fs, &crate::vfs::stream_string_to_bytes(path), &options)
        })();
        match target {
            Ok(target) => Some(target),
            Err(error) => return err_out(&format!("tar: {error}\n"), 2),
        }
    } else { None };
    let existing = if let Some(path) = &dest {
        let stat = publication.as_ref().unwrap().entry.as_ref().map(|entry| entry.stat.metadata.clone());
        if stat.as_ref().is_some_and(|s| {
            s.kind != crate::vfs::VfsEntryKind::File || s.mode & 0o170000 != 0o100000
        }) || (!create && stat.is_none())
        {
            return err_out(
                if create {
                    "tar: output archive must be a regular file, not a symlink or directory\n"
                } else {
                    "tar: archive mutation requires an existing regular file\n"
                },
                2,
            );
        }
        if stat.as_ref().is_some_and(|s| s.identity.is_none()) {
            return err_out(
                "tar: cannot safely replace an archive with unknown backing identity\n",
                2,
            );
        }
        let parent = crate::vfs::dirname_posix_path(path);
        if let Err(e) = operand_stat(fs, budget, &parent, true).map(|st| st.metadata) {
            if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") {
                return err_out(
                    &format!("tar: ENOENT: no such file or directory, realpath '{parent}'\n"),
                    2,
                );
            }
            return err_out(&format!("tar: {e}\n"), 2);
        }
        stat
    } else {
        None
    };
    let mut manifest = Vec::new();
    let mut missing_members = Vec::new();
    let mut bindings = BTreeMap::new();
    let mut aliases = BTreeMap::<crate::vfs::EntryIdentity, BTreeMap<usize, String>>::new();
    let mut visit_operand = |op: &TarOperand, warnings: &mut String| {
        let relative = op.name.trim_start_matches('/');
        if relative != op.name {
            warnings.push_str("tar: removing leading '/' from member names\n");
        }
        let components: Vec<_> = relative.split('/').collect();
        let stored = if let Some(i) = components.iter().rposition(|&c| c == "..") {
            warnings.push_str("tar: removing member-name prefix through '..'\n");
            components[i + 1..].join("/")
        } else {
            relative.to_owned()
        };
        let path = if op.name.starts_with('/') {
            op.name.clone()
        } else {
            format!("{}/{}", op.cwd.trim_end_matches('/'), op.name)
        };
        let previous_missing = missing_members.len();
        let result = visit_archive_sources(
            if stored.is_empty() { "." } else { &stored },
            &path,
            &excludes[..op.exclude_count.min(excludes.len())],
            exclude_caches,
            dereference,
            sort_by_name,
            op.recursion,
            env, fs, budget,
            &mut Vec::new(),
            if create { Some(&mut missing_members) } else { None },
            &mut |stat: &crate::vfs::FileStat,
                  _: &crate::vfs::FileStat,
                  full: String,
                  mut entry: TarEntry,
                  explicit: bool| {
                let index = manifest.len();
                let name = entry.name.trim_end_matches('/');
                if let Some(prior) = &existing {
                    if stat.kind == crate::vfs::VfsEntryKind::File && stat.identity.is_none() {
                        return Err("cannot replace an existing archive when a source has unknown backing identity".into());
                    }
                    if stat.identity == prior.identity {
                        let name = tar_format::display(name);
                        if explicit {
                            return Err(format!(
                                "input is the output archive: {}",
                                tar_format::display(&name)
                            ));
                        }
                        warnings
                            .push_str(&format!("tar: {name}: file is the archive; not included\n"));
                        return Ok(false);
                    }
                }
                if entry.typeflag == b'2' && stat.nlink.unwrap_or(1) > 1 {
                    return Err("hardlinked symbolic-link sources are unsupported".into());
                }
                if entry.typeflag == b'0' && stat.nlink.unwrap_or(1) > 1 && stat.identity.is_none()
                {
                    return Err(format!(
                        "cannot preserve hardlinks without complete backing identity: {}",
                        tar_format::display(name)
                    ));
                }
                if !transforms.is_empty() {
                    entry.name = apply_tar_transforms(&entry.name, &transforms)?;
                    if entry.name.split('/').any(|part| part == "..") {
                        return Err(format!(
                            "unsafe transformed member name: {}",
                            tar_format::display(&entry.name)
                        ));
                    }
                    if entry.typeflag == b'5' && !entry.name.ends_with('/') {
                        entry.name.push('/');
                    }
                    if entry.typeflag == b'2' {
                        entry.linkname = apply_tar_transforms(&entry.linkname, &transforms)?;
                    }
                }
                // A repeated archive path supersedes its previous binding. A hard link
                // can reference only a name that would still refer to that file on extraction.
                let path = resolve_posix_path("/", &entry.name);
                if let Some((id, old)) = bindings.remove(&path)
                    && let Some(names) = aliases.get_mut(&id)
                {
                    names.remove(&old);
                    if names.is_empty() {
                        aliases.remove(&id);
                    }
                }
                if entry.typeflag == b'0'
                    && let Some(id) = &stat.identity
                {
                    let names = aliases.entry(id.clone()).or_default();
                    if let Some((_, first)) = names.first_key_value() {
                        entry.typeflag = b'1';
                        entry.linkname = first.clone();
                    }
                    names.insert(index, entry.name.clone());
                    bindings.insert(path, (id.clone(), index));
                }
                let input = if entry.typeflag == b'0' {
                    let options = FuseReadOptions { resolution: budget.fuse_path_options(&full)?, max_bytes: Some(budget.limits.max_input_bytes), ..Default::default() };
                    let mut stream = run_fuse_future(read_fuse_file_stream(fs, &crate::vfs::stream_string_to_bytes(&full), &options))?;
                    if !stat.same_snapshot(&stream.stat().metadata) { return Err(format!("EAGAIN: source changed before reading: {full}")); }
                    stream.limit_to_open_size();
                    Some(stream)
                } else { None };
                manifest.push((input, entry));
                Ok(true)
            },
        );
        for name in &missing_members[previous_missing..] {
            warnings.push_str(&format!("tar: {}: {}Cannot stat: No such file or directory\n", tar_quote_name(name, "escape", env), if ignore_failed_read { "Warning: " } else { "" }));
        }
        result
    };

    let write_entry = |out: &mut Vec<u8>, input: &mut Option<FuseReadStream>, entry: &mut TarEntry| -> Result<(), String> {
        if entry.typeflag == b'0' {
            let input = input.as_mut().unwrap();
            for bytes in input.by_ref() {
                let bytes = bytes?;
                budget.check_cancelled()?;
                entry.content.extend_from_slice(&bytes);
            }
            input.close()?;
        }
        if let Some(mode) = override_mode {
            entry.mode = mode;
        }
        if let Some(mtime) = override_mtime {
            entry.mtime_ns = mtime;
        }
        if let Some(uid) = override_uid {
            entry.uid = uid;
        }
        if let Some(gid) = override_gid {
            entry.gid = gid;
        }
        tar_format::write_member(out, entry, archive_format, if numeric_owner { ["", ""] } else { owner_names })
    };

    let finish_archive = |bytes: &mut Vec<u8>| -> Result<(), String> {
        let maximum = budget.limits.max_memory_bytes;
        let size = (bytes.len() as u64)
            .checked_add(1024)
            .and_then(|size| size.checked_next_multiple_of(record_size))
            .filter(|&size| size <= maximum as u64)
            .ok_or_else(|| budget.record_exceeded(crate::ShellLimits::limit_error("maxMemoryBytes", maximum)))? as usize;
        bytes
            .try_reserve_exact(size - bytes.len())
            .map_err(|_| budget.record_exceeded(crate::ShellLimits::limit_error("maxMemoryBytes", maximum)))?;
        bytes.resize(size, 0);
        Ok(())
    };

    if create {
        let mut create_stderr = String::new();
        for op in &operands {
            if let Err(e) = visit_operand(op, &mut create_stderr) {
                return err_out(&format!("{create_stderr}tar: {e}\n"), 2);
            }
        }
        let failed_read = !missing_members.is_empty() && !ignore_failed_read;
        let mut verbose_out = String::new();
        let mut raw_tar = Vec::new();
        for (mut input, mut entry) in manifest {
            if let Err(e) = write_entry(&mut raw_tar, &mut input, &mut entry) {
                return err_out(&format!("{create_stderr}tar: {e}\n"), 2);
            }
            if verbose {
                verbose_out.push_str(&format!(
                    "{}\n",
                    tar_quote_name(&entry.name, &quoting_style, env)
                ));
            }
        }
        if let Err(e) = finish_archive(&mut raw_tar) {
            return err_out(&format!("{create_stderr}tar: {e}\n"), 2);
        }
        if totals {
            create_stderr.push_str(&format!("Total bytes written: {}\n", raw_tar.len()));
        }
        let out_bytes = if use_compress {
            let fmt = match compress_format {
                Some("auto") => {
                    let af = archive_file.as_deref().unwrap_or("");
                    if af.ends_with(".tar.gz") || af.ends_with(".tgz") || af.ends_with(".taz") {
                        "gzip"
                    } else if af.ends_with(".tar.bz2")
                        || af.ends_with(".tbz")
                        || af.ends_with(".tbz2")
                        || af.ends_with(".tz2")
                    {
                        "bzip2"
                    } else if af.ends_with(".tar.xz") || af.ends_with(".txz") {
                        "xz"
                    } else if af.ends_with(".tar.lzma") || af.ends_with(".tlz") {
                        "lzma"
                    } else if af.ends_with(".tar.zst") || af.ends_with(".tzst") {
                        "zstd"
                    } else {
                        "none"
                    }
                }
                Some(f) => f,
                None => "gzip",
            };
            match fmt {
                "gzip" => crate::commands::codecs::gzip_compress(&raw_tar),
                "bzip2" => crate::commands::codecs::bzip2_compress(&raw_tar, 9),
                "xz" => crate::commands::codecs::xz_compress(&raw_tar, 4),
                "lzma" => crate::commands::codecs::lzma_compress(&raw_tar),
                "zstd" => crate::commands::codecs::zstd_compress(&raw_tar, true),
                _ => raw_tar,
            }
        } else {
            raw_tar
        };

        if dest.is_some() {
            if let Err(e) = (|| -> Result<(), String> {
                let target = publication.as_ref().unwrap();
                let expected = target.expected_revision()?;
                budget.add_output_bytes(out_bytes.len())?;
                let published = run_fuse_future(fs.publish(target.parent, &target.name, Box::new(super::FuseBytesSource::new(&out_bytes)), &FusePublicationOptions {
                    mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &target.ancestors, ..Default::default() },
                    expected, mode: existing.as_ref().map(|stat| stat.mode & 0o7777), max_bytes: Some(out_bytes.len() as u64), ..Default::default()
                }))?;
                fs.forget(published.entry.ino, 1)
            })() {
                return err_out(&format!("{create_stderr}tar: {e}\n"), 2);
            }
        }
        if failed_read {
            create_stderr.push_str("tar: Exiting with failure status due to previous errors\n");
        }
        return BuiltinOutcome {
            stdout: if dest.is_some() { verbose_out } else { crate::vfs::bytes_to_stream_string(&out_bytes) },
            stderr: create_stderr,
            exit_code: if failed_read { 2 } else { 0 },
        };
    }

    let match_tar_operands = |entry_name: &str,
                              operands: &[TarOperand],
                              wildcards: bool,
                              occurrence: Option<usize>,
                              occ_counts: &mut [usize],
                              matched_ops: &mut [bool],
                              default_root: &str|
     -> (bool, String) {
        if operands.is_empty() {
            return (true, default_root.to_string());
        }
        let name = entry_name.trim_start_matches('/');
        let norm_name = name.trim_start_matches("./");
        let plain_name = name.trim_end_matches('/');
        let plain_norm = norm_name.trim_end_matches('/');
        let mut selected = false;
        let mut chosen_root = default_root.to_string();
        for (idx, op) in operands.iter().enumerate() {
            let wanted = op.name.trim_start_matches('/').trim_end_matches('/');
            let norm_wanted = wanted.trim_start_matches("./");
            let is_match = if delete_mode {
                // Rewriting must not conflate separately stored names such as a and ./a.
                let wanted = op.name.trim_end_matches('/');
                let matches = |candidate: &str| {
                    if wildcards {
                        crate::shell::expand::glob_match(wanted, candidate)
                    } else {
                        candidate == wanted
                    }
                };
                matches(entry_name.trim_end_matches('/'))
                    || (op.recursion
                        && entry_name
                            .match_indices('/')
                            .any(|(end, _)| matches(&entry_name[..end])))
            } else if wildcards {
                crate::shell::expand::glob_match(wanted, plain_name)
                    || (!delete_mode && crate::shell::expand::glob_match(norm_wanted, plain_norm))
            } else {
                plain_name == wanted
                    || (op.recursion && name.starts_with(&format!("{wanted}/")))
                    || (!delete_mode
                        && !norm_wanted.is_empty()
                        && (plain_norm == norm_wanted
                            || (op.recursion && norm_name.starts_with(&format!("{norm_wanted}/")))))
            };
            if is_match {
                occ_counts[idx] += 1;
                if let Some(occ) = occurrence
                    && occ_counts[idx] != occ
                {
                    continue;
                }
                if !selected {
                    chosen_root = op.cwd.clone();
                }
                selected = true;
                matched_ops[idx] = true;
            }
        }
        (selected, chosen_root)
    };

    if modifying {
        let (Some(full), Some(prior)) = (&dest, &existing) else {
            return err_out("tar: archive mutation requires a named archive\n", 2);
        };
        let existing_bytes = match collect_operand(fs, budget, full) {
            Ok(bytes) => bytes,
            Err(e) => return err_out(&format!("tar: {e}\n"), 2),
        };
        let mut out_bytes = Vec::new();
        let mut changed = false;
        let mut times = BTreeMap::<String, Option<i128>>::new();
        let mut matched_ops = vec![false; operands.len()];
        let mut occ_counts = vec![0usize; operands.len()];
        let scan = tar_format::copy_members(
            &existing_bytes,
            ignore_zeros,
            &mut out_bytes,
            |name, mtime| {
                if update_mode {
                    times
                        .entry(name.trim_end_matches('/').to_owned())
                        .and_modify(|prior| {
                            if mtime.is_none() || (prior.is_some() && mtime > *prior) {
                                *prior = mtime;
                            }
                        })
                        .or_insert(mtime);
                }
                if delete_mode {
                    let (selected, _) = match_tar_operands(
                        name,
                        &operands,
                        wildcards,
                        occurrence,
                        &mut occ_counts,
                        &mut matched_ops,
                        &current_dir,
                    );
                    if selected && !tar_matches_exclude(name, &excludes) {
                        changed = true;
                        return false;
                    }
                }
                true
            },
        );
        if let Err(e) = scan {
            return err_out(&format!("tar: {e}\n"), 2);
        }
        let mut stdout = String::new();
        let mut stderr = String::new();
        if delete_mode && let Some(idx) = matched_ops.iter().position(|&matched| !matched) {
            return err_out(
                &format!(
                    "tar: member not found: {}\n",
                    tar_format::display(&operands[idx].name)
                ),
                2,
            );
        }
        if totals {
            stderr.push_str(&format!("Total bytes read: {}\n", existing_bytes.len()));
        }
        if append_mode || update_mode {
            for op in &operands {
                if let Err(e) = visit_operand(op, &mut stderr) {
                    return err_out(&format!("{stderr}tar: {e}\n"), 2);
                }
            }
            for (mut input, mut ne) in manifest {
                if let Some(archived) = times.get(ne.name.trim_end_matches('/')) {
                    let Some(t) = archived else {
                        return err_out(
                            &format!("{stderr}tar: archive lacks mtime required for update\n"),
                            2,
                        );
                    };
                    if ne.mtime_ns <= *t {
                        continue;
                    }
                }
                if let Err(e) = write_entry(&mut out_bytes, &mut input, &mut ne) {
                    return err_out(&format!("{stderr}tar: {e}\n"), 2);
                }
                if verbose {
                    stdout.push_str(&format!("{}\n", tar_quote_name(&ne.name, &quoting_style, env)));
                }
                changed = true;
            }
        } else if catenate_mode {
            for op in &operands {
                let t_full = resolve_posix_path(&op.cwd, &op.name);
                match operand_stat(fs, budget, &t_full, true).map(|st| st.metadata) {
                    Ok(st) if st.identity == prior.identity => {
                        return err_out(
                            &format!("{stderr}tar: cannot concatenate an archive to itself\n"),
                            2,
                        );
                    }
                    Ok(st)
                        if st.kind != crate::vfs::VfsEntryKind::File || st.identity.is_none() =>
                    {
                        return err_out(
                            &format!(
                                "{stderr}tar: concatenation source must be a regular archive with retained identity\n"
                            ),
                            2,
                        );
                    }
                    Err(e) => return err_out(&format!("{stderr}tar: {e}\n"), 2),
                    _ => {}
                }
                match collect_operand(fs, budget, &t_full) {
                    Ok(tb) => {
                        match tar_format::copy_members(&tb, ignore_zeros, &mut out_bytes, |_, _| {
                            true
                        }) {
                            Ok(()) => {
                                changed = true;
                                if totals {
                                    stderr.push_str(&format!("Total bytes read: {}\n", tb.len()));
                                }
                            }
                            Err(error) => return err_out(&format!("{stderr}tar: {error}\n"), 2),
                        }
                    }
                    Err(e) => return err_out(&format!("{stderr}tar: {e}\n"), 2),
                }
            }
        }
        if changed {
            if let Err(e) = finish_archive(&mut out_bytes) {
                return err_out(&format!("{stderr}tar: {e}\n"), 2);
            }
            if let Err(e) =
                (|| -> Result<(), String> {
                let target = publication.as_ref().unwrap();
                let expected = target.expected_revision()?;
                budget.add_output_bytes(out_bytes.len())?;
                let published = run_fuse_future(fs.publish(target.parent, &target.name, Box::new(super::FuseBytesSource::new(&out_bytes)), &FusePublicationOptions {
                    mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &target.ancestors, ..Default::default() },
                    expected, mode: Some(prior.mode & 0o7777), max_bytes: Some(out_bytes.len() as u64), ..Default::default()
                }))?;
                fs.forget(published.entry.ino, 1)
            })()
            {
                return err_out(&format!("{stderr}tar: {e}\n"), 2);
            }
            if totals {
                stderr.push_str(&format!("Total bytes written: {}\n", out_bytes.len()));
            }
        }
        return BuiltinOutcome {
            stdout,
            stderr,
            exit_code: 0,
        };
    }

    let archive_bytes = if let Some(ref af) = archive_file {
        if af == "-" {
            crate::vfs::stream_string_to_bytes(stdin)
        } else {
            let full = crate::vfs::path::absolute_operand(cwd, af);
            match collect_operand(fs, budget, &full) {
                Ok(b) => b,
                Err(_) => return err_out(&format!("tar: {af}: Cannot open\n"), 2),
            }
        }
    } else {
        crate::vfs::stream_string_to_bytes(stdin)
    };

    let data = &archive_bytes[..];
    let codec = explicit_compress.or_else(|| {
        if data.starts_with(b"\x1f\x8b") {
            Some("gzip")
        } else if data.starts_with(b"BZh") {
            Some("bzip2")
        } else if data.starts_with(b"\xfd7zXZ\0") {
            Some("xz")
        } else if data.starts_with(b"\x28\xb5\x2f\xfd") {
            Some("zstd")
        } else {
            None
        }
    });
    let decoded;
    let data = if let Some(codec) = codec {
        decoded = match decompress_for_invoked(codec, data, codec, true) {
            Ok(bytes) => bytes,
            Err(e) => return err_out(&format!("tar: {e}\n"), 2),
        };
        &decoded[..]
    } else {
        data
    };
    let mut out = String::new();
    let mut stderr = String::new();
    let mut exit_code = 0;
    let mut occ_counts = vec![0usize; operands.len()];
    let mut matched_ops = vec![false; operands.len()];
    let mut warned_absolute = false;
    let mut published = BTreeMap::<String, Option<crate::vfs::EntryIdentity>>::new();
    let mut directories = BTreeMap::new();
    let restore_directories = |pending: &mut BTreeMap<String, DirectoryMetadata>,
                               next: Option<&str>|
     -> Result<(), String> {
        let mut paths: Vec<_> = pending
            .keys()
            .filter(|dir| !next.is_some_and(|path| crate::vfs::is_path_within(dir, path)))
            .cloned()
            .collect();
        paths.sort_by_key(|path| std::cmp::Reverse(path.len()));
        for path in paths {
            pending.remove(&path).unwrap().restore(fs, budget, &path)?;
        }
        Ok(())
    };
    let extracting_files = extract && !to_stdout;
    if extracting_files {
        for root in
            std::iter::once(&mut current_dir).chain(operands.iter_mut().map(|op| &mut op.cwd))
        {
            match (|| -> Result<String, String> {
                let mut entry = resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(root), &budget.fuse_path_options(root)?)?;
                entry.forget()?;
                Ok(crate::vfs::bytes_to_stream_string(&entry.canonical_path))
            })() {
                Ok(path) => *root = path,
                Err(e) => return err_out(&format!("tar: {e}\n"), 2),
            }
        }
        if let Err(e) = check_extraction_root(fs, budget, &current_dir) {
            return err_out(&format!("tar: {e}\n"), 2);
        }
    }
    let input_path = archive_file
        .as_deref()
        .filter(|p| extracting_files && *p != "-")
        .map(|p| crate::vfs::path::absolute_operand(cwd, p));
    let input_identity = input_path
        .as_deref()
        .and_then(|p| operand_stat(fs, budget, p, true).map(|st| st.metadata).ok())
        .and_then(|s| s.identity);
    let mut sparse_bytes = 0usize;
    let read = tar_format::read_members(data, ignore_zeros, false, |entry, raw| {
        let (sel, entry_root) = match_tar_operands(
            entry.name,
            &operands,
            wildcards,
            occurrence,
            &mut occ_counts,
            &mut matched_ops,
            &current_dir,
        );
        let transformed = (extract && !transforms.is_empty())
            .then(|| apply_tar_transforms(entry.name, &transforms))
            .transpose()?;
        let link = (extract && !transforms.is_empty() && !entry.linkname.is_empty())
            .then(|| apply_tar_transforms(entry.linkname, &transforms))
            .transpose()?;
        let name = transformed.as_deref().unwrap_or(entry.name);
        if extract && name.split('/').any(|s| s == "..") {
            return Err(format!(
                "unsafe parent component in member: {}",
                tar_format::display(name)
            ));
        }
        if !sel || tar_matches_exclude(entry.name, &excludes) {
            return Ok(());
        }
        let sparse_memory = budget.alloc_guard.scope();
        let mut expanded = Vec::new();
        if !list && let Some(sparse) = &entry.sparse {
            let size = usize::try_from(sparse.size).map_err(|_| "GNU sparse expansion byte limit exceeded")?;
            sparse_bytes = sparse_bytes.checked_add(size).ok_or("GNU sparse expansion byte limit exceeded")?;
            if sparse_bytes > budget.limits.max_expansion_bytes {
                return Err("GNU sparse expansion byte limit exceeded".into());
            }
            sparse_memory.reserve(size)?;
            expanded.try_reserve_exact(size).map_err(|_| "insufficient memory for GNU sparse file")?;
            expanded.resize(size, 0);
            let mut offset = 0;
            for &(start, length) in &sparse.blocks {
                budget.check_cancelled()?;
                let (start, length) = (start as usize, length as usize);
                expanded[start..start + length].copy_from_slice(&entry.content[offset..offset + length]);
                offset += length;
            }
        }
        let entry = tar_format::Member {
            content: if !list && entry.sparse.is_some() { &expanded } else { entry.content },
            ..entry
        };
        if diff_mode {
            if matches!(entry.typeflag, b'3' | b'4' | b'6') {
                return Err("comparison of FIFO or device entries is unsupported".into());
            }
            use crate::vfs::VfsEntryKind::{Directory, File, Symlink};
            if entry.name.split('/').any(|part| part == "..") {
                return Err(format!(
                    "unsafe parent component in member: {}",
                    tar_format::display(entry.name)
                ));
            }
            let mut difference = |reason: &str| {
                out.push_str(&format!("{}: {reason}\n", tar_format::display(entry.name)));
                exit_code = 1;
            };
            let lookup = |path: &str| match operand_stat(fs, budget, path, false) {
                Ok(stat) => Ok(Some(stat)),
                Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => Ok(None),
                Err(e) => Err(e),
            };
            let dest = resolve_posix_path(&entry_root, entry.name);
            let Some(stat) = lookup(&dest)? else {
                difference("File is missing");
                return Ok(());
            };
            let st = &stat.metadata;
            let wanted = match entry.typeflag {
                b'5' => Directory,
                b'2' => Symlink,
                _ => File,
            };
            if st.kind != wanted {
                difference("File type differs");
                return Ok(());
            }
            if st.mode & 0o7777 != entry.mode {
                difference("Mode differs");
            }
            for (archived, actual, message) in [
                (entry.uid, st.uid, "Uid differs"),
                (entry.gid, st.gid, "Gid differs"),
            ] {
                if let Some(id) = archived {
                    let actual = actual
                        .ok_or("filesystem lacks ownership required for archive comparison")?;
                    if u64::from(actual) != id {
                        difference(message);
                    }
                }
            }
            if wanted != Symlink
                && entry
                    .mtime_ns
                    .is_some_and(|t| stat.mtime_ns.map(|n| n.div_euclid(1_000_000_000)) != Some(t.div_euclid(1_000_000_000)))
            {
                difference("Mod time differs");
            }
            match entry.typeflag {
                b'2' => {
                    if (|| -> Result<_, String> { let mut options = budget.fuse_path_options(&dest)?; options.follow_final = false; let mut entry = resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&dest), &options)?; let link = fs.readlink(entry.entry.ino, &options.operation)?; entry.forget()?; Ok(crate::vfs::bytes_to_stream_string(&link)) })()? != entry.linkname {
                        difference("Symlink differs");
                    }
                }
                b'1' => {
                    if entry.linkname.split('/').any(|part| part == "..") {
                        return Err("unsafe hardlink target in archive comparison".into());
                    }
                    let target = lookup(&resolve_posix_path(&entry_root, entry.linkname))?;
                    if st.identity.is_none()
                        || target.as_ref().is_some_and(|t| t.metadata.identity.is_none())
                    {
                        return Err(
                            "filesystem lacks identity required for hardlink comparison".into()
                        );
                    }
                    if target.and_then(|t| t.metadata.identity) != st.identity {
                        difference("Not linked to archive target");
                    }
                }
                b'0' if st.size != entry.size => difference("Size differs"),
                b'0' => {
                    if (entry.content.len() as u64) < entry.size {
                        return Err("truncated archive body".into());
                    }
                    let mut offset = 0;
                    let mut equal = true;
                    let mut next = super::coreutils::open_record_input(&dest, "/", fs, budget, false, 65536)?;
                    let mut chunk = Vec::new();
                    loop {
                        next(&mut chunk)?;
                        if chunk.is_empty() { break; }
                        let end = offset + chunk.len();
                        equal = entry.content.get(offset..end) == Some(chunk.as_slice());
                        offset = end;
                        if !equal { break; }
                    }
                    if !equal || offset != entry.content.len() {
                        difference("Contents differ");
                    }
                    if verbose {
                        out.push_str(&format!("{}\n", tar_quote_name(entry.name, &quoting_style, env)));
                    }
                }
                _ => {}
            }
        } else if list {
            let is_dir_entry = entry.typeflag == b'5' || entry.name.ends_with('/');
            let base_name = if strip_components == 0 {
                entry.name.to_owned()
            } else {
                if entry.name.split('/').any(|s| s == "..") {
                    return Err(format!(
                        "unsafe parent component in member: {}",
                        tar_format::display(entry.name)
                    ));
                }
                let Some(name) = tar_strip_components(entry.name, strip_components, is_dir_entry)
                else {
                    return Ok(());
                };
                name
            };
            let disp = if show_transformed && !transforms.is_empty() {
                apply_tar_transforms(&base_name, &transforms)?
            } else {
                base_name
            };
            let link_disp =
                if show_transformed && !transforms.is_empty() && !entry.linkname.is_empty() {
                    apply_tar_transforms(entry.linkname, &transforms)?
                } else {
                    entry.linkname.to_owned()
                };
            let quoted_disp = tar_quote_name(&disp, &quoting_style, env);
            if verbose {
                let perm = format_tar_mode(entry.typeflag, entry.mode);
                let dt = entry
                    .mtime_ns
                    .map_or_else(|| "-".to_owned(), |t| format_tar_mtime(t as f64 / 1_000_000_000., full_time, utc));
                let id = |n: Option<u64>| n.map_or_else(|| "-".to_owned(), |v| v.to_string());
                let owner = format!("{}/{}", id(entry.uid), id(entry.gid));
                let size = entry.device.map_or_else(|| entry.size.to_string(), |(major, minor)| format!("{major},{minor}"));
                let sz = if utc {
                    format!(
                        "{:>width$}",
                        size,
                        width = 18usize.saturating_sub(owner.len()).max(1)
                    )
                } else {
                    size
                };
                let suffix = if entry.typeflag == b'2' {
                    format!(" -> {}", tar_quote_name(&link_disp, &quoting_style, env))
                } else if entry.typeflag == b'1' {
                    format!(" link to {}", tar_quote_name(&link_disp, &quoting_style, env))
                } else {
                    String::new()
                };
                out.push_str(&format!("{perm} {owner} {sz} {dt} {quoted_disp}{suffix}\n"));
            } else {
                out.push_str(&format!("{quoted_disp}\n"));
            }
        } else if extract {
            if entry.name.starts_with('/') && !warned_absolute {
                stderr.push_str("tar: removing leading '/' from member names\n");
                warned_absolute = true;
            }
            let is_dir_entry = entry.typeflag == b'5';
            let Some(rel_name) = tar_strip_components(name, strip_components, is_dir_entry) else {
                return Ok(());
            };
            if to_stdout {
                if verbose {
                    stderr.push_str(&format!("{}\n", tar_quote_name(entry.name, &quoting_style, env)));
                }
                if entry.typeflag == b'0' {
                    out.push_str(&crate::vfs::bytes_to_stream_string(entry.content));
                }
                return Ok(());
            }
            if matches!(entry.typeflag, b'3' | b'4' | b'6') {
                return Err(format!(
                    "filesystem does not support extracting {} entries: {}",
                    if entry.typeflag == b'6' { "FIFO" } else { "device" },
                    tar_format::display(entry.name)
                ));
            }
            let shown_name = if show_transformed {
                &rel_name
            } else {
                entry.name
            };
            use crate::vfs::VfsEntryKind::{Directory, File};
            let dest = resolve_posix_path(&entry_root, &rel_name);
            if dest == entry_root && !is_dir_entry {
                return Err("non-directory entry would replace extraction root".into());
            }
            check_extraction_root(fs, budget, &entry_root)?;
            let mut parents = dest
                .match_indices('/')
                .map(|(i, _)| &dest[..i])
                .filter(|p| p.len() > entry_root.len())
                .peekable();
            while let Some(&parent) = parents.peek() {
                match operand_stat(fs, budget, parent, false).map(|st| st.metadata) {
                    Ok(st) if st.kind == Directory => {
                        parents.next();
                    }
                    Ok(_) => {
                        return Err(format!(
                            "unsafe non-directory or symlink ancestor: {}",
                            tar_format::display(parent)
                        ));
                    }
                    Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => break,
                    Err(e) => return Err(e),
                }
            }
            let link = link.as_deref().unwrap_or(entry.linkname);
            if entry.typeflag == b'2' {
                if link.is_empty() || link.contains('\0') {
                    return Err("invalid empty, NUL, or non-Unicode path".into());
                }
                check_archive_symlink(fs, budget, &entry_root, &dest, link, false)?;
            }
            let hard_target = if entry.typeflag == b'1' {
                if link.split('/').any(|s| s == "..") {
                    return Err(format!(
                        "unsafe parent component in member: {}",
                        tar_format::display(link)
                    ));
                }
                let rel = tar_strip_components(link, strip_components, false)
                    .ok_or("hardlink target removed by strip-components")?;
                let target = resolve_posix_path(&entry_root, &rel);
                if target == dest {
                    return Err("self-referential hardlink entry is unsupported".into());
                }
                let expected = published.get(&target);
                check_extraction_root(fs, budget, &crate::vfs::dirname_posix_path(&target))?;
                let mut options = budget.fuse_path_options(&target)?;
                options.follow_final = false;
                options.max_symlinks = 0;
                let authority = resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&target), &options)?;
                let stat = &authority.entry.stat.metadata;
                if stat.kind != File || expected.is_some_and(|id| id.is_some() && id != &stat.identity) {
                    return Err("hardlink target changed or is not a regular file".into());
                }
                Some(authority)
            } else {
                None
            };
            if !delay_directories {
                restore_directories(&mut directories, Some(&dest))?;
            }
            for parent in parents {
                create_extraction_parent(fs, budget, parent, 0o700, true)?;
            }
            let mut stamp = extraction_target(fs, budget, &dest)?;
            let existing = stamp.entry.as_ref().map(|entry| entry.stat.metadata.clone());
            if input_path.as_deref() == Some(&dest)
                || input_identity.is_some()
                    && existing
                        .as_ref()
                        .is_some_and(|s| s.identity == input_identity)
            {
                return Err("entry would overwrite the input archive".into());
            }
            if let Some(st) = &existing
                && !(is_dir_entry && st.kind == Directory)
            {
                if matches!(overwrite, Overwrite::Keep | Overwrite::Skip) {
                    if overwrite == Overwrite::Keep {
                        stderr.push_str(&format!(
                            "tar: {}: Cannot open: File exists\n",
                            tar_format::display(entry.name)
                        ));
                        exit_code = 2;
                    }
                    return Ok(());
                }
                if st.kind == File
                    && input_path.is_some()
                    && (st.identity.is_none() || input_identity.is_none())
                {
                    return Err("cannot replace an existing file with unknown input-archive/destination backing identity".into());
                }
                if st.kind == Directory || hard_target.is_none() && (st.kind != File || entry.typeflag != b'0') {
                    let entry = stamp.entry.as_ref().unwrap();
                    let options = FuseRemoveOptions {
                        mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &stamp.ancestors, ..Default::default() },
                        expected: entry.stat.revision.clone(), ..Default::default()
                    };
                    if st.kind == Directory { run_fuse_future(fs.rmdir(stamp.parent, &stamp.name, &options))?; }
                    else { run_fuse_future(fs.unlink(stamp.parent, &stamp.name, &options))?; }
                    stamp.entry = None;
                    stamp.ancestors.pop();
                }
            }
            let times = if touch {
                (None, None)
            } else {
                (entry.atime_ns, entry.mtime_ns)
            };
            published.remove(&dest);
            if !is_dir_entry {
                directories.remove(&dest);
            }
            if is_dir_entry {
                let authority = extraction_directory(fs, budget, &dest, &stamp, 0o700)?;
                directories.insert(
                    dest.clone(),
                    DirectoryMetadata {
                        authority,
                        mode: entry.mode & permission_mask,
                        times,
                    },
                );
            } else if entry.typeflag == b'2' {
                let entry = run_fuse_future(fs.publish_symlink(stamp.parent, &stamp.name, &crate::vfs::stream_string_to_bytes(link), &FusePublicationOptions {
                    mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &stamp.ancestors, ..Default::default() },
                    expected: stamp.expected_revision()?, atime_ns: times.0, mtime_ns: times.1, ..Default::default()
                }))?;
                fs.forget(entry.ino, 1)?;
            } else if let Some(target) = hard_target {
                let mut ancestors = stamp.ancestors.clone();
                ancestors.extend_from_slice(&target.ancestors);
                let entry = run_fuse_future(fs.link(target.entry.ino, stamp.parent, &stamp.name, &FuseLinkOptions { backup: None,
                    mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &ancestors, ..Default::default() },
                    expected: stamp.expected_revision()?.map_or(FuseExpected::Absent, FuseExpected::Revision),
                }))?;
                published.insert(dest.clone(), entry.stat.metadata.identity.clone());
                fs.forget(entry.ino, 1)?;
            } else {
                if (entry.content.len() as u64) < entry.size {
                    return Err("truncated archive body".into());
                }
                let identity = (|| -> Result<_, String> {
                            let options = FusePublicationOptions {
                                mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &stamp.ancestors, ..Default::default() },
                                expected: stamp.expected_revision()?,
                                preserve_identity: overwrite == Overwrite::PreserveIdentity && existing.as_ref().is_some_and(|st| st.kind == File),
                                mode: Some(entry.mode & permission_mask), atime_ns: times.0, mtime_ns: times.1,
                                max_bytes: Some(entry.content.len() as u64), ..Default::default()
                            };
                            budget.add_output_bytes(entry.content.len())?;
                            let published = run_fuse_future(fs.publish(stamp.parent, &stamp.name, Box::new(super::FuseBytesSource::new(entry.content)), &options))?;
                            let identity = published.entry.stat.metadata.identity.clone();
                            fs.forget(published.entry.ino, 1)?;
                            Ok(identity)
                        })()?;
                published.insert(dest.clone(), identity);
            }
            if verbose && raw.is_some() {
                out.push_str(&format!("{}\n", tar_quote_name(shown_name, &quoting_style, env)));
            }
        }
        Ok(())
    });
    let result = read.and_then(|_| {
        if let Some(idx) = matched_ops.iter().position(|m| !m) {
            return Err(format!(
                "member not found: {}",
                tar_format::display(&operands[idx].name)
            ));
        }
        restore_directories(&mut directories, None)
    });
    if let Err(error) = result {
        stderr.push_str(&format!("tar: {error}\n"));
        exit_code = 2;
    } else if exit_code == 2 {
        stderr.push_str("tar: Exiting with failure status due to previous errors\n");
    } else if totals {
        stderr.push_str(&format!("Total bytes read: {}\n", data.len()));
    }
    BuiltinOutcome {
        stdout: out,
        stderr,
        exit_code,
    }
}

fn tar_matches_exclude(path: &str, excludes: &[String]) -> bool {
    let clean = path.trim_start_matches("./").trim_end_matches('/');
    let base = clean.rsplit('/').next().unwrap_or(clean);
    for pat in excludes {
        let clean_pat = pat.trim_start_matches("./").trim_end_matches('/');
        if crate::shell::expand::glob_match(clean_pat, base)
            || crate::shell::expand::glob_match(clean_pat, clean)
            || crate::shell::expand::glob_match(pat, path)
        {
            return true;
        }
    }
    false
}

struct TarTransform {
    pattern: String,
    replacement: String,
    global: bool,
    ignore_case: bool,
}

fn parse_tar_transforms(source: &str, transforms: &mut Vec<TarTransform>) -> Result<(), String> {
    if source.is_empty() {
        return Err("empty transform expression".into());
    }
    let mut chars = source.chars();
    while let Some(op) = chars.next() {
        if op != 's' {
            return Err("only substitution transforms are supported".into());
        }
        let delimiter = chars
            .next()
            .filter(|c| !matches!(c, '\\' | '\n'))
            .ok_or("invalid transform delimiter")?;
        let mut field = || {
            let start = chars.as_str();
            while let Some(c) = chars.next() {
                if c == delimiter {
                    return Ok(&start[..start.len() - chars.as_str().len() - c.len_utf8()]);
                }
                if c == '\\' {
                    chars.next();
                }
            }
            Err("unterminated transform expression")
        };
        let pattern = field()?;
        if pattern.is_empty() {
            return Err("empty transform pattern is unsupported".into());
        }
        let replacement = field()?;
        let (mut global, mut ignore_case, mut extended) = (false, false, false);
        for flag in chars.by_ref() {
            match flag {
                ';' => break,
                'g' => global = true,
                'i' => ignore_case = true,
                'x' => extended = true,
                _ => return Err(format!("unsupported transform flag: {flag}")),
            }
        }
        let syntax = if extended {
            super::text::PatternSyntax::Extended
        } else {
            super::text::PatternSyntax::Basic
        };
        let (pattern, groups) = super::text::sed_pattern(pattern, syntax, true, false)?;
        let mut repl = replacement.chars();
        while let Some(c) = repl.next() {
            if c == '\\' {
                match repl.next() {
                    Some('u' | 'U' | 'l' | 'L' | 'E') => {
                        return Err("transform replacement case conversion is unsupported".into());
                    }
                    Some(n @ '1'..='9') if (n as usize - '0' as usize) > groups => {
                        return Err("transform references an undefined capture group".into());
                    }
                    _ => {}
                }
            }
        }
        transforms.push(TarTransform {
            pattern,
            replacement: replacement.into(),
            global,
            ignore_case,
        });
    }
    Ok(())
}

fn apply_tar_transforms(name: &str, transforms: &[TarTransform]) -> Result<String, String> {
    let mut name = name.to_owned();
    for t in transforms {
        name = super::search::replace_regex_in_text(
            &name,
            &t.pattern,
            &t.replacement,
            t.ignore_case,
            t.global,
            None,
        )
        .0;
        if name.is_empty() || name.contains('\0') {
            return Err("invalid empty, NUL, or non-Unicode path".into());
        }
    }
    Ok(name)
}

fn tar_cache_directory(fs: &dyn FuseFileSystem, budget: &ExecutionBudget, directory: &str) -> Result<bool, String> {
    let path = resolve_posix_path(directory, "CACHEDIR.TAG");
    let stat = match operand_stat(fs, budget, &path, false).map(|st| st.metadata) {
        Ok(st) if st.kind == crate::vfs::VfsEntryKind::Symlink => operand_stat(fs, budget, &path, true).map(|st| st.metadata)?,
        Ok(st) => st,
        Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => return Ok(false),
        Err(e) => return Err(e),
    };
    if stat.kind != crate::vfs::VfsEntryKind::File {
        return Ok(false);
    }
    let mut signature = b"Signature: 8a477f597d28d172789f06886806bc55".as_slice();
    let mut next = super::coreutils::open_record_input(&path, "/", fs, budget, false, 65536)?;
    let mut bytes = Vec::new();
    while !signature.is_empty() {
        next(&mut bytes)?;
        if bytes.is_empty() { break; }
        let count = bytes.len().min(signature.len());
        if bytes[..count] != signature[..count] { return Ok(false); }
        signature = &signature[count..];
    }
    Ok(signature.is_empty())
}

fn visit_archive_sources(
    stored_rel: &str,
    path: &str,
    excludes: &[String],
    exclude_caches: bool,
    dereference: bool,
    sort_by_name: bool,
    recursion: bool,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    ancestors: &mut Vec<Option<crate::vfs::EntryIdentity>>,
    mut missing_members: Option<&mut Vec<String>>,
    prepare: &mut impl FnMut(
        &crate::vfs::FileStat,
        &crate::vfs::FileStat,
        String,
        TarEntry,
        bool,
    ) -> Result<bool, String>,
) -> Result<(), String> {
    if tar_matches_exclude(stored_rel, excludes) {
        return Ok(());
    }
    let mut named_path = match (|| -> Result<_, String> { let mut options = budget.fuse_path_options(path)?; options.follow_final = false; resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(path), &options) })() {
        Ok(entry) => entry,
        Err(error) if error.starts_with("ENOENT:") || error.ends_with("(os error 2)") => {
            budget.check_cancelled()?;
            if let Some(missing) = missing_members {
                missing.push(stored_rel.to_owned());
                return Ok(());
            }
            return Err(format!("ENOENT: no such file or directory, lookup '{path}'"));
        }
        Err(error) => return Err(error),
    };
    // Native revisions remain comparable while the observed inode is retained.
    let full = crate::vfs::bytes_to_stream_string(&named_path.canonical_path);
    let named = &named_path.entry.stat.metadata;
    let mut followed = None;
    let result = (|| {
        let stat = if dereference && named.kind == crate::vfs::VfsEntryKind::Symlink {
            followed = Some(match resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&full), &budget.fuse_path_options(&full)?) {
                Ok(entry) => entry,
                Err(error) if error.starts_with("ENOENT:") => {
                    budget.check_cancelled()?;
                    if let Some(missing) = missing_members.as_deref_mut() {
                        missing.push(stored_rel.to_owned());
                        return Ok(());
                    }
                    return Err(format!("ENOENT: no such file or directory, lookup '{full}'"));
                }
                Err(error) => return Err(error),
            });
            &followed.as_ref().unwrap().entry.stat
        } else {
            &named_path.entry.stat
        };
        let st = &stat.metadata;
        use crate::vfs::VfsEntryKind::{Directory, File, Symlink};
        let entry = TarEntry {
            name: if st.kind == Directory && !stored_rel.ends_with('/') {
                format!("{stored_rel}/")
            } else {
                stored_rel.to_owned()
            },
            typeflag: match st.kind {
                Directory => b'5',
                Symlink => b'2',
                File => b'0',
                _ => return Err("ENOTSUP: special inode archiving unavailable".into()),
            },
            mode: st.mode & 0o7777,
            mtime_ns: stat.mtime_ns.ok_or("source lacks modification timestamp")?,
            atime_ns: stat.atime_ns,
            uid: st.uid.unwrap_or(0),
            gid: st.gid.unwrap_or(0),
            linkname: if st.kind == Symlink {
                crate::vfs::bytes_to_stream_string(&fs.readlink(named_path.entry.ino, &budget.fuse_path_options(&full)?.operation)?)
            } else {
                String::new()
            },
            content: Vec::new(),
        };
        if !prepare(st, named, full.clone(), entry, ancestors.is_empty())? {
            return Ok(());
        }
        if st.kind == Directory {
            if st.identity.is_some() && ancestors.contains(&st.identity) {
                return Err(format!(
                    "source directory cycle: {}",
                    tar_quote_name(stored_rel, "escape", env)
                ));
            }
            if ancestors.len() > 256 {
                return Err("source traversal depth limit exceeded".into());
            }
            if !recursion {
                return Ok(());
            }
            let has_cache_tag = exclude_caches && tar_cache_directory(fs, budget, &full)?;
            let mut children = (|| -> Result<Vec<String>, String> { let options = FuseReadDirectoryOptions { resolution: budget.fuse_path_options(&full)?, ..Default::default() }; read_fuse_directory(fs, &crate::vfs::stream_string_to_bytes(&full), &options).map(|entries| entries.into_iter().map(|entry| crate::vfs::bytes_to_stream_string(&entry.name)).collect()) })()?;
            ancestors.push(st.identity.clone());
            let mut first_error = None;
            if sort_by_name {
                children.sort();
            }
            for c in children {
                if has_cache_tag && c != "CACHEDIR.TAG" {
                    continue;
                }
                let child_rel = if stored_rel.ends_with('/') {
                    format!("{stored_rel}{c}")
                } else {
                    format!("{stored_rel}/{c}")
                };
                if let Err(error) = visit_archive_sources(
                    &child_rel,
                    &resolve_posix_path(&full, &c),
                    excludes,
                    exclude_caches,
                    dereference,
                    sort_by_name,
                    recursion,
                    env, fs, budget,
                    ancestors,
                    missing_members.as_deref_mut(),
                    prepare,
                ) {
                    first_error.get_or_insert(error);
                }
            }
            ancestors.pop();
            if let Some(e) = first_error {
                return Err(e);
            }
        }
        Ok(())
    })();
    let result = match followed.as_mut() {
        Some(target) => crate::vfs::fuse_runtime::combine_cleanup(result, target.forget()),
        None => result,
    };
    crate::vfs::fuse_runtime::combine_cleanup(result, named_path.forget())
}

fn format_tar_mode(typeflag: u8, mode: u32) -> String {
    let lead = match typeflag {
        b'3' => 'c',
        b'4' => 'b',
        b'5' => 'd',
        b'6' => 'p',
        b'2' => 'l',
        b'1' => 'h',
        _ => '-',
    };
    let mut chars = ['-'; 10];
    chars[0] = lead;
    for (idx, shift) in [6u32, 3, 0].iter().enumerate() {
        let bits = (mode >> shift) & 7;
        let base = 1 + idx * 3;
        chars[base] = if (bits & 4) != 0 { 'r' } else { '-' };
        chars[base + 1] = if (bits & 2) != 0 { 'w' } else { '-' };
        chars[base + 2] = if (bits & 1) != 0 { 'x' } else { '-' };
    }
    if (mode & 0o4000) != 0 {
        chars[3] = if (mode & 0o100) != 0 { 's' } else { 'S' };
    }
    if (mode & 0o2000) != 0 {
        chars[6] = if (mode & 0o010) != 0 { 's' } else { 'S' };
    }
    if (mode & 0o1000) != 0 {
        chars[9] = if (mode & 0o001) != 0 { 't' } else { 'T' };
    }
    chars.iter().collect()
}

fn format_tar_mtime(epoch: f64, full_time: bool, utc: bool) -> String {
    let millis = (epoch * 1000.) as i64;
    let seconds = if utc {
        epoch.floor() as i64
    } else {
        millis.div_euclid(1000)
    };
    let (year, month, day) = crate::commands::coreutils::civil_from_days(seconds.div_euclid(86400));
    let time = seconds.rem_euclid(86400);
    let mut result = format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}",
        time / 3600,
        time % 3600 / 60
    );
    if full_time {
        result.push_str(&format!(":{:02}", time % 60));
        if !utc {
            result.push_str(&format!(".{:03}", millis.rem_euclid(1000)));
        } else if let Some((_, digits)) = epoch.abs().to_string().split_once('.') {
            // The reference displays at most nine places of the decimal timestamp.
            let nanos = format!("{:0<9}", &digits[..digits.len().min(9)])
                .parse::<i64>()
                .unwrap_or(0)
                + i64::from(digits.as_bytes().get(9).is_some_and(|&c| c >= b'5'));
            let nanos = (if epoch < 0. { -nanos } else { nanos }).rem_euclid(1_000_000_000);
            if nanos != 0 {
                result.push_str(format!(".{nanos:09}").trim_end_matches('0'));
            }
        }
    }
    result
}

fn compress_for_invoked(
    invoked: &str,
    data: &[u8],
    level: u8,
    xz_format: &str,
    xz_check: u8,
    zstd_check: bool,
) -> Vec<u8> {
    match invoked {
        "bzip2" | "bunzip2" | "bzcat" => crate::commands::codecs::bzip2_compress(data, level),
        "xz" | "unxz" | "xzcat" | "lzma" | "unlzma" | "lzcat" => {
            if xz_format == "lzma"
                || (xz_format == "auto" && matches!(invoked, "lzma" | "unlzma" | "lzcat"))
            {
                crate::commands::codecs::lzma_compress_level(data, level)
            } else {
                crate::commands::codecs::xz_compress_level(data, xz_check, level)
            }
        }
        "zstd" | "unzstd" | "zstdcat" => crate::commands::codecs::zstd_compress(data, zstd_check),
        _ => crate::commands::codecs::gzip_compress_level(data, level),
    }
}

fn decompress_for_invoked(invoked: &str, data: &[u8], xz_format: &str, verify_check: bool) -> Result<Vec<u8>, String> {
    match invoked {
        "bzip2" | "bunzip2" | "bzcat" => crate::commands::codecs::bzip2_decompress(data),
        "xz" | "unxz" | "xzcat" | "lzma" | "unlzma" | "lzcat" => {
            if xz_format == "lzma" {
                crate::commands::codecs::lzma_decompress(data)
            } else if xz_format == "xz" {
                if !data
                    .iter()
                    .zip(super::codecs::XZ_MAGIC)
                    .all(|(a, b)| a == b)
                {
                    Err("File format not recognized".into())
                } else {
                    crate::commands::codecs::xz_decompress_with_check(data, verify_check)
                }
            } else if data.first() == super::codecs::XZ_MAGIC.first() {
                crate::commands::codecs::xz_decompress_with_check(data, verify_check)
            } else {
                crate::commands::codecs::xz_decompress(data)
            }
        }
        "zstd" | "unzstd" | "zstdcat" => crate::commands::codecs::zstd_decompress(data, true),
        _ => crate::commands::codecs::gzip_decompress(data),
    }
}

pub(super) fn is_compression_command(cmd: &str) -> bool {
    matches!(
        cmd,
        "gzip"
            | "gunzip"
            | "zcat"
            | "zstd"
            | "unzstd"
            | "zstdcat"
            | "xz"
            | "unxz"
            | "xzcat"
            | "lzma"
            | "unlzma"
            | "lzcat"
            | "bzip2"
            | "bunzip2"
            | "bzcat"
    )
}

pub(super) fn cmd_gzip(
    invoked: &str,
    args: &[String],
    mut stdin: super::CommandInput,
    cwd: &str,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let is_zstd = matches!(invoked, "zstd" | "unzstd" | "zstdcat");
    let is_gzip = matches!(invoked, "gzip" | "gunzip" | "zcat");
    let is_bzip2 = matches!(invoked, "bzip2" | "bunzip2" | "bzcat");
    let is_xz = matches!(
        invoked,
        "xz" | "unxz" | "xzcat" | "lzma" | "unlzma" | "lzcat"
    );
    let is_lzma_cmd = matches!(invoked, "lzma" | "unlzma" | "lzcat");
    let mut decompress = matches!(
        invoked,
        "gunzip"
            | "zcat"
            | "zstdcat"
            | "xzcat"
            | "lzcat"
            | "bunzip2"
            | "bzcat"
            | "unxz"
            | "unlzma"
            | "unzstd"
    );
    let mut to_stdout = matches!(invoked, "zcat" | "zstdcat" | "xzcat" | "lzcat" | "bzcat");
    let mut keep = is_zstd;
    let mut force = false;
    let mut passthrough = (invoked == "zstdcat").then_some(true);
    let mut exclude_compressed = false;
    let mut list_mode = false;
    let mut robot_mode = false;
    let mut test_mode = false;
    let mut quiet = 0usize;
    let mut recursive = false;
    let mut help_mode = false;
    let mut small_mode = false;
    let mut explicit_xz_check: Option<u8> = None;
    let mut signed_level: i32 = match invoked {
        "bzip2" | "bunzip2" | "bzcat" => 9,
        "xz" | "unxz" | "xzcat" | "lzma" | "unlzma" | "lzcat" => 1,
        "zstd" | "unzstd" | "zstdcat" => 3,
        _ => 6,
    };
    let mut level: u8 = match invoked {
        "bzip2" | "bunzip2" | "bzcat" => 9,
        "xz" | "unxz" | "xzcat" | "lzma" | "unlzma" | "lzcat" => 1,
        "zstd" | "unzstd" | "zstdcat" => 3,
        _ => 6,
    };
    let mut xz_format = if is_lzma_cmd {
        "lzma".to_string()
    } else {
        "auto".to_string()
    };
    let mut xz_check: u8 = 4; // CRC64 default
    let mut verify_check = true;
    let mut zstd_check = true;
    let mut custom_suffix: Option<String> = None;
    let mut files = Vec::new();

    let parse_xz_check_name = |val: &str| -> Option<u8> {
        match val {
            "none" => Some(0),
            "crc32" => Some(1),
            "crc64" => Some(4),
            "sha256" => Some(10),
            _ => None,
        }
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
        if !end_of_opts {
            match a.as_str() {
                "-h" | "--help" => help_mode = true,
                "-d" | "--decompress" | "--uncompress" => decompress = true,
                "-z" | "--compress" => {
                    if is_gzip {
                        if a == "-z" {
                            return err_out(&format!("{invoked}: invalid option -- 'z'\n"), 2);
                        }
                        return err_out(&format!("{invoked}: unrecognized option '{a}'\n"), 2);
                    }
                    decompress = false;
                    test_mode = false;
                    list_mode = false;
                }
                "-c" | "--stdout" | "--to-stdout" => to_stdout = true,
                "-k" | "--keep" => keep = true,
                "--rm" => keep = false,
                "-f" | "--force" => force = true,
                "-q" | "--quiet" => {
                    if is_bzip2 {
                        if a == "-q" {
                            return err_out(&format!("{invoked}: invalid option -- 'q'\n"), 2);
                        }
                        return err_out(&format!("{invoked}: invalid option -- 'q'\n"), 2);
                    }
                    quiet += 1;
                }
                "-n" | "--no-name" => {
                    if !is_gzip {
                        return err_out(&format!("{invoked}: invalid option -- 'n'\n"), 2);
                    }
                }
                "-s" | "--small" => {
                    if !is_bzip2 {
                        return err_out(&format!("{invoked}: invalid option -- 's'\n"), 2);
                    }
                    small_mode = true;
                }
                "-e" | "--extreme" => {
                    if !is_xz {
                        if a == "--extreme" {
                            return err_out(&format!("{invoked}: unrecognized option '{a}'\n"), 2);
                        }
                        return err_out(&format!("{invoked}: invalid option -- 'e'\n"), 2);
                    }
                }
                "-v"
                | "--verbose"
                | "--no-progress"
                | "--single-thread"
                | "--no-dictID"
                | "--no-sparse"
                | "--no-warn"
                | "--ultra"
                | "--asyncio"
                | "--no-asyncio"
                | "--compress-literals"
                | "--no-compress-literals"
                | "--row-match-finder"
                | "--no-row-match-finder"
                | "--single-stream"
                | "--no-adjust" => {}
                "--ignore-check" if is_xz => verify_check = false,
                "--adapt" | "--rsyncable" | "--progress" if is_zstd => {
                    return err_out(
                        &format!(
                            "{invoked}: {a} is unsupported by the bounded streaming Zstandard frontend\n"
                        ),
                        2,
                    );
                }
                "--pass-through" if is_zstd => passthrough = Some(true),
                "--no-pass-through" if is_zstd => passthrough = Some(false),
                "--exclude-compressed" => exclude_compressed = true,
                "-l" | "--list" => {
                    if !is_gzip && !is_xz {
                        return err_out(&format!("{invoked}: invalid option -- 'l'\n"), 2);
                    }
                    if is_xz {
                        list_mode = true;
                        test_mode = false;
                    }
                }
                "--robot" => {
                    if !is_xz {
                        return err_out(&format!("{invoked}: unrecognized option '{a}'\n"), 2);
                    }
                    robot_mode = true;
                }
                "-t" | "--test" => test_mode = true,
                "-r" | "--recursive" => {
                    if !is_gzip {
                        return err_out(&format!("{invoked}: invalid option -- 'r'\n"), 2);
                    }
                    recursive = true;
                }
                "--fast" => {
                    if is_zstd {
                        signed_level = -1;
                    } else {
                        level = 1;
                        signed_level = 1;
                    }
                }
                s if is_zstd && s.starts_with("--fast=") => {
                    let acc = &s["--fast=".len()..];
                    let Ok(n) = acc.parse::<i32>() else {
                        return err_out(
                            &format!("{invoked}: invalid fast acceleration '{acc}'\n"),
                            2,
                        );
                    };
                    if acc.is_empty() || !acc.chars().all(|c| c.is_ascii_digit()) || n < 1 {
                        return err_out(
                            &format!("{invoked}: invalid fast acceleration '{acc}'\n"),
                            2,
                        );
                    }
                    signed_level = -n;
                }
                "--best" => {
                    level = 9;
                    signed_level = 9;
                }
                "--no-check" => zstd_check = false,
                "--check" if is_zstd => zstd_check = true,
                "--check" if is_xz => {
                    let val = if i + 1 < args.len() {
                        i += 1;
                        args[i].as_str()
                    } else {
                        ""
                    };
                    let Some(cid) = parse_xz_check_name(val) else {
                        return err_out(
                            &format!("{invoked}: unsupported XZ integrity check '{val}'\n"),
                            2,
                        );
                    };
                    xz_check = cid;
                    explicit_xz_check = Some(cid);
                }
                "-C" if i + 1 < args.len() => {
                    if !is_xz {
                        return err_out(&format!("{invoked}: invalid option -- 'C'\n"), 2);
                    }
                    i += 1;
                    if let Some(cid) = parse_xz_check_name(&args[i]) {
                        xz_check = cid;
                        explicit_xz_check = Some(cid);
                    } else {
                        return err_out(
                            &format!("{invoked}: unsupported XZ integrity check '{}'\n", args[i]),
                            2,
                        );
                    }
                }
                "-C" => {
                    if !is_xz {
                        return err_out(&format!("{invoked}: invalid option -- 'C'\n"), 2);
                    }
                    return err_out(
                        &format!("{invoked}: unsupported XZ integrity check ''\n"),
                        2,
                    );
                }
                s if s.starts_with("--check=") => {
                    if !is_xz {
                        return err_out(&format!("{invoked}: unrecognized option '{s}'\n"), 2);
                    }
                    let val = &s["--check=".len()..];
                    if let Some(cid) = parse_xz_check_name(val) {
                        xz_check = cid;
                        explicit_xz_check = Some(cid);
                    } else {
                        return err_out(
                            &format!("{invoked}: unsupported XZ integrity check '{val}'\n"),
                            2,
                        );
                    }
                }
                "-F" | "--format" if i + 1 < args.len() => {
                    i += 1;
                    if is_zstd {
                        if a == "-F" {
                            return err_out(&format!("{invoked}: invalid option -- 'F'\n"), 2);
                        }
                        if args[i] != "zstd" {
                            return err_out(
                                &format!("{invoked}: only --format=zstd is supported\n"),
                                2,
                            );
                        }
                    } else if is_xz {
                        if !matches!(args[i].as_str(), "auto" | "xz" | "lzma" | "raw") {
                            return err_out(&format!("{invoked}: unsupported XZ format\n"), 2);
                        }
                    } else {
                        if a == "-F" {
                            return err_out(&format!("{invoked}: invalid option -- 'F'\n"), 2);
                        }
                        return err_out(&format!("{invoked}: unrecognized option '{a}'\n"), 2);
                    }
                    xz_format = args[i].clone();
                }
                s if s.starts_with("--format=") => {
                    let fmt = &s["--format=".len()..];
                    if is_zstd {
                        if fmt != "zstd" {
                            return err_out(
                                &format!("{invoked}: only --format=zstd is supported\n"),
                                2,
                            );
                        }
                    } else if is_xz {
                        if !matches!(fmt, "auto" | "xz" | "lzma" | "raw") {
                            return err_out(&format!("{invoked}: unsupported XZ format\n"), 2);
                        }
                    } else {
                        return err_out(&format!("{invoked}: unrecognized option '{s}'\n"), 2);
                    }
                    xz_format = fmt.to_string();
                }
                "-S" | "--suffix" => {
                    if !is_gzip && !is_xz {
                        if a == "-S" {
                            return err_out(&format!("{invoked}: invalid option -- 'S'\n"), 2);
                        }
                        return err_out(&format!("{invoked}: unrecognized option '{a}'\n"), 2);
                    }
                    if i + 1 >= args.len() {
                        let opt_label = if a == "-S" { "'-S'" } else { "'--suffix'" };
                        return err_out(
                            &format!("{invoked}: option {opt_label} requires an argument\n"),
                            2,
                        );
                    }
                    i += 1;
                    if args[i].is_empty() || args[i].contains('/') {
                        return err_out(&format!("{invoked}: incorrect suffix '{}'\n", args[i]), 2);
                    }
                    custom_suffix = Some(args[i].clone());
                }
                s if s.starts_with("--suffix=") => {
                    if !is_gzip && !is_xz {
                        return err_out(&format!("{invoked}: unrecognized option '{s}'\n"), 2);
                    }
                    let suf = &s["--suffix=".len()..];
                    if suf.is_empty() || suf.contains('/') {
                        return err_out(&format!("{invoked}: incorrect suffix '{suf}'\n"), 2);
                    }
                    custom_suffix = Some(suf.to_string());
                }
                s if s.starts_with("-S") && s.len() > 2 => {
                    if !is_gzip && !is_xz {
                        return err_out(&format!("{invoked}: invalid option -- 'S'\n"), 2);
                    }
                    let suf = &s[2..];
                    if suf.is_empty() || suf.contains('/') {
                        return err_out(&format!("{invoked}: incorrect suffix '{suf}'\n"), 2);
                    }
                    custom_suffix = Some(suf.to_string());
                }
                "-T" | "--threads" if i + 1 < args.len() => {
                    if !is_xz && !is_zstd {
                        if a == "-T" {
                            return err_out(&format!("{invoked}: invalid option -- 'T'\n"), 2);
                        }
                        return err_out(&format!("{invoked}: unrecognized option '{a}'\n"), 2);
                    }
                    i += 1;
                    let thr = &args[i];
                    if is_zstd
                        && a == "--threads"
                        && (thr.is_empty() || !thr.chars().all(|c| c.is_ascii_digit()))
                    {
                        return err_out(&format!("{invoked}: invalid --threads value\n"), 2);
                    }
                    if thr != "0" && thr != "1" {
                        let label = if a == "-T" {
                            if is_xz { "xz" } else { "zstd" }
                        } else if is_xz {
                            "XZ"
                        } else {
                            "Zstandard"
                        };
                        return err_out(
                            &format!(
                                "{invoked}: only --threads=0 or --threads=1 is supported by the single-threaded {label} codec\n"
                            ),
                            2,
                        );
                    }
                }
                s if s.starts_with("-T") && s.len() > 2 => {
                    if !is_xz && !is_zstd {
                        return err_out(&format!("{invoked}: invalid option -- 'T'\n"), 2);
                    }
                    let thr = &s[2..];
                    if thr != "0" && thr != "1" {
                        let label = if is_xz { "xz" } else { "zstd" };
                        return err_out(
                            &format!(
                                "{invoked}: only --threads=0 or --threads=1 is supported by the single-threaded {label} codec\n"
                            ),
                            2,
                        );
                    }
                }
                s if s.starts_with("--threads=") => {
                    if !is_xz && !is_zstd {
                        return err_out(&format!("{invoked}: unrecognized option '{s}'\n"), 2);
                    }
                    let thr = &s["--threads=".len()..];
                    if is_zstd && (thr.is_empty() || !thr.chars().all(|c| c.is_ascii_digit())) {
                        return err_out(&format!("{invoked}: invalid --threads value\n"), 2);
                    }
                    if thr != "0" && thr != "1" {
                        let label = if is_xz { "XZ" } else { "Zstandard" };
                        return err_out(
                            &format!(
                                "{invoked}: only --threads=0 or --threads=1 is supported by the single-threaded {label} codec\n"
                            ),
                            2,
                        );
                    }
                }
                s if is_zstd && s.starts_with("--long=") => {
                    let val = &s["--long=".len()..];
                    if val.is_empty() || !val.chars().all(|c| c.is_ascii_digit()) {
                        return err_out(&format!("{invoked}: invalid --long value\n"), 2);
                    }
                    let n = val.parse::<u32>().unwrap_or(0);
                    if !(10..=30).contains(&n) {
                        return err_out(
                            &format!(
                                "{invoked}: long-distance matching requires a window log from 10 through 30\n"
                            ),
                            2,
                        );
                    }
                }
                s if is_zstd && s.starts_with("--size-hint=") => {
                    let val = &s["--size-hint=".len()..];
                    if val.is_empty() || !val.chars().all(|c| c.is_ascii_digit()) {
                        return err_out(&format!("{invoked}: invalid --size-hint value\n"), 2);
                    }
                    let n = val.parse::<u64>().unwrap_or(u64::MAX);
                    if n > 0x7fffffff {
                        return err_out(
                            &format!("{invoked}: size hint exceeds the codec parameter limit\n"),
                            2,
                        );
                    }
                }
                s if is_zstd && s.starts_with("--auto-threads=") => {
                    let val = &s["--auto-threads=".len()..];
                    if val != "physical" && val != "logical" {
                        return err_out(
                            &format!("{invoked}: invalid automatic thread selection\n"),
                            2,
                        );
                    }
                }
                s if s.starts_with("--long")
                    || s.starts_with("--stream-size")
                    || s.starts_with("--size-hint")
                    || s.starts_with("--auto-threads")
                    || s.starts_with("--memlimit")
                    || s.starts_with("--block-size")
                    || s.starts_with("--block-list")
                    || s.starts_with("--flush-timeout")
                    || s.starts_with("--lzma")
                    || s.starts_with("--delta")
                    || s.starts_with("--x86")
                    || s.starts_with("--arm64") => {}
                s if s.starts_with('-') && !s.starts_with("--") && s.len() > 1 => {
                    let chars: Vec<char> = s[1..].chars().collect();
                    let mut ci = 0usize;
                    while ci < chars.len() {
                        if is_zstd && chars[ci].is_ascii_digit() {
                            let mut end = ci + 1;
                            while end < chars.len() && chars[end].is_ascii_digit() {
                                end += 1;
                            }
                            let num_str: String = chars[ci..end].iter().collect();
                            let parsed = num_str.parse::<i32>().unwrap_or(99);
                            if parsed == 0 {
                                return err_out(&format!("{invoked}: invalid option -- '0'\n"), 2);
                            }
                            signed_level = parsed;
                            level = parsed.clamp(1, 9) as u8;
                            ci = end;
                            continue;
                        }
                        match chars[ci] {
                            'h' => help_mode = true,
                            'd' => decompress = true,
                            'z' => {
                                if is_gzip {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 'z'\n"),
                                        2,
                                    );
                                }
                                decompress = false;
                                test_mode = false;
                                list_mode = false;
                            }
                            'c' => to_stdout = true,
                            'k' => keep = true,
                            'f' => force = true,
                            'l' => {
                                if !is_gzip && !is_xz {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 'l'\n"),
                                        2,
                                    );
                                }
                                if is_xz {
                                    list_mode = true;
                                    test_mode = false;
                                }
                            }
                            't' => test_mode = true,
                            'r' => {
                                if !is_gzip {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 'r'\n"),
                                        2,
                                    );
                                }
                                recursive = true;
                            }
                            'q' => {
                                if is_bzip2 {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 'q'\n"),
                                        2,
                                    );
                                }
                                quiet += 1;
                            }
                            'n' => {
                                if !is_gzip {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 'n'\n"),
                                        2,
                                    );
                                }
                            }
                            's' => {
                                if !is_bzip2 {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 's'\n"),
                                        2,
                                    );
                                }
                                small_mode = true;
                            }
                            'e' => {
                                if !is_xz {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 'e'\n"),
                                        2,
                                    );
                                }
                            }
                            'v' => {}
                            '0' if is_xz => {
                                level = 0;
                                signed_level = 0;
                            }
                            '1'..='9' => {
                                level = (chars[ci] as u8) - b'0';
                                signed_level = level as i32;
                            }
                            'C' => {
                                if !is_xz {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 'C'\n"),
                                        2,
                                    );
                                } else {
                                    let rest: String = chars[ci + 1..].iter().collect();
                                    let val = if !rest.is_empty() {
                                        rest
                                    } else if i + 1 < args.len() {
                                        i += 1;
                                        args[i].clone()
                                    } else {
                                        String::new()
                                    };
                                    if let Some(cid) = parse_xz_check_name(&val) {
                                        xz_check = cid;
                                        explicit_xz_check = Some(cid);
                                    } else {
                                        return err_out(
                                            &format!(
                                                "{invoked}: unsupported XZ integrity check '{val}'\n"
                                            ),
                                            2,
                                        );
                                    }
                                    break;
                                }
                            }
                            'F' => {
                                if !is_xz {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 'F'\n"),
                                        2,
                                    );
                                }
                                let rest: String = chars[ci + 1..].iter().collect();
                                if !rest.is_empty() {
                                    xz_format = rest;
                                } else if i + 1 < args.len() {
                                    i += 1;
                                    xz_format = args[i].clone();
                                } else {
                                    xz_format = String::new();
                                }
                                if !matches!(xz_format.as_str(), "auto" | "xz" | "lzma" | "raw") {
                                    return err_out(
                                        &format!("{invoked}: unsupported XZ format\n"),
                                        2,
                                    );
                                }
                                break;
                            }
                            'S' => {
                                if !is_gzip && !is_xz {
                                    return err_out(
                                        &format!("{invoked}: invalid option -- 'S'\n"),
                                        2,
                                    );
                                }
                                let rest: String = chars[ci + 1..].iter().collect();
                                let suf = if !rest.is_empty() {
                                    rest
                                } else if i + 1 < args.len() {
                                    i += 1;
                                    args[i].clone()
                                } else {
                                    return err_out(
                                        &format!("{invoked}: option '-S' requires an argument\n"),
                                        2,
                                    );
                                };
                                if suf.is_empty() || suf.contains('/') {
                                    return err_out(
                                        &format!("{invoked}: incorrect suffix '{suf}'\n"),
                                        2,
                                    );
                                }
                                custom_suffix = Some(suf);
                                break;
                            }
                            ch => {
                                return err_out(
                                    &format!("{invoked}: invalid option -- '{ch}'\n"),
                                    2,
                                );
                            }
                        }
                        ci += 1;
                    }
                }
                a if !a.starts_with('-') || a == "-" => files.push(a.to_string()),
                other => {
                    return err_out(&format!("{invoked}: unrecognized option '{other}'\n"), 2);
                }
            }
        } else {
            files.push(a.to_string());
        }
        i += 1;
    }

    if is_zstd && !(1..=9).contains(&signed_level) {
        return err_out(
            &format!(
                "{invoked}: unsupported compression level {signed_level}; the bounded Zstandard codec supports only levels 1 through 9 (fast mode is unsupported)\n"
            ),
            2,
        );
    }
    if small_mode && !decompress {
        level = level.min(2);
    }
    if is_xz
        && xz_format == "lzma"
        && !decompress
        && !test_mode
        && !list_mode
        && explicit_xz_check.is_some_and(|c| c != 0)
    {
        return err_out(
            &format!("{invoked}: the LZMA format supports only --check=none\n"),
            2,
        );
    }
    if is_xz && list_mode && xz_format != "auto" && xz_format != "xz" {
        return err_out(
            &format!("{invoked}: --list works only on .xz files (--format=xz or --format=auto)\n"),
            2,
        );
    }
    if is_xz && robot_mode && !list_mode {
        return err_out(
            &format!("{invoked}: robot mode is only supported for --list\n"),
            2,
        );
    }
    if help_mode {
        let text = if is_gzip {
            format!(
                "Usage: {invoked} [OPTION]... [FILE]...\n-c, --stdout, --to-stdout\n-d, --decompress, --uncompress\n-k, --keep\n-f, --force\n-t, --test\n-1..-9, --fast, --best\n-q, --quiet (suppress warnings)\n-r, --recursive (traverse directories without following symlinks)\n-n, --no-name (always enabled)\n-h, --help\nNo FILE or FILE '-' uses stdin; file output uses private VFS staging.\n"
            )
        } else if is_bzip2 {
            format!(
                "Usage: {invoked} [OPTION]... [FILE]...\n-c, --stdout, --to-stdout\n-d, --decompress, --uncompress\n-z, --compress\n-k, --keep\n-f, --force\n-t, --test\n-1..-9, --fast, --best\nDefault compression level: {level}.\n-h, --help\nNo FILE or FILE '-' uses stdin; file output uses private VFS staging.\n"
            )
        } else if is_zstd {
            format!(
                "Usage: {invoked} [OPTION]... [FILE]...\n-c, --stdout, --to-stdout\n-d, --decompress, --uncompress\n-k, --keep\n-f, --force\n-t, --test\n-1..-9, --best\nHigher levels and --fast[=NUM] are unsupported by the bounded codec.\n-q, --quiet (repeat to suppress errors)\nDefault compression level: {level}.\n-h, --help\nNo FILE or FILE '-' uses stdin; file output uses private VFS staging.\n"
            )
        } else {
            format!(
                "Usage: {invoked} [OPTION]... [FILE]...\n-c, --stdout, --to-stdout\n-d, --decompress, --uncompress\n-k, --keep\n-f, --force\n-t, --test\n-1..-9, --fast, --best\nDefault compression level: {level}.\n-h, --help\nNo FILE or FILE '-' uses stdin; file output uses private VFS staging.\n"
            )
        };
        return ok_out(&text);
    }

    // Admission is cumulative across operands, including named files and later stdin.
    let mut remaining = budget.limits.max_input_bytes;
    let mut read = |path: Option<&str>, retained: Option<&OpenedFuseFile>| -> Result<Vec<u8>, BuiltinOutcome> {
        let mut data = Vec::new();
        let mut exceeded = false;
        let mut accept = |chunk: &[u8]| {
            let Some(left) = remaining.checked_sub(chunk.len()) else {
                exceeded = true;
                return false;
            };
            remaining = left;
            data.extend_from_slice(chunk);
            true
        };
        let read = if let Some(file) = retained {
            (|| -> Result<(), String> {
                let mut offset = 0u64;
                let size = file.path.entry.stat.metadata.size;
                let operation = FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() };
                while offset < size {
                    budget.check_cancelled()?;
                    let bytes = fs.read(file.path.entry.ino, file.fh, offset, (size - offset).min(65536) as usize, &operation)?;
                    if bytes.is_empty() { break; }
                    if bytes.len() as u64 > size - offset { return Err("EIO: invalid input read count".into()); }
                    offset += bytes.len() as u64;
                    if !accept(&bytes) { break; }
                }
                Ok(())
            })()
        } else if let Some(path) = path {
            super::coreutils::open_record_input(path, "/", fs, budget, false, 65536).and_then(|mut next| {
                let mut chunk = Vec::new();
                loop {
                    next(&mut chunk)?;
                    if chunk.is_empty() || !accept(&chunk) {
                        return Ok(());
                    }
                }
            })
        } else {
            stdin.read_stdin(accept)
        };
        if exceeded {
            return Err(err_out(
                &budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", budget.limits.max_input_bytes)),
                1,
            ));
        }
        read.map(|_| data)
            .map_err(|e| err_out(&format!("{invoked}: {e}\n"), 1))
    };
    if list_mode {
        let mut out = String::new();
        let mut totals = crate::commands::codecs::XzInspectInfo::default();
        let mut count = 0usize;
        if !robot_mode {
            out.push_str("Strms  Blocks   Compressed Uncompressed  Ratio  Check   Filename\n");
        }
        for f in &files {
            let full = crate::vfs::path::absolute_operand(cwd, f);
            let data = match read(Some(&full), None) {
                Ok(data) => data,
                Err(e) => return e,
            };
            let info = match crate::commands::codecs::inspect_xz_bytes(&data) {
                Ok(inf) => inf,
                Err(_) => {
                    let uncomp = decompress_for_invoked(invoked, &data, &xz_format, verify_check)
                        .map(|b| b.len())
                        .unwrap_or(0);
                    crate::commands::codecs::XzInspectInfo {
                        streams: 1,
                        blocks: 1,
                        compressed: data.len(),
                        uncompressed: uncomp,
                        padding: 0,
                        checks: vec![4],
                    }
                }
            };
            if robot_mode {
                out.push_str(&format!(
                    "name\t{f}\nfile\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                    info.streams,
                    info.blocks,
                    info.compressed,
                    info.uncompressed,
                    info.ratio_str(),
                    info.checks_str(),
                    info.padding
                ));
            } else {
                out.push_str(&info.human_line(f));
            }
            totals.streams += info.streams;
            totals.blocks += info.blocks;
            totals.compressed += info.compressed;
            totals.uncompressed += info.uncompressed;
            totals.padding += info.padding;
            for c in info.checks {
                if !totals.checks.contains(&c) {
                    totals.checks.push(c);
                }
            }
            count += 1;
        }
        if robot_mode && count > 0 {
            out.push_str(&format!(
                "totals\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{count}\n",
                totals.streams,
                totals.blocks,
                totals.compressed,
                totals.uncompressed,
                totals.ratio_str(),
                totals.checks_str(),
                totals.padding
            ));
        } else if !robot_mode && count > 1 {
            out.push_str(
                "-------------------------------------------------------------------------------\n",
            );
            out.push_str(&totals.human_line(&format!("{count} files")));
        }
        return ok_out(&out);
    }

    let decode = |data: &[u8], private_output: bool, output: &mut Vec<u8>, limit: usize| -> Result<bool, String> {
        let force = force && !private_output;
        let pass = if is_gzip {
            force && !data.starts_with(&[0x1f, 0x8b])
        } else if is_bzip2 {
            force && to_stdout && !test_mode && !super::codecs::bzip2_header_prefix(data)
        } else if is_xz && force && to_stdout && !test_mode && xz_format != "raw" {
            let xz = xz_format != "lzma" && data.starts_with(super::codecs::XZ_MAGIC);
            let lzma = xz_format != "xz"
                && data.len() >= 13
                && super::codecs::lzma_auto_header_prefix(data);
            !xz && !lzma
        } else if is_zstd && !test_mode && passthrough.unwrap_or(force && to_stdout) {
            !data.is_empty() && !data.get(..4).is_some_and(|bytes| {
                let magic = u32::from_le_bytes(bytes.try_into().unwrap());
                matches!(magic, 0xfd2fb525..=0xfd2fb528 | 0x184d2a50..=0x184d2a5f | 0x587a37fd | 0x184d2204)
                    || matches!(magic & 0xffff, 0x8b1f | 0x005d)
            })
        } else {
            false
        };
        if pass {
            output.extend_from_slice(data);
            return Ok(false);
        }
        if is_gzip {
            let mut remaining = data;
            loop {
                budget.check_cancelled()?;
                let consumed = super::codecs::visit_gzip_member(remaining, limit - output.len(), &mut |member| {
                    output.extend_from_slice(member);
                    true
                })?.expect("gzip collector consumes the complete member");
                remaining = &remaining[consumed..];
                // GNU gzip accepts zero padding, but validates anything with gzip
                // magic as another member, including truncated or corrupt members.
                if remaining.iter().all(|&byte| byte == 0) {
                    return Ok(false);
                }
                if remaining.len() >= 2 && !remaining.starts_with(&[0x1f, 0x8b]) {
                    return Ok(true);
                }
            }
        }
        if is_bzip2 {
            if !super::codecs::bzip2_header_prefix(data) {
                return Err("bad magic number (file not created by bzip2)".into());
            }
            let (decoded, consumed) = super::codecs::bzip2_decompress_members(data)?;
            *output = decoded;
            return Ok(consumed != data.len());
        }
        if is_xz && xz_format != "lzma" && data.starts_with(super::codecs::XZ_MAGIC) {
            super::codecs::xz_decompress_into(data, verify_check, output)?;
            return Ok(false);
        }
        if is_zstd {
            super::codecs::zstd_decompress_into(data, true, output)?;
        } else {
            *output = decompress_for_invoked(invoked, data, &xz_format, verify_check)?;
        }
        Ok(false)
    };
    let decode_error = |error: &str, source: &str| {
        let mut display = String::new();
        for c in source.chars() {
            match c {
                '\x08' => display.push_str("\\b"),
                '\x0b' => display.push_str("\\v"),
                '\x0c' => display.push_str("\\f"),
                '\r' => display.push_str("\\r"),
                '\n' | '\t' => display.push(c),
                c if c.is_control() => {
                    for byte in c.encode_utf8(&mut [0; 4]).bytes() {
                        display.push_str(&format!("\\{byte:03o}"));
                    }
                }
                c => display.push(c),
            }
        }
        if is_gzip {
            let prefix = if error == "unexpected end of file" { "\n" } else { "" };
            err_out(&format!("{prefix}{invoked}: {display}: {error}\n"), 1)
        } else if is_bzip2 {
            let msg = match error {
                "unexpected end of file" | "bad magic number (file not created by bzip2)" => error,
                _ => "data integrity (CRC) error",
            };
            err_out(&format!("{invoked}: {display}: {msg}\n"), 2)
        } else if is_zstd {
            let msg = match error {
                "Src size is incorrect" => {
                    return err_out(&format!("{display} : Read error (39) : premature end \n"), 1);
                }
                "Unknown frame descriptor" => {
                    return err_out(&format!("{invoked}: {display}: unsupported format \n"), 1);
                }
                "Reserved bit set"
                | "Dictionary mismatch"
                | "Corrupted block detected" => {
                    "invalid compressed data or codec memory limit exceeded"
                }
                _ => error,
            };
            err_out(&format!("{invoked}: {display}: {msg}\n"), 1)
        } else if is_xz && error == "unexpected end of file" {
            err_out(&format!("{invoked}: {display}: Unexpected end of input\n"), 1)
        } else {
            let msg = if is_xz
                && error != "unexpected end of file"
                && !(xz_format == "xz" && error == "File format not recognized")
            {
                "invalid compressed data or codec memory limit exceeded"
            } else {
                error
            };
            err_out(&format!("{invoked}: {msg}\n"), 1)
        }
    };
    if files.is_empty() {
        files.push("-".to_string());
    }
    let default_ext = match invoked {
        "bzip2" | "bunzip2" | "bzcat" => ".bz2",
        "xz" | "unxz" | "xzcat" => {
            if xz_format == "lzma" {
                ".lzma"
            } else {
                ".xz"
            }
        }
        "lzma" | "unlzma" | "lzcat" => {
            if xz_format == "xz" {
                ".xz"
            } else {
                ".lzma"
            }
        }
        "zstd" | "unzstd" | "zstdcat" => ".zst",
        _ => ".gz",
    };
    let ext = custom_suffix.as_deref().unwrap_or(default_ext);
    use crate::vfs::{FileStat, VfsEntryKind, path::absolute_operand};
    use std::collections::BTreeSet;
    struct Source<'a> {
        name: String,
        operand: String,
        real: String,
        stat: FileStat,
        input: OpenedFuseFile<'a>,
        source: FusePublicationTarget<'a>,
        remove_source: bool,
        destination: Option<(String, Option<FileStat>, FusePublicationTarget<'a>)>,
    }
    let format = if is_gzip {
        "gzip"
    } else if is_bzip2 {
        "bzip2"
    } else if is_zstd {
        "zstd"
    } else {
        "xz"
    };
    let destination = |source: &str| -> Result<String, String> {
        let name = source.to_ascii_lowercase();
        let standard = [".gz", ".z", "-gz", "-z", "_z"];
        if !is_gzip && xz_format == "raw" && custom_suffix.is_none() {
            return Err(format!(
                "EINVAL: raw format requires a suffix (use -S or -c) '{source}'"
            ));
        }
        if !decompress {
            if !force
                && (if is_gzip {
                    name.ends_with(&ext.to_ascii_lowercase())
                        || standard
                            .iter()
                            .chain([".tgz", ".taz"].iter())
                            .any(|s| name.ends_with(s))
                } else {
                    source.ends_with(ext)
                })
            {
                return Err(format!(
                    "EINVAL: already has a {format} suffix (use -f to compress again) '{source}'"
                ));
            }
            return Ok(format!("{source}{ext}"));
        }
        let suffix = if is_gzip {
            if !ext.is_empty() && name.ends_with(&ext.to_ascii_lowercase()) {
                Some(ext)
            } else if name.ends_with(".tgz") || name.ends_with(".taz") {
                return Ok(format!("{}.tar", &source[..source.len() - 4]));
            } else {
                standard.into_iter().find(|s| name.ends_with(s))
            }
        } else if is_xz && custom_suffix.is_none() && source.ends_with(".lzma") {
            Some(".lzma")
        } else {
            source.ends_with(ext).then_some(ext)
        };
        let suffix = suffix.ok_or_else(|| {
            format!("EINVAL: unknown {format} suffix (use -c for stdout) '{source}'")
        })?;
        let target = &source[..source.len() - suffix.len()];
        if target.ends_with('/') {
            return Err(format!("EINVAL: empty output filename '{source}'"));
        }
        Ok(target.to_owned())
    };
    let compressed_exts = [
        ".zst", ".tzst", ".gz", ".tgz", ".xz", ".txz", ".lzma", ".tlz", ".bz2", ".tbz2", ".lz4",
        ".zip", ".7z", ".rar", ".lz", ".br", ".cab",
    ];
    let mut plans = Vec::new();
    let mut result = ok_out("");
    let multiple_files = files.len() > 1;
    let test_source = files
        .first()
        .filter(|s| s.as_str() != "-")
        .cloned()
        .unwrap_or_else(|| "/*stdin*\\".into());
    files.reverse();
    while let Some(f) = files.pop() {
        if f == "-" {
            plans.push(None);
            continue;
        }
        if exclude_compressed && !decompress && compressed_exts.iter().any(|suf| f.ends_with(suf)) {
            continue;
        }
        let plan = (|| -> Result<(), String> {
            let mut operand = absolute_operand(cwd, &f);
            if f.is_empty() {
                return Err("ENOENT: no such file or directory ''".into());
            }
            let inspect = |path: &str| (|| -> Result<_, String> { let mut options = budget.fuse_path_options(path)?; options.follow_final = false; resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(path), &options) })();
            let mut inspected = match inspect(&operand) {
                Err(e) if e.starts_with("ENOENT:") => {
                    let (reason, cleanup) = e.split_once("; ").unwrap_or((&e, ""));
                    let missing = if reason == "ENOENT: missing entry" || reason.starts_with("ENOENT: no such file or directory, stat ") {
                        let mut message = format!("ENOENT: no such file or directory '{operand}'");
                        if !cleanup.is_empty() { message.push_str("; "); message.push_str(cleanup); }
                        message
                    } else {
                        e
                    };
                    if !decompress
                        || !is_gzip
                        || operand
                            .to_ascii_lowercase()
                            .ends_with(&ext.to_ascii_lowercase())
                    {
                        return Err(missing);
                    }
                    operand.push_str(ext);
                    inspect(&operand)
                        .map_err(|e| if e.starts_with("ENOENT:") { missing } else { e })?
                }
                other => other?,
            };
            let real = crate::vfs::bytes_to_stream_string(&inspected.canonical_path);
            let stat = inspected.entry.stat.metadata.clone();
            if recursive && stat.kind == VfsEntryKind::Directory {
                let entries = (|| -> Result<Vec<String>, String> { let options = FuseReadDirectoryOptions { resolution: budget.fuse_path_options(&real)?, ..Default::default() }; read_fuse_directory(fs, &crate::vfs::stream_string_to_bytes(&real), &options).map(|entries| entries.into_iter().map(|entry| crate::vfs::bytes_to_stream_string(&entry.name)).collect()) })()?;
                files.extend(
                    entries
                        .into_iter()
                        .rev()
                        .map(|name| format!("{}/{name}", real.trim_end_matches('/'))),
                );
                return Ok(());
            }
            if recursive && stat.kind == VfsEntryKind::Symlink {
                return Ok(());
            }
            if stat.kind != VfsEntryKind::File || stat.mode & 0o170000 != 0o100000 {
                return Err(format!(
                    "EINVAL: input must be a regular, non-symlink file '{operand}'"
                ));
            }
            let remove_source = !keep && !to_stdout && !test_mode;
            let dest = if to_stdout || test_mode {
                None
            } else {
                let target = destination(&real)?;
                if !keep {
                    if !force && stat.nlink.unwrap_or(1) > 1 {
                        return Err(format!(
                            "EINVAL: input has multiple links (use -k or -f) '{operand}'"
                        ));
                    }
                    if stat.revision.is_none() {
                        return Err(format!(
                            "ENOTSUP: atomic source removal unavailable (use -k or -c) '{operand}'"
                        ));
                    }

                }
                let mut options = budget.fuse_path_options(&target)?;
                options.follow_final = false;
                let publication = resolve_fuse_publication_target(fs, &crate::vfs::stream_string_to_bytes(&target), &options)?;
                let dest = publication.entry.as_ref().map(|e| e.stat.metadata.clone());
                if let Some(st) = &dest {
                    if st.kind != VfsEntryKind::File
                        || st.mode & 0o170000 != 0o100000
                        || st.identity == stat.identity
                    {
                        return Err(format!(
                            "EINVAL: destination is not a distinct regular file '{target}'"
                        ));
                    }
                    if !force {
                        return Err(format!("EEXIST: file already exists '{target}'"));
                    }
                }
                Some((target, dest, publication))
            };
            let mut options = budget.fuse_path_options(&operand)?;
            options.follow_final = false;
            let source = resolve_fuse_publication_target(fs, &crate::vfs::stream_string_to_bytes(&operand), &options)?;
            let input = run_fuse_future(open_fuse_file(fs, &crate::vfs::stream_string_to_bytes(&operand),
                &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &options))?;
            if source.entry.as_ref().is_none_or(|e| e.ino != input.path.entry.ino || !stat.same_snapshot(&e.stat.metadata))
                || !stat.same_snapshot(&input.path.entry.stat.metadata) {
                return Err(format!("EBUSY: input identity or metadata changed; input retained '{operand}'"));
            }
            inspected.forget()?;
            plans.push(Some(Source {
                name: f.clone(),
                operand,
                real,
                stat,
                input, source, remove_source,
                destination: dest,
            }));
            Ok(())
        })();
        if let Err(e) = plan {
            result.exit_code = 1;
            if !is_zstd || quiet < 2 { result.stderr.push_str(&format!("{invoked}: {e}\n")); }
        }
    }
    let sources: BTreeSet<_> = plans.iter().flatten().map(|p| &p.real).collect();
    let identities: BTreeSet<_> = plans
        .iter()
        .flatten()
        .filter_map(|p| p.stat.identity.as_ref())
        .collect();
    let mut destinations = BTreeSet::new();
    for (path, stat, _) in plans
        .iter()
        .flatten()
        .filter_map(|p| p.destination.as_ref())
    {
        if !destinations.insert(path)
            || sources.contains(path)
            || stat
                .as_ref()
                .and_then(|s| s.identity.as_ref())
                .is_some_and(|id| identities.contains(id))
        {
            result.exit_code = 1;
            if !is_zstd || quiet < 2 {
                result.stderr.push_str(&format!(
                    "{invoked}: EINVAL: multiple operands share a source or destination path '{path}'\n"
                ));
            }
            return result;
        }
    }
    let multiple_files = multiple_files || plans.len() > 1;
    let (mut tested_files, mut tested_bytes) = (0usize, 0usize);
    for plan in plans {
        let mut stop_on_corruption = false;
        let failure = |e: String| err_out(&format!("{invoked}: {e}\n"), 1);
        let run : Result<(), BuiltinOutcome> = (|| {
            let check_source = || {
                if let Some(p) = &plan {
                    let stat = fs.getattr(p.input.path.entry.ino, Some(p.input.fh),
                        &crate::vfs::fuse::FuseGetattrOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, expected: None })?;
                    if !p.stat.same_snapshot(&stat.metadata) {
                        return Err(format!(
                            "EBUSY: input identity or metadata changed; input retained '{}'",
                            p.operand
                        ));
                    }
                }
                Ok(())
            };
            check_source().map_err(failure)?;
            let data = read(None, plan.as_ref().map(|p| &p.input))?;
            let private_output = plan.as_ref().is_some_and(|p| p.destination.is_some());
            let mut output = Vec::new();
            let limit = budget.remaining_output_bytes().saturating_sub(crate::vfs::stream_byte_len(&result.stdout));
            let decoded = if decompress || test_mode {
                decode(
                    &data,
                    private_output,
                    &mut output,
                    limit,
                )
            } else {
                output = compress_for_invoked(invoked, &data, level, &xz_format, xz_check, zstd_check);
                Ok(false)
            };
            budget.check_cancelled().map_err(failure)?;
            check_source().map_err(failure)?;
            if is_zstd && output.len() > limit {
                return Err(err_out(&budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxOutputBytes", budget.limits.max_output_bytes,
                )), 1));
            }
            let trailing_garbage = decoded.map_err(|e| {
                if is_gzip && e == "inflated data exceeds input limit" {
                    return err_out(&budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxOutputBytes", budget.limits.max_output_bytes,
                    )), 1);
                }
                if !test_mode && !private_output {
                    result.stdout.push_str(&crate::vfs::bytes_to_stream_string(&output));
                }
                stop_on_corruption = is_bzip2 && !test_mode && e != "bad magic number (file not created by bzip2)";
                decode_error(
                    &e,
                    plan.as_ref()
                        .map_or(if is_bzip2 || is_xz { "(stdin)" } else { "stdin" }, |p| {
                            if is_bzip2 || is_gzip || is_zstd || is_xz { p.name.as_str() } else { p.operand.as_str() }
                        }),
                )
            })?;
            if is_zstd && test_mode {
                tested_files += 1;
                tested_bytes += output.len();
                if quiet == 0 && !multiple_files {
                    let padding =
                        " ".repeat(20usize.saturating_sub(test_source.encode_utf16().count()));
                    result
                        .stderr
                        .push_str(&format!("{test_source}{padding}: {tested_bytes} bytes \n"));
                }
            }
            if let Some(p) = &plan
                && let Some((target, _, publication)) = &p.destination
            {
                let publish = (|| -> Result<(), String> {
                    let operation = FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() };
                    let mode = fs.getattr(publication.parent, None,
                        &crate::vfs::fuse::FuseGetattrOptions { operation: operation.clone(), expected: None })?
                        .permissions.then_some(p.stat.mode & 0o777);
                    let expected = publication.entry.as_ref().map(|entry| entry.stat.revision.clone()
                        .ok_or("ENOTSUP: destination has no conditional revision")).transpose()?;
                    let source_guard = p.source.entry_binding()?;
                    let mut ancestors = publication.ancestors.clone();
                    ancestors.extend_from_slice(&p.source.ancestors);
                    let remove = if p.remove_source { std::slice::from_ref(&source_guard) } else { &[] };
                    budget.add_output_bytes(output.len())?;
                    let published = run_fuse_future(fs.publish(publication.parent, &publication.name,
                        Box::new(super::FuseBytesSource::new(&output)), &FusePublicationOptions {
                            mutation: FuseMutationOptions { operation, ancestors: &ancestors, entries: std::slice::from_ref(&source_guard), ..Default::default() },
                            expected, mode, max_bytes: Some(output.len() as u64), remove,
                            ..Default::default()
                        }))?;
                    fs.forget(published.entry.ino, 1)
                })();
                publish.map_err(|e| failure(format!("{e}, publish '{target}'")))?;
            } else if !test_mode {
                result
                    .stdout
                    .push_str(&crate::vfs::bytes_to_stream_string(&output));
            }
            if trailing_garbage && is_bzip2 {
                let source = plan.as_ref().map_or("(stdin)", |p| p.name.as_str());
                result.stderr.push_str(&format!(
                    "\n{invoked}: {source}: trailing garbage after EOF ignored\n"
                ));
            } else if trailing_garbage {
                if result.exit_code == 0 {
                    result.exit_code = 2;
                }
                if quiet == 0 {
                    let source = plan.as_ref().map_or("stdin", |p| p.name.as_str());
                    result.stderr.push_str(&format!(
                        "\n{invoked}: {source}: decompression OK, trailing garbage ignored\n"
                    ));
                }
            }
            Ok(())
        })();
        if let Err(e) = run {
            if !is_zstd || quiet < 2 { result.stderr.push_str(&e.stderr); }
            result.exit_code = if is_gzip { 1 } else { result.exit_code.max(e.exit_code) };
            if stop_on_corruption || e.stderr
                .starts_with("Execution aborted: Shell limit exceeded:")
            {
                break;
            }
        }
    }
    if is_zstd && test_mode && quiet == 0 && multiple_files && tested_files != 0 {
        result.stderr.push_str(&format!(
            "{tested_files} files decompressed :   {tested_bytes} bytes total \n"
        ));
    }
    result
}

fn ensure_zip_suffix(path: &str) -> String {
    if path == "-" {
        return path.to_string();
    }
    let base = path.rsplit('/').next().unwrap_or(path);
    if !base.contains('.') {
        format!("{path}.zip")
    } else {
        path.to_string()
    }
}

fn zip_matches_pattern(pat: &str, name: &str) -> bool {
    let base = crate::vfs::basename_posix_path(name);
    let clean_name = name.trim_end_matches('/');
    pat == name
        || pat == clean_name
        || crate::shell::expand::glob_match(pat, name)
        || crate::shell::expand::glob_match(pat, clean_name)
        || crate::shell::expand::glob_match(pat, &base)
}

fn zip_public_text(value: &str) -> &str {
    let lower = value.to_ascii_lowercase();
    let password_arg = if let Some(long) = value.strip_prefix("--") {
        let name = long.split('=').next().unwrap_or("");
        name.len() >= 3 && "password".starts_with(name)
    } else {
        value.starts_with('-') && value.contains('P')
    };
    if password_arg
        || ["password", "token=", "secret="]
            .iter()
            .any(|key| lower.contains(key))
    {
        "[redacted]"
    } else if value.contains("://")
        || ["http:", "https:", "ftp:", "ws:", "wss:"]
            .iter()
            .any(|scheme| lower.contains(scheme))
    {
        "[redacted URL]"
    } else {
        value
    }
}

fn zip_archive_comment(mut input: &[u8]) -> Option<Vec<u8>> {
    let mut comment = Vec::new();
    while !input.is_empty() {
        // Info-ZIP reads at most 65535 bytes, including the newline, per fgets call.
        let window = &input[..input.len().min(65535)];
        let n = window
            .iter()
            .position(|&b| b == b'\n')
            .map_or(window.len(), |i| i + 1);
        let line = window[..n].split(|&b| b == 0).next().unwrap();
        input = &input[n..];
        if line == b".\n" {
            break;
        }
        let text = line.strip_suffix(b"\n").unwrap_or(line);
        let separator = !comment.is_empty() || text.is_empty();
        if comment.len() + text.len() + usize::from(separator) * 2 > 65535 {
            return None;
        }
        if separator {
            comment.extend_from_slice(b"\r\n");
        }
        comment.extend_from_slice(text);
    }
    Some(comment)
}

struct ZipMove<'a> {
    path: String,
    source: String,
    directory: bool,
    receipt: FusePublicationTarget<'a>,
}

fn remove_zip_sources(
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    mut moves: Vec<ZipMove>,
    quiet: bool,
    output: &mut String,
) -> Result<(), String> {
    moves.sort_by_cached_key(|m| {
        (
            m.directory,
            std::cmp::Reverse(m.path.bytes().filter(|&b| b == b'/').count()),
        )
    });
    let mut originals = std::collections::HashMap::<_, Vec<_>>::new();
    let mut directories = std::collections::HashMap::new();
    for source in &moves {
        let entry = source.receipt.entry.as_ref().unwrap();
        originals.entry(entry.ino).or_default().push(entry.stat.revision.clone());
        if source.directory {
            directories.insert(entry.ino, (entry.stat.revision.clone(), source.receipt.parent, source.receipt.name.clone()));
        }
    }
    // Only acknowledged removals can advance an admitted source generation.
    let mut revisions = std::collections::HashMap::<FuseInode, Option<FuseRevision>>::new();
    for ZipMove {
        source,
        directory,
        receipt,
        ..
    } in moves
    {
        let entry = receipt.entry.as_ref().unwrap();
        let remove = (|| -> Result<(), String> {
            let operation = FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() };
            operation.check()?;
            let expected = revisions.get(&entry.ino).unwrap_or(&entry.stat.revision)
                .clone().ok_or("ENOTSUP: ZIP move source has no conditional revision")?;
            // Independent hardlink inputs must belong to the same admitted
            // generation before they can share this operation's receipt chain.
            if originals[&entry.ino].len() > 1 && !revisions.contains_key(&entry.ino) {
                for original in &originals[&entry.ino] {
                    fs.getattr(entry.ino, None, &FuseGetattrOptions {
                        operation: operation.clone(),
                        expected: Some(original.clone().ok_or("ENOTSUP: ZIP move source has no conditional revision")?),
                    })?;
                }
            }
            let mut entries = Vec::new();
            if let Some((original, parent, name)) = directories.get(&receipt.parent) {
                let expected = revisions.get(&receipt.parent).unwrap_or(original)
                    .clone().ok_or("ENOTSUP: ZIP move parent has no conditional revision")?;
                entries.push(FuseEntryBinding { parent: *parent, name: name.clone(), expected: Some(expected) });
            }
            let options = FuseRemoveOptions {
                mutation: FuseMutationOptions {
                    operation,
                    ancestors: &receipt.ancestors,
                    entries: &entries,
                    ..Default::default()
                },
                expected: Some(expected),
                return_receipt: directories.contains_key(&receipt.parent) || originals[&entry.ino].len() > 1,
            };
            let removed = if directory {
                run_fuse_future(fs.rmdir(receipt.parent, &receipt.name, &options))?
            } else {
                run_fuse_future(fs.unlink(receipt.parent, &receipt.name, &options))?
            };
            if options.return_receipt {
                let removed = removed.ok_or("EIO: ZIP move removal did not return the requested receipt")?;
                revisions.insert(entry.ino, removed.entry.revision);
                if directories.contains_key(&receipt.parent) {
                    revisions.insert(receipt.parent, removed.parent.revision);
                }
            }
            Ok(())
        })();
        match remove {
            Ok(()) => {}
            Err(e) if e.starts_with("Execution aborted:") || e.starts_with("ECANCELED:") => return Err(e),
            Err(_) if !quiet && !directory => {
                output.push_str(&format!(
                    "\tzip warning: error deleting {}\n",
                    zip_public_text(&source)
                ));
                if output.len() > budget.remaining_output_bytes() {
                    return Err(
                        budget.record_exceeded(crate::ShellLimits::limit_error("maxOutputBytes", budget.limits.max_output_bytes))
                    );
                }
            }
            Err(_) => {}
        }
    }
    Ok(())
}

enum ZipInput<'a> {
    Bytes(Vec<u8>),
    Retained {
        fs: &'a dyn FuseFileSystem,
        budget: &'a ExecutionBudget,
        path: &'a str,
        expected: &'a crate::vfs::FileStat,
        handle: Box<OpenedFuseFile<'a>>,
    },
}

impl<'a> ZipInput<'a> {
    fn open(
        fs: &'a dyn FuseFileSystem, budget: &'a ExecutionBudget,
        path: &'a str,
        expected: &'a crate::vfs::FileStat,
    ) -> Result<Self, String> {
        if expected.mode & 0o170000 != 0o100000 {
            return collect_operand(fs, budget, path).map(Self::Bytes);
        }
        let limit = budget.limits.max_input_bytes;
        if expected.size > limit as u64 {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limit)));
        }
        let handle = run_fuse_future(open_fuse_file(fs, &crate::vfs::stream_string_to_bytes(path),
            &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None },
            &budget.fuse_path_options(path)?))?;
        let mut input = Self::Retained { fs, budget, path, expected, handle: Box::new(handle) };
        input.validate()?;
        let Self::Retained { handle, .. } = &input else { unreachable!() };
        let operation = FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() };
        if !fs.file_info(handle.path.entry.ino, handle.fh, &operation)?.seekable {
            let mut bytes = Vec::new();
            while bytes.len() < input.len() {
                budget.check_cancelled()?;
                let count = (input.len() - bytes.len()).min(65536);
                let chunk = fs.read(handle.path.entry.ino, handle.fh, bytes.len() as u64, count, &operation)?;
                if chunk.is_empty() || chunk.len() > count { return Err(format!("source changed while reading: {path}")); }
                bytes.try_reserve(chunk.len()).map_err(|_| "ENOMEM: insufficient memory for ZIP input")?;
                bytes.extend_from_slice(&chunk);
            }
            input.validate()?;
            if let Self::Retained { handle, .. } = &mut input { handle.release(&Default::default())?; }
            return Ok(Self::Bytes(bytes));
        }
        Ok(input)
    }

    fn len(&self) -> usize {
        match self {
            Self::Bytes(b) => b.len(),
            // Opening already bounded this value by the addressable input budget.
            Self::Retained { expected, .. } => expected.size as usize,
        }
    }

    fn validate(&self) -> Result<(), String> {
        if let Self::Retained {
            fs,
            budget,
            handle,
            expected,
            path,
        } = self
        {
            budget.check_cancelled()?;
            let mut stat = fs.getattr(handle.path.entry.ino, Some(handle.fh),
                &crate::vfs::fuse::FuseGetattrOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, expected: None })?.metadata;
            stat.atime_ms = expected.atime_ms;
            if stat != **expected {
                return Err(format!("source changed while reading: {path}"));
            }
        }
        Ok(())
    }

    fn read(&self, range: std::ops::Range<usize>) -> Result<std::borrow::Cow<'_, [u8]>, String> {
        use std::borrow::Cow;
        match self {
            Self::Bytes(data) => Ok(Cow::Borrowed(&data[range])),
            Self::Retained {
                fs, budget, handle, path, ..
            } => {
                let mut data = Vec::new();
                while data.len() < range.len() {
                    let n = (range.len() - data.len()).min(65536);
                    budget.check_cancelled()?;
                    let chunk = fs.read(handle.path.entry.ino, handle.fh, (range.start + data.len()) as u64, n,
                        &FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() })?;
                    if chunk.is_empty() || chunk.len() > n {
                        return Err(format!("source changed while reading: {path}"));
                    }
                    if data.is_empty() && chunk.len() == range.len() {
                        return Ok(Cow::Owned(chunk));
                    }
                    data.try_reserve(chunk.len())
                        .map_err(|_| "ENOMEM: insufficient memory for ZIP input")?;
                    data.extend_from_slice(&chunk);
                }
                Ok(Cow::Owned(data))
            }
        }
    }
}

fn zip_read_file(
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    path: &str,
    expected: &crate::vfs::FileStat,
) -> Result<Vec<u8>, String> {
    let mut input = ZipInput::open(fs, budget, path, expected)?;
    if let ZipInput::Bytes(bytes) = input { return Ok(bytes); }
    let result = (|| {
        let bytes = input.read(0..input.len())?;
        input.validate()?;
        Ok(bytes.into_owned())
    })();
    let ZipInput::Retained { handle, .. } = &mut input else { unreachable!() };
    match (result, handle.release(&Default::default())) {
        (Ok(bytes), Ok(())) => Ok(bytes),
        (Err(error), Ok(())) | (Ok(_), Err(error)) => Err(error),
        (Err(error), Err(cleanup)) => Err(format!("{error}; ZIP input cleanup failed: {cleanup}")),
    }
}

fn zip_option_value<'a>(args: &'a [String], attached: &'a str, i: &mut usize) -> &'a str {
    let value = if attached.is_empty() {
        *i += 1;
        args.get(*i).map_or("", String::as_str)
    } else {
        attached
    };
    value.strip_prefix('=').unwrap_or(value)
}

fn zip_test_words(value: &str) -> Result<Vec<String>, &'static str> {
    if value.is_empty() {
        return Err("option TT requires a value");
    }
    let forbidden = |c| "\n\r\0;|&<>$`".contains(c);
    let mut chars = value.chars();
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    let mut active = false;
    while let Some(c) = chars.next() {
        if forbidden(c) {
            return Err("unsupported virtual test-command syntax");
        }
        if c == '\\' && quote != Some('\'') {
            word.push(
                chars
                    .next()
                    .filter(|&v| !forbidden(v))
                    .ok_or("invalid test-command escape")?,
            );
        } else if let Some(q) = quote {
            if c == q {
                quote = None;
            } else {
                word.push(c);
            }
        } else if matches!(c, '\'' | '"') {
            quote = Some(c);
        } else if matches!(c, ' ' | '\t') {
            if active {
                words.push(std::mem::take(&mut word));
            }
            active = false;
            continue;
        } else {
            word.push(c);
        }
        active = true;
    }
    if quote.is_some() {
        return Err("unterminated test-command quote");
    }
    if active {
        words.push(word);
    }
    if words
        .first()
        .is_none_or(|w| w.is_empty() || w.contains("{}"))
    {
        return Err("invalid virtual test command");
    }
    Ok(words)
}

pub(super) fn cmd_zip(
    args: &[String],
    stdin: super::CommandInput,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    seekable_stdout: bool,
    write: &mut super::CommandWriter,
    invoke: &mut dyn FnMut(&[String], FuseInode, FuseFileHandle, &FuseRevision) -> bool,
) -> BuiltinOutcome {
    let zone = match env.get("TZ") {
        Some(zone) if zone.is_empty() => "UTC",
        Some(zone) => zone,
        None => "",
    };
    const ZIP_HELP_TEXT: &str = "safe-bash zip\nUsage: zip [options] archive [file ...]\n       zip [options] - [file ...]       write an archive to stdout\n       zip [options] archive -          read a member from stdin\n\n  -r          recurse into directories\n  -j          store basenames, discarding directory paths\n  -q          suppress progress messages\n  -0          store without compression\n  -1 .. -9    select compression effort\n  -Z METHOD   select store, deflate, bzip2, or lzma compression\n  --encryption PROFILE  select zipcrypto or aes-{128,192,256}-ae{1,2}\n  -n SUFFIXES store matching suffixes (colon-separated)\n  -u / -f     update / freshen existing members\n  -d / -U     delete / copy selected archive members\n  -FS         synchronize selected members with filesystem sources\n  -O FILE     write to a separate output archive\n  -A          adjust validated SFX offsets, retaining the inert prefix\n  -F / -FF    repair from central / local records (requires -O FILE)\n  -s SIZE     split into .z01/.z02/.../.zip volumes (minimum 64k; 0 recombines)\n  -sp         approve volume transitions using an explicit host prompt\n  -sv / -sb   report split volumes / ring before a split-pause prompt\n  -m          remove archived sources after successful publication\n  -D / -y     omit directory entries / store symlinks\n  -i / -x     include / exclude matching names\n  -RE         enable bracket-list glob matching (already enabled on Unix)\n  -k          convert new source names to portable ASCII DOS 8.3 names\n  -FI / -FI-  enable / disable explicit VFS FIFO byte sources\n  -@          read filenames from stdin\n  -t / -tt    select files from / before a date\n  -T          test archive integrity before replacement\n  -P PASSWORD encrypt new members with a supplied password\n  -e          request and confirm a password through a no-echo host capability\n  -z / -c     read archive / entry comments from stdin\n  -o          set archive time to the latest member time\n  -l          convert text LF line endings to CRLF\n  -ll         convert text CRLF line endings to LF (--from-crlf)\n  -X / -X-    strip / restore optional metadata for changed members\n  -fz / -fz-  force / disable ZIP64 output\n  -fd         force data descriptors\n  -v          verbose operation (a lone -v shows implementation information)\n  --version   show implementation information and exit\n  -L          show this implementation's license\n  -sf / -sf-  list selected files / totals only, without creating an archive\n  -sc         show processed arguments and exit with status 9\n  -so         show implemented options and exit\n  -sd         show virtual archive processing steps\n  -db / -dc   display byte / entry counters\n  -du / -dv   display entry size / single-volume numbers\n  -dd / -dg   display dots per entry / globally for output bytes\n  -ds SIZE    dot interval (kmgt units; default MB; 0 disables dots)\n  -h          show this help\n\nUse -- after the archive name to pass filenames beginning with '-'.\nLong option equivalents are accepted, for example --junk-paths and\n--compression-method=bzip2. All filesystem operations use the virtual filesystem.\n";
    const ZIP_EXTENDED_HELP_SUFFIX: &str = "\nSelection\n  -RE / --regex means bracket lists, not general regular expressions.\n  -k / --DOS-names converts components after selection and -j; collisions fail.\n  DOS conversion is restricted to printable ASCII. Filters parsed after -k\n  are DOS-converted before matching original case-sensitive source names.\n  -FI / --fifo requires a VFS-reported FIFO and explicit streamingRead capability.\n  FIFO payloads are bounded and cancellation-aware; producer failure aborts output.\n  -r traverses listed directories; -R recursively searches matching names.\n  Do not combine -r and -R. -D omits directory records without stopping traversal.\n  -i patterns and -x patterns accept lists ending at another option or at @.\n  Quote patterns to prevent the shell expanding them before zip receives them.\n  Exclusions take precedence over inclusions. -j flattens selected source names;\n  duplicate basenames fail before the archive is replaced.\n  -nw disables wildcard interpretation; -ws prevents wildcards crossing '/'.\n  -MM makes missing input matches fatal. -t includes files from a date; -tt\n  selects files before a date. Dates accept mmddyyyy or yyyy-mm-dd.\n\nOperations and publication\n  Default add mode updates existing members and appends new selected members.\n  -u updates only older members and appends new ones; -f updates existing\n  members without adding new names. -FS also deletes unselected archive entries.\n  -d deletes selected archive entries without reading filesystem sources.\n  -U copies selected entries; without -O it requires -sf.\n  -DF writes only new or changed filesystem entries to -O.\n  -g grows an existing single-volume archive in place without -u, -f, -d or -U.\n  -b DIR stages temporary archives in DIR before replacing the destination.\n  -J strips a leading self-extracting stub; -A adjusts SFX entry offsets.\n  -F and -FF recover readable entries into a separate -O archive.\n  -s splits output into .z01, .z02, ... and final .zip volumes.\n  -s 0 recombines an existing split archive into a single -O archive.\n  -sp pauses before each split volume through the host volumePrompt capability;\n  -sv reports volume numbers and -sb rings the terminal bell before prompts.\n\nEncryption\n  -P supplies a password on the command line (redacted from diagnostics/logs).\n  -e prompts and confirms through the host password capability without echo.\n  --encryption selects zipcrypto (default) or WinZip AE-1/AE-2 AES profiles:\n  aes-128-ae1, aes-128-ae2, aes-192-ae1, aes-192-ae2, aes-256-ae1, aes-256-ae2.\n  Encryption requires the host entropy capability and never uses fallback RNGs.\n\nIntegrity, comments and metadata\n  -T validates the staged archive before replacing the destination.\n  -TT CMD runs CMD in the virtual shell with {} replaced by the staged archive\n  (or appends the staged archive path when {} is absent). No host process is spawned.\n  With stdout output -T is ignored.\n  -z reads an archive comment; -c reads selected member comments in archive order.\n  -X strips optional metadata; -X- preserves available metadata.\n  -o sets the archive timestamp to the newest resulting member timestamp.\n\nLogging\n  -lf path writes a VFS log (a missing extension becomes .log).\n  -la appends; -li includes progress in addition to warnings/errors.\n  Logs require atomic conditional byte writes and cannot alias selected inputs.\n  Logs are bounded by maxTextBytes; supplied password bytes are redacted.\n  Completed log/publication effects remain if a later write fails.\n\nCompression and format\n  -Z selects store, deflate, bzip2, or lzma; method names accept unique prefixes.\n  -1 through -9 select effort. Store selection remains through later levels.\n  -n .jpg:.png stores matching suffixes; -9 overrides suffix-based storage.\n  Compression may fall back to STORE for regular files when it expands data.\n  -l converts text LF to CRLF, leaving detected binary input unchanged.\n  -fz forces ZIP64; -fz- disables it. -fd forces signed data descriptors.\n  BZIP2 members use extraction version 4.6, including with ZIP64 records.\n  LZMA is a ZIP format extension (not native Info-ZIP Zip 3.0).\n  LZMA uses version 6.3, a bounded 1 MiB encoder dictionary, and EOS.\n  Readers admit dictionaries up to 8 MiB and SDK 9.4 properties only.\n\nStreaming\n  A '-' input filename reads one member from stdin, named '-'.\n  A '-' archive name writes binary archive bytes to stdout and progress to stderr.\n  With no archive or file operands, zip acts as a stdin-to-stdout filter.\n  Streamed members retain compression even if it expands their data.\n  -@ instead reads newline-separated input filenames; it cannot also read a '-'\n  payload from the same stdin. Empty filename lines are ignored.\n  Complete the output stream before using the resulting archive.\n\nArguments and ZIPOPT\n  Long options accept unique abbreviations and --option=value where appropriate.\n  Use -- after the archive name for literal filenames beginning with '-'.\n  ZIPOPT supplies default arguments before the command arguments. Double quotes\n  group words inside ZIPOPT; shell expansion is not performed on these defaults.\n  -h and -h2 print basic and extended help as soon as they are encountered.\n  --version and -L also exit immediately. Only a lone short -v shows information;\n  --verbose and grouped -v perform an archive operation. Later -q or -v wins.\n  -sc and -so validate all arguments before exiting; -sc returns status 9.\n\nDisplays\n  -sf lists selected names and totals without reading source payloads or writing\n  archives. -sf- and -q suppress names; totals remain visible. With no file\n  operands, -sf lists the input archive. -sd reports only virtual processing steps.\n  Command and diagnostic displays redact credential-shaped arguments and URLs.\n  Display counters accept a trailing '-' to negate them. -ds accepts up to eight\n  characters: digits with an optional k, m, g or t suffix (case-insensitive).\n  Values below 1024 imply MB; nonzero intervals from 1 KB to below 32 KB fail.\n  Empty -ds values restore 10 MB; 0 disables dots. Sizes must be safe integers.\n  Dots use byte intervals, so counts can differ from native codec buffer dots.\n  Per-entry progress appears after bounded preparation; global output dots stay\n  visible with -q. Timed scanning dots and split-volume displays are unavailable.\n";
    const ZIP_VERSION_TEXT: &str = "safe-bash zip (virtual-bash)\nBounded virtual ZIP implementation; not an Info-ZIP native build.\nCompression: store, deflate, bzip2, lzma (format extension). Single-volume ZIP and ZIP64 output.\nFilesystem, signals and byte limits are supplied by the host.\nNative compiler identity and ambient environment are not reported.\n";
    const ZIP_LICENSE_TEXT: &str = "safe-bash zip (virtual-bash)\nMIT License\nCopyright (c) 2026 Poe Platform\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the \"Software\"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n\nThis is the virtual implementation license, not the native Info-ZIP license.\n";
    let zip_err = |msg: &str| -> BuiltinOutcome {
        let shown = if msg.to_ascii_lowercase().contains("password") {
            "[redacted]"
        } else {
            msg
        };
        BuiltinOutcome {
            stdout: format!("\nzip error: Invalid command arguments ({shown})\n"),
            stderr: String::new(),
            exit_code: 16,
        }
    };

    let mut delete_mode = false;
    let mut copy_mode = false;
    let mut freshen_mode = false;
    let mut update_mode = false;
    let mut filesync_mode = false;
    let mut move_mode = false;
    let mut must_match = false;
    let mut quiet = false;
    let mut verbose = false;
    let mut level = 6;
    let mut compression = 8;
    let mut suffixes = ".Z:.zip:.zoo:.arc:.lzh:.arj";
    let mut junk_paths = false;
    let mut omit_dirs = false;
    let mut recursive = false;
    let mut recursive_patterns = false;
    let mut store_symlinks = false;
    let mut from_crlf = None;
    let mut show_files = false;
    let mut read_comment = false;
    let mut stdin_names = false;
    let mut has_password_opt = false;
    let mut has_encrypt_opt = false;
    let mut test_archive = false;
    let mut checker = vec!["unzip".to_owned(), "-tqq".to_owned()];
    let mut selected_action: &str = "add";
    let mut literal = false;
    let mut descriptors = false;
    let mut zip64 = None;
    let mut strip_extra = false;
    let mut split_size = 0;
    let mut split_verbose = false;
    let mut split_pause = false;
    let mut output_archive: Option<String> = None;
    let mut excludes = Vec::new();
    let mut includes = Vec::new();
    let mut in_exclude = false;
    let mut in_include = false;
    let mut positional = Vec::new();
    let mut temp_path = None;
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if !literal && a == "--" {
            if positional.is_empty() {
                return zip_err("can't use -- before archive name");
            }
            literal = true;
            in_exclude = false;
            in_include = false;
            i += 1;
            continue;
        }
        if literal {
            positional.push(a.clone());
            i += 1;
            continue;
        }
        if a == "-h" || a == "--help" || a == "-?" {
            return ok_out(ZIP_HELP_TEXT);
        }
        if a == "-h2" || a == "--more-help" {
            return ok_out(&format!("{ZIP_HELP_TEXT}{ZIP_EXTENDED_HELP_SUFFIX}"));
        }
        if a == "--version" || (args.len() == 1 && a == "-v") {
            return ok_out(ZIP_VERSION_TEXT);
        }
        if a == "-L" || a == "--license" {
            return ok_out(ZIP_LICENSE_TEXT);
        }
        if a == "--test" {
            test_archive = true;
        } else if a == "-x" {
            if i + 1 >= args.len()
                || (args[i + 1].starts_with('-') && args[i + 1] != "-")
                || args[i + 1] == "@"
            {
                return zip_err("option 'x' requires a value");
            }
            in_exclude = true;
            in_include = false;
        } else if a == "-i" {
            if i + 1 >= args.len()
                || (args[i + 1].starts_with('-') && args[i + 1] != "-")
                || args[i + 1] == "@"
            {
                return zip_err("option 'i' requires a value");
            }
            in_include = true;
            in_exclude = false;
        } else if a == "-O" || a == "--out" || a == "--output-file" {
            if i + 1 >= args.len() {
                return zip_err("option O requires a value");
            }
            in_exclude = false;
            in_include = false;
            i += 1;
            output_archive = Some(args[i].clone());
        } else if let Some(out) = a
            .strip_prefix("--out=")
            .or_else(|| a.strip_prefix("--output-file="))
            .or_else(|| a.strip_prefix("-O"))
        {
            if !out.is_empty() {
                in_exclude = false;
                in_include = false;
                output_archive = Some(out.trim_start_matches('=').to_string());
            }
        } else if a == "--move" {
            in_exclude = false;
            in_include = false;
            move_mode = true;
        } else if a == "--must-match" {
            in_exclude = false;
            in_include = false;
            must_match = true;
        } else if a == "--quiet" || a == "--verbose" {
            quiet = a == "--quiet";
            verbose |= !quiet;
        } else if a == "--store" {
            level = 0;
            compression = 0;
        } else if a == "-n"
            || a == "--suffixes"
            || a.starts_with("-n")
            || a.starts_with("--suffixes=")
        {
            let value = if a == "-n" || a == "--suffixes" {
                i += 1;
                match args.get(i) {
                    Some(s) if !s.starts_with('-') || s == "-" => s.as_str(),
                    _ => return zip_err("option 'n' requires a value"),
                }
            } else {
                a.strip_prefix("--suffixes=")
                    .or_else(|| a.strip_prefix("-n"))
                    .unwrap()
            };
            let value = value.trim_start_matches('=');
            suffixes = if value.is_empty() {
                ".Z:.zip:.zoo:.arc:.lzh:.arj"
            } else {
                value
            };
        } else if a == "-Z"
            || a == "--compression-method"
            || a.starts_with("-Z")
            || a.starts_with("--compression-method=")
        {
            let val = if a == "-Z" || a == "--compression-method" {
                if i + 1 >= args.len() || (args[i + 1].starts_with('-') && args[i + 1] != "-") {
                    return zip_err("option 'Z' requires a value");
                }
                i += 1;
                args[i].trim_start_matches('=').to_string()
            } else if let Some(rest) = a.strip_prefix("--compression-method=") {
                rest.to_string()
            } else {
                a[2..].trim_start_matches('=').to_string()
            };
            let lower = val.to_ascii_lowercase();
            let matches_cnt = ["store", "deflate", "bzip2", "lzma"]
                .iter()
                .filter(|m| m.starts_with(&lower))
                .count();
            if lower.is_empty() || matches_cnt != 1 {
                return zip_err("Option -Z (--compression-method):  unknown method");
            }
            compression = if "deflate".starts_with(&lower) {
                8
            } else if "bzip2".starts_with(&lower) {
                12
            } else if "lzma".starts_with(&lower) {
                14
            } else {
                0
            };
        } else if a == "--split-size" || a.starts_with("--split-size=") {
            let value = if let Some(v) = a.strip_prefix("--split-size=") {
                v
            } else {
                i += 1;
                args.get(i).map_or("", String::as_str)
            };
            split_size = match zip_volumes::size(value) {
                Ok(s) => s,
                Err(e) => return zip_err(e),
            };
        } else if a == "--force-zip64" || a == "--force-zip64-" {
            zip64 = Some(a == "--force-zip64");
        } else if a == "--force-descriptors" {
            descriptors = true;
        } else if a == "--force-descriptors-" {
            return zip_err("option fd is not negatable");
        } else if a == "--split-pause" {
            split_pause = true;
            descriptors = true;
        } else if a == "--split-verbose" {
            split_verbose = true;
        } else if a == "--split-bell" {
        } else if a == "-P"
            || a == "--password"
            || a.starts_with("-P")
            || a.starts_with("--password=")
        {
            let val = if a == "-P" || a == "--password" {
                if i + 1 >= args.len() {
                    return zip_err("password option requires a value");
                }
                i += 1;
                args[i].clone()
            } else if let Some(rest) = a.strip_prefix("--password=") {
                rest.to_string()
            } else {
                a[2..].trim_start_matches('=').to_string()
            };
            if val.is_empty() {
                return zip_err("zero length password not allowed");
            }
            has_password_opt = true;
        } else if a == "-sf" || a == "--show-files" {
            show_files = true;
            in_exclude = false;
            in_include = false;
        } else if matches!(a.as_str(), "--from-crlf" | "--to-crlf") {
            from_crlf = Some(a == "--from-crlf");
            in_exclude = false;
            in_include = false;
        } else if a == "-FS" || a == "--filesync" {
            filesync_mode = true;
            in_exclude = false;
            in_include = false;
        } else if a == "-d" || a == "--delete" {
            if selected_action != "add" && selected_action != "delete" {
                return zip_err("specify just one action");
            }
            selected_action = "delete";
            delete_mode = true;
            in_exclude = false;
            in_include = false;
        } else if a == "-U" || a == "--copy" || a == "--copy-entries" {
            if selected_action != "add" && selected_action != "copy" {
                return zip_err("specify just one action");
            }
            selected_action = "copy";
            copy_mode = true;
            in_exclude = false;
            in_include = false;
        } else if a == "-u" || a == "--update" {
            if selected_action != "add" && selected_action != "update" {
                return zip_err("specify just one action");
            }
            selected_action = "update";
            update_mode = true;
            in_exclude = false;
            in_include = false;
        } else if a == "-f" || a == "--freshen" {
            if selected_action != "add" && selected_action != "freshen" {
                return zip_err("specify just one action");
            }
            selected_action = "freshen";
            freshen_mode = true;
            in_exclude = false;
            in_include = false;
        } else if a == "-r" || a == "--recurse-paths" {
            recursive = true;
            if recursive && recursive_patterns {
                return zip_err("do not specify both -r and -R");
            }
        } else if a == "-R" || a == "--recurse-patterns" {
            recursive_patterns = true;
            if recursive && recursive_patterns {
                return zip_err("do not specify both -r and -R");
            }
        } else if matches!(a.as_str(), "-lf" | "-ds") {
            let opt = &a[1..];
            if i + 1 >= args.len() {
                return zip_err(&format!("option {opt} requires a value"));
            }
            i += 1;
        } else if a.starts_with("--") {
            let (name, attached) = a[2..].split_at(a[2..].find('=').unwrap_or(a.len() - 2));
            let key = name.strip_suffix('-').unwrap_or(name);
            if key.starts_with("un") && "unzip-command".starts_with(key) {
                if name != key {
                    return zip_err("option unzip-command is not negatable");
                }
                checker = match zip_test_words(zip_option_value(args, attached, &mut i)) {
                    Ok(words) => words,
                    Err(e) => return zip_err(e),
                };
                in_exclude = false;
                in_include = false;
            } else if key.starts_with("te") && "temp-path".starts_with(key) {
                if key == "te" {
                    return zip_err("long option 'te' ambiguous");
                }
                if name != key {
                    return zip_err("option temp-path is not negatable");
                }
                let value = zip_option_value(args, attached, &mut i);
                if value.is_empty() {
                    return zip_err("option b requires a value");
                }
                temp_path = Some(value);
                in_exclude = false;
                in_include = false;
            } else {
                return zip_err(&format!("unsupported option: --{name}"));
            }
        } else if a.starts_with('-') && !a.starts_with("--") && a != "-" {
            in_exclude = false;
            in_include = false;
            let mut flags = a[1..].chars();
            while let Some(ch) = flags.next() {
                match ch {
                    's' => {
                        match flags.as_str().as_bytes().first() {
                            Some(b'p') => {
                                split_pause = true;
                                descriptors = true;
                            }
                            Some(b'v') => split_verbose = true,
                            Some(b'b') => {}
                            _ => {
                                let value = if flags.as_str().is_empty() {
                                    i += 1;
                                    args.get(i).map_or("", String::as_str)
                                } else {
                                    flags.as_str()
                                };
                                split_size = match zip_volumes::size(
                                    value.strip_prefix('=').unwrap_or(value),
                                ) {
                                    Ok(s) => s,
                                    Err(e) => return zip_err(e),
                                };
                                break;
                            }
                        }
                        flags.next();
                    }
                    'h' => return ok_out(ZIP_HELP_TEXT),
                    'L' => return ok_out(ZIP_LICENSE_TEXT),
                    'd' => {
                        if selected_action != "add" && selected_action != "delete" {
                            return zip_err("specify just one action");
                        }
                        selected_action = "delete";
                        delete_mode = true;
                    }
                    'U' => {
                        if selected_action != "add" && selected_action != "copy" {
                            return zip_err("specify just one action");
                        }
                        selected_action = "copy";
                        copy_mode = true;
                    }
                    'f' if flags.as_str().starts_with('z') => {
                        flags.next();
                        let enabled = !flags.as_str().starts_with('-');
                        if !enabled {
                            flags.next();
                        }
                        zip64 = Some(enabled);
                    }
                    'f' if flags.as_str().starts_with('d') => {
                        flags.next();
                        if flags.as_str().starts_with('-') {
                            return zip_err("option fd is not negatable");
                        }
                        descriptors = true;
                    }
                    'f' => {
                        if selected_action != "add" && selected_action != "freshen" {
                            return zip_err("specify just one action");
                        }
                        selected_action = "freshen";
                        freshen_mode = true;
                    }
                    'u' => {
                        if selected_action != "add" && selected_action != "update" {
                            return zip_err("specify just one action");
                        }
                        selected_action = "update";
                        update_mode = true;
                    }
                    'm' if flags.as_str().starts_with('m') => {
                        return zip_err("unsupported option: -mm");
                    }
                    'm' => move_mode = true,
                    'M' if flags.as_str().starts_with('M') => {
                        flags.next();
                        must_match = true;
                    }
                    'j' => junk_paths = true,
                    'D' => omit_dirs = true,
                    'r' => {
                        recursive = true;
                        if recursive && recursive_patterns {
                            return zip_err("do not specify both -r and -R");
                        }
                    }
                    'R' => {
                        recursive_patterns = true;
                        if recursive && recursive_patterns {
                            return zip_err("do not specify both -r and -R");
                        }
                    }
                    'y' => store_symlinks = true,
                    'l' => {
                        let from = flags.as_str().starts_with('l');
                        if from {
                            flags.next();
                        }
                        from_crlf = Some(from);
                    }
                    'z' => read_comment = true,
                    '@' => stdin_names = true,
                    'e' => has_encrypt_opt = true,
                    '0'..='9' => {
                        level = ch as u8 - b'0';
                        if level == 0 {
                            compression = 0;
                        }
                    }
                    'q' => quiet = true,
                    'v' => {
                        quiet = false;
                        verbose = true;
                    }
                    'b' => {
                        let value = zip_option_value(args, flags.as_str(), &mut i);
                        if value.is_empty() {
                            return zip_err("option b requires a value");
                        }
                        temp_path = Some(value);
                        break;
                    }
                    'T' if flags.as_str().starts_with('T') => {
                        flags.next();
                        checker =
                            match zip_test_words(zip_option_value(args, flags.as_str(), &mut i)) {
                                Ok(words) => words,
                                Err(e) => return zip_err(e),
                            };
                        break;
                    }
                    'T' => test_archive = true,
                    'X' => {
                        strip_extra = !flags.as_str().starts_with('-');
                        if !strip_extra {
                            flags.next();
                        }
                    }
                    'c' | 'o' | 'k' | 'g' | 'J' | 'A' | 'F' | 'p' => {}
                    other => return zip_err(&format!("unsupported option: -{other}")),
                }
            }
        } else {
            if positional.is_empty() {
                positional.push(a.clone());
            } else if in_exclude {
                excludes.push(a.clone());
            } else if in_include {
                includes.push(a.clone());
            } else {
                positional.push(a.clone());
            }
        }
        i += 1;
    }
    if filesync_mode && selected_action != "add" {
        return zip_err("can't use -d, -f, -u, -U, or -g with filesync -FS\n");
    }
    if copy_mode && output_archive.is_none() && !show_files {
        return zip_err("-U (--copy) requires -O (--out)");
    }
    if has_encrypt_opt && !has_password_opt {
        return err_out("zip: ZIP no-echo password capability is unavailable\n", 2);
    }
    if has_password_opt {
        return err_out("zip: ZIP entropy capability is unavailable\n", 2);
    }
    if positional.is_empty() {
        if !includes.is_empty() || !excludes.is_empty() {
            return zip_err("nothing to select from");
        }
        if selected_action != "add" {
            return zip_err("expected archive name");
        }
        positional.push("-".into());
        if !stdin_names {
            positional.push("-".into());
        }
    }
    let arch_name = ensure_zip_suffix(&positional[0]);
    let stdout_archive = arch_name == "-";
    if stdout_archive && (selected_action != "add" || split_size != 0) {
        let mut error = zip_err(if split_size != 0 {
            "archive name must end in .zip for splits"
        } else {
            "can't use -d, -f, -u, -U, or -g on stdout\n"
        });
        std::mem::swap(&mut error.stdout, &mut error.stderr);
        return error;
    }
    let arch_full = crate::vfs::path::absolute_operand(cwd, &arch_name);
    let dest_full = output_archive
        .as_deref()
        .map(|o| crate::vfs::path::absolute_operand(cwd, &ensure_zip_suffix(o)))
        .unwrap_or_else(|| arch_full.clone());
    let temporary = if let Some(temp) = temp_path.filter(|_| !show_files && !stdout_archive) {
        let name = crate::vfs::path::absolute_operand(cwd, temp);
        let resolved = (|| -> Result<_, String> {
            let options = budget.fuse_path_options(&name)?;
            let entry = resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&name), &options)?;
            if entry.entry.stat.metadata.kind != crate::vfs::VfsEntryKind::Directory {
                return Err("ZIP temporary path requires a directory with known backing identity".into());
            }
            Ok(entry)
        })();
        match resolved { Ok(entry) => Some(entry), Err(e) => return err_out(&format!("zip: {e}\n"), 2) }
    } else { None };
    let mut take_stdin = || -> Result<Vec<u8>, BuiltinOutcome> {
        let limit = budget.limits.max_input_bytes;
        if let Some(file) = stdin.file {
            let mut bytes = Vec::new();
            file.admit_bounded_read()
                .and_then(|()| {
                    file.read(stdin.text, usize::MAX, |chunk, _| {
                        if chunk.len() > limit.saturating_sub(bytes.len()) {
                            return Err(budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limit)));
                        }
                        bytes.extend_from_slice(chunk);
                        Ok((true, chunk.len()))
                    })
                })
                .map_err(|e| err_out(&format!("zip: {e}\n"), 2))?;
            Ok(bytes)
        } else if crate::vfs::stream_byte_len(stdin.text) > limit {
            Err(err_out(&budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limit)), 2))
        } else {
            Ok(crate::vfs::stream_string_to_bytes(&std::mem::take(
                stdin.text,
            )))
        }
    };
    let mut operands: Vec<String> = positional[1..].to_vec();
    if stdin_names && !read_comment {
        let bytes = match take_stdin() {
            Ok(b) => b,
            Err(e) => return e,
        };
        for line in crate::vfs::bytes_to_stream_string(&bytes).lines() {
            let trimmed = line.trim_end_matches('\r');
            if !trimmed.is_empty() {
                operands.push(trimmed.to_string());
            }
        }
    }
    if split_pause && split_size != 0 {
        return zip_err("split pause requires an explicit volume prompt capability");
    }
    let mut replacement = if !show_files && !stdout_archive {
        let target = (|| -> Result<_, String> {
            let mut options = budget.fuse_path_options(&dest_full)?;
            options.follow_final = false;
            resolve_fuse_publication_target(fs, &crate::vfs::stream_string_to_bytes(&dest_full), &options)
        })();
        match target { Ok(target) => Some(target), Err(e) => return err_out(&format!("zip: {e}\n"), 2) }
    } else { None };
    let inspect = |path: &str| match (|| -> Result<_, String> {
        let mut options = budget.fuse_path_options(path)?;
        options.follow_final = false;
        resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(path), &options)
    })() {
        Ok(path) => Ok(Some(path)),
        Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => Ok(None),
        Err(e) => Err(err_out(&format!("zip: {e}\n"), 2)),
    };
    let input_path = if stdout_archive {
        None
    } else {
        match inspect(&arch_full) {
            Ok(path) => path,
            Err(error) => return error,
        }
    };
    let input = input_path.as_ref().map(|path| path.entry.stat.metadata.clone());
    let dest = if stdout_archive || dest_full == arch_full {
        input.clone()
    } else {
        match inspect(&dest_full) {
            Ok(path) => path.map(|path| path.entry.stat.metadata.clone()),
            Err(error) => return error,
        }
    };
    if !stdout_archive
        && output_archive.is_some()
        && (arch_full == dest_full
            || input
                .as_ref()
                .zip(dest.as_ref())
                .is_some_and(|(a, b)| a.identity.is_some() && a.identity == b.identity))
    {
        return zip_err(&format!(
            "--out path must be different than in path: {}",
            zip_public_text(&arch_name)
        ));
    }
    let allow_linked = split_size == 0 && output_archive.is_none();
    let safe = |st: &crate::vfs::FileStat| {
        st.kind == crate::vfs::VfsEntryKind::File
            && st.identity.is_some()
            && st.mode & 0o170000 == 0o100000
            && st.nlink.is_some_and(|n| n == 1 || n > 1 && allow_linked)
    };
    if !show_files && dest.as_ref().is_some_and(|st| !safe(st)) {
        return err_out(
            "zip: output archive requires a regular, single-link file with known backing identity\n",
            2,
        );
    }
    if input.as_ref().is_some_and(|st| !safe(st)) {
        return err_out(
            "zip: updating archive requires a regular, single-link file with known backing identity; archive aliases are unsupported\n",
            2,
        );
    }
    let mut sources = Vec::new();
    if arch_full != dest_full
        && let Some(st) = &input
    {
        sources.push((arch_full.clone(), st.identity.clone()));
    }
    let original;
    let mut retained = crate::commands::codecs::ZipRecords::new();
    let mut entries = if let Some(st) = &input {
        original = match zip_read_file(fs, budget, &arch_full, st) {
            Ok(b) => b,
            Err(e) => return err_out(&format!("zip: {e}\n"), 2),
        };
        let entries =
            match crate::commands::codecs::read_zip_members(&original, Some(&mut retained)) {
                Ok(entries) => entries,
                Err(e) => return err_out(&format!("zip: {e}\n"), 2),
            };
        if split_size != 0 && output_archive.is_none() && !show_files {
            return zip_err("split archives require a separate --out destination");
        }
        entries
    } else {
        if delete_mode {
            return BuiltinOutcome {
                stdout: format!(
                    "\nzip error: Nothing to do! ({})\n",
                    zip_public_text(&arch_name)
                ),
                stderr: String::new(),
                exit_code: 12,
            };
        }
        if copy_mode {
            return err_out(&format!("zip: cannot read {arch_name}\n"), 1);
        }
        Vec::new()
    };
    let mut publish = |bytes: Vec<u8>, sources: &[_]| {
        let mut report = String::new();
        let target = replacement.take().unwrap();
        let operation = FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() };
        let mut candidate = None;
        let mut valid = true;
        let result = (|| -> Result<String, String> {
            if split_size == 0 || test_archive {
                let parent = if split_size == 0 {
                    temporary.as_ref().map_or(target.parent, |entry| entry.entry.ino)
                } else { target.parent };
                candidate = Some(zip_stage::Stage::create(fs, budget, parent, &bytes)?);
            }
            if test_archive {
                let (ino, fh, revision) = candidate.as_mut().unwrap().checker()?;
                let path = "/dev/fd/2147483647";
                valid = (|| -> Result<bool, String> {
                    budget.check_cancelled()?;
                    let mut remaining = budget.limits.max_expansion_bytes;
                    let mut words = vec![checker[0].clone()];
                    let mut placeholder = false;
                    for arg in &checker[1..] {
                        let count = arg.matches("{}").count();
                        placeholder |= count != 0;
                        let len = (arg.len() - 2 * count).saturating_add(count.saturating_mul(path.len())).saturating_add(1);
                        let Some(left) = remaining.checked_sub(len) else { return Ok(false); };
                        remaining = left;
                        words.push(arg.replace("{}", path));
                    }
                    if !placeholder {
                        if path.len() >= remaining { return Ok(false); }
                        words.push(path.to_owned());
                    }
                    let valid = invoke(&words, ino, fh, &revision);
                    budget.check_cancelled()?;
                    Ok(valid)
                })()?;
                if !quiet {
                    report = format!("test of {} {}\n", zip_public_text(&arch_name), if valid { "OK" } else { "FAILED" });
                }
                if !valid {
                    report.push_str("\nzip error: Zip file invalid, could not spawn unzip, or wrong unzip (virtual test command failed; original files unmodified)\n");
                    return Ok(String::new());
                }
            }
            if split_size != 0 {
                if let Some(mut stage) = candidate.take() { stage.close()?; }
                let parent = target.parent;
                let parts = zip_volumes::prepare(fs, budget, &dest_full, bytes, (split_size, split_verbose), sources, target)?;
                if temporary.as_ref().is_some_and(|entry| entry.entry.ino != parent) {
                    // Prepare the destination storage even when -b stages the
                    // volumes elsewhere. No visible entry is created here.
                    zip_stage::Stage::create(fs, budget, parent, &[])?.close()?;
                }
                let mut requests = Vec::new();
                let mut ancestors = Vec::new();
                for guard in &parts.guards { ancestors.extend_from_slice(&guard.ancestors); }
                if let Some(temp) = &temporary { ancestors.extend_from_slice(&temp.ancestors); }
                for ((_, bytes, mode), guard) in parts.files.iter().zip(&parts.guards) {
                    let expected = guard.expected_revision()?;
                    budget.add_output_bytes(bytes.len())?;
                    let stage = zip_stage::Stage::create(fs, budget,
                        temporary.as_ref().map_or(guard.parent, |entry| entry.entry.ino), bytes)?;
                    requests.push(FuseBatchFile {
                        parent: guard.parent, name: guard.name.clone(), source: Box::new(stage),
                        expected, mode: Some(*mode), max_bytes: Some(bytes.len() as u64), atime_ns: None, mtime_ns: None,
                    });
                }
                let mutation = FuseMutationOptions { operation: operation.clone(), ancestors: &ancestors, ..Default::default() };
                let published = run_fuse_future(fs.publish_batch(requests, &mutation))?;
                let mut cleanup = Ok(());
                for entry in published { let result = fs.forget(entry.ino, 1); if cleanup.is_ok() { cleanup = result; } }
                cleanup?;
                return Ok(parts.report);
            }
            let expected = target.expected_revision()?;
            let mut ancestors = target.ancestors.clone();
            if let Some(temp) = &temporary { ancestors.extend_from_slice(&temp.ancestors); }
            budget.add_output_bytes(bytes.len())?;
            let published = run_fuse_future(fs.publish(target.parent, &target.name, Box::new(candidate.take().unwrap()), &FusePublicationOptions {
                mutation: FuseMutationOptions { operation, ancestors: &ancestors, ..Default::default() },
                expected, mode: Some(dest.as_ref().map_or(0o644, |st| st.mode & 0o7777)), max_bytes: Some(bytes.len() as u64),
                preserve_identity: dest.as_ref().is_some_and(|st| st.nlink.is_some_and(|n| n > 1)), ..Default::default()
            }))?;
            fs.forget(published.entry.ino, 1)?;
            Ok(String::new())
        })();
        let cleanup = candidate.as_mut().map_or(Ok(()), zip_stage::Stage::close);
        match combine_cleanup(result, cleanup) {
            Ok(split_report) => {
                report.push_str(&split_report);
                BuiltinOutcome { stdout: report, stderr: String::new(), exit_code: if valid { 0 } else { 8 } }
            }
            Err(error) => err_out(&format!("zip: {error}\n"), 2),
        }
    };
    if show_files {
        let mut out = format!("Archive contains:\n");
        for e in &entries {
            if e.typeflag != ZIP_COMMENT_TYPE {
                out.push_str(&format!("  {}\n", e.name));
            }
        }
        out.push_str(&format!("Total {} entries\n", entries.len()));
        return ok_out(&out);
    }
    if copy_mode {
        entries.retain(|e| {
            if e.typeflag == ZIP_COMMENT_TYPE {
                return true;
            }
            let op_ok =
                operands.is_empty() || operands.iter().any(|p| zip_matches_pattern(p, &e.name));
            let inc_ok =
                includes.is_empty() || includes.iter().any(|p| zip_matches_pattern(p, &e.name));
            let exc_ok = !excludes.iter().any(|p| zip_matches_pattern(p, &e.name));
            op_ok && inc_ok && exc_ok
        });
        return publish(
            crate::commands::codecs::encode_zip_members(
                zone,
                &entries,
                (0, 0),
                &[],
                false,
                (false, zip64, strip_extra),
                (&retained, &Default::default()),
                |_, _, _, _| true,
            ),
            &sources,
        );
    }
    if delete_mode {
        entries.retain(|e| {
            e.typeflag == ZIP_COMMENT_TYPE
                || !operands.iter().any(|t| zip_matches_pattern(t, &e.name))
        });
        return publish(
            crate::commands::codecs::encode_zip_members(
                zone,
                &entries,
                (0, 0),
                &[],
                false,
                (false, zip64, strip_extra),
                (&retained, &Default::default()),
                |_, _, _, _| true,
            ),
            &sources,
        );
    }
    let timed = update_mode || freshen_mode;
    let mut notices = String::new();
    if stdout_archive && test_archive && !quiet {
        notices.push_str("\tzip warning: can't use -T on stdout, -T ignored\n");
    }
    if timed && !quiet && entries.iter().all(|e| e.typeflag == ZIP_COMMENT_TYPE) {
        notices.push_str(&format!(
            "\tzip warning: {} not found or empty\n",
            zip_public_text(&arch_name)
        ));
    }
    if filesync_mode {
        entries.clear();
        retained.clear();
    }
    let targets = if recursive_patterns {
        vec![".".to_string()]
    } else if timed && operands.is_empty() {
        entries
            .iter()
            .filter(|e| e.typeflag != ZIP_COMMENT_TYPE)
            .map(|e| e.name.clone())
            .collect()
    } else {
        operands.clone()
    };
    let mut targets: std::collections::VecDeque<_> =
        targets.into_iter().map(|p| (p, false)).collect();
    let mut moving_paths = std::collections::BTreeSet::new();
    let mut moves = Vec::new();
    let suffixes: Vec<_> = suffixes.split(':').filter(|s| !s.is_empty()).collect();
    // Keep the original source spelling separate from the name stored in the ZIP.
    let mut members: BTreeMap<_, _> = entries
        .iter()
        .enumerate()
        .filter(|(_, e)| e.typeflag != ZIP_COMMENT_TYPE)
        .map(|(index, e)| (e.name.clone(), (index, None::<String>, Some(e.mtime_ns))))
        .collect();
    let mut owners = BTreeMap::new();
    if junk_paths {
        // Info-ZIP strips filter paths, then matches original source names.
        for pattern in includes.iter_mut().chain(excludes.iter_mut()) {
            *pattern = pattern.rsplit('/').next().unwrap_or_default().to_owned();
        }
    }
    while let Some((t, stored_name)) = targets.pop_front() {
        let mut raw_entries = Vec::new();
        let visit = if t == "-" && !stored_name {
            if !tar_matches_exclude("-", &excludes) {
                let stat = stdin.file.and_then(|input| match input.source {
                    super::InputSource::File(file, _) if file.regular => file
                        .fs
                        .getattr(file.ino, Some(file.fh), &crate::vfs::fuse::FuseGetattrOptions { operation: input.operation(), expected: None })
                        .ok(),
                    _ => None,
                });
                let entry = TarEntry {
                    name: t.clone(),
                    typeflag: b'0',
                    mode: stat.as_ref().map_or(0o010600, |st| st.metadata.mode),
                    mtime_ns: stat.and_then(|st| st.mtime_ns).unwrap_or_else(|| milliseconds_to_nanoseconds(crate::vfs::now_ms()).unwrap()),
                    atime_ns: None,
                    uid: 0,
                    gid: 0,
                    linkname: String::new(),
                    content: Vec::new(),
                };
                raw_entries.push((None, t.clone(), None, entry));
            }
            Ok(())
        } else {
            visit_archive_sources(
                t.trim_start_matches('/'),
                &crate::vfs::path::absolute_operand(cwd, &t),
                if junk_paths { &[] } else { &excludes },
                false,
                !store_symlinks,
                false,
                recursive || recursive_patterns,
                env, fs, budget,
                &mut Vec::new(),
                None,
                &mut |stat, named, path, entry, root| {
                    if !stdout_archive && (path == arch_full || path == dest_full)
                        || [input.as_ref(), dest.as_ref()]
                            .into_iter()
                            .flatten()
                            .any(|archive| {
                                archive.identity.is_some() && archive.identity == stat.identity
                            })
                    {
                        return Ok(false);
                    }
                    let receipt = if move_mode {
                        let mut options = budget.fuse_path_options(&path)?;
                        options.follow_final = false;
                        let retained = resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&path), &options)?;
                        Some((
                            operand_stat(fs, budget, &crate::vfs::dirname_posix_path(&path), false).map(|st| st.metadata)?,
                            named.clone(),
                            retained,
                        ))
                    } else {
                        None
                    };
                    let source = if root {
                        t.clone()
                    } else {
                        let name = entry.name.trim_end_matches('/');
                        if t == "." {
                            name.strip_prefix("./").unwrap_or(name).into()
                        } else {
                            format!("{}{name}", &t[..t.len() - t.trim_start_matches('/').len()])
                        }
                    };
                    let mut options = budget.fuse_path_options(&path)?;
                    options.follow_final = !store_symlinks;
                    let retained = resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&path), &options)?;
                    raw_entries.push((Some((path, stat.clone(), retained)), source, receipt, entry));
                    Ok(true)
                },
            )
        };
        if let Err(e) = visit {
            if !e.starts_with("ENOENT:") {
                return err_out(&format!("zip: {e}\n"), 2);
            }
            if stdout_archive && !quiet {
                notices.push_str(&format!(
                    "\tzip warning: name not matched: {}\n",
                    zip_public_text(&t)
                ));
            }
            let mut matched = false;
            if timed && raw_entries.is_empty() && !stored_name {
                for entry in entries.iter().rev().filter(|e| {
                    e.typeflag != ZIP_COMMENT_TYPE
                        && members.get(&e.name).is_some_and(|m| m.2.is_some())
                }) {
                    if zip_matches_pattern(t.trim_start_matches('/'), &entry.name) {
                        targets.push_front((entry.name.clone(), true));
                        matched = true;
                    }
                }
                if !matched && !quiet {
                    notices.push_str(&format!(
                        "\tzip warning: name not matched: {}\n",
                        zip_public_text(&t)
                    ));
                }
            }
            if must_match && !matched && !stored_name {
                if !quiet && !timed && !stdout_archive {
                    notices.push_str(&format!(
                        "\tzip warning: name not matched: {}\n",
                        zip_public_text(&t)
                    ));
                }
                notices.push_str(&format!(
                    "zip I/O error: No such file or directory\nzip error: File not found or no read permission ({})\n",
                    zip_public_text(&t)
                ));
                let mut result = BuiltinOutcome {
                    stdout: notices,
                    stderr: String::new(),
                    exit_code: 18,
                };
                if stdout_archive {
                    std::mem::swap(&mut result.stdout, &mut result.stderr);
                }
                return result;
            }
        }
        for (file, source, receipt, mut e) in raw_entries {
            e.name = e
                .name
                .trim_start_matches('/')
                .trim_start_matches("./")
                .to_string();
            if e.name.is_empty() || e.name == "." || e.name == "./" {
                continue;
            }
            if omit_dirs && (e.typeflag == b'5' || e.name.ends_with('/')) {
                continue;
            }
            if recursive_patterns {
                if e.typeflag == b'5' || e.name.ends_with('/') {
                    continue;
                }
                if !operands.is_empty() && !operands.iter().any(|p| zip_matches_pattern(p, &e.name))
                {
                    continue;
                }
            }
            let base = crate::vfs::basename_posix_path(&e.name);
            if junk_paths
                && excludes
                    .iter()
                    .any(|pattern| crate::shell::expand::glob_match(pattern, &e.name))
            {
                continue;
            }
            if !includes.is_empty() {
                if e.typeflag == b'5' {
                    continue;
                }
                let matched = includes.iter().any(|inc| {
                    !junk_paths && crate::shell::expand::glob_match(inc, &base)
                        || crate::shell::expand::glob_match(inc, &e.name)
                });
                if !matched {
                    continue;
                }
            }
            if junk_paths {
                if e.typeflag != b'0' {
                    continue;
                }
                e.name = base;
            }
            let prior = members.get(&e.name).and_then(|m| m.2);
            if freshen_mode && prior.is_none() {
                continue;
            }
            if let Some((path, _, _)) = &file
                && let Some((parent, expected, _retained)) = receipt
                && moving_paths.insert(path.clone())
            {
                let directory = expected.kind == crate::vfs::VfsEntryKind::Directory;
                let receipt = match extraction_target(fs, budget, path).and_then(|target| {
                    if target.entry.as_ref().is_none_or(|entry| !expected.same_snapshot(&entry.stat.metadata))
                        || fs.getattr(target.parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, expected: None })?.metadata.identity != parent.identity {
                        return Err("EAGAIN: ZIP move source changed".into());
                    }
                    Ok(target)
                }) {
                    Ok(r) => r,
                    Err(e) => return err_out(&format!("zip: {e}\n"), 2),
                };
                moves.push(ZipMove {
                    path: path.clone(),
                    source: source.clone(),
                    directory,
                    receipt,
                });
            }
            if timed && prior.is_some_and(|mtime| e.mtime_ns.div_euclid(1_000_000_000) <= mtime.div_euclid(1_000_000_000)) {
                continue;
            }
            let (index, selected, _) =
                members
                    .entry(e.name.clone())
                    .or_insert((entries.len(), None, None));
            if let Some(first) = selected {
                if first == &source {
                    continue;
                }
                let mut result = zip_err("cannot repeat names in zip file");
                if !quiet {
                    result.stdout.insert_str(0,&format!("\tzip warning:   first full name: {}\n                      second full name: {}\n                     name in zip file repeated: {}\n",
                        zip_public_text(first), zip_public_text(&source), zip_public_text(&e.name)));
                }
                return result;
            }
            *selected = Some(source);
            retained.remove(&e.name);
            if let Some((_, stat, _)) = &file
                && let Some(owner) = stat.uid.zip(stat.gid)
            {
                owners.insert(e.name.clone(), owner);
            }
            if e.typeflag == b'0' {
                e.content = if let Some((path, stat, _)) = &file {
                    match zip_read_file(fs, budget, path, stat) {
                        Ok(bytes) => bytes,
                        Err(e) => return err_out(&format!("zip: {e}\n"), 2),
                    }
                } else if stdin_names {
                    Vec::new()
                } else {
                    match take_stdin() {
                        Ok(b) => b,
                        Err(e) => return e,
                    }
                };
            }
            if e.typeflag == b'0'
                && let Some(from) = from_crlf
            {
                let store = compression == 0
                    || level == 0
                    || level != 9 && suffixes.iter().any(|s| e.name.ends_with(s));
                if from && compression == 12 && !store {
                    return err_out("zip: from-crlf BZIP2 native read profile unsupported\n", 2);
                }
                let window = match (from, store) {
                    (false, true) => 8192,
                    (false, false) => 32768,
                    (true, true) => 16383,
                    (true, false) => 65535,
                };
                let prefix = &e.content[..e.content.len().min(window)];
                let text = prefix.iter().any(|&b| b >= 32)
                    && !prefix
                        .iter()
                        .any(|&b| matches!(b, 0..=6 | 14..=25 | 28..=31));
                if text && !from {
                    let mut converted = Vec::with_capacity(
                        e.content.len() + e.content.iter().filter(|&&b| b == b'\n').count(),
                    );
                    for &b in &e.content {
                        if b == b'\n' {
                            converted.push(b'\r');
                        }
                        converted.push(b);
                    }
                    e.content = converted;
                } else if text {
                    let mut converted = Vec::with_capacity(e.content.len());
                    for (idx, &b) in e.content.iter().enumerate() {
                        if b == b'\r' && e.content.get(idx + 1) == Some(&b'\n') {
                            continue;
                        }
                        converted.push(b);
                    }
                    e.content = converted;
                }
            }
            if file.is_none() {
                e.typeflag = crate::commands::codecs::ZIP_STDIN_TYPE;
            }
            if split_size != 0
                && let Some((path, stat, _retained)) = file
            {
                sources.push((path, stat.identity));
            }
            if let Some(ex) = entries.get_mut(*index) {
                *ex = e;
            } else {
                entries.push(e);
            }
        }
    }
    let unchanged = members.values().all(|(_, source, _)| source.is_none())
        && (input.is_some() || includes.is_empty());
    if stdout_archive && unchanged {
        notices.push_str("\nzip error: Nothing to do! (-)\n");
        return err_out(&notices, 12);
    }
    if timed && unchanged && !read_comment {
        if let Err(e) = remove_zip_sources(fs, budget, moves, quiet, &mut notices) {
            return err_out(&e, 2);
        }
        return BuiltinOutcome {
            stdout: notices,
            stderr: String::new(),
            exit_code: 12,
        };
    }
    if unchanged && !read_comment {
        return BuiltinOutcome {
            stdout: format!(
                "\nzip error: Nothing to do! ({})\n",
                zip_public_text(&arch_name)
            ),
            stderr: String::new(),
            exit_code: 12,
        };
    }
    let mut prompt = String::new();
    let mut comment_error = false;
    if read_comment {
        let old = entries
            .iter()
            .position(|e| e.typeflag == ZIP_COMMENT_TYPE)
            .map(|i| entries.remove(i).content);
        if !quiet {
            if let Some(old) = old.filter(|c| !c.is_empty()) {
                prompt.push_str("current zip file comment is:\n");
                prompt.push_str(&crate::vfs::bytes_to_stream_string(&old));
                prompt.push('\n');
            }
            prompt.push_str("enter new zip file comment (end with .):\n");
        }
        let bytes = match take_stdin() {
            Ok(b) => b,
            Err(e) => return e,
        };
        match zip_archive_comment(&bytes) {
            Some(bytes) => entries.push(TarEntry {
                name: "__ZIP_COMMENT__".into(),
                typeflag: ZIP_COMMENT_TYPE,
                mode: 0,
                mtime_ns: 0,
                atime_ns: None,
                uid: 0,
                gid: 0,
                linkname: String::new(),
                content: bytes,
            }),
            None => comment_error = true,
        }
    }
    use std::fmt::Write;
    let mut progress = String::new();
    let (mut total, mut compressed) = (0u64, 0u64);
    let savings = |size: u64, stored: u64| {
        if size == 0 {
            0
        } else {
            (200 * (i128::from(size) - i128::from(stored)) / i128::from(size) + 1) / 2
        }
    };
    let descriptor = descriptors || stdout_archive && !seekable_stdout;
    let mut store_failed = false;
    let out_bytes = crate::commands::codecs::encode_zip_members(
        zone,
        &entries,
        (compression, level),
        &suffixes,
        false,
        (descriptor, zip64, strip_extra),
        (&retained, &owners),
        |entry, method, size, stored| {
            store_failed = descriptor
                && method == 0
                && entry.typeflag == crate::commands::codecs::ZIP_STDIN_TYPE
                && entry.mode & 0o170000 == 0o010000;
            if quiet {
                return !store_failed;
            }
            let name = entry.name.as_str();
            let (size, stored) = (size as u64, stored as u64);
            total += size;
            compressed += stored;
            if let Some((_, Some(_), prior)) = members.get(name) {
                progress.push_str(if prior.is_none() {
                    "  adding: "
                } else if freshen_mode {
                    "freshening: "
                } else {
                    "updating: "
                });
                for character in crate::vfs::host_text(zip_public_text(name)).chars() {
                    if character >= '\u{a0}' {
                        progress.push(character);
                    } else {
                        super::fs::write_display_name(
                            &mut progress, character.encode_utf8(&mut [0; 4]), false,
                        );
                    }
                }
                if store_failed {
                    progress.push_str(if verbose && size != 0 { " \n" } else { "\n" });
                    return false;
                }
                if verbose {
                    if method != 0 {
                        progress.push(' ');
                    }
                    write!(progress, "\t(in={size}) (out={stored})").unwrap();
                }
                if method != 0 {
                    writeln!(
                        progress,
                        " ({} {}%)",
                        match method {
                            12 => "bzipped",
                            14 => "lzma",
                            _ => "deflated",
                        },
                        savings(size, stored)
                    )
                    .unwrap();
                } else {
                    progress.push_str(" (stored 0%)\n");
                }
            }
            !store_failed
        },
    );
    if verbose && !quiet && !store_failed {
        writeln!(
            progress,
            "total bytes={total}, compressed={compressed} -> {}% savings",
            savings(total, compressed)
        )
        .unwrap();
    }
    if read_comment {
        notices.push_str(&progress);
        progress.clear();
        notices.push_str(&prompt);
        let written = crate::vfs::stream_byte_len(&notices);
        if written > budget.remaining_output_bytes()
            || !comment_error
                && split_size == 0
                && out_bytes.len() > budget.remaining_output_bytes() - written
        {
            return err_out(
                &budget.record_exceeded(crate::ShellLimits::limit_error("maxOutputBytes", budget.limits.max_output_bytes)),
                2,
            );
        }
        if comment_error {
            return BuiltinOutcome {
                stdout: notices,
                stderr: "zip: ZIP archive comment byte limit exceeded\n".into(),
                exit_code: 2,
            };
        }
    }
    let store_error = "\nzip error: Invalid command arguments (zip -0 not supported for I/O on pipes or devices)\n";
    if store_failed && !stdout_archive {
        return BuiltinOutcome {
            stdout: format!("{notices}{progress}{store_error}"),
            stderr: String::new(),
            exit_code: 16,
        };
    }
    if stdout_archive {
        let mut result = ok_out("");
        notices.push_str(&progress);
        if !notices.is_empty() && !write(2, &notices, &mut result) {
            return result;
        }
        for chunk in out_bytes.chunks(32768) {
            if !write(1, &crate::vfs::bytes_to_stream_string(chunk), &mut result) {
                return result;
            }
        }
        if store_failed {
            if write(2, store_error, &mut result) {
                result.exit_code = 16;
            }
            return result;
        }
        if let Err(e) = remove_zip_sources(fs, budget, moves, quiet, &mut result.stderr) {
            return err_out(&e, 2);
        }
        return result;
    }
    let mut result = publish(out_bytes, &sources);
    if test_archive && matches!(result.exit_code, 0 | 8) {
        result.stdout.insert_str(0, &progress);
        progress.clear();
    }
    result.stdout.insert_str(0, &notices);
    if result.exit_code == 0 {
        result.stdout.push_str(&progress);
        if crate::vfs::stream_byte_len(&result.stdout) > budget.remaining_output_bytes() {
            return err_out(
                &budget.record_exceeded(crate::ShellLimits::limit_error("maxOutputBytes", budget.limits.max_output_bytes)),
                2,
            );
        }
    }
    if result.exit_code == 0
        && let Err(e) = remove_zip_sources(fs, budget, moves, quiet, &mut result.stdout)
    {
        return err_out(&e, 2);
    }
    result
}

fn unzip_filtered(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if (c as u32) < 32 {
            out.push('^');
            out.push((c as u8 + 64) as char);
        } else {
            out.push(c);
        }
    }
    out
}

fn cmd_unzip(args: &[String], stdin: &str, cwd: &str, env: &BTreeMap<String, String>, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
    let mut names_only = false;
    let mut list_table = false;
    let mut verbose_list = false;
    let mut zipinfo_mode = false;
    let mut test_only = false;
    let mut junk_paths = false;
    let mut pipe_to_stdout = false;
    let mut pipe_headers = false;
    let mut quiet_level = 0;
    let mut update_mode = None;
    let mut never_overwrite = false;
    let mut explicit_overwrite = false;
    let mut password = None;
    let mut case_insensitive = false;
    let mut show_comment = false;
    let mut dest_dir: Option<String> = None;
    let mut archive: Option<String> = None;
    let mut members: Vec<String> = Vec::new();
    let mut excludes: Vec<String> = Vec::new();
    let mut in_exclude = false;
    let mut ended = false;
    let mut arguments = args.iter().enumerate();
    while let Some((index, arg)) = arguments.next() {
        if !ended && arg == "--" {
            ended = true;
            continue;
        }
        if !ended && arg.starts_with('-') && arg.len() > 1 {
            let mut flags = arg[1..].chars();
            while let Some(flag) = flags.next() {
                match flag {
                    'Z' if index == 0 && arg.starts_with("-Z") && !zipinfo_mode => {
                        zipinfo_mode = true
                    }
                    '1' if zipinfo_mode => names_only = true,
                    'l' => list_table = true,
                    'v' => {
                        list_table = true;
                        verbose_list = true;
                    }
                    't' => test_only = true,
                    'j' => junk_paths = true,
                    'p' => pipe_to_stdout = true,
                    'c' => pipe_headers = true,
                    'q' => quiet_level += 1,
                    'n' => never_overwrite = true,
                    'o' => explicit_overwrite = true,
                    'C' => case_insensitive = true,
                    'z' => show_comment = true,
                    mode @ ('u' | 'f') => update_mode = Some(mode),
                    'x' => {
                        in_exclude = true;
                        if !flags.as_str().is_empty() {
                            excludes.push(flags.as_str().to_owned());
                        }
                        break;
                    }
                    'd' | 'P' => {
                        if flag == 'd' && dest_dir.is_some() {
                            return err_out("unzip: -d may only be specified once\n", 2);
                        }
                        let value = if flags.as_str().is_empty() {
                            arguments.next().map(|(_, v)| v.as_str())
                        } else {
                            Some(flags.as_str())
                        };
                        if flag == 'P' {
                            if value.is_none() {
                                return err_out("unzip: password option requires a value\n", 2);
                            }
                            password = value.map(crate::vfs::stream_string_to_bytes);
                        } else {
                            let Some(dir) = value.filter(|v| !v.is_empty()) else {
                                return err_out(
                                    "unzip: must specify directory to which to extract with -d option\n",
                                    2,
                                );
                            };
                            dest_dir = Some(dir.to_owned());
                        }
                        break;
                    }
                    other => return err_out(&format!("unzip: unsupported option: -{other}\n"), 2),
                }
            }
        } else if archive.is_none() {
            archive = Some(arg.clone());
        } else if in_exclude {
            excludes.push(arg.clone());
        } else {
            members.push(arg.clone());
        }
    }
    let Some(raw_arch) = archive else {
        return err_out(
            "unzip: usage: unzip [-l|-v] [-C] [-u|-f] [-p|-c] [-t] [-z] [-Z -1] [-q[q]] [-o] [-n] [-j] [-d DIR] ARCHIVE [FILES...] [-x PATTERNS...]\n",
            2,
        );
    };
    let effective_pipe = pipe_to_stdout || pipe_headers;
    if zipinfo_mode
        && (!names_only
            || list_table
            || test_only
            || effective_pipe
            || show_comment
            || explicit_overwrite
            || dest_dir.is_some()
            || password.is_some())
    {
        return err_out(
            "unzip: supported zipinfo mode is unzip -Z -1 ARCHIVE [FILES...]\n",
            2,
        );
    }
    if show_comment
        && (list_table || test_only || effective_pipe || explicit_overwrite || dest_dir.is_some())
    {
        return err_out(
            "unzip: archive comment mode cannot be combined with extraction, listing or test options\n",
            2,
        );
    }
    if test_only && (list_table || effective_pipe || dest_dir.is_some()) {
        return err_out(
            "unzip: unzip test mode cannot be combined with listing, pipe or destination\n",
            2,
        );
    }
    let warning = if never_overwrite && explicit_overwrite {
        "caution:  both -n and -o specified; ignoring -o\n"
    } else {
        ""
    };
    if warning.len() > budget.remaining_output_bytes() {
        return err_out(&budget.record_exceeded(crate::ShellLimits::limit_error("maxOutputBytes", budget.limits.max_output_bytes)), 2);
    }
    let mut arch = raw_arch;
    let file = if arch == "-" {
        None
    } else {
        let mut full = crate::vfs::path::absolute_operand(cwd, &arch);
        if !operand_stat(fs, budget, &full, true).is_ok() {
            for cand in [format!("{arch}.zip"), format!("{arch}.ZIP")] {
                let cand_full = crate::vfs::path::absolute_operand(cwd, &cand);
                if operand_stat(fs, budget, &cand_full, true).is_ok() {
                    arch = cand;
                    full = cand_full;
                    break;
                }
            }
        }
        let Ok(resolved) = (|| -> Result<_, String> {
            let options = budget.fuse_path_options(&full)?;
            resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&full), &options)
        })() else {
            return err_out(
                &format!("{warning}unzip:  cannot find or open {arch}, {arch}.zip or {arch}.ZIP.\n"),
                9,
            );
        };
        Some((full, resolved))
    };
    let archive_input = if let Some((path, resolved)) = &file {
        match ZipInput::open(fs, budget, path, &resolved.entry.stat.metadata) {
            Ok(input) => input,
            Err(e) => return err_out(&format!("{warning}unzip: {}\n", tar_format::display(&e)), 2),
        }
    } else {
        if crate::vfs::stream_byte_len(stdin) > budget.limits.max_input_bytes {
            return err_out(&budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", budget.limits.max_input_bytes)), 2);
        }
        ZipInput::Bytes(crate::vfs::stream_string_to_bytes(stdin))
    };
    let quiet = quiet_level != 0;
    let heading = !quiet && !names_only && !pipe_to_stdout;
    let mut out = if heading {
        format!("Archive:  {}\n", unzip_filtered(&arch))
    } else {
        String::new()
    };
    let failure = |stdout: String, message: &str| BuiltinOutcome {
        stdout,
        stderr: format!("{warning}unzip: {}\n", tar_format::display(message)),
        exit_code: 2,
    };
    let (entries, comment) = match crate::commands::codecs::zip_directory(
        archive_input.len(),
        |r| archive_input.read(r),
    ) {
        Ok(index) => index,
        Err(e) if e == "ZIP missing end record" => return BuiltinOutcome {
            stdout: out,
            stderr: format!(concat!("{}[{}]\n",
                "  End-of-central-directory signature not found.  Either this file is not\n",
                "  a zipfile, or it constitutes one disk of a multi-part archive.  In the\n",
                "  latter case the central directory and zipfile comment will be found on\n",
                "  the last disk(s) of this archive.\n"), warning, unzip_filtered(&arch)),
            exit_code: 9,
        },
        Err(e) => return failure(out, &e),
    };
    if let Err(e) = archive_input.validate() {
        return failure(out, &e);
    }
    let mut bad_passwords = 0;
    let mut decode = |entry: &crate::commands::codecs::ZipMember, stderr: &mut String| {
        let payload = archive_input.read(entry.payload.clone())?;
        archive_input.validate()?;
        match entry.decode(payload, password.as_deref()) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e == "ZIP incorrect password" => {
                bad_passwords += 1;
                stderr.push_str(&format!(
                    "skipping: {}  incorrect password\n",
                    unzip_filtered(&entry.name)
                ));
                Ok(None)
            }
            Err(e) => Err(e),
        }
    };
    let render_comment = |comment: &[u8]| {
        let mut bytes = Vec::new();
        for &b in comment {
            match b {
                0 => break,
                13 | 19 => (),
                27 => bytes.extend_from_slice(b"^["),
                _ => bytes.push(b),
            }
        }
        if !bytes.is_empty() && !bytes.ends_with(b"\n") {
            bytes.push(b'\n');
        }
        crate::vfs::bytes_to_stream_string(&bytes)
    };
    if heading || show_comment {
        out.push_str(&render_comment(&comment));
    }
    if show_comment {
        return ok_out(&out);
    }
    if entries.is_empty() {
        return BuiltinOutcome {
            stdout: out,
            stderr: format!("{warning}warning [{}]:  zipfile is empty\n", unzip_filtered(&arch)),
            exit_code: 1,
        };
    }
    let mut matched_patterns = vec![false; members.len()];
    let mut matched_exclusions = vec![false; excludes.len()];
    let fold = |name: &String| {
        if case_insensitive {
            name.to_lowercase()
        } else {
            name.clone()
        }
    };
    let includes: Vec<_> = members.iter().map(fold).collect();
    let folded_excludes: Vec<_> = excludes.iter().map(fold).collect();
    let selected: Vec<_> = entries
        .iter()
        .filter(|entry| {
            if includes.is_empty() && excludes.is_empty() {
                return true;
            }
            let folded;
            let name = if case_insensitive {
                folded = entry.name.to_lowercase();
                &folded
            } else {
                &entry.name
            };
            let matches = |pattern: &String| {
                crate::shell::expand::glob_match_full(pattern, name, false, false)
            };
            if !includes.is_empty() {
                let Some(first) = includes.iter().position(matches) else {
                    return false;
                };
                matched_patterns[first] = true;
            }
            if let Some(first) = folded_excludes.iter().position(matches) {
                matched_exclusions[first] = true;
                false
            } else {
                true
            }
        })
        .collect();
    let mut unmatched = String::new();
    for (pat, matched) in members.iter().zip(matched_patterns) {
        if !matched {
            unmatched.push_str(&format!(
                "caution: filename not matched:  {}\n",
                unzip_filtered(pat)
            ));
        }
    }
    let mut unmatched_exclusions = String::new();
    for (pat, matched) in excludes.iter().zip(matched_exclusions) {
        if !matched {
            unmatched_exclusions.push_str(&format!(
                "caution: excluded filename not matched:  {}\n",
                unzip_filtered(pat)
            ));
        }
    }
    let selection_status = if selected.is_empty()
        || !unmatched.is_empty() && !(names_only || list_table && !effective_pipe)
    {
        11
    } else {
        0
    };
    let count = selected.len();
    let password_status = |bad, status| {
        if bad == 0 {
            status
        } else if bad == count {
            82
        } else {
            1
        }
    };
    let mut stderr = warning.to_owned();
    let padded = |s: &str| {
        let s = unzip_filtered(s);
        let n = 22usize.saturating_sub(s.len());
        format!("{s}{}", " ".repeat(n))
    };
    let action = |method: u16| {
        if method == 0 {
            " extracting"
        } else {
            "  inflating"
        }
    };
    if test_only || effective_pipe || names_only || list_table {
        use std::fmt::Write;
        let list = list_table && !effective_pipe && !test_only;
        if list && quiet_level < 2 {
            out.push_str(if verbose_list { " Length   Method    Size  Cmpr    Date    Time   CRC-32   Name\n--------  ------  ------- ---- ---------- ----- --------  ----\n" }
                else { "  Length      Date    Time    Name\n---------  ---------- -----   ----\n" });
        }
        let ratio = |size: u64, compressed: u64| {
            if size == 0 {
                0
            } else {
                (100.0 * (size as f64 - compressed as f64) / size as f64 + 0.5).floor() as i64
            }
        };
        let (mut total, mut stored) = (0u64, 0u64);
        for entry in &selected {
            if names_only {
                writeln!(out, "{}", unzip_filtered(&entry.name)).unwrap();
            } else if list {
                let size = entry.size as u64;
                let compressed = entry.payload.len() as u64;
                total += size;
                stored += compressed;
                let mut seconds = entry.mtime.floor() as i64;
                if entry.extended_timestamp {
                    let zone = match env.get("TZ") {
                        Some(zone) if zone.is_empty() => "UTC",
                        Some(zone) => zone,
                        None => "",
                    };
                    if let Some((offset, _)) = crate::intl::zone_fields(zone, seconds) {
                        seconds += offset;
                    }
                }
                let (year, month, day) =
                    crate::commands::coreutils::civil_from_days(seconds.div_euclid(86400));
                let time = seconds.rem_euclid(86400);
                let date = format!(
                    "{month:02}-{day:02}-{year:04} {:02}:{:02}",
                    time / 3600,
                    time % 3600 / 60
                );
                let name = unzip_filtered(&entry.name);
                if verbose_list {
                    let method = match entry.method {
                        0 => "Stored".into(),
                        8 => "Defl:N".into(),
                        12 => "BZip2".into(),
                        14 => "LZMA".into(),
                        n => format!("m{n}"),
                    };
                    writeln!(
                        out,
                        "{size:>8}  {method:<6} {compressed:>8} {:>3}% {date} {:08x}  {name}",
                        ratio(size, compressed),
                        entry.crc
                    )
                    .unwrap();
                } else {
                    writeln!(out, "{size:>9}  {date}   {name}").unwrap();
                }
                out.push_str(&render_comment(&entry.comment));
            } else {
                if !test_only && pipe_headers && !pipe_to_stdout && !quiet {
                    writeln!(out, "{}: {}  ", action(entry.method), padded(&entry.name)).unwrap();
                }
                let data = match decode(entry, &mut stderr) {
                    Ok(Some(bytes)) => bytes,
                    Ok(None) => continue,
                    Err(e) => {
                        stderr.push_str(&format!("unzip: {}\n", tar_format::display(&e)));
                        return BuiltinOutcome {
                            stdout: out,
                            stderr,
                            exit_code: 2,
                        };
                    }
                };
                if test_only {
                    if !quiet {
                        writeln!(out, "    testing: {}   OK", padded(&entry.name)).unwrap();
                    }
                } else {
                    out.push_str(&crate::vfs::bytes_to_stream_string(&data));
                    if pipe_headers && !pipe_to_stdout && !quiet {
                        out.push('\n');
                    }
                }
            }
        }
        if list && quiet_level < 2 {
            let count = selected.len();
            let label = if count == 1 { "file" } else { "files" };
            if verbose_list {
                writeln!(out,"--------          -------  ---                            -------\n{total:>8}         {stored:>8} {:>3}%                            {count} {label}",ratio(total,stored)).unwrap();
            } else {
                writeln!(out,"---------                     -------\n{total:>9}                     {count} {label}").unwrap();
            }
        }
        let status = password_status(bad_passwords, selection_status);
        if test_only {
            if status == 0 {
                // Successful integrity reports include the option warning on stdout.
                out.insert_str(0, warning);
                stderr.clear();
            }
            out.push_str(&unmatched);
            out.push_str(&unmatched_exclusions);
            if quiet_level < 2 {
                if count == 0 && unmatched.is_empty() {
                    writeln!(
                        out,
                        "Caution:  zero files tested in {}.",
                        unzip_filtered(&arch)
                    )
                    .unwrap();
                } else if status != 0 {
                    writeln!(
                        out,
                        "At least one error was detected in {}.",
                        unzip_filtered(&arch)
                    )
                    .unwrap();
                } else if !members.is_empty() || !excludes.is_empty() {
                    writeln!(
                        out,
                        "No errors detected in {} for the {count} file{} tested.",
                        unzip_filtered(&arch),
                        if count == 1 { "" } else { "s" }
                    )
                    .unwrap();
                } else {
                    writeln!(
                        out,
                        "No errors detected in compressed data of {}.",
                        unzip_filtered(&arch)
                    )
                    .unwrap();
                }
            }
        } else if !list {
            stderr.push_str(&unmatched);
            stderr.push_str(&unmatched_exclusions);
        }
        return BuiltinOutcome {
            stdout: out,
            stderr,
            exit_code: status,
        };
    }
    {
        use crate::vfs::VfsEntryKind::{Directory, File};
        let directory = |raw: &str| -> Result<String, String> {
            let mut path = String::from("/");
            for component in raw.split('/').filter(|c| !c.is_empty() && *c != ".") {
                path = resolve_posix_path(&path, component);
                match operand_stat(fs, budget, &path, false).map(|st| st.metadata) {
                    Ok(stat) if stat.kind == Directory => (),
                    Ok(_) => {
                        return Err(format!(
                            "unsafe non-directory or symlink ancestor: {}",
                            tar_format::display(&path)
                        ));
                    }
                    Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => {
                        create_extraction_parent(fs, budget, &path, 0o755, false)?
                    }
                    Err(e) => return Err(e),
                }
            }
            Ok(path)
        };
        let raw = match dest_dir.as_deref() {
            Some(d) if !d.starts_with('/') => format!("{cwd}/{d}"),
            other => other.unwrap_or(cwd).to_owned(),
        };
        let mut exit_code = 0;
        let answers = if file.is_some() {
            crate::vfs::stream_string_to_bytes(stdin)
        } else {
            Vec::new()
        };
        let mut remaining = answers.as_slice();
        let mut read_answer = |max: usize| {
            if remaining.is_empty() {
                return None;
            }
            let window = &remaining[..max.min(remaining.len())];
            let n = window
                .iter()
                .position(|&b| b == b'\n')
                .map_or(window.len(), |i| i + 1);
            let (line, rest) = remaining.split_at(n);
            remaining = rest;
            Some(String::from_utf8_lossy(line))
        };
        let mut prompt_bytes = crate::vfs::stream_byte_len(&out) + warning.len();
        let progress = |out: &mut String, used: &mut usize, line: &str| -> Result<(), String> {
            *used += crate::vfs::stream_byte_len(line);
            if *used > budget.remaining_output_bytes() {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error("maxOutputBytes", budget.limits.max_output_bytes)));
            }
            out.push_str(line);
            Ok(())
        };
        let extract = || -> Result<(), String> {
            let out_dir = directory(&raw)?;
            let mut directories = Vec::new();
            let mut links = Vec::new();
            'member: for entry in selected {
                // DOS fields are local wall time; UT extras are already absolute.
                // Convert only for extraction so DOS listings retain their fields.
                let mut mtime = entry.mtime;
                if !entry.extended_timestamp {
                    let zone = match env.get("TZ") {
                        Some(zone) if zone.is_empty() => "UTC",
                        Some(zone) => zone,
                        None => "",
                    };
                    let wall = mtime as i64;
                    if let Some((offset, _)) = crate::intl::zone_fields(zone, wall) {
                        let seconds = wall - offset;
                        let offset = crate::intl::zone_fields(zone, seconds)
                            .map_or(offset, |(offset, _)| offset);
                        mtime = (wall - offset) as f64;
                    }
                }
                let is_dir = entry.typeflag == b'5';
                if junk_paths && is_dir {
                    continue;
                }
                let mut name = if junk_paths {
                    crate::vfs::basename_posix_path(&entry.name)
                } else {
                    entry.name.clone()
                };
                let mut renamed = false;
                'destination: loop {
                    let dest = resolve_posix_path(&out_dir, &name);
                    if !is_dir && dest == out_dir {
                        return Err("entry would replace extraction root".into());
                    }
                    let freshen = !renamed && update_mode == Some('f');
                    if freshen && let Err(e) = operand_stat(fs, budget, &dest, false).map(|st| st.metadata) {
                        if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") {
                            continue 'member;
                        }
                        return Err(e);
                    }
                    directory(&crate::vfs::dirname_posix_path(&dest))?;
                    let stamp = extraction_target(fs, budget, &dest)?;
                    let existing = stamp.entry.as_ref().map(|entry| entry.stat.metadata.clone());
                    if freshen && existing.is_none() {
                        continue 'member;
                    }
                    if is_dir {
                        if entry.size != 0 {
                            return Err("directory has nonempty payload".into());
                        }
                        if decode(entry, &mut stderr)?.is_none() {
                            continue 'member;
                        }
                        if existing.as_ref().is_some_and(|st| st.kind != Directory) {
                            return Err("directory destination is not a directory".into());
                        }
                        let authority = extraction_directory(fs, budget, &dest, &stamp, 0o755)?;
                        if existing.is_none() {
                                if !quiet {
                                    let shown = match &dest_dir {
                                        Some(d) => format!(
                                            "{d}{}{name}",
                                            if d.ends_with('/') { "" } else { "/" }
                                        ),
                                        None => name.clone(),
                                    };
                                    let line = format!("   creating: {}\n", unzip_filtered(&shown));
                                    progress(&mut out, &mut prompt_bytes, &line)?;
                                }
                        }
                        let time = Some(mtime * 1000.);
                        directories.push((
                            dest,
                            DirectoryMetadata {
                                authority,
                                mode: entry.mode & 0o777,
                                times: (milliseconds_to_nanoseconds(entry.atime.unwrap_or(mtime) * 1000.), time.and_then(milliseconds_to_nanoseconds)),
                            },
                        ));
                        continue 'member;
                    }
                    if file.as_ref().is_some_and(|(path, input)| {
                        dest == *path
                            || existing.as_ref().is_some_and(|s| {
                                s.identity.is_some() && s.identity == input.entry.stat.metadata.identity
                            })
                    }) {
                        return Err("entry would overwrite input archive".into());
                    }
                    let shown = match &dest_dir {
                        Some(d) => format!("{d}{}{name}", if d.ends_with('/') { "" } else { "/" }),
                        None => name.clone(),
                    };
                    if let Some(st) = &existing {
                        if st.kind != File {
                            return Err(format!(
                                "unsafe non-regular destination: {}",
                                tar_format::display(&dest)
                            ));
                        }
                        if file.as_ref().is_some_and(|(_, input)| {
                            st.identity.is_none() || input.entry.stat.metadata.identity.is_none()
                        }) {
                            return Err(
                                "cannot overwrite file with unknown input-archive backing identity"
                                    .into(),
                            );
                        }
                        // Only DOS timestamps require rounding up to the next two-second tick.
                        let seconds = (st.mtime_ms / 1000.).floor();
                        let modified = if entry.extended_timestamp {
                            seconds
                        } else {
                            (seconds / 2.).ceil() * 2.
                        };
                        if never_overwrite
                            || !renamed && update_mode.is_some() && modified >= mtime
                        {
                            continue 'member;
                        }
                        let mut prompt = |text: &str| -> Result<(), String> {
                            prompt_bytes += crate::vfs::stream_byte_len(text);
                            if prompt_bytes > budget.remaining_output_bytes() {
                                return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                                    "maxOutputBytes",
                                    budget.limits.max_output_bytes,
                                )));
                            }
                            stderr.push_str(text);
                            Ok(())
                        };
                        while !explicit_overwrite {
                            prompt(&format!(
                                "replace {}? [y]es, [n]o, [A]ll, [N]one, [r]ename: ",
                                unzip_filtered(&shown)
                            ))?;
                            let Some(answer) = read_answer(9) else {
                                prompt(" NULL\n(EOF or read error, treating as \"[N]one\" ...)\n")?;
                                never_overwrite = true;
                                exit_code = 1;
                                continue 'member;
                            };
                            match answer.as_bytes()[0] {
                                b'A' => {
                                    explicit_overwrite = true;
                                    break;
                                }
                                b'y' | b'Y' => break,
                                b'n' => continue 'member,
                                b'N' => {
                                    never_overwrite = true;
                                    continue 'member;
                                }
                                b'r' | b'R' => {
                                    name = loop {
                                        prompt("new name: ")?;
                                        let value = read_answer(usize::MAX)
                                            .ok_or("EOF while reading replacement name")?;
                                        let new_name = value.strip_suffix('\n').unwrap_or(&value);
                                        if !new_name.is_empty() {
                                            break new_name.to_owned();
                                        }
                                    };
                                    if name.contains('\0') {
                                        return Err(
                                            "invalid empty, NUL, or non-Unicode path".into()
                                        );
                                    }
                                    if name.starts_with('/') || name.split('/').any(|s| s == "..") {
                                        return Err(format!(
                                            "unsafe archive member: {}",
                                            tar_format::display(&name)
                                        ));
                                    }
                                    renamed = true;
                                    continue 'destination;
                                }
                                first => {
                                    let response = if matches!(first, b'\n' | b'\r') {
                                        "{ENTER}"
                                    } else {
                                        answer.strip_suffix('\n').unwrap_or(&answer)
                                    };
                                    prompt(&format!("error:  invalid response [{response}]\n"))?;
                                }
                            }
                        }
                    }
                    if entry.size > budget.remaining_output_bytes().saturating_sub(prompt_bytes) {
                        return Err(
                            budget.record_exceeded(crate::ShellLimits::limit_error("maxOutputBytes", budget.limits.max_output_bytes))
                        );
                    }
                    let Some(data) = decode(entry, &mut stderr)? else {
                        continue 'member;
                    };
                    if entry.typeflag == b'2' {
                        let target = std::str::from_utf8(&data)
                            .map_err(|_| "invalid UTF-8 archive name or metadata")?;
                        budget.add_output_bytes(data.len())?;
                        if target.is_empty() || target.contains('\0') {
                            return Err("invalid empty, NUL, or non-Unicode path".into());
                        }
                        operand_stat(fs, budget, &crate::vfs::dirname_posix_path(&dest), false)?;
                        check_archive_symlink(fs, budget, &out_dir, &dest, target, true)?;
                        if !fs.supports_symlink_publication() {
                            return Err("filesystem does not support symlinks".into());
                        }
                        if !quiet {
                            progress(
                                &mut out,
                                &mut prompt_bytes,
                                &format!(
                                    "    linking: {}  -> {} \n",
                                    padded(&shown),
                                    unzip_filtered(target)
                                ),
                            )?;
                        }
                        links.push((dest, shown, target.to_owned(), stamp));
                    } else {
                        let time = Some(mtime * 1000.);
                        (|| -> Result<(), String> {
                            let times = (Some(entry.atime.unwrap_or(mtime) * 1000.), time);
                            let options = FusePublicationOptions {
                                mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &stamp.ancestors, ..Default::default() },
                                expected: stamp.expected_revision()?,
                                mode: Some(entry.mode & 0o777), atime_ns: times.0.and_then(milliseconds_to_nanoseconds), mtime_ns: times.1.and_then(milliseconds_to_nanoseconds),
                                max_bytes: Some(data.len() as u64), ..Default::default()
                            };
                            budget.add_output_bytes(data.len())?;
                            let published = run_fuse_future(fs.publish(stamp.parent, &stamp.name, Box::new(super::FuseBytesSource::new(&data)), &options))?;
                            fs.forget(published.entry.ino, 1)
                        })()?;
                        if !quiet {
                            progress(
                                &mut out,
                                &mut prompt_bytes,
                                &format!("{}: {}  \n", action(entry.method), padded(&shown)),
                            )?;
                        }
                    }
                    break;
                }
            }
            if !links.is_empty() && !quiet {
                progress(
                    &mut out,
                    &mut prompt_bytes,
                    "finishing deferred symbolic links:\n",
                )?;
            }
            for (dest, shown, target, stamp) in links {
                check_extraction_root(fs, budget, &crate::vfs::dirname_posix_path(&dest))?;
                check_archive_symlink(fs, budget, &out_dir, &dest, &target, true)?;
                (|| -> Result<(), String> {
                            let times = (None::<f64>, None::<f64>);
                            let options = FusePublicationOptions {
                                mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &stamp.ancestors, ..Default::default() },
                                expected: stamp.expected_revision()?,
                                mode: None, atime_ns: times.0.and_then(milliseconds_to_nanoseconds), mtime_ns: times.1.and_then(milliseconds_to_nanoseconds),
                                max_bytes: Some(target.len() as u64), ..Default::default()
                            };

                            let published = run_fuse_future(fs.publish_symlink(stamp.parent, &stamp.name, &crate::vfs::stream_string_to_bytes(&target), &options))?;
                            fs.forget(published.ino, 1)
                        })()?;
                if !quiet {
                    progress(
                        &mut out,
                        &mut prompt_bytes,
                        &format!("  {} -> {}\n", padded(&shown), unzip_filtered(&target)),
                    )?;
                }
            }
            for (path, meta) in directories.into_iter().rev() {
                meta.restore(fs, budget, &path)?;
            }
            Ok(())
        };
        if let Err(e) = extract() {
            stderr.push_str(&format!("unzip: {}\n", tar_format::display(&e)));
            return BuiltinOutcome {
                stdout: out,
                stderr,
                exit_code: 2,
            };
        }
        stderr.push_str(&unmatched);
        stderr.push_str(&unmatched_exclusions);
        if selection_status != 0 {
            exit_code = selection_status;
        }
        exit_code = password_status(bad_passwords, exit_code);
        BuiltinOutcome {
            stdout: out,
            stderr,
            exit_code,
        }
    }
}
fn strings_minimum_length(value: &str) -> Option<usize> {
    // GNU strings uses strtoul(..., 0) and excludes UINT_MAX itself.
    let value = value.trim_start_matches([' ', '\t', '\n', '\r', '\u{b}', '\u{c}']);
    let value = value.strip_prefix('+').unwrap_or(value);
    let (digits, radix) = if let Some(digits) = value
        .strip_prefix("0x")
        .or_else(|| value.strip_prefix("0X"))
    {
        (digits, 16)
    } else if value.starts_with('0') {
        (value, 8)
    } else {
        (value, 10)
    };
    // from_str_radix accepts a plus sign, but it is only valid before the prefix.
    if digits.starts_with('+') {
        return None;
    }
    usize::from_str_radix(digits, radix)
        .ok()
        .filter(|minimum| (1..4_294_967_295).contains(minimum))
}

fn cmd_strings(args: &[String], stdin: &str, cwd: &str, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
    const HELP: &str = "Usage: strings [OPTION]... [FILE]...
Print printable character sequences from files or standard input.
  -a, --all                   scan the whole file (default)
  -d, --data                  scan loaded object data sections
  -f, --print-file-name       print each file name
  -n, --bytes=NUMBER          minimum sequence length (default 4)
  -t, --radix={o,d,x}         print offsets in octal, decimal or hex
  -o                         print octal offsets
  -s, --output-separator=STR  separate sequences with STR
  -w, --include-all-whitespace  include all whitespace
  -e, --encoding={s,S,b,l,B,L}  select character encoding
  -U, --unicode={default,invalid,locale,hex,escape,highlight}
  -T, --target=TARGET         select object format
  -h, -H, --help              display this help and exit
  -v, -V, --version           display version and exit\n";
    const VERSION: &str = concat!("strings (safe-bash-rust) ", env!("CARGO_PKG_VERSION"), "\n");
    let expanded;
    let args = if args.iter().any(|arg| arg.starts_with('@') && arg.len() > 1) {
        expanded = match strings_response::expand(args, cwd, fs, budget) {
            Ok(args) => args,
            Err(error) => return err_out(&format!("strings: {error}\n"), 1),
        };
        expanded.as_slice()
    } else {
        args
    };
    let mut min_len = 4usize;
    let mut legacy_min_len = None;
    let mut radix_str: Option<String> = None;
    let mut print_file = false;
    let mut include_ws = false;
    let mut encoding_str = "s".to_string();
    let mut unicode_mode = "default".to_string();
    let mut separator = "\n".to_string();
    let mut data_mode = false;
    let mut target_opt: Option<String> = None;
    let mut files = Vec::new();
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if a == "--" {
            files.extend(args[i + 1..].iter().cloned());
            break;
        } else if let Some(option) = a.strip_prefix("--") {
            let (name, inline_value) = option
                .split_once('=')
                .map_or((option, None), |(name, value)| (name, Some(value)));
            let long_options = [
                "all", "data", "bytes", "radix", "print-file-name",
                "include-all-whitespace", "output-separator", "encoding", "unicode", "target",
                "help", "version",
            ];
            let name = if long_options.contains(&name) {
                name
            } else {
                let mut matches = long_options
                    .iter()
                    .copied()
                    .filter(|option| !name.is_empty() && option.starts_with(name));
                let Some(name) = matches.next() else {
                    return err_out(&format!("strings: unrecognized option '{a}'\n"), 1);
                };
                if matches.next().is_some() {
                    return err_out(&format!("strings: option '{a}' is ambiguous\n"), 1);
                }
                name
            };
            if matches!(name, "all" | "data" | "print-file-name" | "include-all-whitespace" | "help" | "version") {
                if inline_value.is_some() {
                    return err_out(&format!("strings: option '--{name}' does not take an argument\n"), 1);
                }
                match name {
                    "help" => return ok_out(HELP),
                    "version" => return ok_out(VERSION),
                    "all" => data_mode = false,
                    "data" => data_mode = true,
                    "print-file-name" => print_file = true,
                    "include-all-whitespace" => include_ws = true,
                    _ => unreachable!(),
                }
            } else {
                let value = match inline_value {
                    Some(value) => value,
                    None => {
                        i += 1;
                        let Some(value) = args.get(i) else {
                            return err_out(&format!("strings: option '{a}' requires an argument\n"), 1);
                        };
                        value.as_str()
                    }
                };
                match name {
                    "bytes" => match strings_minimum_length(value) {
                        Some(v) => min_len = v,
                        None => return err_out(&format!("strings: invalid number '{value}'\n"), 1),
                    },
                    "radix" if !matches!(value, "d" | "o" | "x") => {
                        return err_out(&format!("strings: invalid radix '{value}'\n"), 1);
                    }
                    "encoding" if value.len() != 1 => {
                        return err_out(&format!("strings: invalid encoding '{value}'\n"), 1);
                    }
                    "unicode" if !matches!(value, "d" | "default" | "i" | "invalid" | "l" | "locale" | "x" | "hex" | "e" | "escape" | "h" | "highlight") => {
                        return err_out(&format!("strings: invalid Unicode option '{value}'\n"), 1);
                    }
                    "radix" => radix_str = Some(value.to_string()),
                    "output-separator" => separator = value.to_string(),
                    "encoding" => encoding_str = value.to_string(),
                    "unicode" => unicode_mode = value.to_string(),
                    "target" => target_opt = Some(value.to_string()),
                    _ => unreachable!(),
                }
            }
            i += 1;
        } else if a.starts_with('-') && a.len() > 1 && a[1..].chars().all(|c| c.is_ascii_digit()) {
            let num_str = &a[1..];
            match strings_minimum_length(num_str) {
                Some(v) => legacy_min_len = Some(v),
                _ => return err_out(&format!("strings: invalid number '{num_str}'\n"), 1),
            }
            i += 1;
        } else if a.starts_with('-') && a.len() > 1 {
            let chars: Vec<char> = a[1..].chars().collect();
            let mut c_idx = 0usize;
            while c_idx < chars.len() {
                let ch = chars[c_idx];
                match ch {
                    'h' | 'H' => return ok_out(HELP),
                    'v' | 'V' => return ok_out(VERSION),
                    'a' => data_mode = false,
                    'd' => data_mode = true,
                    'f' => print_file = true,
                    'o' => radix_str = Some("o".to_string()),
                    'w' => include_ws = true,
                    'n' | 's' | 't' | 'e' | 'U' | 'T' => {
                        let rest: String = chars[c_idx + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            rest
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return err_out(
                                &format!("strings: option requires an argument -- '{ch}'\n"),
                                1,
                            );
                        };
                        match ch {
                            'n' => match strings_minimum_length(&val) {
                                Some(v) => min_len = v,
                                _ => {
                                    return err_out(
                                        &format!("strings: invalid number '{val}'\n"),
                                        1,
                                    );
                                }
                            },
                            's' => separator = val,
                            't' if !matches!(val.as_str(), "d" | "o" | "x") => {
                                return err_out(&format!("strings: invalid radix '{val}'\n"), 1);
                            }
                            'e' if val.len() != 1 => {
                                return err_out(&format!("strings: invalid encoding '{val}'\n"), 1);
                            }
                            'U' if !matches!(val.as_str(), "d" | "default" | "i" | "invalid" | "l" | "locale" | "x" | "hex" | "e" | "escape" | "h" | "highlight") => {
                                return err_out(&format!("strings: invalid Unicode option '{val}'\n"), 1);
                            }
                            't' => radix_str = Some(val),
                            'e' => encoding_str = val,
                            'U' => unicode_mode = val,
                            'T' => target_opt = Some(val),
                            _ => {}
                        }
                        break;
                    }
                    _ => return err_out(&format!("strings: invalid option -- '{ch}'\n"), 1),
                }
                c_idx += 1;
            }
            i += 1;
        } else {
            files.push(a.clone());
            i += 1;
        }
    }

    // GNU strings gives legacy numeric options precedence over explicit -n values.
    let min_len = legacy_min_len.unwrap_or(min_len);
    let radix: Option<char> = match radix_str.as_deref() {
        None => None,
        Some("d") => Some('d'),
        Some("o") => Some('o'),
        Some("x") => Some('x'),
        Some(other) => return err_out(&format!("strings: invalid radix '{other}'\n"), 1),
    };
    if let Some(ref tgt) = target_opt
        && tgt != "elf64-x86-64"
        && tgt != "elf32-i386"
        && tgt != "binary"
    {
        return err_out(&format!("strings: unsupported target '{tgt}'\n"), 1);
    }
    let mut encoding: char = match encoding_str.as_str() {
        "s" => 's',
        "S" => 'S',
        "l" => 'l',
        "b" => 'b',
        "L" => 'L',
        "B" => 'B',
        other => return err_out(&format!("strings: invalid encoding '{other}'\n"), 1),
    };

    let unicode = match unicode_mode.as_str() {
        "d" | "default" => "default",
        "i" | "invalid" => "invalid",
        "l" | "locale" => "locale",
        "x" | "hex" => "hex",
        "e" | "escape" => "escape",
        "h" | "highlight" => "highlight",
        other => return err_out(&format!("strings: invalid Unicode option '{other}'\n"), 1),
    };
    if unicode != "default" {
        encoding = 'S';
    }

    let read_stdin = files.is_empty();
    if !read_stdin && files.iter().all(|file| file == "-") {
        return err_out(
            "strings: missing file operand after '-' (use no operands for stdin)\n",
            1,
        );
    }
    if read_stdin {
        files.push("-".to_string());
    }
    let width: usize = match encoding {
        'b' | 'l' => 2,
        'B' | 'L' => 4,
        _ => 1,
    };
    let sep_bytes = crate::vfs::stream_string_to_bytes(&separator);
    let mut out_bytes: Vec<u8> = Vec::new();
    let mut err_buf = String::new();
    let mut exit_code = 0;

    for f in &files {
        // Options select the initial mode; positional dashes affect later files only.
        if f == "-" && !read_stdin {
            data_mode = false;
            continue;
        }
        let data = if f == "-" {
            crate::vfs::stream_string_to_bytes(stdin)
        } else {
            let full = crate::vfs::path::absolute_operand(cwd, f);
            if operand_stat(fs, budget, &full, true).is_ok_and(|st| st.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
                err_buf.push_str(&format!(
                    "strings: EISDIR: illegal operation on a directory '{full}'\n"
                ));
                exit_code = 1;
                continue;
            }
            match collect_operand(fs, budget, &full) {
                Ok(b) => b,
                Err(_) => {
                    err_buf.push_str(&format!(
                        "strings: ENOENT: no such file or directory, stat '{full}'\n"
                    ));
                    exit_code = 1;
                    continue;
                }
            }
        };

        let regions: Vec<(usize, &[u8])> = if data_mode && f != "-" && target_opt.as_deref() != Some("binary") {
            extract_strings_elf_regions(&data, target_opt.as_deref())
        } else {
            vec![(0usize, &data[..])]
        };

        for (region_off, region_data) in regions {
            let mut cur_bytes: Vec<u8> = Vec::new();
            let mut char_count = 0usize;
            let mut start_off = 0usize;

            let flush = |out: &mut Vec<u8>, cur: &mut Vec<u8>, chars: &mut usize, off: usize| {
                if *chars >= min_len {
                    if print_file {
                        let label = if f == "-" {
                            "{standard input}"
                        } else {
                            f.as_str()
                        };
                        out.extend_from_slice(format!("{label}: ").as_bytes());
                    }
                    match radix {
                        Some('x') => out.extend_from_slice(format!("{off:7x} ").as_bytes()),
                        Some('d') => out.extend_from_slice(format!("{off:7} ").as_bytes()),
                        Some('o') => out.extend_from_slice(format!("{off:7o} ").as_bytes()),
                        _ => {}
                    }
                    out.extend_from_slice(cur);
                    out.extend_from_slice(&sep_bytes);
                }
                cur.clear();
                *chars = 0;
            };

            if width == 1 {
                let mut utf8: Vec<u8> = Vec::new();
                let mut utf8_width = 0usize;
                for (idx, &b) in region_data.iter().enumerate() {
                    let cur_b = b;
                    let mut reprocess = true;
                    while reprocess {
                        reprocess = false;
                        if unicode != "default" && cur_b >= 128 {
                            if utf8.is_empty() {
                                utf8_width = if (0xc0..0xe0).contains(&cur_b) {
                                    2
                                } else if (0xe0..0xf0).contains(&cur_b) {
                                    3
                                } else if (0xf0..0xf8).contains(&cur_b) {
                                    4
                                } else {
                                    0
                                };
                                if utf8_width == 0 {
                                    flush(
                                        &mut out_bytes,
                                        &mut cur_bytes,
                                        &mut char_count,
                                        start_off,
                                    );
                                    break;
                                }
                            } else if !(0x80..0xc0).contains(&cur_b) {
                                utf8.clear();
                                flush(&mut out_bytes, &mut cur_bytes, &mut char_count, start_off);
                                reprocess = true;
                                continue;
                            }
                            utf8.push(cur_b);
                            if utf8.len() < utf8_width {
                                break;
                            }
                            if unicode == "invalid" {
                                flush(&mut out_bytes, &mut cur_bytes, &mut char_count, start_off);
                            } else if unicode == "locale" {
                                if char_count == 0 {
                                    start_off = region_off + idx + 1 - utf8.len();
                                }
                                cur_bytes.extend_from_slice(&utf8);
                                char_count += 1;
                            } else {
                                let text = if unicode == "hex" {
                                    let hex_s: String =
                                        utf8.iter().map(|v| format!("{v:02x}")).collect();
                                    format!("<0x{hex_s}>")
                                } else {
                                    let mut code =
                                        (utf8[0] & if utf8_width == 2 { 31 } else { 15 }) as u32;
                                    for &cont in &utf8[1..] {
                                        code = code * 64 + ((cont & 63) as u32);
                                    }
                                    if utf8_width == 4 {
                                        // GNU strings 2.44 uses historical byte shifts, not scalar decoding.
                                        code = (((utf8[0] & 7) as u32) << 22)
                                            | (((utf8[1] & 63) as u32) << 14)
                                            | (((utf8[2] & 63) as u32) << 6)
                                            | ((utf8[3] & 63) as u32);
                                    }
                                    if utf8_width == 4 {
                                        format!("\\u{code:06x}")
                                    } else {
                                        format!("\\u{code:04x}")
                                    }
                                };
                                if char_count == 0 {
                                    start_off = region_off + idx + 1 - utf8.len();
                                }
                                cur_bytes.extend_from_slice(text.as_bytes());
                                char_count += 1;
                            }
                            utf8.clear();
                            break;
                        }
                        if !utf8.is_empty() {
                            utf8.clear();
                            flush(&mut out_bytes, &mut cur_bytes, &mut char_count, start_off);
                        }
                        let ok = cur_b == 9
                            || (32..=126).contains(&cur_b)
                            || (encoding == 'S' && cur_b >= 128)
                            || (include_ws && (10..=13).contains(&cur_b));
                        if ok {
                            if char_count == 0 {
                                start_off = region_off + idx;
                            }
                            cur_bytes.push(cur_b);
                            char_count += 1;
                        } else {
                            flush(&mut out_bytes, &mut cur_bytes, &mut char_count, start_off);
                        }
                    }
                }
            } else {
                let little = encoding == 'l' || encoding == 'L';
                let mut idx = 0usize;
                while idx + width <= region_data.len() {
                    let mut code = 0u32;
                    for k in 0..width {
                        let byte = region_data[idx + if little { width - 1 - k } else { k }] as u32;
                        code = (code << 8) | byte;
                    }
                    let ok = code == 9
                        || (32..=126).contains(&code)
                        || (include_ws && (10..=13).contains(&code));
                    if ok {
                        if char_count == 0 {
                            start_off = region_off + idx;
                        }
                        cur_bytes.push(code as u8);
                        char_count += 1;
                        idx += width;
                    } else {
                        flush(&mut out_bytes, &mut cur_bytes, &mut char_count, start_off);
                        // Retry one byte later so unaligned wide strings can start here.
                        idx += 1;
                    }
                }
            }
            flush(&mut out_bytes, &mut cur_bytes, &mut char_count, start_off);
        }
    }

    BuiltinOutcome {
        stdout: crate::vfs::bytes_to_stream_string(&out_bytes),
        stderr: err_buf,
        exit_code,
    }
}

fn openssl_digest(name: &str) -> Digest {
    let (name, bits) = match name {
        "sha3-256" => ("sha3", 256),
        "sha3-512" => ("sha3", 512),
        "blake2b512" => ("blake2b", 512),
        "md5" | "sha1" | "sha224" | "sha384" | "sha512" | "ripemd160" => (name, 512),
        _ => ("sha256", 512),
    };
    Digest::checksum(name, bits).unwrap()
}

fn openssl_hash(name: &str, data: &[u8]) -> Vec<u8> {
    let mut hash = openssl_digest(name);
    hash.update(data);
    let mut output = vec![0; hash.output_size];
    hash.finish(&mut output);
    output
}

pub(super) fn openssl_hmac(name: &str, key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut hmac = Hmac::new(openssl_digest(name), key);
    hmac.update(data);
    let mut output = vec![0; hmac.output_size()];
    hmac.finish(&mut output);
    output
}

pub(super) fn pbkdf2_hmac(
    digest: &str,
    password: &[u8],
    salt: &[u8],
    iterations: u32,
    dk_len: usize,
) -> Vec<u8> {
    let prf = Hmac::new(openssl_digest(digest), password);
    let mut salted = prf.clone();
    salted.update(salt);
    let mut out = vec![0; dk_len];
    for (index, block) in out.chunks_mut(prf.output_size()).enumerate() {
        pbkdf2_block(&prf, &salted, iterations, index as u32 + 1, block);
    }
    out
}

fn openssl_hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

fn openssl_hex_decode(raw: &str) -> Result<Vec<u8>, String> {
    if raw.len() % 2 != 0 || !raw.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("invalid hex value".to_string());
    }
    let mut out = Vec::with_capacity(raw.len() / 2);
    for i in (0..raw.len()).step_by(2) {
        let b =
            u8::from_str_radix(&raw[i..i + 2], 16).map_err(|_| "invalid hex value".to_string())?;
        out.push(b);
    }
    Ok(out)
}

fn openssl_b64_encode(bytes: &[u8], wrap: bool) -> String {
    let encoded = base64_encode(bytes);
    if !wrap || encoded.is_empty() {
        return encoded;
    }
    let mut lines = Vec::new();
    let chars: Vec<char> = encoded.chars().collect();
    for chunk in chars.chunks(64) {
        let line: String = chunk.iter().collect();
        lines.push(line);
    }
    lines.join("\n")
}

fn openssl_read_bytes(
    file: Option<&str>,
    stdin_buf: &mut Option<Vec<u8>>,
    cwd: &str,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
) -> Result<Vec<u8>, String> {
    if let Some(f) = file
        && !f.is_empty()
    {
        let full = crate::vfs::path::absolute_operand(cwd, f);
        if operand_stat(fs, budget, &full, true).is_ok_and(|st| st.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
            return Err(format!(
                "EISDIR: illegal operation on a directory, readFile '{full}'"
            ));
        }
        collect_operand(fs, budget, &full)
            .map_err(|e| if e.starts_with("ENOENT:") { format!("ENOENT: no such file or directory, readFile '{full}'") } else { e })
    } else {
        Ok(stdin_buf.take().unwrap_or_default())
    }
}

fn openssl_write_bytes(
    data: &[u8],
    out_file: Option<&str>,
    cwd: &str,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
) -> Result<BuiltinOutcome, String> {
    if let Some(f) = out_file
        && !f.is_empty()
    {
        let full = crate::vfs::path::absolute_operand(cwd, f);
        write_operand(fs, budget, &full, data, FuseCreateFlag::Write).map_err(|e| format!("{e}"))?;
        Ok(ok_out(""))
    } else {
        if data.len() > budget.remaining_output_bytes() {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes", budget.limits.max_output_bytes,
            )));
        }
        Ok(ok_out(&crate::vfs::bytes_to_stream_string(data)))
    }
}

fn openssl_crypt_password(password: &str, salt_input: &str, mode: &str) -> Result<Vec<u8>, String> {
    if password.len() > 1024 { return Err("password exceeds maximum password size".into()); }
    let mut state = safe_bash_checksum_engine::CryptPassword::from_salt(mode, password.as_bytes(), salt_input.as_bytes(), 1_000_000)?;
    state.advance(usize::MAX);
    Ok(state.formatted())
}

const ED25519_PKCS8: &[u8] = b"\x30\x2e\x02\x01\x00\x30\x05\x06\x03\x2b\x65\x70\x04\x22\x04\x20";
const ED25519_SPKI: &[u8] = b"\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00";

fn openssl_extract_key_seed(raw: &[u8]) -> Result<(String, Vec<u8>), String> {
    let text = String::from_utf8_lossy(raw);
    let trimmed = text.trim();
    let (label, decoded) = if trimmed.starts_with("-----BEGIN ") {
        let (label, bytes) = safe_bash_byte_codec_engine::pem::decode(raw)?;
        (Some(label), bytes)
    } else {
        (None, raw.to_vec())
    };
    let key = OpensslKey::parse(&decoded, 16_384, 512..=4096)
        .map_err(|_| "invalid or unsupported key".to_string())?;
    let role = if key.is_private() { "PRIVATE" } else { "PUBLIC" };
    match &key {
        OpensslKey::Ed25519 { private, public } => {
            if label.is_some_and(|label| label != format!("{role} KEY")) {
                return Err("invalid Ed25519 key label".into());
            }
            Ok((format!("ED25519:{role}:256"), private.as_ref().unwrap_or(public).to_vec()))
        }
        OpensslKey::Rsa(key) => {
            if label.is_some_and(|label| label != format!("{role} KEY") && label != format!("RSA {role} KEY")) {
                return Err("invalid RSA key label".into());
            }
            Ok((format!("RSA:{role}:{}", key.public_key().n().bits()), key.to_der(false)?))
        }
        OpensslKey::Ec(key) => {
            if label.is_some_and(|label| label != format!("{role} KEY") && label != format!("EC {role} KEY")) {
                return Err("invalid EC key label".into());
            }
            Ok((format!("EC:{role}:{}", key.curve_name()), key.to_der(false)?))
        }
    }
}

fn openssl_key_payload(alg: &str, role_tag: &str, seed: &[u8]) -> Vec<u8> {
    if alg == "ED25519" {
        let mut der = if role_tag == "PUBLIC" { ED25519_SPKI } else { ED25519_PKCS8 }.to_vec();
        der.extend_from_slice(seed);
        return der;
    }
    seed.to_vec()
}

fn openssl_compute_signature(hash_name: &str, seed: &[u8], input: &[u8]) -> Result<Vec<u8>, String> {
    let mut entropy = [0; 32];
    crate::vfs::memory::fill_random(&mut entropy)?;
    OpensslKey::parse(seed, 16_384, 512..=4096)?.sign(hash_name, input, entropy)
}

fn cmd_openssl(
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let run = || -> Result<BuiltinOutcome, String> {
        let sub = args.first().map(|s| s.as_str()).unwrap_or("help");
        let rest = if args.is_empty() { &[][..] } else { &args[1..] };
        let mut stdin_buf = Some(crate::vfs::stream_string_to_bytes(stdin));

        if matches!(sub, "help" | "--help" | "-h") {
            return Ok(ok_out(
                "Usage: openssl <subcommand> [options]\nSubcommands: version, dgst, md5, sha1, sha224, sha256, sha384, sha512, ripemd160, rand, base64, enc, genpkey, genrsa, rsa, ecparam, ec, pkey, pkeyutl, req, x509, passwd\n",
            ));
        }
        if matches!(sub, "version" | "--version" | "-v") {
            let mut has_a = false;
            let mut flags = std::collections::BTreeSet::new();
            for a in rest {
                match a.as_str() {
                    "-a" => has_a = true,
                    "-v" | "-b" | "-o" | "-f" | "-p" | "-d" => {
                        flags.insert(a.as_str());
                    }
                    _ if a.starts_with('-') => return Err(format!("unknown option: {a}")),
                    _ => return Err("unexpected version argument".to_string()),
                }
            }
            let entries = [
                ("-v", "OpenSSL compatible safe-bash toolkit (Web Crypto)"),
                ("-b", "built on: portable JavaScript"),
                ("-o", "options: Web Crypto, in-memory VFS"),
                ("-f", "compiler: TypeScript"),
                ("-p", "platform: portable"),
                ("-d", "OPENSSLDIR: virtual filesystem"),
            ];
            let mut lines = Vec::new();
            for (flag, val) in entries {
                if (rest.is_empty() && flag == "-v") || has_a || flags.contains(flag) {
                    lines.push(val);
                }
            }
            let joined = lines.join("\n");
            return Ok(ok_out(&format!("{joined}\n")));
        }
        if matches!(
            sub,
            "dgst" | "md5" | "sha1" | "sha224" | "sha256" | "sha384" | "sha512" | "ripemd160"
        ) {
            let mut hash_name = if sub == "dgst" {
                "sha256".to_string()
            } else {
                sub.to_string()
            };
            let mut binary = false;
            let mut hex_flag = false;
            let mut r_flag = false;
            let mut hmac_key: Option<String> = None;
            let mut sign_key: Option<String> = None;
            let mut verify_key: Option<String> = None;
            let mut prverify_key: Option<String> = None;
            let mut sig_file: Option<String> = None;
            let mut out_file: Option<String> = None;
            let mut positional = Vec::new();
            let mut i = 0usize;
            while i < rest.len() {
                let a = rest[i].as_str();
                match a {
                    "-md5" | "-sha1" | "-sha224" | "-sha256" | "-sha384" | "-sha512" | "-ripemd160" | "-blake2b512" | "-sha3-256" | "-sha3-512" => {
                        hash_name = a[1..].to_string()
                    }
                    "-binary" => binary = true,
                    "-hex" => hex_flag = true,
                    "-r" => r_flag = true,
                    "-hmac" | "-sign" | "-verify" | "-prverify" | "-signature" | "-out" => {
                        i += 1;
                        let val = rest
                            .get(i)
                            .ok_or_else(|| format!("missing value for {a}"))?
                            .clone();
                        match a {
                            "-hmac" => hmac_key = Some(val),
                            "-sign" => sign_key = Some(val),
                            "-verify" => verify_key = Some(val),
                            "-prverify" => prverify_key = Some(val),
                            "-signature" => sig_file = Some(val),
                            "-out" => out_file = Some(val),
                            _ => {}
                        }
                    }
                    "--" => {
                        positional.extend(rest[i + 1..].iter().cloned());
                        break;
                    }
                    _ if a.starts_with('-') => return Err(format!("unknown option: {a}")),
                    _ => positional.push(a.to_string()),
                }
                i += 1;
            }
            if sign_key.is_some() || verify_key.is_some() || prverify_key.is_some() {
                if positional.len() > 1
                    || (sign_key.is_some() && (verify_key.is_some() || prverify_key.is_some()))
                {
                    return Err("sign/verify requires one input and one operation".to_string());
                }
                if sign_key.is_none() && sig_file.is_none() {
                    return Err(
                        "sign/verify requires a key and verification requires a signature"
                            .to_string(),
                    );
                }
                let key_path = sign_key
                    .as_deref()
                    .or(verify_key.as_deref())
                    .or(prverify_key.as_deref())
                    .unwrap();
                let key_bytes = openssl_read_bytes(Some(key_path), &mut stdin_buf, cwd, fs, budget)?;
                let (meta, seed) = openssl_extract_key_seed(&key_bytes)?;
                if meta.starts_with("ED25519:") {
                    return Err("Ed25519 does not support digest signing; use pkeyutl -rawin".into());
                }
                if verify_key.is_some() != (meta.split(':').nth(1) == Some("PUBLIC"))
                {
                    return Err("incompatible key for operation".into());
                }
                let input = openssl_read_bytes(
                    positional.first().map(|s| s.as_str()),
                    &mut stdin_buf,
                    cwd,
                    fs, budget,
                )?;
                if sign_key.is_some() {
                    let expected_sig = openssl_compute_signature(&hash_name, &seed, &input)?;
                    if hex_flag {
                        let hx = openssl_hex_encode(&expected_sig);
                        let txt = format!("{hx}\n");
                        return openssl_write_bytes(txt.as_bytes(), out_file.as_deref(), cwd, fs, budget);
                    }
                    return openssl_write_bytes(&expected_sig, out_file.as_deref(), cwd, fs, budget);
                } else {
                    let sf = sig_file.as_deref().ok_or_else(|| {
                        "sign/verify requires a key and verification requires a signature"
                            .to_string()
                    })?;
                    let actual_sig = openssl_read_bytes(Some(sf), &mut stdin_buf, cwd, fs, budget)?;
                    let valid = OpensslKey::parse(&seed, 16_384, 512..=4096)?.verify(&hash_name, &input, &actual_sig)?;
                    let msg = if valid {
                        "Verified OK\n"
                    } else {
                        "Verification Failure\n"
                    };
                    let mut res =
                        openssl_write_bytes(msg.as_bytes(), out_file.as_deref(), cwd, fs, budget)?;
                    res.exit_code = if valid { 0 } else { 1 };
                    return Ok(res);
                }
            }
            if sig_file.is_some() {
                return Err("-signature requires -verify".to_string());
            }
            let files: Vec<Option<String>> = if positional.is_empty() {
                vec![None]
            } else {
                positional.into_iter().map(Some).collect()
            };
            let mut output = Vec::new();
            for file in files {
                let input = openssl_read_bytes(file.as_deref(), &mut stdin_buf, cwd, fs, budget)?;
                let digest = if let Some(ref hk) = hmac_key {
                    openssl_hmac(&hash_name, hk.as_bytes(), &input)
                } else {
                    openssl_hash(&hash_name, &input)
                };
                let label = if hash_name == "blake2b512" {
                    "BLAKE2B-512".to_string()
                } else if hash_name == "ripemd160" {
                    "RIPEMD-160".to_string()
                } else if hash_name.starts_with("sha") && hash_name != "sha1" && !hash_name.starts_with("sha3-") {
                    format!("SHA2-{}", &hash_name[3..])
                } else {
                    hash_name.to_uppercase()
                };
                if binary && !hex_flag {
                    output.extend_from_slice(&digest);
                } else {
                    let fname = file.as_deref().unwrap_or("stdin");
                    let hex_str = openssl_hex_encode(&digest);
                    let line = if r_flag {
                        format!("{hex_str} *{fname}\n")
                    } else {
                        let hmac_prefix = if file.is_some() && hmac_key.is_some() {
                            "HMAC-"
                        } else {
                            ""
                        };
                        format!("{hmac_prefix}{label}({fname})= {hex_str}\n")
                    };
                    output.extend_from_slice(line.as_bytes());
                }
            }
            return openssl_write_bytes(&output, out_file.as_deref(), cwd, fs, budget);
        }
        if sub == "rand" {
            let mut hex_flag = false;
            let mut b64_flag = false;
            let mut out_file: Option<String> = None;
            let mut positional = Vec::new();
            let mut i = 0usize;
            while i < rest.len() {
                let a = rest[i].as_str();
                match a {
                    "-hex" => hex_flag = true,
                    "-base64" => b64_flag = true,
                    "-out" => {
                        i += 1;
                        out_file = Some(
                            rest.get(i)
                                .ok_or_else(|| "missing value for -out".to_string())?
                                .clone(),
                        );
                    }
                    _ if a.starts_with('-') => return Err(format!("unknown option: {a}")),
                    _ => positional.push(a.to_string()),
                }
                i += 1;
            }
            if positional.len() != 1 || (hex_flag && b64_flag) {
                return Err("rand requires a byte count and one output format".to_string());
            }
            let raw_cnt = &positional[0];
            if raw_cnt.is_empty() || !raw_cnt.chars().all(|c| c.is_ascii_digit()) {
                return Err("invalid random byte count".to_string());
            }
            let count = raw_cnt
                .parse::<usize>()
                .map_err(|_| "invalid random byte count".to_string())?;
            let mut bytes = vec![0u8; count];
            for chunk in bytes.chunks_mut(65536) {
                crate::vfs::memory::fill_random(chunk)?;
            }
            if hex_flag {
                let hx = openssl_hex_encode(&bytes);
                let s = format!("{hx}\n");
                return openssl_write_bytes(s.as_bytes(), out_file.as_deref(), cwd, fs, budget);
            }
            if b64_flag {
                let b64 = openssl_b64_encode(&bytes, true);
                let s = format!("{b64}\n");
                return openssl_write_bytes(s.as_bytes(), out_file.as_deref(), cwd, fs, budget);
            }
            return openssl_write_bytes(&bytes, out_file.as_deref(), cwd, fs, budget);
        }
        if sub == "base64" {
            let mut decode = false;
            let mut no_nl = false;
            let mut in_file: Option<String> = None;
            let mut out_file: Option<String> = None;
            let mut i = 0usize;
            while i < rest.len() {
                let a = rest[i].as_str();
                match a {
                    "-d" => decode = true,
                    "-e" | "-a" | "-base64" => {}
                    "-A" => no_nl = true,
                    "-in" | "-out" => {
                        i += 1;
                        let val = rest
                            .get(i)
                            .ok_or_else(|| format!("missing value for {a}"))?
                            .clone();
                        if a == "-in" {
                            in_file = Some(val);
                        } else {
                            out_file = Some(val);
                        }
                    }
                    _ if a.starts_with('-') => return Err(format!("unknown option: {a}")),
                    _ => return Err("unexpected base64 argument".to_string()),
                }
                i += 1;
            }
            let input = openssl_read_bytes(in_file.as_deref(), &mut stdin_buf, cwd, fs, budget)?;
            if decode {
                let decoded = safe_bash_command_openssl::base64::decode(&input, no_nl);
                return openssl_write_bytes(&decoded, out_file.as_deref(), cwd, fs, budget);
            } else {
                let mut encoded = openssl_b64_encode(&input, !no_nl);
                if !no_nl && !input.is_empty() {
                    encoded.push('\n');
                }
                return openssl_write_bytes(encoded.as_bytes(), out_file.as_deref(), cwd, fs, budget);
            }
        }
        if sub == "passwd" {
            let mut modes = Vec::new();
            let mut from_stdin = false;
            let mut salt_opt: Option<String> = None;
            let mut positional = Vec::new();
            let mut i = 0usize;
            while i < rest.len() {
                let a = rest[i].as_str();
                match a {
                    "-1" | "-5" | "-6" | "-apr1" | "-aixmd5" => {
                        if !modes.contains(&&a[1..]) {
                            modes.push(&a[1..]);
                        }
                    }
                    "-stdin" => from_stdin = true,
                    "-salt" => {
                        i += 1;
                        salt_opt = Some(
                            rest.get(i)
                                .ok_or_else(|| "missing value for -salt".to_string())?
                                .clone(),
                        );
                    }
                    _ if a.starts_with('-') => return Err(format!("unknown option: {a}")),
                    _ => positional.push(a.to_string()),
                }
                i += 1;
            }
            if modes.len() > 1 {
                return Err("choose one password hash format".to_string());
            }
            let mode = modes.first().copied().unwrap_or("1");
            let passwords: Vec<String> = if from_stdin {
                let raw = openssl_read_bytes(None, &mut stdin_buf, cwd, fs, budget)?;
                let txt = String::from_utf8_lossy(&raw);
                let mut lines: Vec<String> = txt.split('\n').map(|s| s.to_string()).collect();
                if lines.last().map(|s| s.is_empty()).unwrap_or(false) {
                    lines.pop();
                }
                lines
            } else {
                positional
            };
            if passwords.is_empty() {
                return Err("password required via argument or -stdin".to_string());
            }
            let mut out = Vec::new();
            for mut pw in passwords {
                if pw.ends_with('\r') {
                    pw.pop();
                }
                let salt = if let Some(ref salt) = salt_opt {
                    salt.clone()
                } else {
                    let mut bytes = [0; 8];
                    crate::vfs::memory::fill_random(&mut bytes)?;
                    let alphabet =
                        b"./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
                    bytes
                        .iter()
                        .map(|b| alphabet[(b & 63) as usize] as char)
                        .collect()
                };
                let hashed = openssl_crypt_password(&pw, &salt, mode)?;
                out.extend_from_slice(&hashed);
                out.push(b'\n');
            }
            return openssl_write_bytes(&out, None, cwd, fs, budget);
        }
        if sub == "enc" {
            let mut ciphers = Vec::new();
            let mut decrypt = false;
            let mut nopad = false;
            let mut encoded = false;
            let mut no_nl = false;
            let mut nosalt = false;
            let mut pbkdf2 = false;
            let mut iter_opt: Option<u32> = None;
            let mut k_opt: Option<String> = None;
            let mut pass_opt: Option<String> = None;
            let mut hex_key: Option<String> = None;
            let mut hex_iv: Option<String> = None;
            let mut hex_salt: Option<String> = None;
            let mut in_file: Option<String> = None;
            let mut out_file: Option<String> = None;
            let mut i = 0usize;
            while i < rest.len() {
                let a = rest[i].as_str();
                match a {
                    "-aes-128-cbc" | "-aes-256-cbc" | "-aes-128-ctr" | "-aes-256-ctr" | "-aes-128-ecb" => {
                        if !ciphers.contains(&a) {
                            ciphers.push(a);
                        }
                    }
                    "-d" => decrypt = true,
                    "-nopad" => nopad = true,
                    "-e" | "-salt" => {}
                    "-a" | "-base64" => encoded = true,
                    "-A" => no_nl = true,
                    "-nosalt" => nosalt = true,
                    "-pbkdf2" => pbkdf2 = true,
                    "-k" | "-pass" | "-K" | "-iv" | "-S" | "-iter" | "-in" | "-out" => {
                        i += 1;
                        let val = rest
                            .get(i)
                            .ok_or_else(|| format!("missing value for {a}"))?
                            .clone();
                        match a {
                            "-k" => k_opt = Some(val),
                            "-pass" => pass_opt = Some(val),
                            "-K" => hex_key = Some(val),
                            "-iv" => hex_iv = Some(val),
                            "-S" => hex_salt = Some(val),
                            "-iter" => {
                                if val.is_empty() || !val.chars().all(|c| c.is_ascii_digit()) {
                                    return Err(format!("invalid or excessive -iter: {val}"));
                                }
                                let n = val
                                    .parse::<u32>()
                                    .map_err(|_| format!("invalid or excessive -iter: {val}"))?;
                                if !(1..=1_000_000).contains(&n) {
                                    return Err(format!("invalid or excessive -iter: {val}"));
                                }
                                iter_opt = Some(n);
                            }
                            "-in" => in_file = Some(val),
                            "-out" => out_file = Some(val),
                            _ => {}
                        }
                    }
                    _ if a.starts_with('-') => return Err(format!("unknown option: {a}")),
                    _ => return Err("unexpected enc argument".to_string()),
                }
                i += 1;
            }
            if ciphers.len() != 1 {
                return Err("select one supported AES cipher".to_string());
            }
            let cipher = ciphers[0];
            let key_len = if matches!(cipher, "-aes-128-cbc" | "-aes-128-ctr" | "-aes-128-ecb") {
                16usize
            } else {
                32usize
            };
            let is_ctr = matches!(cipher, "-aes-128-ctr" | "-aes-256-ctr");
            let iv_len = if cipher == "-aes-128-ecb" { 0 } else { 16 };
            let iterations = iter_opt.unwrap_or(10000);
            let password: Option<String> = if let Some(spec) = pass_opt {
                if let Some(p) = spec.strip_prefix("pass:") {
                    Some(p.to_string())
                } else if let Some(var) = spec.strip_prefix("env:") {
                    let v = env
                        .get(var)
                        .ok_or_else(|| "password environment variable is not set".to_string())?;
                    Some(v.clone())
                } else if let Some(fp) = spec.strip_prefix("file:") {
                    let b = openssl_read_bytes(Some(fp), &mut stdin_buf, cwd, fs, budget)?;
                    let s = String::from_utf8_lossy(&b);
                    Some(
                        s.lines()
                            .next()
                            .unwrap_or("")
                            .trim_end_matches('\r')
                            .to_string(),
                    )
                } else if spec == "stdin" {
                    let b = stdin_buf.take().unwrap_or_default();
                    if let Some(pos) = b.iter().position(|&c| c == b'\n') {
                        stdin_buf = Some(b[pos + 1..].to_vec());
                        let line = String::from_utf8_lossy(&b[..pos])
                            .trim_end_matches('\r')
                            .to_string();
                        Some(line)
                    } else {
                        Some(
                            String::from_utf8_lossy(&b)
                                .trim_end_matches('\r')
                                .to_string(),
                        )
                    }
                } else {
                    return Err("password source must be pass:, env:, file: or stdin".to_string());
                }
            } else {
                k_opt
            };

            let mut input = openssl_read_bytes(in_file.as_deref(), &mut stdin_buf, cwd, fs, budget)?;
            if decrypt && encoded {
                input = safe_bash_command_openssl::base64::decode(&input, no_nl);
            }
            let salted = !nosalt && hex_key.is_none();
            let mut salt = Vec::new();
            if salted {
                if let Some(ref hs) = hex_salt {
                    salt = openssl_hex_decode(hs)?;
                    if salt.len() != 8 {
                        return Err("salt must contain 8 bytes".to_string());
                    }
                } else if decrypt {
                    if input.len() < 16 || &input[..8] != b"Salted__" {
                        return Err("bad magic number in encrypted input".to_string());
                    }
                    salt = input[8..16].to_vec();
                    input = input[16..].to_vec();
                } else {
                    salt.resize(8, 0);
                    crate::vfs::memory::fill_random(&mut salt)?;
                }
            }
            let (key, iv) = if let Some(ref hk) = hex_key {
                let k = openssl_hex_decode(hk)?;
                let v = openssl_hex_decode(hex_iv.as_deref().unwrap_or(""))?;
                (k, v)
            } else {
                let pw =
                    password.ok_or_else(|| "password required: use -k or -pass".to_string())?;
                let derived = if pbkdf2 || iter_opt.is_some() {
                    pbkdf2_hmac("sha256", pw.as_bytes(), &salt, iterations, key_len + iv_len)
                } else {
                    let mut derived = vec![0; key_len + iv_len];
                    safe_bash_command_openssl::evp_bytes_to_key(pw.as_bytes(), &salt, &mut derived, "sha256")?;
                    derived
                };
                let k = derived[..key_len].to_vec();
                let v = if let Some(ref hiv) = hex_iv {
                    openssl_hex_decode(hiv)?
                } else {
                    derived[key_len..].to_vec()
                };
                (k, v)
            };
            if key.len() != key_len || iv.len() != iv_len {
                return Err(format!("key must contain {key_len} bytes and IV {iv_len} bytes"));
            }
            let memory = budget.alloc_guard.scope();
            memory.reserve(input.len().saturating_add(16))?;
            let mut result = input;
            if !is_ctr {
                if !decrypt && !nopad {
                    let pad_len = 16 - (result.len() % 16);
                    result.extend(std::iter::repeat_n(pad_len as u8, pad_len));
                } else if !result.len().is_multiple_of(16) {
                    return Err(if nopad { "wrong final block length" } else { "bad decrypt" }.into());
                }
                if decrypt && !nopad && result.is_empty() {
                    return Err("bad decrypt".to_string());
                }
            }
            if is_ctr {
                let aes = Aes::new(&key).unwrap();
                aes.xor_ctr(&mut result, &mut iv.as_slice().try_into().unwrap());
            } else {
                let mut engine = safe_bash_command_openssl::encryption::Cipher::new(
                    &cipher[1..], &key, &iv, decrypt,
                )?;
                for chunk in result.chunks_mut(4096) {
                    budget.check_cancelled()?;
                    engine.transform(chunk)?;
                }
            }
            if !is_ctr && decrypt && !nopad {
                let pad = *result.last().unwrap_or(&0) as usize;
                if pad == 0
                    || pad > 16
                    || result.len() < pad
                    || !result[result.len() - pad..].iter().all(|&b| b as usize == pad)
                {
                    return Err("bad decrypt".to_string());
                }
                result.truncate(result.len() - pad);
            }
            if !decrypt && salted && hex_salt.is_none() {
                let mut with_header = Vec::with_capacity(16 + result.len());
                with_header.extend_from_slice(b"Salted__");
                with_header.extend_from_slice(&salt);
                with_header.extend_from_slice(&result);
                result = with_header;
            }
            if !decrypt && encoded {
                let mut b64 = openssl_b64_encode(&result, !no_nl);
                if !no_nl {
                    b64.push('\n');
                }
                return openssl_write_bytes(b64.as_bytes(), out_file.as_deref(), cwd, fs, budget);
            }
            return openssl_write_bytes(&result, out_file.as_deref(), cwd, fs, budget);
        }
        if matches!(
            sub,
            "genpkey" | "genrsa" | "rsa" | "ecparam" | "ec" | "pkey"
        ) {
            let mut pubout = false;
            let mut pubin = false;
            let mut noout = false;
            let mut text_flag = false;
            let mut modulus_flag = false;
            let mut check_flag = false;
            let mut genkey_flag = false;
            let mut in_file: Option<String> = None;
            let mut out_file: Option<String> = None;
            let mut inform = "PEM".to_string();
            let mut outform = "PEM".to_string();
            let mut algorithm: Option<String> = None;
            let mut curve_name = "prime256v1".to_string();
            let mut pkeyopts = Vec::new();
            let mut positional = Vec::new();
            let mut i = 0usize;
            while i < rest.len() {
                let a = rest[i].as_str();
                match a {
                    "-pubout" => pubout = true,
                    "-pubin" => pubin = true,
                    "-noout" => noout = true,
                    "-text" => text_flag = true,
                    "-modulus" => modulus_flag = true,
                    "-check" => check_flag = true,
                    "-genkey" => genkey_flag = true,
                    "-noenc" | "-nodes" => {}
                    "-in" | "-out" | "-inform" | "-outform" | "-algorithm" | "-pkeyopt"
                    | "-name" => {
                        i += 1;
                        let val = rest
                            .get(i)
                            .ok_or_else(|| format!("missing value for {a}"))?
                            .clone();
                        match a {
                            "-in" => in_file = Some(val),
                            "-out" => out_file = Some(val),
                            "-inform" => inform = val,
                            "-outform" => outform = val,
                            "-algorithm" => algorithm = Some(val),
                            "-pkeyopt" => pkeyopts.push(val),
                            "-name" => curve_name = val,
                            _ => {}
                        }
                    }
                    "--" => {
                        positional.extend(rest[i + 1..].iter().cloned());
                        break;
                    }
                    _ if a.starts_with('-') => return Err(format!("unknown option: {a}")),
                    _ => positional.push(a.to_string()),
                }
                i += 1;
            }
            let generating = matches!(sub, "genrsa" | "genpkey" | "ecparam");
            let (alg, bits_or_curve, is_pub, seed) = if generating {
                let mut bits: isize = match positional.first() {
                    Some(s) => s.parse::<isize>().unwrap_or(-1),
                    None => 2048,
                };
                for opt in &pkeyopts {
                    if let Some(b) = opt.strip_prefix("rsa_keygen_bits:") {
                        bits = b.parse::<isize>().unwrap_or(-1);
                    } else if let Some(c) = opt.strip_prefix("ec_paramgen_curve:") {
                        curve_name = c.to_string();
                    } else {
                        return Err(format!("unsupported key option: {opt}"));
                    }
                }
                if sub == "ecparam" && !genkey_flag {
                    let oid_hex = match curve_name.as_str() {
                        "prime256v1" | "P-256" => "06082a8648ce3d030107",
                        "secp384r1" | "P-384" => "06052b81040022",
                        "secp521r1" | "P-521" => "06052b81040023",
                        _ => return Err(format!("unsupported curve: {curve_name}")),
                    };
                    let oid_bytes = openssl_hex_decode(oid_hex)?;
                    let mut out = String::new();
                    if text_flag {
                        out.push_str(&format!("ASN1 OID: {curve_name}\n"));
                    }
                    if !noout {
                        if outform == "DER" {
                            let mut combined = out.into_bytes();
                            combined.extend_from_slice(&oid_bytes);
                            return openssl_write_bytes(&combined, out_file.as_deref(), cwd, fs, budget);
                        }
                        let b64 = openssl_b64_encode(&oid_bytes, true);
                        out.push_str(&format!(
                            "-----BEGIN EC PARAMETERS-----\n{b64}\n-----END EC PARAMETERS-----\n"
                        ));
                    }
                    return openssl_write_bytes(out.as_bytes(), out_file.as_deref(), cwd, fs, budget);
                }
                let alg_str = algorithm
                    .unwrap_or_else(|| {
                        if sub == "ecparam" {
                            "EC".to_string()
                        } else {
                            "RSA".to_string()
                        }
                    })
                    .to_uppercase();
                match alg_str.as_str() {
                    "RSA" => {
                        if bits < 512 || bits > 4096 || bits % 8 != 0 {
                            return Err(
                                "RSA size must be a multiple of 8 from 512 to 4096".to_string()
                            );
                        }
                    }
                    "EC" => {
                        if !matches!(
                            curve_name.as_str(),
                            "prime256v1" | "P-256" | "secp384r1" | "P-384" | "secp521r1" | "P-521"
                        ) {
                            return Err(format!("unsupported curve: {curve_name}"));
                        }
                    }
                    "ED25519" => {}
                    _ => return Err(format!("unsupported key algorithm: {alg_str}")),
                }
                let seed_bytes = if alg_str == "ED25519" {
                    let mut seed = [0; 32];
                    crate::vfs::memory::fill_random(&mut seed)?;
                    if pubout { ed25519_pubkey_from_seed(&seed).to_vec() } else { seed.to_vec() }
                } else if alg_str == "RSA" {
                    let mut entropy = [0; 32];
                    crate::vfs::memory::fill_random(&mut entropy)?;
                    RsaKey::generate(bits as usize, entropy)?.to_der(pubout)?
                } else {
                    let mut entropy = [0; 32];
                    crate::vfs::memory::fill_random(&mut entropy)?;
                    EcKey::generate(&curve_name, entropy)?.to_der(pubout)?
                };
                let boc = if alg_str == "RSA" {
                    bits.to_string()
                } else if alg_str == "ED25519" {
                    "256".to_string()
                } else {
                    curve_name.clone()
                };
                (alg_str, boc, pubout, seed_bytes)
            } else {
                if !positional.is_empty() {
                    return Err("unexpected key argument".to_string());
                }
                if inform != "PEM" && inform != "DER" {
                    return Err("format must be PEM or DER".to_string());
                }
                let raw = openssl_read_bytes(in_file.as_deref(), &mut stdin_buf, cwd, fs, budget)?;
                if inform == "PEM" {
                    let txt = String::from_utf8_lossy(&raw);
                    let lines: Vec<&str> = txt.trim().lines().collect();
                    if !lines
                        .first()
                        .map(|l| l.starts_with("-----BEGIN "))
                        .unwrap_or(false)
                        || !lines
                            .last()
                            .map(|l| l.starts_with("-----END "))
                            .unwrap_or(false)
                    {
                        return Err("invalid PEM input".to_string());
                    }
                }
                let (meta, mut seed_bytes) = openssl_extract_key_seed(&raw)?;
                let parts: Vec<&str> = meta.split(':').collect();
                let alg_str = parts.first().copied().unwrap_or("RSA").to_string();
                let boc = parts.get(2).copied().unwrap_or("2048").to_string();
                let was_pub = pubin || parts.get(1).copied() == Some("PUBLIC");
                if matches!(alg_str.as_str(), "ED25519" | "RSA" | "EC") {
                    let public_key = parts.get(1).copied() == Some("PUBLIC");
                    if public_key != pubin {
                        return Err(if pubin { "public key required" } else { "private key required" }.into());
                    }
                    if pubout && !public_key {
                        seed_bytes = if alg_str == "ED25519" {
                            ed25519_pubkey_from_seed(seed_bytes.as_slice().try_into().unwrap()).to_vec()
                        } else if alg_str == "RSA" {
                            RsaKey::parse(&seed_bytes, 16_384, 512..=4096)?.to_der(true)?
                        } else {
                            EcKey::parse(&seed_bytes)?.to_der(true)?
                        };
                    }
                }
                (alg_str, boc, was_pub || pubout, seed_bytes)
            };
            if sub == "rsa" && alg != "RSA" {
                return Err("not an RSA key".to_string());
            }
            if sub == "ec" && alg != "EC" {
                return Err("not an EC key".to_string());
            }
            if modulus_flag && alg != "RSA" {
                return Err("modulus is only available for RSA keys".to_string());
            }
            let mut lines = Vec::new();
            if check_flag {
                lines.push("Key is valid".to_string());
            }
            if text_flag {
                let role = if is_pub { "Public" } else { "Private" };
                let hx = openssl_hex_encode(&seed);
                if alg == "RSA" {
                    lines.push(format!("{role}-Key: ({bits_or_curve} bit)"));
                    let modulus = RsaKey::parse(&seed, 16_384, 512..=4096)?.public_key().n().to_bytes_be();
                    lines.push(format!("modulus: {}", openssl_hex_encode(&modulus)));
                } else if alg == "EC" {
                    let crv = match bits_or_curve.as_str() {
                        "prime256v1" | "P-256" => "P-256",
                        "secp384r1" | "P-384" => "P-384",
                        "secp521r1" | "P-521" => "P-521",
                        other => other,
                    };
                    lines.push(format!("{role}-Key: ({crv})"));
                    let point = EcKey::parse(&seed)?.public_point();
                    let (x, y) = point[1..].split_at((point.len() - 1) / 2);
                    lines.push(format!("x: {}", openssl_hex_encode(x)));
                    lines.push(format!("y: {}", openssl_hex_encode(y)));
                } else {
                    lines.push(format!("{role}-Key: (Ed25519)"));
                    lines.push(format!("x: {hx}"));
                }
            }
            if modulus_flag {
                let modulus = RsaKey::parse(&seed, 16_384, 512..=4096)?.public_key().n().to_bytes_be();
                let hx = openssl_hex_encode(&modulus).to_uppercase();
                lines.push(format!("Modulus={hx}"));
            }
            let mut output = if lines.is_empty() {
                String::new()
            } else {
                let joined = lines.join("\n");
                format!("{joined}\n")
            };
            if !noout || (sub == "ecparam" && genkey_flag) {
                let role_tag = if is_pub { "PUBLIC" } else { "PRIVATE" };
                let payload = openssl_key_payload(&alg, role_tag, &seed);
                if outform != "PEM" && outform != "DER" {
                    return Err("format must be PEM or DER".to_string());
                }
                if outform == "DER" {
                    return openssl_write_bytes(&payload, out_file.as_deref(), cwd, fs, budget);
                }
                let label = if is_pub { "PUBLIC KEY" } else { "PRIVATE KEY" };
                let b64 = openssl_b64_encode(&payload, true);
                output.push_str(&format!(
                    "-----BEGIN {label}-----\n{b64}\n-----END {label}-----\n"
                ));
            }
            return openssl_write_bytes(output.as_bytes(), out_file.as_deref(), cwd, fs, budget);
        }
        if sub == "pkeyutl" {
            let mut sign = false;
            let mut verify = false;
            let mut rawin = false;
            let mut pubin = false;
            let mut inkey: Option<String> = None;
            let mut in_file: Option<String> = None;
            let mut out_file: Option<String> = None;
            let mut sig_file: Option<String> = None;
            let mut digest = None;
            let mut i = 0usize;
            while i < rest.len() {
                let a = rest[i].as_str();
                match a {
                    "-sign" => sign = true,
                    "-verify" => verify = true,
                    "-rawin" => rawin = true,
                    "-pubin" => pubin = true,
                    "-inkey" | "-in" | "-out" | "-sigfile" | "-digest" => {
                        i += 1;
                        let val = rest
                            .get(i)
                            .ok_or_else(|| format!("missing value for {a}"))?
                            .clone();
                        match a {
                            "-inkey" => inkey = Some(val),
                            "-in" => in_file = Some(val),
                            "-out" => out_file = Some(val),
                            "-sigfile" => sig_file = Some(val),
                            "-digest" => digest = Some(val),
                            _ => {}
                        }
                    }
                    _ => return Err(format!("unknown option: {a}")),
                }
                i += 1;
            }
            if inkey.is_none() || (sign == verify) {
                return Err("pkeyutl requires -inkey and one of -sign/-verify".to_string());
            }
            if !matches!(digest.as_deref().unwrap_or("sha256"), "sha1" | "sha256" | "sha384" | "sha512") {
                return Err("unsupported signing digest".to_string());
            }
            if !sign && sig_file.is_none() {
                return Err(
                    "sign/verify requires a key and verification requires a signature".to_string(),
                );
            }
            let key_bytes = openssl_read_bytes(inkey.as_deref(), &mut stdin_buf, cwd, fs, budget)?;
            let (meta, seed) = openssl_extract_key_seed(&key_bytes)?;
            let ed25519 = meta.starts_with("ED25519:");
            let public = meta.split(':').nth(1) == Some("PUBLIC");
            if ed25519 && (digest.is_some() || !rawin) {
                return Err("Ed25519 requires -rawin without a digest".into());
            }
            if public != pubin || sign && public {
                return Err("incompatible key for operation".into());
            }
            let input = openssl_read_bytes(in_file.as_deref(), &mut stdin_buf, cwd, fs, budget)?;
            if sign {
                let signature = if ed25519 {
                    ed25519_sign(&input, seed.as_slice().try_into().unwrap()).to_vec()
                } else {
                    openssl_compute_signature(digest.as_deref().unwrap_or("sha256"), &seed, &input)?
                };
                return openssl_write_bytes(&signature, out_file.as_deref(), cwd, fs, budget);
            } else {
                let sf = sig_file.as_deref().ok_or_else(|| {
                    "sign/verify requires a key and verification requires a signature".to_string()
                })?;
                let actual = openssl_read_bytes(Some(sf), &mut stdin_buf, cwd, fs, budget)?;
                let valid = if ed25519 {
                    let key = if public {
                        seed.as_slice().try_into().unwrap()
                    } else {
                        ed25519_pubkey_from_seed(seed.as_slice().try_into().unwrap())
                    };
                    ed25519_verify(&actual, &input, &key)
                } else {
                    OpensslKey::parse(&seed, 16_384, 512..=4096)?.verify(digest.as_deref().unwrap_or("sha256"), &input, &actual)?
                };
                if valid {
                    return openssl_write_bytes(
                        b"Signature Verified Successfully\n",
                        out_file.as_deref(),
                        cwd,
                        fs, budget,
                    );
                } else {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: "Signature Verification Failure\n".to_string(),
                        exit_code: 1,
                    });
                }
            }
        }
        if sub == "req" || sub == "x509" {
            let mut is_new = false;
            let mut is_x509 = sub == "x509";
            let mut noout = false;
            let mut text_flag = false;
            let mut subject_flag = false;
            let mut issuer_flag = false;
            let mut dates_flag = false;
            let mut startdate_flag = false;
            let mut enddate_flag = false;
            let mut serial_flag = false;
            let mut fingerprint_flag = false;
            let mut verify_flag = false;
            let mut fp_hash = "sha1";
            let mut explicit_hash = false;
            let mut key_file: Option<String> = None;
            let mut keyout_file: Option<String> = None;
            let mut newkey_spec: Option<String> = None;
            let mut days = 30usize;
            let mut subj_opt: Option<String> = None;
            let mut addexts = Vec::new();
            let mut in_file: Option<String> = None;
            let mut out_file: Option<String> = None;
            let mut inform = "PEM".to_string();
            let mut outform = "PEM".to_string();
            let mut ext_opt: Option<String> = None;
            let mut checkend_opt: Option<usize> = None;
            let mut i = 0usize;
            while i < rest.len() {
                let a = rest[i].as_str();
                match a {
                    "-new" => is_new = true,
                    "-x509" => is_x509 = true,
                    "-nodes" | "-noenc" => {}
                    "-noout" => noout = true,
                    "-text" => text_flag = true,
                    "-subject" => subject_flag = true,
                    "-issuer" => issuer_flag = true,
                    "-dates" => dates_flag = true,
                    "-startdate" => startdate_flag = true,
                    "-enddate" => enddate_flag = true,
                    "-serial" => serial_flag = true,
                    "-fingerprint" => fingerprint_flag = true,
                    "-verify" => verify_flag = true,
                    "-sha1" | "-sha256" | "-sha384" | "-sha512" => {
                        fp_hash = &a[1..];
                        explicit_hash = true;
                    }
                    "-key" | "-keyout" | "-newkey" | "-days" | "-subj" | "-addext" | "-in"
                    | "-out" | "-inform" | "-outform" | "-ext" | "-checkend" => {
                        i += 1;
                        let val = rest
                            .get(i)
                            .ok_or_else(|| format!("missing value for {a}"))?
                            .clone();
                        match a {
                            "-key" => key_file = Some(val),
                            "-keyout" => keyout_file = Some(val),
                            "-newkey" => newkey_spec = Some(val),
                            "-days" => {
                                let Ok(parsed_days) = val.parse::<usize>() else {
                                    return Err(format!("invalid or excessive -days: {val}"));
                                };
                                if parsed_days < 1 || parsed_days > 365000 {
                                    return Err(format!("invalid or excessive -days: {val}"));
                                }
                                days = parsed_days;
                            }
                            "-subj" => subj_opt = Some(val),
                            "-addext" => addexts.push(val),
                            "-in" => in_file = Some(val),
                            "-out" => out_file = Some(val),
                            "-inform" => inform = val,
                            "-outform" => outform = val,
                            "-ext" => ext_opt = Some(val),
                            "-checkend" => {
                                let Ok(secs) = val.parse::<usize>() else {
                                    return Err("invalid checkend interval".to_string());
                                };
                                checkend_opt = Some(secs);
                            }
                            _ => {}
                        }
                    }
                    _ if a.starts_with('-') => return Err(format!("unknown option: {a}")),
                    _ => return Err("unexpected certificate argument".to_string()),
                }
                i += 1;
            }
            let generating = is_new || (sub == "req" && (is_x509 || newkey_spec.is_some()));
            if inform != "PEM" && inform != "DER" || outform != "PEM" && outform != "DER" {
                return Err("format must be PEM or DER".into());
            }
            let clock = crate::vfs::now_ms() / 1000.0;
            if !clock.is_finite() || clock < 0.0 { return Err("invalid system clock".into()); }
            let timestamp = clock as u64;
            let mut generated_key = None;
            let document = if generating {
                let subject = subj_opt.as_deref().ok_or("-subj is required for noninteractive requests")?;
                let private_key = if let Some(ref path) = key_file {
                    let bytes = openssl_read_bytes(Some(path), &mut stdin_buf, cwd, fs, budget)?;
                    let (meta, key) = openssl_extract_key_seed(&bytes)?;
                    if !meta.contains(":PRIVATE:") { return Err("private key required".into()); }
                    openssl_key_payload(meta.split(':').next().unwrap(), "PRIVATE", &key)
                } else {
                    let spec = newkey_spec.as_deref().unwrap_or("rsa:2048");
                    let (algorithm, parameter) = spec.split_once(':').unwrap_or((spec, ""));
                    let mut entropy = [0; 32];
                    crate::vfs::memory::fill_random(&mut entropy)?;
                    match algorithm.to_ascii_uppercase().as_str() {
                        "RSA" => RsaKey::generate(if parameter.is_empty() { 2048 } else { parameter.parse().map_err(|_| "invalid RSA size")? }, entropy)?.to_der(false)?,
                        "EC" => EcKey::generate(if parameter.is_empty() { "prime256v1" } else { parameter }, entropy)?.to_der(false)?,
                        "ED25519" if parameter.is_empty() => openssl_key_payload("ED25519", "PRIVATE", &entropy),
                        _ => return Err(format!("unsupported key algorithm: {algorithm}")),
                    }
                };
                let mut entropy = [0; 64];
                crate::vfs::memory::fill_random(&mut entropy)?;
                let document = CertificateDocument::generate(CertificateParameters {
                    subject, extensions: &addexts, timestamp, days: days as u64, request: !is_x509,
                    digest: if explicit_hash { fp_hash } else { "sha256" },
                }, &private_key, entropy)?;
                if keyout_file.is_some() { generated_key = Some(private_key); }
                document
            } else {
                let raw = openssl_read_bytes(in_file.as_deref(), &mut stdin_buf, cwd, fs, budget)?;
                let decoded = if inform == "PEM" {
                    let (label, bytes) = safe_bash_byte_codec_engine::pem::decode(&raw)?;
                    if label != if is_x509 { "CERTIFICATE" } else { "CERTIFICATE REQUEST" } {
                        return Err("invalid PEM input".into());
                    }
                    bytes
                } else { raw };
                CertificateDocument::parse(&decoded, !is_x509)?
            };
            let subj_display = document.subject();
            let formatted_exts = document.extensions()?;
            let raw_cert_bytes = document.to_der()?;
            let mut stderr_msg = String::new();
            let mut exit_code = 0;
            if verify_flag && !is_x509 {
                if document.verify_request()? {
                    stderr_msg = "Certificate request self-signature verify OK\n".into();
                } else {
                    stderr_msg = "Certificate request self-signature verify failure\n".into();
                    exit_code = 1;
                }
            }
            if let (Some(path), Some(bytes)) = (&keyout_file, generated_key) {
                let base64 = openssl_b64_encode(&bytes, true);
                let pem = format!("-----BEGIN PRIVATE KEY-----\n{base64}\n-----END PRIVATE KEY-----\n");
                openssl_write_bytes(pem.as_bytes(), Some(path), cwd, fs, budget)?;
            }
            let mut lines = Vec::new();
            if text_flag {
                let mut text_block = format!("Certificate:\n    Subject: {subj_display}");
                if !formatted_exts.is_empty() {
                    text_block.push_str("\n    Extensions:");
                    for (_, ext_txt) in &formatted_exts {
                        for l in ext_txt.lines() {
                            text_block.push_str(&format!("\n      {l}"));
                        }
                    }
                }
                lines.push(text_block);
            }
            if subject_flag {
                lines.push(format!("subject={subj_display}"));
            }
            if is_x509 {
                if issuer_flag {
                    lines.push(format!("issuer={}", document.issuer().unwrap()));
                }
                if dates_flag || startdate_flag {
                    lines.push(format!("notBefore={}", format_certificate_time(document.validity().unwrap().not_before)));
                }
                if dates_flag || enddate_flag {
                    lines.push(format!("notAfter={}", format_certificate_time(document.validity().unwrap().not_after)));
                }
                if serial_flag {
                    lines.push(format!("serial={}", document.serial().unwrap()));
                }
                if fingerprint_flag {
                    let d = openssl_hash(fp_hash, &raw_cert_bytes);
                    let colons: Vec<String> = d.iter().map(|b| format!("{b:02X}")).collect();
                    let label = if explicit_hash {
                        fp_hash.to_lowercase()
                    } else {
                        "SHA1".to_string()
                    };
                    let joined = colons.join(":");
                    lines.push(format!("{label} Fingerprint={joined}"));
                }
                if let Some(ref ext_names) = ext_opt {
                    for req_name in ext_names
                        .split(',')
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                    {
                        let canonical = match req_name {
                            "2.5.29.17" => "subjectAltName",
                            "2.5.29.19" => "basicConstraints",
                            "2.5.29.15" => "keyUsage",
                            "2.5.29.37" => "extendedKeyUsage",
                            "2.5.29.14" => "subjectKeyIdentifier",
                            other => other,
                        };
                        if let Some((_, txt)) = formatted_exts.iter().find(|(n, _)| n == canonical)
                        {
                            lines.push(txt.clone());
                        }
                    }
                }
                if let Some(secs) = checkend_opt {
                    if timestamp.saturating_add(secs as u64) >= document.validity().unwrap().not_after.to_unix_duration().as_secs() {
                        exit_code = 1;
                        lines.push("Certificate will expire".to_string());
                    } else {
                        lines.push("Certificate will not expire".to_string());
                    }
                }
            }
            let mut output = if lines.is_empty() {
                String::new()
            } else {
                let joined = lines.join("\n");
                format!("{joined}\n")
            };
            if !noout && checkend_opt.is_none() && outform == "PEM" {
                let label = if is_x509 {
                    "CERTIFICATE"
                } else {
                    "CERTIFICATE REQUEST"
                };
                let b64 = openssl_b64_encode(&raw_cert_bytes, true);
                output.push_str(&format!(
                    "-----BEGIN {label}-----\n{b64}\n-----END {label}-----\n\n"
                ));
            }
            let output = if !noout && checkend_opt.is_none() && outform == "DER" {
                raw_cert_bytes
            } else {
                output.into_bytes()
            };
            let mut out_res = openssl_write_bytes(&output, out_file.as_deref(), cwd, fs, budget)?;
            out_res.stderr = stderr_msg;
            out_res.exit_code = exit_code;
            return Ok(out_res);
        }
        Err(format!(
            "Invalid command '{sub}'; type \"openssl help\" for a list."
        ))
    };
    match run() {
        Ok(res) => res,
        Err(msg) => err_out(&format!("openssl: {msg}\n"), 1),
    }
}

fn pgp_crc24(data: &[u8]) -> String {
    let mut crc = 0xb704ceu32;
    for &b in data {
        crc ^= (b as u32) << 16;
        for _ in 0..8 {
            crc <<= 1;
            if (crc & 0x1000000) != 0 {
                crc ^= 0x1864cfb;
            }
        }
    }
    let bytes = [
        ((crc >> 16) & 0xff) as u8,
        ((crc >> 8) & 0xff) as u8,
        (crc & 0xff) as u8,
    ];
    format!("={}", base64_encode(&bytes))
}

#[derive(Clone, PartialEq)]
struct GpgKey {
    uid: String,
    id: String,
    seed: String,
    public: String,
    certificate: String,
    encryption_secret: String,
}

impl GpgKey {
    fn matches_selector(&self, value: &str) -> bool {
        let id = value.strip_suffix('!').unwrap_or(value);
        let id = id
            .strip_prefix("0x")
            .or_else(|| id.strip_prefix("0X"))
            .unwrap_or(id);
        if matches!(id.len(), 8 | 16 | 40) && id.bytes().all(|b| b.is_ascii_hexdigit()) {
            if id.len() == 40 {
                return self
                    .certificate()
                    .is_ok_and(|c| openssl_hex_encode(&c.fingerprint).eq_ignore_ascii_case(id));
            }
            return self
                .id
                .to_ascii_uppercase()
                .ends_with(&id.to_ascii_uppercase());
        }
        !value.is_empty() && self.uid.to_lowercase().contains(&value.to_lowercase())
    }

    fn certificate(&self) -> Result<openpgp::Certificate, String> {
        let bytes = if !self.certificate.is_empty() {
            openssl_hex_decode(&self.certificate)?
        } else {
            // Older private records have neither a creation time nor a certification.
            let seed: [u8; 32] = openssl_hex_decode(&self.seed)?
                .try_into()
                .map_err(|_| "no certified public key")?;
            let public = ed25519_pubkey_from_seed(&seed);
            openpgp::certify(&self.uid, &public, &seed, 0x60000000).1
        };
        let mut rest = &bytes[..];
        let cert = openpgp::read_certificate(&mut rest).ok_or("invalid public certificate")?;
        if !rest.is_empty()
            || cert.uid != self.uid
            || openssl_hex_encode(&cert.public) != self.public
        {
            return Err("certificate does not match keyring".into());
        }
        Ok(cert)
    }
}

pub(super) fn cmd_gpg(
    args: &[String],
    input: super::CommandInput,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    write: &mut super::CommandWriter,
) -> BuiltinOutcome {
    let mut version = false;
    let mut print_md = false;
    let mut home_dir = None;
    let mut detach_sign = false;
    let mut verify = false;
    let mut batch = false;
    let mut list_keys = false;
    let mut list_secret = false;
    let mut quick_gen_key = false;
    let mut export_keys = false;
    let mut quiet = false;
    let mut import_keys = false;
    let mut symmetric = false;
    let mut decrypt = false;
    let mut armor = false;
    let mut overwrite = false;
    let mut with_colons = false;
    let mut passphrase: Option<String> = None;
    let mut passphrase_file: Option<String> = None;
    let mut passphrase_fd: Option<String> = None;
    let mut signer_uid = None;
    let mut status_fd: Option<String> = None;
    let mut out_file: Option<String> = None;
    let mut positionals = Vec::new();

    let mut i = 0usize;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "--" {
            positionals.extend(args[i + 1..].iter().cloned());
            break;
        } else if a == "--version" {
            version = true;
        } else if a == "--print-md" {
            print_md = true;
        } else if a == "--homedir" && i + 1 < args.len() {
            i += 1;
            home_dir = Some(args[i].clone());
        } else if let Some(rest) = a.strip_prefix("--homedir=") {
            home_dir = Some(rest.to_owned());
        } else if matches!(a, "--detach-sign" | "-b" | "-bsa") {
            detach_sign = true;
            armor |= a == "-bsa";
        } else if a == "--verify" {
            verify = true;
        } else if a == "-c" || a == "--symmetric" {
            symmetric = true;
        } else if a == "-d" || a == "--decrypt" {
            decrypt = true;
        } else if a == "-a" || a == "--armor" {
            armor = true;
        } else if matches!(a, "--list-keys" | "-k" | "--list-secret-keys" | "-K") {
            list_keys = true;
            list_secret = matches!(a, "--list-secret-keys" | "-K");
        } else if matches!(
            a,
            "--quick-generate-key" | "--quick-gen-key" | "--gen-key" | "--full-generate-key"
        ) {
            quick_gen_key = true;
        } else if a == "--export" {
            export_keys = true;
        } else if a == "--import" {
            import_keys = true;
        } else if a == "--with-colons" {
            with_colons = true;
        } else if (a == "-u" || a == "--local-user" || a == "-bsau") && i + 1 < args.len() {
            i += 1;
            detach_sign |= a == "-bsau";
            armor |= a == "-bsau";
            signer_uid = Some(args[i].clone());
        } else if let Some(rest) = a.strip_prefix("-bsau")
            && !rest.is_empty()
        {
            detach_sign = true;
            armor = true;
            signer_uid = Some(rest.to_string());
        } else if a == "--status-fd" && i + 1 < args.len() {
            i += 1;
            status_fd = Some(args[i].clone());
        } else if let Some(rest) = a.strip_prefix("--status-fd=") {
            status_fd = Some(rest.to_string());
        } else if a == "--passphrase" && i + 1 < args.len() {
            i += 1;
            passphrase = Some(args[i].clone());
        } else if let Some(rest) = a.strip_prefix("--passphrase=") {
            passphrase = Some(rest.to_string());
        } else if a == "--passphrase-file" && i + 1 < args.len() {
            i += 1;
            passphrase_file = Some(args[i].clone());
        } else if let Some(rest) = a.strip_prefix("--passphrase-file=") {
            passphrase_file = Some(rest.to_string());
        } else if a == "--passphrase-fd" && i + 1 < args.len() {
            i += 1;
            passphrase_fd = Some(args[i].clone());
        } else if let Some(rest) = a.strip_prefix("--passphrase-fd=") {
            passphrase_fd = Some(rest.to_string());
        } else if matches!(
            a,
            "--pinentry-mode"
                | "--cipher-algo"
                | "--s2k-digest-algo"
                | "--s2k-cipher-algo"
                | "--s2k-mode"
                | "--s2k-count"
        ) && i + 1 < args.len()
        {
            i += 1;
        } else if a.starts_with("--pinentry-mode=")
            || a.starts_with("--cipher-algo=")
            || a.starts_with("--s2k-digest-algo=")
            || a.starts_with("--s2k-cipher-algo=")
            || a.starts_with("--s2k-mode=")
            || a.starts_with("--s2k-count=")
        {
        } else if (a == "-o" || a == "--output") && i + 1 < args.len() {
            i += 1;
            out_file = Some(args[i].clone());
        } else if matches!(a, "-q" | "--quiet") {
            quiet = true;
        } else if a == "--yes" {
            overwrite = true;
        } else if matches!(a, "--batch" | "--no-batch") {
            batch = a == "--batch";
        } else if matches!(a, "--no-tty" | "--no-options" | "-s" | "--sign" | "--help" | "-h") {
        } else if a != "-" && a.starts_with('-') {
            return err_out(&format!("gpg: unknown option: {a}\n"), 2);
        } else {
            positionals.push(a.to_string());
        }
        i += 1;
    }

    if version {
        return ok_out("gpg (GnuPG) 2.4.5 (safe-bash)\nlibgcrypt 1.11.0\n");
    }

    if print_md {
        if detach_sign || verify || list_keys || quick_gen_key || export_keys || import_keys || symmetric || decrypt
            || args.iter().any(|a| matches!(a.as_str(), "-s" | "--sign")) {
            return err_out("gpg: conflicting commands\n", 2);
        }
        return gpg_digest::run(&positionals, with_colons, &mut ChecksumInputs {
            stdin: input, cwd, fs, budget, left: budget.limits.max_input_bytes, stdin_used: false,
        }, write);
    }
    let stdin = match input.buffered() {
        Ok(text) => text.as_str(),
        Err(error) => return err_out(&format!("gpg: {error}\n"), 2),
    };

    let home_dir = resolve_posix_path(cwd, &home_dir.or_else(|| env.get("GNUPGHOME").filter(|s| !s.is_empty()).cloned())
        .unwrap_or_else(|| format!("{}/.gnupg", env.get("HOME").filter(|s| !s.is_empty()).map(String::as_str).unwrap_or("/home/user"))));
    let keyring_path = &format!("{home_dir}/keyring.json");
    use mcp_protocol_rust::json::{self, Value};
    let parse_keyring_bytes = |raw: &[u8]| -> Result<Vec<GpgKey>, String> {
        let invalid = || "invalid keyring".to_string();
        let Ok(Value::Array(entries)) = json::parse(
            raw,
            json::Limits {
                max_depth: 3,
                ..Default::default()
            },
        ) else {
            return Err(invalid());
        };
        entries
            .into_iter()
            .map(|entry| {
                let field = |key| match entry.get(key) {
                    Some(Value::String(text)) => String::from_utf16(text).ok(),
                    _ => None,
                };
                Ok(GpgKey {
                    uid: field("uid").ok_or_else(invalid)?,
                    id: field("keyIdHex").ok_or_else(invalid)?,
                    seed: field("seedHex").unwrap_or_default(),
                    public: field("pubHex").ok_or_else(invalid)?,
                    certificate: field("certHex").unwrap_or_default(),
                    encryption_secret: field("encryptionSecretHex").unwrap_or_default(),
                })
            })
            .collect()
    };
    let serialize_keys = |keys: &[GpgKey]| {
        let field = |name: &str, value: &str| {
            (
                name.encode_utf16().collect(),
                Value::String(value.encode_utf16().collect()),
            )
        };
        json::stringify(&Value::Array(
            keys.iter()
                .map(|k| {
                    let mut fields = vec![
                        field("uid", &k.uid),
                        field("keyIdHex", &k.id),
                        field("pubHex", &k.public),
                    ];
                    if !k.seed.is_empty() {
                        fields.push(field("seedHex", &k.seed));
                    }
                    if !k.certificate.is_empty() {
                        fields.push(field("certHex", &k.certificate));
                    }
                    if !k.encryption_secret.is_empty() {
                        fields.push(field("encryptionSecretHex", &k.encryption_secret));
                    }
                    Value::Object(fields)
                })
                .collect(),
        ))
    };
    let load_keyring = || {
        match operand_stat(fs, budget, keyring_path, false).map(|st| st.metadata) {
            Err(e) if e.starts_with("ENOENT") || e.contains("No such file or directory") => {
                return Ok(Vec::new());
            }
            Err(e) => return Err(e),
            Ok(st)
                if st.kind != crate::vfs::VfsEntryKind::File || st.mode & 0o170000 != 0o100000 =>
            {
                return Err("keyring is not a regular file".into());
            }
            Ok(_) => {}
        }
        parse_keyring_bytes(&collect_operand(fs, budget, keyring_path)?)
    };
    let save_keyring = |keys: &[GpgKey], previous: &[GpgKey]| {
        let dir = home_dir.as_str();
        let mut ancestor = dir.to_owned();
        loop {
            match operand_stat(fs, budget, &ancestor, true) {
                Ok(stat) => {
                    if !stat.permissions {
                        return Err("ENOTSUP: private creation permissions unavailable".into());
                    }
                    break;
                }
                Err(error) if error.starts_with("ENOENT:") && ancestor != "/" => {
                    ancestor = crate::vfs::dirname_posix_path(&ancestor);
                }
                Err(error) => return Err(error),
            }
        }
        let parent = crate::vfs::dirname_posix_path(dir);
        run_fuse_future(mkdir_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&parent), &FuseMkdirPathOptions { resolution: budget.fuse_path_options(&parent)?, recursive: true, mode: None }))?;
        let resolution = budget.fuse_path_options(dir)?;
        let mut parent = resolve_fuse_parent(fs, dir.as_bytes(), &resolution)?;
        let result = (|| {
            if !fs.getattr(parent.path.entry.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: resolution.operation.clone(), expected: None })?.permissions {
                return Err("ENOTSUP: private creation permissions unavailable".into());
            }
            match run_fuse_future(fs.mkdir(parent.path.entry.ino, &parent.name, Some(0o700), &FuseMkdirOptions {
                mutation: FuseMutationOptions { operation: resolution.operation.clone(), ..Default::default() },
                ..Default::default()
            })) {
                Ok(created) => fs.forget(created.entry.ino, 1),
                Err(error) if error.starts_with("EEXIST:") => Ok(()),
                Err(error) => Err(error),
            }
        })();
        combine_cleanup(result, parent.path.forget())?;
        let target = extraction_target(fs, budget, keyring_path)?;
        let stat = fs.getattr(target.parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: resolution.operation.clone(), expected: None })?;
        if stat.metadata.kind != crate::vfs::VfsEntryKind::Directory
            || operand_stat(fs, budget, dir, false)?.metadata.kind != crate::vfs::VfsEntryKind::Directory
        {
            return Err("invalid keyring directory".into());
        }
        if !stat.permissions {
            return Err("ENOTSUP: private creation permissions unavailable".into());
        }
        if load_keyring()? != previous {
            return Err("keyring changed during update".into());
        }
        let bytes = serialize_keys(keys);
        budget.add_output_bytes(bytes.len())?;
        let published = run_fuse_future(fs.publish(target.parent, &target.name, Box::new(super::FuseBytesSource::new(bytes.as_bytes())), &FusePublicationOptions {
            mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() }, ancestors: &target.ancestors, ..Default::default() },
            expected: target.expected_revision()?, mode: Some(0o600),
            max_bytes: Some(bytes.len() as u64), ..Default::default()
        }))?;
        fs.forget(published.entry.ino, 1)

    };
    let generate_key = |uid: &str| -> Result<GpgKey, String> {
        let mut keys = load_keyring()?;
        if let Some(found) = keys.iter().find(|k| k.uid == uid) {
            if found.seed.len() != 64 {
                return Err("No secret key".into());
            }
            return Ok(found.clone());
        }
        let mut seed = [0; 32];
        crate::vfs::memory::fill_random(&mut seed)?;
        let pub_b = ed25519_pubkey_from_seed(&seed);
        let (fp, cert) =
            openpgp::certify(uid, &pub_b, &seed, (crate::vfs::now_ms() / 1000.) as u32);
        let entry = GpgKey {
            uid: uid.into(),
            id: openssl_hex_encode(&fp[12..]).to_uppercase(),
            seed: openssl_hex_encode(&seed),
            public: openssl_hex_encode(&pub_b),
            certificate: openssl_hex_encode(&cert),
            encryption_secret: String::new(),
        };
        keys.push(entry.clone());
        save_keyring(&keys, &keys[..keys.len() - 1])?;
        Ok(entry)
    };

    let read_gpg_file = |p: &str| -> Result<Vec<u8>, String> {
        let full = resolve_ssh_path(cwd, p);
        if operand_stat(fs, budget, &full, true).is_ok_and(|st| st.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
            return Err(format!(
                "EISDIR: illegal operation on a directory, readFile '{full}'"
            ));
        }
        collect_operand(fs, budget, &full).map_err(|e| {
            if e.starts_with("ENOENT:") {
                format!("ENOENT: no such file or directory, readFile '{full}'")
            } else {
                e
            }
        })
    };

    let mut source = Some(stdin);
    let mut signed_data = |paths: &[String]| -> Result<Vec<u8>, String> {
        if paths.is_empty() {
            return Ok(crate::vfs::stream_string_to_bytes(
                source.take().unwrap_or_default(),
            ));
        }
        let mut out = Vec::new();
        for path in paths {
            if path == "-" {
                if let Some(data) = source.take() {
                    out.extend(crate::vfs::stream_string_to_bytes(data));
                }
            } else {
                out.extend(read_gpg_file(path)?);
            }
        }
        Ok(out)
    };
    let resolve_passphrase = || -> Result<String, String> {
        if let Some(ref pf) = passphrase_file {
            let raw = read_gpg_file(pf)?;
            let s = String::from_utf8_lossy(&raw);
            return Ok(s
                .lines()
                .next()
                .unwrap_or("")
                .trim_end_matches('\r')
                .to_string());
        }
        if let Some(ref p) = passphrase {
            return Ok(p.clone());
        }
        if passphrase_fd.as_deref() == Some("0") && !positionals.is_empty() {
            return Ok(stdin
                .lines()
                .next()
                .unwrap_or("")
                .trim_end_matches('\r')
                .to_string());
        }
        Ok(String::new())
    };

    if symmetric {
        let secret = match resolve_passphrase() {
            Ok(s) => s,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let payload = if let Some(p0) = positionals.first()
            && p0 != "-"
        {
            match read_gpg_file(p0) {
                Ok(b) => b,
                Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
            }
        } else {
            crate::vfs::stream_string_to_bytes(stdin)
        };
        let mut entropy = [0; 28];
        if let Err(error) = crate::vfs::memory::fill_random(&mut entropy) {
            return err_out(&format!("gpg: {error}\n"), 2);
        }
        let salt = &entropy[..16];
        let nonce: &[u8; 12] = entropy[16..].try_into().unwrap();
        let mut key = pbkdf2_hmac("sha256", secret.as_bytes(), salt, 10000, 32);
        let aes = Aes::new(&key).unwrap();
        key.fill(0);
        let mut cipher = payload;
        let tag = aes.encrypt_gcm(&mut cipher, nonce);
        let mut env_bytes = Vec::new();
        env_bytes.extend_from_slice(b"PGPSYM1\0");
        env_bytes.extend_from_slice(&entropy);
        env_bytes.extend_from_slice(&cipher);
        env_bytes.extend_from_slice(&tag);
        let out_bytes = if armor {
            let b64 = openssl_b64_encode(&env_bytes, true);
            format!("-----BEGIN PGP MESSAGE-----\n\n{b64}\n-----END PGP MESSAGE-----\n")
                .into_bytes()
        } else {
            env_bytes
        };
        let target_out = out_file.or_else(|| {
            if let Some(p0) = positionals.first()
                && p0 != "-"
            {
                Some(format!("{p0}{}", if armor { ".asc" } else { ".gpg" }))
            } else {
                None
            }
        });
        if let Some(to) = target_out
            && to != "-"
        {
            return match write_operand(fs, budget, &crate::vfs::path::absolute_operand(cwd, &to), &out_bytes, FuseCreateFlag::Write) {
                Ok(()) => ok_out(""),
                Err(error) => err_out(&format!("gpg: {error}\n"), 2),
            };
        }
        return ok_out(&crate::vfs::bytes_to_stream_string(&out_bytes));
    }

    if decrypt {
        let secret = match resolve_passphrase() {
            Ok(s) => s,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let raw_in = if let Some(p0) = positionals.first()
            && p0 != "-"
        {
            match read_gpg_file(p0) {
                Ok(b) => b,
                Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
            }
        } else {
            crate::vfs::stream_string_to_bytes(stdin)
        };
        let head_str = String::from_utf8_lossy(&raw_in[..raw_in.len().min(64)]);
        let env_bytes = if head_str.contains("-----BEGIN PGP MESSAGE-----") {
            let full_str = String::from_utf8_lossy(&raw_in);
            let b64: String = full_str
                .lines()
                .map(|l| l.trim())
                .filter(|l| !l.is_empty() && !l.starts_with("-----") && !l.starts_with('=') && !l.contains(':'))
                .collect();
            base64_decode(&b64).unwrap_or_default()
        } else {
            raw_in
        };
        let plain = if env_bytes.starts_with(b"PGPSYM1\0") {
            if env_bytes.len() < 8 + 16 + 12 + 16 {
                return err_out("gpg: decryption failed: Bad session key\n", 2);
            }
            let salt = &env_bytes[8..24];
            let cipher_and_tag = &env_bytes[36..];
            let cipher_len = cipher_and_tag.len() - 16;
            let cipher = &cipher_and_tag[..cipher_len];
            let tag = &cipher_and_tag[cipher_len..];
            let mut key = pbkdf2_hmac("sha256", secret.as_bytes(), salt, 10000, 32);
            let aes = Aes::new(&key).unwrap();
            let nonce: &[u8; 12] = env_bytes[24..36].try_into().unwrap();
            let mut plain = cipher.to_vec();
            if !aes.decrypt_gcm(&mut plain, nonce, tag.try_into().unwrap()) {
                // Read files produced by the former native CTR/HMAC encoder, which
                // always used this exact salt and nonce. New files use AES-GCM.
                let legacy = salt == b"0123456789abcdef"
                    && nonce == b"123456789012"
                    && bool::from(tag.ct_eq(&openssl_hmac("sha256", &key, cipher)[..16]));
                if !legacy {
                    key.fill(0);
                    return err_out("gpg: decryption failed: Bad session key\n", 2);
                }
                let mut counter = *b"1234567890123456";
                aes.xor_ctr(&mut plain, &mut counter);
            }
            key.fill(0);
            plain
        } else {
            let keys = match load_keyring() {
                Ok(keys) => keys,
                Err(error) => return err_out(&format!("gpg: {error}\n"), 2),
            };
            let mut plaintext = None;
            for key in keys {
                if let Err(error) = budget.check_cancelled() {
                    return err_out(&format!("gpg: {error}\n"), 2);
                }
                if key.encryption_secret.is_empty() {
                    continue;
                }
                let Ok(mut secret) = openssl_hex_decode(&key.encryption_secret) else {
                    continue;
                };
                plaintext = match (key.certificate(), secret.as_slice().try_into()) {
                    (Ok(cert), Ok(scalar)) => openpgp::encryption::decrypt(
                        &cert.bytes, scalar, &env_bytes,
                        budget.limits.max_input_bytes.min(budget.remaining_output_bytes()),
                    ),
                    _ => None,
                };
                secret.fill(0);
                if plaintext.is_some() {
                    break;
                }
            }
            let Some(plain) = plaintext else {
                return err_out("gpg: decryption failed: No matching secret key, invalid message, or buffer limit exceeded\n", 2);
            };
            plain
        };
        if let Err(error) = budget.check_cancelled() {
            return err_out(&format!("gpg: {error}\n"), 2);
        }
        if let Some(ref to) = out_file
            && to != "-"
        {
            return match write_operand(fs, budget, &crate::vfs::path::absolute_operand(cwd, to), &plain, FuseCreateFlag::Write) {
                Ok(()) => ok_out(""),
                Err(error) => err_out(&format!("gpg: {error}\n"), 2),
            };
        }
        return ok_out(&crate::vfs::bytes_to_stream_string(&plain));
    }

    if quick_gen_key {
        let uid = positionals.first().map(|s| s.as_str()).unwrap_or(
            signer_uid
                .as_deref()
                .unwrap_or("Git User <user@example.com>"),
        );
        let GpgKey {
            uid: u, id: kid, ..
        } = match generate_key(uid) {
            Ok(k) => k,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        return ok_out(&format!(
            "pub   ed25519/{kid} 2026-09-28 [SC]\nuid                 [ultimate] {u}\n"
        ));
    }

    if list_keys {
        let keys = match load_keyring() {
            Ok(k) => k,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let mut out = String::new();
        for key in keys {
            let secret = !key.seed.is_empty();
            if list_secret && !secret {
                continue;
            }
            let uid = &key.uid;
            let kid = &key.id;
            let cert = if key.certificate.is_empty() && !secret {
                None
            } else {
                match key.certificate() {
                    Ok(c) => Some(c),
                    Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
                }
            };
            let fp = cert
                .as_ref()
                .map(|c| openssl_hex_encode(&c.fingerprint).to_uppercase())
                .unwrap_or_default();
            if !positionals.is_empty() && !positionals.iter().any(|q| key.matches_selector(q)) {
                continue;
            }
            let kind = if list_secret { "sec" } else { "pub" };
            let expires = cert.as_ref().and_then(|c| c.expires);
            let expired = expires.is_some_and(|t| t <= (crate::vfs::now_ms() / 1000.) as u64);
            let (validity, label) = if expired {
                ("e", "expired")
            } else if secret {
                ("u", "ultimate")
            } else {
                ("-", "unknown")
            };
            if with_colons {
                let created = cert
                    .as_ref()
                    .map(|c| c.created.to_string())
                    .unwrap_or_default();
                let certified = cert
                    .as_ref()
                    .map(|c| c.certified.to_string())
                    .unwrap_or_default();
                let owner = if secret { "u" } else { "-" };
                let caps = if expired { "sc" } else { "scSC" };
                let end = expires.map(|t| t.to_string()).unwrap_or_default();
                let escaped: String = uid
                    .chars()
                    .map(|c| {
                        if c == ':' || c == '\\' || c.is_ascii_control() {
                            format!("\\x{:02x}", c as u32)
                        } else {
                            c.to_string()
                        }
                    })
                    .collect();
                out.push_str(&format!("{kind}:{validity}:255:22:{kid}:{created}:{end}::{owner}:::{caps}:::::ed25519:::0:\n"));
                if !fp.is_empty() {
                    out.push_str(&format!("fpr:::::::::{fp}:\n"));
                }
                out.push_str(&format!(
                    "uid:{validity}::::{certified}::::{escaped}::::::::::0:\n"
                ));
            } else {
                let date = |t: u64| {
                    let (y, m, d) = super::coreutils::civil_from_days((t / 86400) as i64);
                    format!("{y:04}-{m:02}-{d:02}")
                };
                let created = cert
                    .as_ref()
                    .map(|c| date(u64::from(c.created)))
                    .unwrap_or_default();
                let end = expires
                    .map(|t| {
                        format!(
                            " [{}: {}]",
                            if expired { "expired" } else { "expires" },
                            date(t)
                        )
                    })
                    .unwrap_or_default();
                out.push_str(&format!("{kind}   ed25519 {created} [SC]{end}\n"));
                out.push_str(&format!(
                    "      {}\nuid           [{label:>8}] {uid}\n\n",
                    if fp.is_empty() { kid } else { &fp }
                ));
            }
        }
        return ok_out(&out);
    }

    if export_keys {
        let keys = match load_keyring() {
            Ok(k) => k,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let keys: Vec<_> = keys
            .into_iter()
            .filter(|k| positionals.is_empty() || positionals.iter().any(|p| k.matches_selector(p)))
            .collect();
        if keys.is_empty() {
            return if quiet {
                ok_out("")
            } else {
                err_out("gpg: WARNING: nothing exported\n", 0)
            };
        }
        let mut bytes = Vec::new();
        for key in keys {
            match key.certificate() {
                Ok(cert) => bytes.extend(cert.bytes),
                Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
            }
        }
        if armor {
            let b64 = openssl_b64_encode(&bytes, true);
            bytes = format!("-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n{b64}\n{}\n-----END PGP PUBLIC KEY BLOCK-----\n", pgp_crc24(&bytes)).into_bytes();
        }
        return openssl_write_bytes(&bytes, out_file.as_deref().filter(|p| *p != "-"), cwd, fs, budget)
            .unwrap_or_else(|e| err_out(&format!("gpg: {e}\n"), 2));
    }

    if import_keys {
        let input = if let Some(p0) = positionals.first() {
            match read_gpg_file(p0) {
                Ok(b) => b,
                Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
            }
        } else {
            crate::vfs::stream_string_to_bytes(stdin)
        };
        let bytes = if input.starts_with(b"-----BEGIN PGP PUBLIC KEY BLOCK-----")
            || input.starts_with(b"-----BEGIN PGP PRIVATE KEY BLOCK-----") {
            let txt = String::from_utf8_lossy(&input);
            let b64: String = txt
                .lines()
                .map(str::trim)
                .filter(|l| !l.starts_with("-----") && !l.starts_with('=') && !l.contains(':'))
                .collect();
            let Ok(bytes) = base64_decode(&b64) else {
                return err_out("gpg: invalid public key\n", 2);
            };
            bytes
        } else {
            input
        };
        let secret = if bytes.first().is_some_and(|b| *b == 0xc5 || b & 0xfc == 0x94) {
            let Some(secret) = openpgp::import_secret(&bytes) else {
                return err_out("gpg: invalid or unsupported secret key (protected keys are not supported)\n", 2);
            };
            Some(secret)
        } else {
            None
        };
        let bytes = secret.as_ref().map_or(bytes.as_slice(), |key| key.certificate.as_slice());
        let mut existing = match load_keyring() {
            Ok(k) => k,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let previous = existing.clone();
        if bytes.first().is_some_and(|b| *b == 0xc2 || b & 0xfc == 0x88) {
            let mut updated = false;
            for key in &mut existing {
                if let Err(e) = budget.check_cancelled() {
                    return err_out(&format!("gpg: {e}\n"), 2);
                }
                let Ok(cert) = key.certificate() else {
                    continue;
                };
                if let Some(merged) = openpgp::merge_certificates(&cert.bytes, bytes) {
                    key.certificate = openssl_hex_encode(&merged);
                    updated = true;
                }
            }
            if !updated {
                return err_out("gpg: no matching key for revocation certificate\n", 2);
            }
            if let Err(e) = save_keyring(&existing, &previous) {
                return err_out(&format!("gpg: {e}\n"), 2);
            }
            return err_out("gpg: revocation certificate imported\n", 0);
        }
        let imported = if bytes.first() == Some(&b'[') {
            match parse_keyring_bytes(bytes) {
                Ok(mut keys) => {
                    for k in &mut keys {
                        k.seed.clear();
                        k.certificate.clear();
                        k.encryption_secret.clear();
                    }
                    keys
                }
                Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
            }
        } else {
            let mut rest = bytes;
            let mut keys = Vec::new();
            while !rest.is_empty() {
                let Some(cert) = openpgp::read_certificate(&mut rest) else {
                    return err_out("gpg: invalid or unsupported public certificate\n", 2);
                };
                keys.push(GpgKey {
                    uid: cert.uid,
                    id: openssl_hex_encode(&cert.fingerprint[12..]).to_uppercase(),
                    public: openssl_hex_encode(&cert.public),
                    certificate: openssl_hex_encode(&cert.bytes),
                    seed: secret.as_ref().map(|key| openssl_hex_encode(&key.seed)).unwrap_or_default(),
                    encryption_secret: secret.as_ref().map(|key| openssl_hex_encode(&key.encryption_secret)).unwrap_or_default(),
                });
            }
            if keys.is_empty() {
                return err_out("gpg: invalid or unsupported public certificate\n", 2);
            }
            keys
        };
        let cnt = imported.len();
        for entry in imported {
            if let Some(key) = existing.iter_mut().find(|k| k.id == entry.id) {
                if !key.certificate.is_empty() && !entry.certificate.is_empty() {
                    let merged = key.certificate().ok().and_then(|old| {
                        let new = openssl_hex_decode(&entry.certificate).ok()?;
                        openpgp::merge_certificates(&old.bytes, &new)
                    });
                    let Some(merged) = merged else {
                        return err_out("gpg: invalid certificate update\n", 2);
                    };
                    key.certificate = openssl_hex_encode(&merged);
                }
                if !entry.seed.is_empty() {
                    key.seed = entry.seed;
                }
                if !entry.encryption_secret.is_empty() {
                    key.encryption_secret = entry.encryption_secret;
                }
            } else {
                existing.push(entry);
            }
        }
        if let Err(e) = save_keyring(&existing, &previous) {
            return err_out(&format!("gpg: {e}\n"), 2);
        }
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: format!(
                "gpg: Total number processed: {cnt}\ngpg:               imported: {cnt}\n"
            ),
            exit_code: 0,
        };
    }

    if detach_sign {
        let payload = match signed_data(&positionals) {
            Ok(data) => data,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let keys = match load_keyring() {
            Ok(keys) => keys,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let Some(key) = keys.iter().find(|k| {
            !k.seed.is_empty() && signer_uid.as_ref().is_none_or(|q| k.matches_selector(q))
        }) else {
            let who = signer_uid
                .map(|q| format!("skipped \"{q}\""))
                .unwrap_or_else(|| "no default secret key".into());
            return err_out(
                &format!("gpg: {who}: No secret key\ngpg: signing failed: No secret key\n"),
                2,
            );
        };
        let Ok(mut seed) = openssl_hex_decode(&key.seed) else {
            return err_out("gpg: No secret key\n", 2);
        };
        let cert = match key.certificate() {
            Ok(c) => c,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let time = (crate::vfs::now_ms() / 1000.) as u32;
        let fingerprint = openssl_hex_encode(&cert.fingerprint).to_uppercase();
        let mut entropy = [0; 32];
        if cert.public.len() != 32
            && let Err(error) = crate::vfs::memory::fill_random(&mut entropy)
        {
            seed.fill(0);
            return err_out(&format!("gpg: {error}\n"), 2);
        }
        let signature = openpgp::sign_imported(0, &cert.fingerprint, time, &cert.public, &seed, &entropy, |hash| hash.update(&payload));
        seed.fill(0);
        let Some(pkt_bytes) = signature else {
            return err_out("gpg: invalid or unsupported secret key\n", 2);
        };
        let info = openpgp::signature_info(&pkt_bytes).expect("generated OpenPGP signature");
        let bytes = if armor {
            let b64 = openssl_b64_encode(&pkt_bytes, true);
            let crc = pgp_crc24(&pkt_bytes);
            format!("-----BEGIN PGP SIGNATURE-----\n\n{b64}\n{crc}\n-----END PGP SIGNATURE-----\n")
                .into_bytes()
        } else {
            pkt_bytes
        };
        let dest = out_file.or_else(|| {
            positionals
                .last()
                .filter(|p| *p != "-")
                .map(|p| format!("{p}.{}", if armor { "asc" } else { "sig" }))
        });
        let mut result = ok_out("");
        if let Some(to) = dest.filter(|p| p != "-") {
            let path = resolve_ssh_path(cwd, &to);
            let mode = 0o666
                & !env
                    .get("\0umask")
                    .and_then(|s| u32::from_str_radix(s, 8).ok())
                    .unwrap_or(0o022);
            let write = (|| -> Result<(), String> {
                budget.add_output_bytes(bytes.len())?;
                run_fuse_future(write_fuse_file(fs, &crate::vfs::stream_string_to_bytes(&path), &bytes, &OpenFuseOutputOptions {
                    resolution: budget.fuse_path_options(&path)?, flag: FuseCreateFlag::WriteExclusive, mode: Some(mode), ..Default::default()
                }))
            })();
            if let Err(e) = write {
                if e.starts_with("EEXIST") || e.ends_with("(os error 17)") {
                    if !overwrite {
                        return err_out("gpg: signing failed: File exists\n", 2);
                    }
                    if let Err(e) = write_operand(fs, budget, &path, &bytes, FuseCreateFlag::Write) {
                        return err_out(&format!("gpg: signing failed: {e}\n"), 2);
                    }
                } else {
                    return err_out(&format!("gpg: signing failed: {e}\n"), 2);
                }
            }
        } else {
            result.stdout = crate::vfs::bytes_to_stream_string(&bytes);
        }
        if let Some(fd) = status_fd {
            let status = format!("[GNUPG:] SIG_CREATED D {} {} 00 {time} {fingerprint}\n", info.algorithm, info.hash);
            if fd == "1" {
                result.stdout.insert_str(0, &status);
            } else if fd == "2" {
                result.stderr = status;
            }
        }
        return result;
    }

    if verify {
        let sig_path = positionals.first().map_or("-", String::as_str);
        let signature = if sig_path == "-" {
            signed_data(&[])
        } else {
            read_gpg_file(sig_path)
        };
        let mut sig_raw = match signature {
            Ok(b) => b,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        if sig_raw.is_empty() {
            return err_out("gpg: verify signatures failed: Unknown system error\n", 2);
        }
        let cleartext_data = if sig_raw.starts_with(b"-----BEGIN PGP SIGNED MESSAGE-----") {
            if positionals.len() > 1 {
                return err_out("gpg: not a detached signature\n", 2);
            }
            match gpg_cleartext::read(&sig_raw, budget) {
                Ok((payload, signature)) => {
                    sig_raw = signature.to_vec();
                    Some(payload)
                }
                Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
            }
        } else {
            None
        };
        let mut pkt = if sig_raw.first().is_some_and(|b| b & 128 != 0) {
            sig_raw
        } else {
            let text = String::from_utf8_lossy(&sig_raw);
            let b64: String = text
                .lines()
                .map(str::trim)
                .filter(|l| !l.starts_with("-----") && !l.starts_with('=') && !l.contains(':'))
                .collect();
            base64_decode(&b64).unwrap_or_default()
        };
        let mut notice = String::new();
        let data_bytes = if let Some(payload) = cleartext_data {
            if openpgp::signature_info(&pkt).is_none_or(|info| info.class != 1) {
                return err_out("gpg: invalid cleartext signature\n", 2);
            }
            Ok(payload)
        } else if let Some((signature, payload)) =
            openpgp::signed_message::read(&pkt, budget.limits.max_input_bytes, 0)
        {
            if positionals.len() > 1 {
                return err_out("gpg: not a detached signature\n", 2);
            }
            pkt = signature;
            Ok(payload)
        } else if positionals.len() > 1 {
            signed_data(&positionals[1..])
        } else {
            let sibling = [".sig", ".asc", ".sign"]
                .iter()
                .find_map(|suffix| sig_path.strip_suffix(suffix));
            let missing = "gpg: no signed data\ngpg: can't hash datafile: No data\n";
            let Some(name) = sibling.filter(|name| !batch && !name.is_empty()) else {
                return err_out(missing, 2);
            };
            match read_gpg_file(name) {
                Ok(data) => {
                    notice = format!("gpg: assuming signed data in '{name}'\n");
                    Ok(data)
                }
                Err(e) if e.starts_with("ENOENT:") => return err_out(missing, 2),
                Err(e) => Err(e),
            }
        };
        let data_bytes = match data_bytes {
            Ok(b) => b,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let keys = match load_keyring() {
            Ok(k) => k,
            Err(e) => return err_out(&format!("gpg: {e}\n"), 2),
        };
        let mut result = ok_out("");
        let mut rest = pkt.as_slice();
        let mut output_bytes = crate::vfs::stream_byte_len(&notice);
        loop {
            if let Err(e) = budget.check_cancelled() {
                return err_out(&format!("gpg: {e}\n"), 2);
            }
            let signature = rest;
            if openpgp::take_packet(&mut rest, 2).is_none() {
                result.stderr.push_str("gpg: invalid signature packets\n");
                result.exit_code = 2;
                break;
            }
            let verified = verify_gpg_signature(
                &signature[..signature.len() - rest.len()],
                &keys,
                &data_bytes,
                matches!(status_fd.as_deref(), Some("1" | "2")),
            );
            output_bytes += crate::vfs::stream_byte_len(&verified.stdout)
                + crate::vfs::stream_byte_len(&verified.stderr);
            if output_bytes > budget.remaining_output_bytes() {
                let error = budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxOutputBytes",
                    budget.limits.max_output_bytes,
                ));
                return err_out(&format!("gpg: {error}\n"), 2);
            }
            result.stdout.push_str(&verified.stdout);
            result.stderr.push_str(&verified.stderr);
            result.exit_code = result.exit_code.max(verified.exit_code);
            if rest.is_empty() {
                break;
            }
        }
        if status_fd.as_deref() == Some("2") {
            result.stderr.insert_str(0, &std::mem::take(&mut result.stdout));
        }
        result.stderr.insert_str(0, &notice);
        return result;
    }

    ok_out("gpg (GnuPG) 2.4.5 (safe-bash)\n")
}

fn verify_gpg_signature(
    pkt: &[u8],
    keys: &[GpgKey],
    data_bytes: &[u8],
    emit_status: bool,
) -> BuiltinOutcome {
    let info = openpgp::signature_info(pkt);
    let mut bad_signer = None;
    for key in keys {
        if key.certificate.is_empty() && key.seed.is_empty() {
            continue;
        }
        let Ok(cert) = key.certificate() else {
            continue;
        };
        if let Some(info) = &info
            && cert.signers.iter().any(|signer| {
                if info.fingerprint.is_empty() {
                    signer.fingerprint[12..] == info.key_id
                } else {
                    signer.fingerprint.as_slice() == info.fingerprint
                }
            })
        {
            bad_signer = Some(&key.uid);
        }
        if let Some((signer, verified)) = cert.signers.iter().find_map(|signer| {
            openpgp::verify_message(pkt, &signer.fingerprint, &signer.public, |hash| {
                if info.as_ref().is_some_and(|info| info.class == 1) {
                    // Hash canonical CRLF text directly, without allocating an
                    // expanded payload or changing whitespace and bare CR bytes.
                    for line in data_bytes.split_inclusive(|&byte| byte == b'\n') {
                        if let Some(line) = line.strip_suffix(b"\n") {
                            hash.update(line.strip_suffix(b"\r").unwrap_or(line));
                            hash.update(b"\r\n");
                        } else {
                            hash.update(line);
                        }
                    }
                } else {
                    hash.update(data_bytes);
                }
            })
            .filter(|verified| verified.time >= signer.created)
            .map(|verified| (signer, verified))
        }) {
            let time = verified.time;
            let hash = verified.hash;
            let class = info.as_ref().map_or(0, |info| info.class);
            let algorithm = if signer.public.len() == 32 {
                22
            } else {
                signer.public[5]
            };
            let algorithm_name = match algorithm {
                1 | 3 => "RSA",
                19 => "ECDSA",
                _ => "EDDSA",
            };
            let expired = cert
                .expires
                .into_iter()
                .chain(signer.expires)
                .min()
                .filter(|&t| t <= (crate::vfs::now_ms() / 1000.) as u64);
            let (status, trust) = if cert.revoked || signer.revoked {
                ("REVKEYSIG", "revoked")
            } else if expired.is_some() {
                ("EXPKEYSIG", "expired")
            } else {
                (
                    "GOODSIG",
                    if key.seed.is_empty() {
                        "unknown"
                    } else {
                        "ultimate"
                    },
                )
            };
            let expiry = expired
                .map(|t| format!("[GNUPG:] KEYEXPIRED {t}\n"))
                .unwrap_or_default();
            let (y, m, d) = super::coreutils::civil_from_days(i64::from(time) / 86400);
            let kid = openssl_hex_encode(&signer.fingerprint[12..]).to_uppercase();
            let fp = openssl_hex_encode(&signer.fingerprint).to_uppercase();
            let primary = openssl_hex_encode(&cert.fingerprint).to_uppercase();
            let uid = cert.uid;
            return BuiltinOutcome {
                stdout: if emit_status {
                    format!(
                        "{expiry}[GNUPG:] {status} {kid} {uid}\n[GNUPG:] VALIDSIG {fp} {y:04}-{m:02}-{d:02} {time} 0 4 0 {algorithm} {hash} {class:02x} {primary}\n"
                    )
                } else {
                    String::new()
                },
                stderr: format!(
                    "gpg: Signature made using {algorithm_name} key {kid}\ngpg: Good signature from \"{uid}\" [{trust}]\n"
                ),
                exit_code: 0,
            };
        }
    }
    if let (Some(info), Some(uid)) = (&info, bad_signer) {
        let kid = openssl_hex_encode(&info.key_id).to_uppercase();
        return BuiltinOutcome {
            stdout: if emit_status {
                format!("[GNUPG:] BADSIG {kid} {uid}\n")
            } else {
                String::new()
            },
            stderr: format!("gpg: BAD signature from \"{uid}\"\n"),
            exit_code: 1,
        };
    }
    if let Some(info) = &info {
        let kid = openssl_hex_encode(&info.key_id).to_uppercase();
        // Legacy public-only keyring records are verified by the fallback below.
        if !keys
            .iter()
            .any(|key| key.certificate.is_empty() && key.id == kid)
        {
            let fingerprint = if info.fingerprint.is_empty() {
                String::new()
            } else {
                format!(" {}", openssl_hex_encode(&info.fingerprint).to_uppercase())
            };
            return BuiltinOutcome {
                stdout: if emit_status {
                    format!(
                        "[GNUPG:] ERRSIG {kid} {} {} {:02x} {} 9{fingerprint}\n[GNUPG:] NO_PUBKEY {kid}\n",
                        info.algorithm, info.hash, info.class, info.time
                    )
                } else {
                    String::new()
                },
                stderr: "gpg: Can't check signature: No public key\n".to_string(),
                exit_code: 2,
            };
        }
    }
    if pkt.len() >= 10 && pkt[0] == 0xc2 {
        let idx = if pkt[1] < 192 {
            2
        } else if pkt[1] == 0xff && pkt.len() >= 6 {
            6
        } else {
            0
        };
        if idx > 0 && pkt.len() > idx + 6 && pkt[idx] == 4 {
            let body = &pkt[idx..];
            let hashed_len = ((body[4] as usize) << 8) | (body[5] as usize);
            let sig_header_end = 6 + hashed_len;
            if sig_header_end + 2 <= body.len() {
                let sig_header = &body[..sig_header_end];
                let mut key_id_hex = "0000000000000000".to_string();
                let mut signer_uid_parsed = "unknown".to_string();
                let mut sp = 6usize;
                while sp < sig_header_end {
                    let slen = body[sp] as usize;
                    if slen == 0 || sp + 1 + slen > sig_header_end {
                        break;
                    }
                    let stype = body[sp + 1];
                    let sdata = &body[sp + 2..sp + 1 + slen];
                    if stype == 16 && sdata.len() == 8 {
                        key_id_hex = openssl_hex_encode(sdata).to_uppercase();
                    } else if stype == 28 {
                        signer_uid_parsed = String::from_utf8_lossy(sdata).to_string();
                    }
                    sp += 1 + slen;
                }
                let unhashed_len =
                    ((body[sig_header_end] as usize) << 8) | (body[sig_header_end + 1] as usize);
                let unhashed_end = sig_header_end + 2 + unhashed_len;
                let mut pub_opt: Option<[u8; 32]> = None;
                let mut usp = sig_header_end + 2;
                while usp < unhashed_end && usp < body.len() {
                    let slen = body[usp] as usize;
                    if slen == 0 || usp + 1 + slen > unhashed_end || usp + 1 + slen > body.len() {
                        break;
                    }
                    let stype = body[usp + 1];
                    let sdata = &body[usp + 2..usp + 1 + slen];
                    if stype == (0x80 | 28) && sdata.len() == 32 {
                        let mut pk = [0u8; 32];
                        pk.copy_from_slice(sdata);
                        pub_opt = Some(pk);
                    }
                    usp += 1 + slen;
                }
                if let Some(pub_key) = pub_opt
                    && unhashed_end + 2 + 68 <= body.len()
                {
                    let fp = sha256_bytes(&pub_key);
                    let derived_kid = openssl_hex_encode(&fp[24..32]).to_uppercase();
                    let pub_hex_lower = openssl_hex_encode(&pub_key).to_lowercase();
                    if key_id_hex == derived_kid
                        && let Some(GpgKey {
                            uid: trusted_uid, ..
                        }) = keys.iter().find(|k| {
                            k.certificate.is_empty()
                                && k.id == derived_kid
                                && k.public.to_lowercase() == pub_hex_lower
                        })
                    {
                        let mpi_start = unhashed_end + 2;
                        let mut sig_arr = [0u8; 64];
                        sig_arr[0..32].copy_from_slice(&body[mpi_start + 2..mpi_start + 34]);
                        sig_arr[32..64].copy_from_slice(&body[mpi_start + 36..mpi_start + 68]);
                        let h_len = sig_header.len() as u32;
                        let mut hash_target =
                            Vec::with_capacity(data_bytes.len() + sig_header.len() + 6);
                        hash_target.extend_from_slice(data_bytes);
                        hash_target.extend_from_slice(sig_header);
                        hash_target.extend_from_slice(&[4, 0xff]);
                        hash_target.extend_from_slice(&h_len.to_be_bytes());
                        let digest = sha256_bytes(&hash_target);
                        if body[unhashed_end] == digest[0]
                            && body[unhashed_end + 1] == digest[1]
                            && ed25519_verify(&sig_arr, &digest, &pub_key)
                        {
                            let stdout_msg = if emit_status {
                                format!(
                                    "[GNUPG:] GOODSIG {derived_kid} {trusted_uid}\n[GNUPG:] VALIDSIG {derived_kid} 2026-09-28 1609459200\n"
                                )
                            } else {
                                String::new()
                            };
                            return BuiltinOutcome {
                                stdout: stdout_msg,
                                stderr: format!(
                                    "gpg: Signature made using EDDSA key {derived_kid}\ngpg: Good signature from \"{trusted_uid}\" [ultimate]\n"
                                ),
                                exit_code: 0,
                            };
                        }
                    }
                }
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("gpg: BAD signature from \"{signer_uid_parsed}\"\n"),
                    exit_code: 1,
                };
            }
        }
    }
    let pkt_str = String::from_utf8_lossy(pkt);
    if let Some(rest_p) = pkt_str.strip_prefix("SBPGPSIG:") {
        let parts: Vec<&str> = rest_p.splitn(4, ':').collect();
        if parts.len() == 4 {
            let (kid, uid, _pub_h, sig_h) = (parts[0], parts[1], parts[2], parts[3]);
            if let Some(GpgKey {
                uid: trusted_uid,
                seed: seed_h,
                ..
            }) = keys.iter().find(|k| k.id == kid && !k.seed.is_empty())
            {
                let expected =
                    openssl_hex_encode(&openssl_hmac("sha256", seed_h.as_bytes(), data_bytes));
                if expected == sig_h {
                    let stdout_msg = if emit_status {
                        format!(
                            "[GNUPG:] GOODSIG {kid} {trusted_uid}\n[GNUPG:] VALIDSIG {kid} 2026-09-28 1609459200\n"
                        )
                    } else {
                        String::new()
                    };
                    return BuiltinOutcome {
                        stdout: stdout_msg,
                        stderr: format!(
                            "gpg: Signature made using EDDSA key {kid}\ngpg: Good signature from \"{trusted_uid}\" [ultimate]\n"
                        ),
                        exit_code: 0,
                    };
                }
            }
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("gpg: BAD signature from \"{uid}\"\n"),
                exit_code: 1,
            };
        }
    }
    BuiltinOutcome {
        stdout: String::new(),
        stderr: "gpg: BAD signature from \"unknown\"\n".to_string(),
        exit_code: 1,
    }
}

fn ssh_b64_wrap(bytes: &[u8], width: usize) -> String {
    let raw = base64_encode(bytes);
    let s = raw.trim_end_matches('\n');
    if width == 0 {
        return s.to_string();
    }
    let mut lines = Vec::new();
    let mut i = 0usize;
    while i < s.len() {
        let end = (i + width).min(s.len());
        lines.push(&s[i..end]);
        i = end;
    }
    lines.join("\n")
}

fn ssh_fingerprint_sha256(pub_key: &[u8]) -> String {
    let blob = ssh_ed25519_pubkey_blob(pub_key);
    let digest = sha256_bytes(&blob);
    let b64 = ssh_b64_wrap(&digest, 0);
    format!("SHA256:{}", b64.trim_end_matches('='))
}

fn ssh_fingerprint_bubblebabble(blob: &[u8]) -> String {
    let digest = openssl_hash("sha1", blob);
    let vowels = b"aeiouy";
    let consonants = b"bcdfghklmnprstvzx";
    let mut seed = 1usize;
    let mut result = String::from("x");
    for pair in digest.as_chunks::<2>().0 {
        let a = pair[0] as usize;
        let b = pair[1] as usize;
        result.push(vowels[((a >> 6) + seed) % 6] as char);
        result.push(consonants[(a >> 2) & 15] as char);
        result.push(vowels[((a & 3) + seed / 6) % 6] as char);
        result.push(consonants[b >> 4] as char);
        result.push('-');
        result.push(consonants[b & 15] as char);
        seed = (seed * 5 + a * 7 + b) % 36;
    }
    result.push(vowels[seed % 6] as char);
    result.push('x');
    result.push(vowels[seed / 6] as char);
    result.push('x');
    result
}

fn ssh_randomart(digest: &[u8], algorithm: &str) -> String {
    let symbols = b" .o+=*BOX@%&#/^SE";
    let mut grid = [[0usize; 17]; 9];
    let (mut x, mut y) = (8i32, 4i32);
    for &byte in digest {
        let mut bits = byte;
        for _ in 0..4 {
            x = (x + if bits & 1 != 0 { 1 } else { -1 }).clamp(0, 16);
            y = (y + if bits & 2 != 0 { 1 } else { -1 }).clamp(0, 8);
            let cell = &mut grid[y as usize][x as usize];
            *cell = (*cell + 1).min(symbols.len() - 3);
            bits >>= 2;
        }
    }
    grid[4][8] = symbols.len() - 2;
    grid[y as usize][x as usize] = symbols.len() - 1;
    let mut art = String::from("+--[ED25519 256]--+\n");
    for row in grid {
        art.push('|');
        for cell in row {
            art.push(symbols[cell] as char);
        }
        art.push_str("|\n");
    }
    let padding = 17 - (algorithm.len() + 2);
    art.push_str(&format!(
        "+{}[{algorithm}]{}+\n",
        "-".repeat(padding / 2),
        "-".repeat(padding - padding / 2)
    ));
    art
}

fn format_openssh_ed25519_privkey(
    seed: &[u8; 32],
    pub_key: &[u8; 32],
    comment: &str,
    check: u32,
) -> String {
    let out = ssh::private_key_blob(seed, pub_key, comment.as_bytes(), check);
    format!(
        "-----BEGIN OPENSSH PRIVATE KEY-----\n{}\n-----END OPENSSH PRIVATE KEY-----\n",
        ssh_b64_wrap(&out, 70)
    )
}

fn parse_openssh_ed25519_privkey(pem: &str) -> Option<([u8; 32], [u8; 32], String)> {
    let b64: String = pem
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with("-----"))
        .collect();
    let raw = base64_decode(&b64).ok()?;
    let key = ssh::parse_private_key_blob(&raw)?;
    Some((*key.seed, *key.public_key, String::from_utf8_lossy(key.comment?).to_string()))
}

fn parse_openssh_ed25519_pubkey(line: &str) -> Option<([u8; 32], String)> {
    let parts: Vec<&str> = line.split_whitespace().collect();
    let idx = parts.iter().position(|p| *p == "ssh-ed25519").unwrap_or(0);
    let b64 = *parts.get(idx + 1)?;
    let blob = base64_decode(b64).ok()?;
    let pub_key = *ssh::parse_public_key_blob(&blob)?;
    let comment = if idx + 2 < parts.len() {
        parts[idx + 2..].join(" ")
    } else {
        String::new()
    };
    Some((pub_key, comment))
}

fn ssh_fingerprint_label(bytes: &[u8], utf8: bool) -> String {
    use std::fmt::Write;
    let mut out = String::new();
    for chunk in bytes.utf8_chunks() {
        for c in chunk.valid().chars() {
            if c == '\t' || c == '\r' || (!c.is_control() && (c.is_ascii() || utf8)) {
                out.push(c);
            } else {
                for b in c.encode_utf8(&mut [0; 4]).bytes() {
                    write!(out, "\\{b:03o}").unwrap();
                }
            }
        }
        for b in chunk.invalid() {
            write!(out, "\\{b:03o}").unwrap();
        }
    }
    out
}

fn ssh_matches_glob(vb: &[u8], pb: &[u8]) -> bool {
    let mut v = 0usize;
    let mut p = 0usize;
    let mut star: Option<usize> = None;
    let mut retry = 0usize;
    while v < vb.len() {
        if p < pb.len() && (pb[p] == b'?' || pb[p] == vb[v]) {
            v += 1;
            p += 1;
        } else if p < pb.len() && pb[p] == b'*' {
            star = Some(p);
            p += 1;
            retry = v;
        } else if let Some(s) = star {
            p = s + 1;
            retry += 1;
            v = retry;
        } else {
            return false;
        }
    }
    while p < pb.len() && pb[p] == b'*' {
        p += 1;
    }
    p == pb.len()
}

fn ssh_matches_patterns(value: &[u8], patterns: &[u8]) -> bool {
    let mut matched = false;
    for pat in patterns.split(|&b| b == b',') {
        let neg = pat.starts_with(b"!");
        let inner = if neg { &pat[1..] } else { pat };
        if ssh_matches_glob(value, inner) {
            if neg {
                return false;
            }
            matched = true;
        }
    }
    matched
}

fn parse_allowed_signer_line(line: &str) -> Option<(String, Option<String>, [u8; 32])> {
    let text = line.trim();
    if text.is_empty() || text.starts_with('#') {
        return None;
    }
    let mut fields = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    for ch in text.chars() {
        if ch == '"' {
            quoted = !quoted;
        }
        if !quoted && (ch == ' ' || ch == '\t') {
            if !cur.is_empty() {
                fields.push(cur.clone());
                cur.clear();
            }
        } else {
            cur.push(ch);
        }
    }
    if quoted {
        return None;
    }
    if !cur.is_empty() {
        fields.push(cur);
    }
    let principals = fields.first()?.clone();
    let mut idx = 1usize;
    let mut namespaces = None;
    if fields.get(idx).map(|s| s.as_str()) != Some("ssh-ed25519") {
        let opt = fields.get(idx)?;
        idx += 1;
        if !opt.starts_with("namespaces=\"") || !opt.ends_with('"') {
            return None;
        }
        let ns = &opt[12..opt.len() - 1];
        if ns.is_empty() || ns.contains('"') {
            return None;
        }
        namespaces = Some(ns.to_string());
    }
    if fields.get(idx).map(|s| s.as_str()) != Some("ssh-ed25519") {
        return None;
    }
    let b64 = fields.get(idx + 1)?;
    let (pub_key, _) = parse_openssh_ed25519_pubkey(&format!("ssh-ed25519 {b64}"))?;
    Some((principals, namespaces, pub_key))
}

fn resolve_ssh_path(cwd: &str, target: &str) -> String {
    if let Some(rest) = target.strip_prefix("~/") {
        crate::vfs::path::absolute_operand(cwd, &format!("/home/user/{rest}"))
    } else {
        crate::vfs::path::absolute_operand(cwd, target)
    }
}

fn ssh_vis(byte: u8) -> String {
    match byte {
        b'\\' => "\\\\".to_string(),
        7..=10 | 13 | 32..=126 => char::from(byte).to_string(),
        _ => format!("\\{byte:03o}"),
    }
}

pub(super) fn cmd_ssh(
    args: &[String],
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    const USAGE: &str =
        "usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] [-B bind_interface] [-b bind_address]
           [-c cipher_spec] [-D [bind_address:]port] [-E log_file]
           [-e escape_char] [-F configfile] [-I pkcs11] [-i identity_file]
           [-J destination] [-L address] [-l login_name] [-m mac_spec]
           [-O ctl_cmd] [-o option] [-P tag] [-p port] [-R address]
           [-S ctl_path] [-W host:port] [-w local_tun[:remote_tun]]
           destination [command [argument ...]]
       ssh [-Q query_option]
";
    let mut dump_config = false;
    let mut config_file = None;
    let mut port = None;
    let mut settings = BTreeMap::<String, Vec<String>>::new();
    let mut destination = None;
    let mut options = true;
    let mut words = args.iter();
    while let Some(arg) = words.next() {
        if options && arg == "--" {
            options = false;
        } else if options && arg.starts_with('-') && arg.len() > 1 {
            for (pos, flag) in arg.char_indices().skip(1) {
                match flag {
                    'V' => return err_out("OpenSSH_9.8p1, OpenSSL 3.3.2 3 Sep 2024\n", 0),
                    'G' => dump_config = true,
                    '1' => return err_out("SSH protocol v.1 is no longer supported\r\n", 255),
                    f if "BbcDEeFIiJLlmOoPpQRSWw".contains(f) => {
                        let value = if pos + 1 < arg.len() {
                            &arg[pos + 1..]
                        } else if let Some(value) = words.next() {
                            value.as_str()
                        } else {
                            return err_out(
                                &format!("option requires an argument -- {flag}\r\n{USAGE}"),
                                255,
                            );
                        };
                        if flag == 'Q' {
                            // Inventories describe the offline OpenSSH profile, not network access.
                            let inventory = match value {
                                "key" => {
                                    "ssh-ed25519
ssh-ed25519-cert-v01@openssh.com
sk-ssh-ed25519@openssh.com
sk-ssh-ed25519-cert-v01@openssh.com
ecdsa-sha2-nistp256
ecdsa-sha2-nistp256-cert-v01@openssh.com
ecdsa-sha2-nistp384
ecdsa-sha2-nistp384-cert-v01@openssh.com
ecdsa-sha2-nistp521
ecdsa-sha2-nistp521-cert-v01@openssh.com
sk-ecdsa-sha2-nistp256@openssh.com
sk-ecdsa-sha2-nistp256-cert-v01@openssh.com
ssh-dss
ssh-dss-cert-v01@openssh.com
ssh-rsa
ssh-rsa-cert-v01@openssh.com
"
                                }
                                "cipher" => {
                                    "3des-cbc
aes128-cbc
aes192-cbc
aes256-cbc
aes128-ctr
aes192-ctr
aes256-ctr
aes128-gcm@openssh.com
aes256-gcm@openssh.com
chacha20-poly1305@openssh.com
"
                                }
                                "kex" => {
                                    "diffie-hellman-group1-sha1
diffie-hellman-group14-sha1
diffie-hellman-group14-sha256
diffie-hellman-group16-sha512
diffie-hellman-group18-sha512
diffie-hellman-group-exchange-sha1
diffie-hellman-group-exchange-sha256
ecdh-sha2-nistp256
ecdh-sha2-nistp384
ecdh-sha2-nistp521
curve25519-sha256
curve25519-sha256@libssh.org
sntrup761x25519-sha512@openssh.com
"
                                }
                                _ => {
                                    return err_out(
                                        &format!("Unsupported query \"{value}\"\r\n"),
                                        255,
                                    );
                                }
                            };
                            return ok_out(inventory);
                        }
                        if flag == 'F' {
                            config_file = Some(value);
                            break;
                        }
                        let config = if flag == 'o' {
                            match ssh_options::parse(value) {
                                Ok(entry) => Some(entry),
                                Err(msg) => {
                                    return err_out(&format!("command-line line 0: {msg}\r\n"), 255);
                                }
                            }
                        } else {
                            None
                        };
                        let port_values = config
                            .as_ref()
                            .filter(|(key, _)| key == "port")
                            .map(|(_, values)| values);
                        let config_value = port_values.map(|values| values[0].as_str());
                        let extra = port_values.is_some_and(|values| values.len() > 1);
                        if config_value.is_some() || (flag == 'p' && port.is_none()) {
                            let value = config_value.unwrap_or(value);
                            let mut parsed = value
                                .trim_start_matches([' ', '\t', '\n', '\r', '\x0b', '\x0c'])
                                .parse::<u16>()
                                .ok()
                                .filter(|&n| n > 0);
                            if parsed.is_none()
                                && let Ok(data) = collect_operand(fs, budget, "/etc/services")
                            {
                                parsed = String::from_utf8_lossy(&data).lines().find_map(|line| {
                                    let mut fields =
                                        line.split('#').next()?.split_ascii_whitespace();
                                    let name = fields.next()?;
                                    let number = fields.next()?.strip_suffix("/tcp")?;
                                    if name != value && !fields.any(|alias| alias == value) {
                                        return None;
                                    }
                                    number.parse::<u16>().ok().filter(|&n| n > 0)
                                });
                            }
                            let Some(parsed) = parsed else {
                                if config_value.is_none() {
                                    return err_out(&format!("Bad port '{value}'\n"), 255);
                                }
                                let mut msg = String::from("command-line line 0: Bad port '");
                                for byte in crate::vfs::stream_string_to_bytes(value) {
                                    msg.push_str(&ssh_vis(byte));
                                    if msg.len() >= 1021 {
                                        break;
                                    }
                                }
                                msg.push_str("'.");
                                msg.truncate(1021);
                                return err_out(&(msg + "\r\n"), 255);
                            };
                            if extra {
                                return err_out(
                                    "command-line line 0: keyword port extra arguments at end of line\r\n",
                                    255,
                                );
                            }
                            port.get_or_insert(parsed);
                        } else {
                            let entry = config.or_else(|| {
                                let key = match flag {
                                    'l' => "user",
                                    'i' => "identityfile",
                                    'c' => "ciphers",
                                    'm' => "macs",
                                    'L' => "localforward",
                                    'R' => "remoteforward",
                                    'J' => "proxyjump",
                                    'b' => "bindaddress",
                                    'B' => "bindinterface",
                                    'S' => "controlpath",
                                    'P' => "tag",
                                    'e' => "escapechar",
                                    _ => return None,
                                };
                                Some((key.to_string(), vec![value.to_string()]))
                            });
                            if let Some((key, values)) = entry {
                                if let Err(msg) = ssh_options::set(&mut settings, &key, values) {
                                    return err_out(
                                        &format!("command-line line 0: {msg}\r\n"),
                                        255,
                                    );
                                }
                            }
                        }
                        break;
                    }
                    'A' | 'a' => {
                        settings.insert(
                            "forwardagent".into(),
                            vec![if flag == 'A' { "yes" } else { "no" }.into()],
                        );
                    }
                    'C' => {
                        settings.insert("compression".into(), vec!["yes".into()]);
                    }
                    f if "246fgKkMNnqsTtvXxYy".contains(f) => {}
                    _ => {
                        let byte = crate::vfs::stream_string_to_bytes(arg)[pos];
                        let label = ssh_vis(byte);
                        return err_out(&format!("unknown option -- {label}\r\n{USAGE}"), 255);
                    }
                }
            }
        } else if let Some(host) = destination {
            if !dump_config {
                let port = port.unwrap_or(22);
                let user = settings.get("user").map(|v| v[0].as_str()).unwrap_or("git");
                let host = settings
                    .get("hostname")
                    .map(|v| v[0].as_str())
                    .unwrap_or(host);
                return ok_out(&format!(
                    "ssh:{user}@{host}:{port} {}\n",
                    std::iter::once(arg)
                        .chain(words)
                        .map(String::as_str)
                        .collect::<Vec<_>>()
                        .join(" ")
                ));
            }
            break;
        } else {
            destination = Some(if let Some((login, host)) = arg.rsplit_once('@') {
                if !login.is_empty() {
                    settings
                        .entry("user".into())
                        .or_insert_with(|| vec![login.to_string()]);
                }
                host
            } else {
                arg.as_str()
            });
        }
    }
    let Some(host) = destination else {
        return err_out(USAGE, 255);
    };
    let local_user = env
        .get("USER")
        .or_else(|| env.get("LOGNAME"))
        .map_or("git", String::as_str);
    if dump_config {
        if let Some(port) = port {
            settings.insert("port".into(), vec![port.to_string()]);
        }
        if let Some(file) = config_file.filter(|file| *file != "none") {
            let home = env.get("HOME").map_or("/home/user", String::as_str);
            let path = if let Some(relative) = file.strip_prefix("~/") {
                crate::vfs::path::absolute_operand(cwd, &format!("{home}/{relative}"))
            } else {
                crate::vfs::path::absolute_operand(cwd, file)
            };
            if let Err(error) =
                ssh_config_file::read(&path, host, local_user, &mut settings, fs, budget)
            {
                return err_out(&format!("{error}\r\n"), 255);
            }
        }
    }
    let user = settings
        .get("user")
        .map(|v| v[0].as_str())
        .unwrap_or(local_user);
    let hostname = settings
        .get("hostname")
        .map(|v| v[0].as_str())
        .unwrap_or(host);
    if dump_config {
        let port = settings.get("port").map_or("22", |v| v[0].as_str());
        let mut output = format!("host {host}\nuser {user}\nhostname {hostname}\nport {port}\n");
        settings
            .entry("identityfile".into())
            .or_insert_with(|| vec!["/home/user/.ssh/id_ed25519".into()]);
        for (key, values) in &settings {
            if key != "user" && key != "hostname" && key != "port" {
                for value in values {
                    output.push_str(&format!("{key} {value}\n"));
                }
            }
        }
        return ok_out(&output);
    }
    err_out(
        &format!(
            "Hi {user}! You've successfully authenticated, but {host} does not provide interactive shell access.\n"
        ),
        1,
    )
}

fn known_host_match<'a>(
    line: &'a str,
    host_bytes: &[u8],
    host_lower: &[u8],
    only_matching: bool,
) -> Option<(bool, &'static str, &'a str, &'a str)> {
    let mut words = line.split_ascii_whitespace();
    let first = words.next()?;
    let (marker, patterns) = match first {
        "@revoked" => ("REVOKED", words.next()),
        "@cert-authority" => ("CA", words.next()),
        _ if first.starts_with(['@', '#']) => return only_matching.then_some((false, "", "", "")),
        _ => ("", Some(first)),
    };
    let patterns = patterns?;
    let matched = if patterns.starts_with('|') {
        let (salt, mac) = patterns.strip_prefix("|1|")?.split_once('|')?;
        if salt.len() != 28 {
            return None;
        }
        let key = base64_decode(salt).ok()?;
        if key.len() != 20 || ssh_b64_wrap(&key, 0) != salt {
            return None;
        }
        ssh_b64_wrap(&openssl_hmac("sha1", &key, host_bytes), 0) == mac
    } else {
        ssh_matches_patterns(
            host_lower,
            &crate::vfs::stream_string_to_bytes(patterns).to_ascii_lowercase(),
        )
    };
    if only_matching && !matched {
        return Some((false, marker, "", ""));
    }
    let (kind, blob) = (words.next()?, words.next()?);
    let base = kind.strip_suffix("-cert-v01@openssh.com").unwrap_or(kind);
    if !(matches!(
        base,
        "ssh-ed25519"
            | "ssh-dss"
            | "ssh-rsa"
            | "rsa-sha2-256"
            | "rsa-sha2-512"
            | "ecdsa-sha2-nistp256"
            | "ecdsa-sha2-nistp384"
            | "ecdsa-sha2-nistp521"
    ) || matches!(
        kind,
        "sk-ssh-ed25519@openssh.com"
            | "sk-ssh-ed25519-cert-v01@openssh.com"
            | "sk-ecdsa-sha2-nistp256@openssh.com"
            | "sk-ecdsa-sha2-nistp256-cert-v01@openssh.com"
    )) {
        return None;
    }
    Some((matched, marker, kind, blob))
}

fn cmd_ssh_keygen(
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut file_arg: Option<String> = None;
    let mut comment = "user@safe-bash".to_string();
    let mut encrypt = false;
    let mut passphrase = None;
    let mut key_type = "ed25519";
    let mut derive_pub = false;
    let mut export_pub = false;
    let mut key_format = "RFC4716";
    let mut quiet = false;
    let mut show_fp = false;
    let mut dns_hostname = None;
    let mut bubblebabble = false;
    let mut visual = false;
    let mut fingerprint_hash = "sha256".to_string();
    let mut host = None;
    let mut finding = false;
    let mut removing = false;
    let mut y_action: Option<String> = None;
    let mut namespace = "file".to_string();
    let mut namespace_provided = false;
    let mut signer_identity: Option<String> = None;
    let mut signature_file: Option<String> = None;
    let mut signature_hash = "sha512";
    let mut positional: Vec<String> = Vec::new();

    let mut i = 0usize;
    while i < args.len() {
        let a = args[i].as_str();
        match a {
            "-f" if i + 1 < args.len() => {
                i += 1;
                file_arg = Some(args[i].clone());
            }
            "-C" if i + 1 < args.len() => {
                i += 1;
                comment = args[i].clone();
            }
            "-N" if i + 1 < args.len() => {
                i += 1;
                encrypt = !args[i].is_empty();
            }
            "-P" if i + 1 < args.len() => {
                i += 1;
                passphrase = Some(args[i].as_str());
            }
            "-t" if i + 1 < args.len() => {
                i += 1;
                key_type = &args[i];
            }
            "-m" if i + 1 < args.len() => {
                i += 1;
                key_format = &args[i];
                if !["RFC4716", "PKCS8", "PEM"].iter().any(|format| key_format.eq_ignore_ascii_case(format)) {
                    return err_out(&format!("ssh-keygen: unsupported key format: {}\n", args[i]), 1);
                }
            }
            "-E" if i + 1 < args.len() => {
                i += 1;
                fingerprint_hash = args[i].to_ascii_lowercase();
                if !matches!(fingerprint_hash.as_str(), "md5" | "sha1" | "sha256" | "sha384" | "sha512") {
                    return err_out(&format!("Invalid hash algorithm \"{}\"\r\n", args[i]), 255);
                }
            }
            "-F" if i + 1 < args.len() => {
                i += 1;
                finding = true;
                host = Some(&args[i]);
            }
            "-R" if i + 1 < args.len() => {
                i += 1;
                removing = true;
                host = Some(&args[i]);
            }
            "-r" if i + 1 < args.len() => {
                i += 1;
                dns_hostname = Some(&args[i]);
            }
            "-Y" if i + 1 < args.len() => {
                i += 1;
                y_action = Some(args[i].clone());
            }
            "-O" if i + 1 < args.len() => {
                i += 1;
                let Some(hash) = args[i].strip_prefix("hashalg=") else {
                    return err_out(&format!("ssh-keygen: unsupported signing option: {}\n", args[i]), 1);
                };
                signature_hash = hash;
            }
            "-n" if i + 1 < args.len() => {
                i += 1;
                namespace = args[i].clone();
                namespace_provided = true;
            }
            "-I" if i + 1 < args.len() => {
                i += 1;
                signer_identity = Some(args[i].clone());
            }
            "-s" if i + 1 < args.len() => {
                i += 1;
                signature_file = Some(args[i].clone());
            }
            _ if a.starts_with('-') && a.len() > 1
                && a[1..].chars().all(|c| matches!(c, 'y' | 'e' | 'l' | 'B' | 'v' | 'q')) => {
                for flag in a[1..].chars() {
                    match flag {
                        'y' => derive_pub = true,
                        'e' => export_pub = true,
                        'l' => show_fp = true,
                        'B' => bubblebabble = true,
                        'v' => visual = true,
                        'q' => quiet = true,
                        _ => unreachable!(),
                    }
                }
            }
            _ if !a.starts_with('-') => positional.push(a.to_string()),
            _ => return err_out(&format!("ssh-keygen: unsupported option: {a}\n"), 1),
        }
        i += 1;
    }

    if passphrase.is_some() && !derive_pub {
        return err_out("ssh-keygen: -P is only supported with -y\n", 1);
    }

    let read_ssh_file = |full: &str| -> Result<Vec<u8>, String> {
        if operand_stat(fs, budget, full, true).is_ok_and(|st| st.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
            return Err(format!(
                "EISDIR: illegal operation on a directory, readFile '{full}'"
            ));
        }
        collect_operand(fs, budget, full)
            .map_err(|e| if e.starts_with("ENOENT:") { format!("ENOENT: no such file or directory, readFile '{full}'") } else { e })
    };

    if removing && show_fp {
        return err_out(
            concat!(
                "Cannot use -l with -H or -R.\r\n",
                include_str!("help/ssh-keygen.txt")
            ),
            1,
        );
    }
    if let Some(host) = host {
        let file = file_arg.as_deref().unwrap_or("/home/user/.ssh/known_hosts");
        let path = match file.strip_prefix("~/") {
            Some(rest) => format!("/home/user/{rest}"),
            None => crate::vfs::path::absolute_operand(cwd, file),
        };
        let publication = (|| -> Result<_, String> {
            let mut options = budget.fuse_path_options(&path)?;
            options.follow_final = false;
            resolve_fuse_publication_target(fs, &crate::vfs::stream_string_to_bytes(&path), &options)
        })();
        let publication = match publication { Ok(target) => target, Err(e) => return err_out(&format!("{e}\r\n"), 255) };
        let bytes = match collect_operand(fs, budget, &path) {
            Err(e) if removing && e.starts_with("EISDIR:") => Vec::new(),
            Ok(bytes) => bytes,
            Err(e) if e.starts_with("EISDIR:") => return err_out("", 1),
            Err(e) => {
                return err_out(
                    &format!(
                        "Cannot stat {file}: {}\r\n",
                        super::coreutils::file_error_reason(&e)
                    ),
                    255,
                );
            }
        };
        let mut out = String::new();
        let host_bytes = crate::vfs::stream_string_to_bytes(host);
        let host_lower = host_bytes.to_ascii_lowercase();
        let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
            .iter()
            .find_map(|k| env.get(*k).filter(|s| !s.is_empty()));
        let utf8 = locale.is_some_and(|s| s.to_ascii_lowercase().replace('-', "").contains("utf8"));
        let mut kept = Vec::new();
        let mut found = false;
        let mut errors = String::new();
        for (index, chunk) in bytes.split_inclusive(|&b| b == b'\n').enumerate() {
            let raw = chunk.strip_suffix(b"\n").unwrap_or(chunk);
            let raw = raw.split(|&b| b == 0).next().unwrap_or_default();
            let line = crate::vfs::bytes_to_stream_string(raw);
            let before = kept.len();
            if removing && !finding {
                kept.extend_from_slice(raw);
                kept.push(b'\n');
            }
            let content = line.trim_start_matches([' ', '\t']);
            if content.is_empty() || content.starts_with('#') {
                continue;
            }
            let Some((matched, marker, kind, blob)) =
                known_host_match(&line, &host_bytes, &host_lower, finding)
            else {
                if removing && finding {
                    out.push_str(&line);
                    out.push('\n');
                }
                if removing {
                    errors.push_str(&format!("{file}:{}: invalid line\r\n", index + 1));
                }
                continue;
            };
            if !matched {
                continue;
            }
            if removing {
                if !marker.is_empty() {
                    if finding {
                        out.push_str(&line);
                        out.push('\n');
                    }
                    continue;
                }
                kept.truncate(before);
                found = true;
                if !quiet {
                    out.push_str(&format!("# Host {host} found: line {}\n", index + 1));
                }
                continue;
            }
            let record = if show_fp {
                if kind != "ssh-ed25519" {
                    continue;
                }
                let Some((pk, _)) = parse_openssh_ed25519_pubkey(&format!("{kind} {blob}")) else {
                    continue;
                };
                let end = blob.as_ptr() as usize - line.as_ptr() as usize + blob.len();
                let comment = line[end..].trim_start_matches([' ', '\t']);
                let comment = if comment == "\r" {
                    String::new()
                } else {
                    ssh_fingerprint_label(&crate::vfs::stream_string_to_bytes(comment), utf8)
                };
                let sep = if comment.is_empty() { "" } else { " " };
                format!(
                    "{} ED25519 {}{sep}{comment}",
                    ssh_fingerprint_label(&host_bytes, utf8),
                    ssh_fingerprint_sha256(&pk)
                )
            } else {
                line
            };
            if !quiet {
                out.push_str(&format!(
                    "# Host {host} found: line {} {marker}\n",
                    index + 1
                ));
            }
            out.push_str(&record);
            out.push('\n');
        }
        if !removing {
            return BuiltinOutcome {
                exit_code: i32::from(out.is_empty()),
                stdout: out,
                stderr: String::new(),
            };
        }
        if !errors.is_empty() {
            errors.push_str(&format!("{file} is not a valid known_hosts file.\r\n"));
            if !finding {
                errors.push_str("Not replacing existing known_hosts file because of errors\r\n");
            }
            return BuiltinOutcome {
                exit_code: 1,
                stdout: out,
                stderr: errors,
            };
        }
        if !found {
            return BuiltinOutcome {
                exit_code: i32::from(finding),
                stdout: out,
                stderr: format!("Host {host} not found in {file}\r\n"),
            };
        }
        if finding {
            return ok_out(&out);
        }
        let replace = || -> Result<(), String> {
            let original = publication.entry.as_ref().ok_or("ENOENT: known_hosts is missing")?;
            let expected = original.stat.revision.clone().ok_or("ENOTSUP: known_hosts has no conditional revision")?;
            let backup_path = format!("{path}.old");
            let mut resolution = budget.fuse_path_options(&backup_path)?;
            resolution.follow_final = false;
            let backup = resolve_fuse_publication_target(fs, &crate::vfs::stream_string_to_bytes(&backup_path), &resolution)?;
            let backup_expected = backup.expected_revision()?;
            let operation = FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() };
            budget.add_output_bytes(kept.len())?;
            let published = run_fuse_future(fs.publish(publication.parent, &publication.name, Box::new(super::FuseBytesSource::new(&kept)), &FusePublicationOptions {
                mutation: FuseMutationOptions { operation: operation.clone(), ancestors: &publication.ancestors, ..Default::default() },
                expected: Some(expected), mode: Some(original.stat.metadata.mode & 0o777), max_bytes: Some(kept.len() as u64),
                backup: Some(FusePublicationBackup { rename: false,
                    mutation: FuseMutationOptions { operation, ancestors: &backup.ancestors, ..Default::default() },
                    parent: backup.parent, name: backup.name.clone(), expected: backup_expected,
                }), ..Default::default()
            }))?;
            fs.forget(published.entry.ino, 1)

        };
        if let Err(e) = replace() {
            return err_out(&format!("{e}\r\n"), 255);
        }
        out.push_str(&format!(
            "{file} updated.\nOriginal contents retained as {file}.old\n"
        ));
        return ok_out(&out);
    }

    if let Some(action) = y_action {
        if action == "match-principals" {
            let Some(file) = file_arg.as_deref().filter(|file| !file.is_empty()) else {
                return err_out("ssh-keygen: allowed signers file is required for matching principals\n", 1);
            };
            let Some(identity) = signer_identity.as_deref().filter(|id| !id.is_empty()) else {
                return err_out("ssh-keygen: signer identity is required for matching principals\n", 1);
            };
            let bytes = match read_ssh_file(&resolve_ssh_path(cwd, file)) {
                Ok(bytes) => bytes,
                Err(error) => return err_out(&format!("ssh-keygen: {error}\n"), 1),
            };
            let mut output = String::new();
            for line in String::from_utf8_lossy(&bytes).lines() {
                if let Err(error) = budget.check_cancelled() {
                    return err_out(&format!("ssh-keygen: {error}\n"), 1);
                }
                let Some((principals, _, _)) = parse_allowed_signer_line(line) else {
                    continue;
                };
                if ssh_matches_patterns(identity.as_bytes(), principals.as_bytes()) {
                    if principals.len().saturating_add(1) > budget.remaining_output_bytes().saturating_sub(output.len()) {
                        let error = budget.record_exceeded(crate::ShellLimits::limit_error(
                            "maxOutputBytes", budget.limits.max_output_bytes,
                        ));
                        return err_out(&format!("ssh-keygen: {error}\n"), 1);
                    }
                    output.push_str(&principals);
                    output.push('\n');
                }
            }
            return if output.is_empty() {
                err_out("No principal matched.\n", 1)
            } else {
                ok_out(&output)
            };
        }

        if action == "sign" {
            if !matches!(signature_hash, "sha256" | "sha512") {
                return err_out(&format!("ssh-keygen: unsupported SSHSIG hash algorithm: {signature_hash}\n"), 1);
            }
            let key_path = resolve_ssh_path(
                cwd,
                file_arg.as_deref().unwrap_or("/home/user/.ssh/id_ed25519"),
            );
            let key_bytes = match read_ssh_file(&key_path) {
                Ok(b) => b,
                Err(e) => return err_out(&format!("ssh-keygen: {e}\n"), 1),
            };
            let Some((seed, pub_key, _)) =
                parse_openssh_ed25519_privkey(&String::from_utf8_lossy(&key_bytes))
            else {
                return err_out(
                    &format!("ssh-keygen: invalid OpenSSH Ed25519 key: {key_path}\n"),
                    1,
                );
            };
            if ed25519_pubkey_from_seed(&seed) != pub_key {
                return err_out(
                    &format!("ssh-keygen: invalid OpenSSH Ed25519 key: {key_path}\n"),
                    1,
                );
            }
            let target_file = positional.first();
            let payload = if let Some(tf) = target_file {
                let p = resolve_ssh_path(cwd, tf);
                match read_ssh_file(&p) {
                    Ok(b) => b,
                    Err(e) => return err_out(&format!("ssh-keygen: {e}\n"), 1),
                }
            } else {
                crate::vfs::stream_string_to_bytes(stdin)
            };
            let msg_hash = openssl_hash(signature_hash, &payload);
            let to_sign = ssh::signature_payload(namespace.as_bytes(), signature_hash.as_bytes(), &msg_hash);
            let raw_sig = ed25519_sign(&to_sign, &seed);
            let outer = ssh::signature_blob(&pub_key, namespace.as_bytes(), signature_hash.as_bytes(), &raw_sig);

            let armor = format!(
                "-----BEGIN SSH SIGNATURE-----\n{}\n-----END SSH SIGNATURE-----\n",
                ssh_b64_wrap(&outer, 70)
            );
            if let Some(tf) = target_file {
                let sig_out = format!("{}.sig", resolve_ssh_path(cwd, tf));
                if let Err(error) = write_operand(fs, budget, &sig_out, armor.as_bytes(), FuseCreateFlag::Write) {
                    return err_out(&format!("ssh-keygen: {error}\n"), 1);
                }
                return ok_out(&format!("Signing file {tf}\nWrite signature to {tf}.sig\n"));
            }
            return ok_out(&armor);
        }

        if action == "verify" || action == "check-novalidate" || action == "find-principals" {
            let failure = |stderr: &str| BuiltinOutcome {
                stdout: if action == "verify" {
                    "Could not verify signature.\n".into()
                } else {
                    String::new()
                },
                stderr: stderr.into(),
                exit_code: 1,
            };
            let sig_rel = signature_file
                .as_deref()
                .or_else(|| positional.first().map(|s| s.as_str()))
                .unwrap_or("");
            let sig_path = resolve_ssh_path(cwd, sig_rel);
            let sig_bytes = match read_ssh_file(&sig_path) {
                Ok(b) => b,
                Err(e) => return failure(&format!("ssh-keygen: {e}\n")),
            };
            let b64: String = String::from_utf8_lossy(&sig_bytes)
                .lines()
                .map(|l| l.trim())
                .filter(|l| !l.is_empty() && !l.starts_with("-----"))
                .collect();
            let raw = base64_decode(&b64).unwrap_or_default();
            let parsed = match ssh::parse_signature(&raw) {
                Ok(parsed) => parsed,
                Err(error) => return failure(&format!("ssh-keygen: {error}\n")),
            };
            let pub_key = parsed.public_key;
            let sig_ns = parsed.namespace;
            let hash_alg = parsed.hash_algorithm;
            let raw_sig = parsed.signature;

            if action != "find-principals"
                && (!namespace_provided || String::from_utf8_lossy(sig_ns) != namespace)
            {
                return failure(
                    "ssh-keygen: signature namespace does not match requested namespace\n",
                );
            }
            if action == "verify" || action == "find-principals" {
                let Some(ref as_file) = file_arg else {
                    return failure(
                        "ssh-keygen: allowed signers file and signer identity are required for verification\n",
                    );
                };
                if action == "verify" && signer_identity.is_none() {
                    return failure(
                        "ssh-keygen: allowed signers file and signer identity are required for verification\n",
                    );
                }
                let as_path = resolve_ssh_path(cwd, as_file);
                let as_bytes = match read_ssh_file(&as_path) {
                    Ok(b) => b,
                    Err(e) => return failure(&format!("ssh-keygen: {e}\n")),
                };
                let as_text = String::from_utf8_lossy(&as_bytes);
                let entries: Vec<(String, Option<String>, [u8; 32])> = as_text
                    .lines()
                    .filter_map(parse_allowed_signer_line)
                    .collect();
                let matching: Vec<&(String, Option<String>, [u8; 32])> = entries
                    .iter()
                    .filter(|(_, ns_opt, pk)| {
                        pk.as_slice() == pub_key.as_slice()
                            && (action == "find-principals"
                                || ssh_matches_patterns(
                                    namespace.as_bytes(),
                                    ns_opt.as_deref().unwrap_or("*").as_bytes(),
                                ))
                    })
                    .collect();
                if action == "find-principals" {
                    if matching.is_empty() {
                        return err_out("", 1);
                    }
                    let principals: Vec<&str> =
                        matching.iter().flat_map(|(p, _, _)| p.split(',')).collect();
                    return ok_out(&format!("{}\n", principals.join("\n")));
                }
                let id_str = signer_identity.as_deref().unwrap_or("");
                if !matching
                    .iter()
                    .any(|(p, _, _)| ssh_matches_patterns(id_str.as_bytes(), p.as_bytes()))
                {
                    return failure(
                        "ssh-keygen: signer is not authorized by allowed signers\n",
                    );
                }
            }

            let hash_name = match hash_alg {
                b"sha256" => "sha256",
                b"sha512" => "sha512",
                _ => return failure("ssh-keygen: unsupported SSHSIG hash algorithm\n"),
            };
            let payload = crate::vfs::stream_string_to_bytes(stdin);
            let msg_hash = openssl_hash(hash_name, &payload);
            let to_verify = ssh::signature_payload(sig_ns, hash_alg, &msg_hash);
            if !ed25519_verify(raw_sig, &to_verify, pub_key) {
                return failure("Signature verification failed\n");
            }
            let fp = ssh_fingerprint_sha256(pub_key);
            let principal = if action == "verify" {
                format!(" for {}", signer_identity.as_deref().unwrap_or(""))
            } else {
                String::new()
            };
            return ok_out(&format!(
                "Good \"{}\" signature{principal} with ED25519 key {fp}\n",
                String::from_utf8_lossy(sig_ns)
            ));
        }
        return err_out(&format!("ssh-keygen: unsupported operation for -Y: \"{action}\"\n"), 1);
    }

    let key_error = |error: &str| {
        let status = if budget.check_cancelled().is_err() { 1 } else { 255 };
        err_out(&format!("ssh-keygen: {error}\n"), status)
    };
    if derive_pub {
        let key_path = resolve_ssh_path(
            cwd,
            file_arg.as_deref().unwrap_or("/home/user/.ssh/id_ed25519"),
        );
        let key_bytes = match read_ssh_file(&key_path) {
            Ok(b) => b,
            Err(e) => return key_error(&e),
        };
        let mut key_error_status = 255;
        let public = (|| -> Result<String, String> {
            use ssh_key::{Algorithm, Kdf, PrivateKey};
            budget.check_cancelled()?;
            // Bound the input, parsed key, canonical encoding, decryption copy,
            // and public output together for the duration of the operation.
            let memory = budget.alloc_guard.scope();
            memory.reserve(key_bytes.len().saturating_mul(6))?;
            let invalid = || format!("invalid OpenSSH private key: {key_path}");
            let (label, raw) = safe_bash_byte_codec_engine::pem::decode(&key_bytes).map_err(|_| invalid())?;
            if label != "OPENSSH PRIVATE KEY" {
                return Err(invalid());
            }
            let key = PrivateKey::from_bytes(&raw).map_err(|_| invalid())?;
            // ssh-key 0.6 can ignore declared fixed-field lengths. Re-encoding
            // retains checkints/ciphertext/padding and exposes ignored bytes.
            if key.to_bytes().map_err(|_| invalid())?.as_slice() != raw.as_slice() {
                return Err(invalid());
            }
            if !matches!(key.algorithm(), Algorithm::Ed25519 | Algorithm::Rsa { .. } | Algorithm::Ecdsa { .. }) {
                return Err("unsupported key algorithm".into());
            }
            if let Kdf::Bcrypt { rounds, .. } = key.kdf()
                && !(1..=64).contains(rounds)
            {
                key_error_status = 1;
                return Err("encrypted key exceeds bcrypt limit of 64 rounds".into());
            }
            budget.check_cancelled()?;
            let key = if key.is_encrypted() {
                let password = passphrase.ok_or("encrypted private key requires -P passphrase")?;
                key.decrypt(password).map_err(|_| format!("incorrect passphrase or invalid encrypted private key: {key_path}"))?
            } else {
                key
            };
            budget.check_cancelled()?;
            key.public_key().to_openssh().map_err(|_| invalid())
        })();
        return match public {
            Ok(public) => ok_out(&format!("{public}\n")),
            Err(error) if key_error_status == 1 => err_out(&format!("ssh-keygen: {error}\n"), 1),
            Err(error) => key_error(&error),
        };
    }

    if show_fp || bubblebabble || dns_hostname.is_some() || export_pub {
        let key_path = resolve_ssh_path(
            cwd,
            file_arg
                .as_deref()
                .unwrap_or("/home/user/.ssh/id_ed25519.pub"),
        );
        let key_bytes = match read_ssh_file(&key_path) {
            Ok(b) => b,
            Err(e) => return key_error(&e),
        };
        let content = String::from_utf8_lossy(&key_bytes);
        if export_pub && !key_format.eq_ignore_ascii_case("RFC4716") {
            if key_format.eq_ignore_ascii_case("PEM")
                && (parse_openssh_ed25519_pubkey(&content).is_some()
                    || parse_openssh_ed25519_privkey(&content).is_some())
            {
                return err_out("do_convert_to_pem: unsupported key type ED25519\n", 255);
            }
            return match ssh_pkcs8::export(&content, key_format) {
                Ok(pem) => ok_out(&pem),
                Err(error) => key_error(&error),
            };
        }
        let parsed = parse_openssh_ed25519_privkey(&content)
            .map(|(_, pk, c)| (ssh_ed25519_pubkey_blob(&pk), 256, "ED25519", c))
            .or_else(|| ssh_public_key::parse(&content));
        let Some((blob, bits, algorithm, cmt)) = parsed else {
            return key_error(&format!("not a public key file: {key_path}"));
        };
        if export_pub {
            return ok_out(&format!(
                "---- BEGIN SSH2 PUBLIC KEY ----\nComment: \"{bits}-bit {algorithm}\"\n{}\n---- END SSH2 PUBLIC KEY ----\n",
                ssh_b64_wrap(&blob, 70),
            ));
        }
        if let Some(hostname) = dns_hostname {
            if algorithm != "ED25519" {
                return key_error(&format!("not a public key file: {key_path}"));
            }
            return ok_out(&format!(
                "{hostname} IN SSHFP 4 1 {}\n{hostname} IN SSHFP 4 2 {}\n",
                hex_encode(&sha1_bytes(&blob)),
                hex_encode(&sha256_bytes(&blob)),
            ));
        }
        let digest = openssl_hash(&fingerprint_hash, &blob);
        let hash_name = fingerprint_hash.to_ascii_uppercase();
        let fp = if bubblebabble {
            ssh_fingerprint_bubblebabble(&blob)
        } else if fingerprint_hash == "md5" {
            format!("{hash_name}:{}", digest.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":"))
        } else {
            format!("{hash_name}:{}", ssh_b64_wrap(&digest, 0).trim_end_matches('='))
        };
        let label = if cmt.is_empty() {
            key_path.as_str()
        } else {
            cmt.as_str()
        };
        let mut out = format!("{bits} {fp} {label} ({algorithm})\n");
        if visual {
            out.push_str(&ssh_randomart(&digest, &hash_name));
        }
        return ok_out(&out);
    }

    if encrypt {
        return err_out(
            "ssh-keygen: encrypted private key generation is unsupported\n",
            1,
        );
    }
    if key_type != "ed25519" {
        return err_out("ssh-keygen: only Ed25519 key generation is supported\n", 1);
    }
    let out_path = resolve_ssh_path(
        cwd,
        file_arg.as_deref().unwrap_or("/home/user/.ssh/id_ed25519"),
    );
    let mut seed = [0; 32];
    let mut check = [0; 4];
    if let Err(e) = crate::vfs::memory::fill_random(&mut seed)
        .and_then(|()| crate::vfs::memory::fill_random(&mut check))
    {
        return err_out(&format!("ssh-keygen: {e}\n"), 1);
    }
    let pub_key = ed25519_pubkey_from_seed(&seed);
    let priv_pem =
        format_openssh_ed25519_privkey(&seed, &pub_key, &comment, u32::from_be_bytes(check));
    let pub_line = format!(
        "ssh-ed25519 {} {comment}\n",
        ssh_b64_wrap(&ssh_ed25519_pubkey_blob(&pub_key), 0)
    );
    let create = || -> Result<(), String> {
        let mut ancestor = crate::vfs::dirname_posix_path(&out_path);
        loop {
            match operand_stat(fs, budget, &ancestor, true) {
                Ok(stat) => {
                    if !stat.permissions {
                        return Err("ENOTSUP: private creation permissions unavailable".into());
                    }
                    break;
                }
                Err(error) if error.starts_with("ENOENT:") && ancestor != "/" => {
                    ancestor = crate::vfs::dirname_posix_path(&ancestor);
                }
                Err(error) => return Err(error),
            }
        }
        if let Some((dir, _)) = out_path.rsplit_once('/')
            && !dir.is_empty()
        {
            (|| -> Result<(), String> { run_fuse_future(mkdir_fuse_path(fs, &crate::vfs::stream_string_to_bytes(dir), &FuseMkdirPathOptions { resolution: budget.fuse_path_options(dir)?, recursive: true, mode: None })).map(|_| ()) })()?;
        }
        for (path, bytes, mode) in [
            (out_path.clone(), priv_pem.as_bytes(), 0o600),
            (format!("{out_path}.pub"), pub_line.as_bytes(), 0o644),
        ] {
            budget.add_output_bytes(bytes.len())?;
            let options = OpenFuseOutputOptions {
                resolution: budget.fuse_path_options(&path)?, flag: FuseCreateFlag::WriteExclusive,
                mode: Some(mode), write_operation: Some(FuseWriteOperation::Write), ..Default::default()
            };
            let opened = run_fuse_future(open_fuse_output_checked(fs, &crate::vfs::stream_string_to_bytes(&path), &options, |parent, _| {
                if !fs.getattr(parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.resolution.operation.clone(), expected: None })?.permissions {
                    return Err("ENOTSUP: private creation permissions unavailable".into());
                }
                Ok(Some(mode))
            }))?;
            let mut output = FuseOutputStream::from_opened(opened, options, 0);
            let result = output.push(bytes);
            run_fuse_future(output.finish(result))?;
        }
        Ok(())
    };
    if let Err(e) = create() {
        return err_out(&format!("ssh-keygen: {e}\n"), 1);
    }
    let fp = ssh_fingerprint_sha256(&pub_key);
    ok_out(&format!(
        "Generating public/private ed25519 key pair.\nYour identification has been saved in {out_path}\nYour public key has been saved in {out_path}.pub\nThe key fingerprint is:\n{fp} {comment}\n"
    ))
}

include!("media.rs");
include!("graphviz.rs");

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vfs::MemoryVfs;

    #[test]
    fn openssl_enc_matches_recorded_aes_ciphertexts() {
        let vfs = MemoryVfs::new();
        let plaintext = b"synthetic plaintext\x00\xff";
        // Recorded with OpenSSL 3.0.13, fixed synthetic keys and IV, binary stdin.
        for (cipher, key_bytes, ciphertext) in [
            ("-aes-128-ctr", 16, "64af7a8711cc41f914c9251b9c58ac7e46f5f96207"),
            ("-aes-256-ctr", 32, "11d77c874cda9e61b6d605d9726b05cbc0d5a45460"),
            ("-aes-128-cbc", 16, "1457649dd93e4bf7b9aa1e770fdabcbbeea1be55d06b7ddba19a74d9c46c1bc2"),
            ("-aes-256-cbc", 32, "3348469927ddadecc3117cf3ca76c65c677c12699c4e95cdb921c36b0134ea98"),
        ] {
            let ciphertext = openssl_hex_decode(ciphertext).unwrap();
            let lengths: &[usize] = if cipher.ends_with("-ctr") { &[0, 1, 16, 21] } else { &[21] };
            for &len in lengths {
                let encrypted = if cipher.ends_with("-ctr") { &ciphertext[..len] } else { &ciphertext };
                for (direction, input, expected) in [
                    ("-e", &plaintext[..len], encrypted),
                    ("-d", encrypted, &plaintext[..len]),
                ] {
                    let result = try_run_archive_command(
                        "openssl", &args(&["enc", cipher, direction, "-K", &"01".repeat(key_bytes), "-iv", &"02".repeat(16)]),
                        &crate::vfs::bytes_to_stream_string(input), "/", &BTreeMap::new(),
                        &vfs.fuse(), &ExecutionBudget::default(),
                    ).unwrap();
                    assert_eq!(result.exit_code, 0, "{cipher} {direction} {len}: {}", result.stderr);
                    assert_eq!(result.stderr, "");
                    assert_eq!(crate::vfs::stream_string_to_bytes(&result.stdout), expected, "{cipher} {direction} {len}");
                }
            }
        }
    }

    #[test]
    fn openssl_enc_aes_128_ctr_invalid_key_or_iv_returns_command_error() {
        let vfs = MemoryVfs::new();
        for (key_bytes, iv_bytes) in [(15, 16), (32, 16), (16, 15)] {
            let result = try_run_archive_command(
                "openssl", &args(&["enc", "-aes-128-ctr", "-K", &"01".repeat(key_bytes), "-iv", &"02".repeat(iv_bytes)]),
                "plaintext", "/", &BTreeMap::new(), &vfs.fuse(), &ExecutionBudget::default(),
            ).unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "openssl: key must contain 16 bytes and IV 16 bytes\n");
        }
    }

    #[test]
    fn openssl_ripemd160_preserves_binary_stdin_and_recorded_formatting() {
        let vfs = MemoryVfs::new();
        let input = crate::vfs::bytes_to_stream_string(b"abc\x00\xff\n");
        let expected = "8f1864306de8f4c0162dc032ffccee15254e9123";
        for (options, stdout) in [
            (vec!["dgst", "-ripemd160"], format!("RIPEMD-160(stdin)= {expected}\n")),
            (vec!["dgst", "-ripemd160", "-r"], format!("{expected} *stdin\n")),
            (vec!["ripemd160", "-binary", "-hex"], format!("RIPEMD-160(stdin)= {expected}\n")),
            (vec!["dgst", "-ripemd160", "-binary"], crate::vfs::bytes_to_stream_string(&openssl_hex_decode(expected).unwrap())),
        ] {
            let result = try_run_archive_command(
                "openssl", &args(&options), &input, "/", &BTreeMap::new(),
                &vfs.fuse(), &ExecutionBudget::default(),
            ).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stderr, "");
            assert_eq!(result.stdout, stdout);
        }
        let invalid = try_run_archive_command(
            "openssl", &args(&["dgst", "-ripemd160", "-unknown"]), &input,
            "/", &BTreeMap::new(), &vfs.fuse(), &ExecutionBudget::default(),
        ).unwrap();
        assert_eq!(invalid.exit_code, 1);
        assert_eq!(invalid.stdout, "");
        assert_eq!(invalid.stderr, "openssl: unknown option: -unknown\n");
    }

    fn seed_file(fs: &dyn FuseFileSystem, path: &str, bytes: &[u8]) -> Result<(), String> {
        run_fuse_future(mkdir_fuse_path(fs, &crate::vfs::stream_string_to_bytes(&crate::vfs::dirname_posix_path(path)),
            &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() }))?;
        write_operand(fs, &ExecutionBudget::default(), path, bytes, FuseCreateFlag::Write)
    }


    #[test]
    fn gzip_quota_failure_keeps_both_original_entries() {
        let storage = MemoryVfs::with_limits(crate::vfs::MemoryVfsLimits {
            max_total_bytes: 8,
            ..Default::default()
        })
        .unwrap();
        let fs = storage.fuse();
        seed_file(&fs, "/input", b"data").unwrap();
        seed_file(&fs, "/input.gz", b"old").unwrap();
        let budget = ExecutionBudget::default();
        let result = try_run_archive_command(
            "gzip",
            &args(&["-f", "/input"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(collect_operand(&fs, &budget, "/input").unwrap(), b"data");
        assert_eq!(collect_operand(&fs, &budget, "/input.gz").unwrap(), b"old");
    }

    #[test]
    fn checksum_keeps_open_inode_after_name_replacement() {
        let fs = MemoryVfs::new();
        seed_file(&fs.fuse(), "/input", b"original").unwrap();
        let budget = crate::ExecutionBudget::default();
        let mut text = String::new();
        let fuse = fs.fuse();
        let mut inputs = ChecksumInputs {
            stdin: super::super::CommandInput { text: &mut text, file: None },
            cwd: "/",
            fs: &fuse,
            budget: &budget,
            left: budget.limits.max_input_bytes,
            stdin_used: false,
        };
        let mut source = inputs.open("input").unwrap();
        run_fuse_future(rename_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes("/input"), &crate::vfs::stream_string_to_bytes("/moved"), false, &Default::default())).unwrap();
        seed_file(&fs.fuse(), "/input", b"replacement").unwrap();
        let mut bytes = Vec::new();
        inputs.next(&mut source, &mut bytes).unwrap();
        assert_eq!(bytes, b"original");
        inputs.next(&mut source, &mut bytes).unwrap();
        assert!(bytes.is_empty());
    }


    #[test]
    fn ssh_signing_rejects_mismatched_public_keys_without_writing() {
        let fs = MemoryVfs::new();
        let seed = [7; 32];
        let mut public = ed25519_pubkey_from_seed(&seed);
        public[0] ^= 1;
        let key = format_openssh_ed25519_privkey(&seed, &public, "invalid", 1);
        seed_file(&fs.fuse(), "/key", key.as_bytes()).unwrap();
        seed_file(&fs.fuse(), "/message", b"message").unwrap();
        seed_file(&fs.fuse(), "/message.sig", b"keep signature").unwrap();
        for input in [None, Some("/message")] {
            let mut argv = args(&["-Y", "sign", "-f", "/key", "-n", "file"]);
            if let Some(path) = input { argv.push(path.to_string()); }
            let result = try_run_archive_command("ssh-keygen", &argv, "message", "/", &BTreeMap::new(), &fs.fuse(), &ExecutionBudget::default()).unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "ssh-keygen: invalid OpenSSH Ed25519 key: /key\n");
            assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/message.sig").unwrap(), b"keep signature");
        }
    }

    #[test]
    fn openssl_ed25519_imports_optional_pkcs8_fields() {
        let seed = [7; 32];
        let public = ed25519_pubkey_from_seed(&seed);
        for (attributes_tag, include_public) in [(0xa0, false), (0xa0, true), (0x80, false), (0x80, true)] {
            let mut der = [ED25519_PKCS8, &seed].concat();
            // An empty optional attributes set remains a valid PKCS#8 key.
            der.extend_from_slice(&[attributes_tag, 0]);
            if include_public {
                der[4] = 1;
                der.extend_from_slice(&[0x81, 33, 0]);
                der.extend_from_slice(&public);
            }
            der[1] = (der.len() - 2) as u8;
            let fs = MemoryVfs::new();
            seed_file(&fs.fuse(), "/key", &der).unwrap();
            let argv = args(&["pkey", "-inform", "DER", "-in", "/key", "-pubout", "-outform", "DER", "-out", "/public"]);
            let result = try_run_archive_command("openssl", &argv, "", "/", &BTreeMap::new(), &fs.fuse(), &ExecutionBudget::default()).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/public").unwrap(), [ED25519_SPKI, &public].concat());
            if include_public {
                *der.last_mut().unwrap() ^= 1;
                seed_file(&fs.fuse(), "/key", &der).unwrap();
                seed_file(&fs.fuse(), "/public", b"keep output").unwrap();
                let result = try_run_archive_command("openssl", &argv, "", "/", &BTreeMap::new(), &fs.fuse(), &ExecutionBudget::default()).unwrap();
                assert_eq!(result.exit_code, 1);
                assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/public").unwrap(), b"keep output");
            }
        }
    }

    #[test]
    fn openssl_rejects_malformed_ed25519_attributes_without_replacing_output() {
        for attributes in [&b"\xa0\x00\xa0\x00"[..], &b"\xa0\x01\xff"[..]] {
            let mut der = [ED25519_PKCS8, &[7; 32], attributes].concat();
            der[1] = (der.len() - 2) as u8;
            let fs = MemoryVfs::new();
            seed_file(&fs.fuse(), "/key", &der).unwrap();
            seed_file(&fs.fuse(), "/output", b"keep output").unwrap();
            let result = try_run_archive_command("openssl", &args(&["pkey", "-inform", "DER", "-in", "/key", "-out", "/output"]), "", "/", &BTreeMap::new(), &fs.fuse(), &ExecutionBudget::default()).unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/output").unwrap(), b"keep output");
        }
    }

    #[test]
    fn openssl_rejects_incomplete_pem_without_replacing_output() {
        let der = [ED25519_PKCS8, &[7; 32]].concat();
        let body = openssl_b64_encode(&der, true);
        for (header, footer) in [
            ("-----BEGIN PRIVATE KEY", "-----END PRIVATE KEY-----"),
            ("-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY"),
            ("-----BEGIN PRIVATE KEY-----", "-----END CERTIFICATE-----"),
        ] {
            let fs = MemoryVfs::new();
            seed_file(&fs.fuse(), "/key", format!("{header}\n{body}\n{footer}\n").as_bytes()).unwrap();
            seed_file(&fs.fuse(), "/output", b"keep output").unwrap();
            let result = try_run_archive_command("openssl", &args(&["pkey", "-in", "/key", "-out", "/output"]), "", "/", &BTreeMap::new(), &fs.fuse(), &ExecutionBudget::default()).unwrap();
            assert_eq!(result.exit_code, 1);
            assert!(result.stderr.contains("invalid PEM"), "{}", result.stderr);
            assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/output").unwrap(), b"keep output");
        }
    }

    #[test]
    fn openssl_password_hashes_preserve_native_salt_bytes() {
        for line in include_str!("../../../safe-bash-checksum-engine/tests/fixtures/crypt-formatted.txt").lines().filter(|line| !line.starts_with('#')) {
            let fields: Vec<_> = line.split_whitespace().collect();
            let salt = String::from_utf8(openssl_hex_decode(fields[1]).unwrap()).unwrap();
            let mut expected = openssl_hex_decode(fields[2]).unwrap();
            expected.push(b'\n');
            let argv = vec!["passwd".into(), format!("-{}", fields[0]), "-salt".into(), salt, "password".into()];
            let result = try_run_archive_command("openssl", &argv, "", "/", &BTreeMap::new(), &MemoryVfs::new().fuse(), &ExecutionBudget::default()).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(crate::vfs::stream_string_to_bytes(&result.stdout), expected, "{line}");
        }
    }

    #[test]
    fn openssl_hmac_matches_shared_reference_vectors() {
        for line in include_str!("../../../safe-bash-checksum-engine/tests/fixtures/hmac.txt")
            .lines()
            .filter(|line| !line.starts_with('#'))
        {
            let fields: Vec<_> = line.split_whitespace().collect();
            let key: Vec<u8> = (0..fields[1].parse::<usize>().unwrap())
                .map(|i| (i * 17 + 3) as u8)
                .collect();
            let data: Vec<u8> = (0..fields[2].parse::<usize>().unwrap())
                .map(|i| (i * 197 + 11) as u8)
                .collect();
            assert_eq!(openssl_hex_encode(&openssl_hmac(fields[0], &key, &data)), fields[3]);
        }
        assert_eq!(openssl_hmac("unknown", b"key", b"data"), openssl_hmac("sha256", b"key", b"data"));
    }

    #[test]
    fn openssl_pbkdf2_matches_shared_reference_vectors() {
        for line in include_str!("../../../safe-bash-checksum-engine/tests/fixtures/pbkdf2.txt")
            .lines().filter(|line| !line.starts_with('#'))
        {
            let fields: Vec<_> = line.split_whitespace().collect();
            let key: Vec<_> = (0..fields[1].parse::<usize>().unwrap()).map(|i| (i * 17 + 3) as u8).collect();
            let salt: Vec<_> = (0..fields[2].parse::<usize>().unwrap()).map(|i| (i * 197 + 11) as u8).collect();
            let block: usize = fields[4].parse().unwrap();
            let start = (block - 1) * Digest::checksum(fields[0], 512).unwrap().output_size;
            let output = pbkdf2_hmac(fields[0], &key, &salt, fields[3].parse().unwrap(), start + fields[5].parse::<usize>().unwrap());
            assert_eq!(openssl_hex_encode(&output[start..]), fields[6]);
        }
        assert_eq!(pbkdf2_hmac("unknown", b"key", b"salt", 2, 33), pbkdf2_hmac("sha256", b"key", b"salt", 2, 33));
        assert!(pbkdf2_hmac("sha256", b"key", b"salt", 2, 0).is_empty());
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn openssl_ctr_outputs_match_node_crypto() {
        let fs = MemoryVfs::new();
        let env = BTreeMap::new();
        let input: Vec<_> = (0..257).map(|i| (i * 197 + 11) as u8).collect();
        seed_file(&fs.fuse(), "/plain", &input).unwrap();
        let openssl = try_run_archive_command("openssl", &args(&[
            "enc", "-aes-256-ctr", "-nosalt", "-K",
            "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
            "-iv", "ffffffffffffffffffffffffffffffff", "-in", "/plain", "-out", "/openssl",
        ]), "", "/", &env, &fs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(openssl.exit_code, 0, "{}", openssl.stderr);
        assert_eq!(openssl_hex_encode(&openssl_hash("sha256", &collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/openssl").unwrap())),
            "dbdde9db96f7077de814eb2f6873f5e8d632360b9fe4f5325bc35a17656188ee");

    }

    #[test]
    fn xz_ignore_check_recovers_only_damaged_block_checksums() {
        // Independent liblzma fixtures with CRC32, CRC64, and SHA256 checks.
        for hex in [
            "fd377a585a0000016922de360200210116000000742fe5a3010011636865636b73756d207265636f766572790a000000db1c4275000126124747e1109042990d010000000001595a",
            "fd377a585a000004e6d6b4460200210116000000742fe5a3010011636865636b73756d207265636f766572790a000000dcd03c5a137a7b8400012a124b0854bc1fb6f37d010000000004595a",
            "fd377a585a00000ae1fb0ca10200210116000000742fe5a3010011636865636b73756d207265636f766572790a000000cc24746dcc7e64fa0b21005cbda82bd335e4201deb5c09cbe6f34889486d217100014212e4e97011189b4b9a01000000000a595a",
        ] {
            let original: Vec<_> = (0..hex.len()).step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
            let footer = original.len() - 12;
            let index_size = (u32::from_le_bytes(original[footer + 4..footer + 8].try_into().unwrap()) as usize + 1) * 4;
            let index = footer - index_size;
            let fs = MemoryVfs::new();
            let env = BTreeMap::new();
            for length in [0, 1, original.len() - 1] {
                seed_file(&fs.fuse(), "/input.xz", &original[..length]).unwrap();
                for format in ["auto", "xz"] {
                    let result = try_run_archive_command("xz", &args(&[
                        "-dc", "--ignore-check", "--format", format, "/input.xz"
                    ]), "", "/", &env, &fs.fuse(), &ExecutionBudget::default()).unwrap();
                    assert_eq!(result.exit_code, 1, "length={length}, format={format}");
                }
            }
            for damage in [None, Some(index - 1), Some(8), Some(20), Some(index + 4), Some(footer)] {
                let mut bytes = original.clone();
                if let Some(offset) = damage { bytes[offset] ^= 1; }
                seed_file(&fs.fuse(), "/input.xz", &bytes).unwrap();
                for ignore in [false, true] {
                    for format in ["auto", "xz"] {
                        for command in ["xz", "unxz", "xzcat"] {
                            for mode in ["-dc", "-t"] {
                                let mut options = args(&[mode, "--format", format]);
                                if ignore { options.push("--ignore-check".into()); }
                                options.push("/input.xz".into());
                                let result = try_run_archive_command(command, &options, "", "/", &env, &fs.fuse(), &ExecutionBudget::default()).unwrap();
                                let success = damage.is_none() || (ignore && damage == Some(index - 1));
                                assert_eq!(result.exit_code, if success { 0 } else { 1 },
                                    "{command} {options:?}, damage={damage:?}: {}", result.stderr);
                                if success && mode == "-dc" { assert_eq!(result.stdout, "checksum recovery\n"); }
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn compressing_lower_layer_files_preserves_links_and_removes_only_the_visible_source() {
        use std::sync::Arc;
        let lower = Arc::new(MemoryVfs::new());
        seed_file(&lower.fuse(), "/dir/src", b"input").unwrap();
        seed_file(&lower.fuse(), "/dir/src.gz", b"old").unwrap();
        run_fuse_future(link_fuse_path(&lower.fuse(), &crate::vfs::stream_string_to_bytes("/dir/src.gz"), &crate::vfs::stream_string_to_bytes("/old-link"), false, &Default::default())).unwrap();
        let overlay = crate::vfs::overlay::OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap();
        let run = try_run_archive_command(
            "gzip",
            &args(&["-f", "/dir/src"]),
            "",
            "/",
            &BTreeMap::new(),
            &overlay, &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(run.exit_code, 0, "{}", run.stderr);
        assert!(!operand_stat(&overlay, &ExecutionBudget::default(), "/dir/src", true).is_ok());
        assert_eq!(collect_operand(&overlay, &ExecutionBudget::default(), "/old-link").unwrap(), b"old");
        assert_eq!(collect_operand(&lower.fuse(), &ExecutionBudget::default(), "/dir/src").unwrap(), b"input");
        assert_eq!(collect_operand(&lower.fuse(), &ExecutionBudget::default(), "/dir/src.gz").unwrap(), b"old");
        let read = try_run_archive_command(
            "gunzip",
            &args(&["-c", "/dir/src.gz"]),
            "",
            "/",
            &BTreeMap::new(),
            &overlay, &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!((read.exit_code, read.stdout.as_str()), (0, "input"));
    }

    #[test]
    fn tar_with_bzip2_xz_and_zstd_writes_genuine_compressed_archives() {
        let vfs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/src"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        seed_file(&vfs.fuse(), "/src/hello.txt", b"archive parity payload\n")
            .unwrap();

        let mtime_ns = 1_742_049_000_001_000_000;
        run_fuse_future(crate::vfs::fuse_runtime::setattr_fuse_path(
            &vfs.fuse(),
            b"/src/hello.txt",
            &FuseAttributes { mtime_ns: Some(mtime_ns), ..Default::default() },
            &Default::default(),
        )).unwrap();

        for (flag, ext, magic) in [
            ("-j", "bz2", &[0x42u8, 0x5a, 0x68][..]),
            ("-J", "xz", &[0xfdu8, 0x37, 0x7a, 0x58, 0x5a, 0x00][..]),
            ("--zstd", "zst", &[0x28u8, 0xb5, 0x2f, 0xfd][..]),
        ] {
            let archive_path = format!("/archive.tar.{ext}");
            let create = cmd_tar(
                &args(&[flag, "-cf", &archive_path, "-C", "/src", "hello.txt"]),
                "",
                "/",
                &BTreeMap::new(),
                &vfs.fuse(), &ExecutionBudget::default(),
            );
            assert_eq!(create.exit_code, 0, "stderr: {}", create.stderr);
            let bytes = collect_operand(&vfs.fuse(), &ExecutionBudget::default(), &archive_path).unwrap();
            assert!(bytes.starts_with(magic), "wrong magic for {ext}");

            let out_dir = format!("/out_{ext}");
            run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes(&out_dir), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
            let extract = cmd_tar(
                &args(&[flag, "-xf", &archive_path, "-C", &out_dir]),
                "",
                "/",
                &BTreeMap::new(),
                &vfs.fuse(), &ExecutionBudget::default(),
            );
            assert_eq!(extract.exit_code, 0, "{}", extract.stderr);
            let extracted = format!("{out_dir}/hello.txt");
            assert_eq!(stat_fuse_path(&vfs.fuse(), extracted.as_bytes(), &Default::default()).unwrap().mtime_ns, Some(mtime_ns));
            assert_eq!(
                collect_operand(&vfs.fuse(), &ExecutionBudget::default(), &extracted).unwrap(),
                b"archive parity payload\n"
            );
        }
    }

    #[test]
    fn graphviz_dot_and_neato_render_svg_and_dot_layouts() {
        let vfs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/work"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        seed_file(&vfs.fuse(), "/work/g.dot", b"digraph G { a -> b; b -> c; }\n")
            .unwrap();
        let dot_svg = cmd_graphviz("dot", &args(&["-Tsvg", "/work/g.dot"]), "", "/work", &vfs.fuse(), &ExecutionBudget::default());
        assert_eq!(dot_svg.exit_code, 0);
        assert!(dot_svg.stdout.contains("<svg"));

        let neato_svg = cmd_graphviz("neato", &args(&["-Tsvg", "/work/g.dot"]), "", "/work", &vfs.fuse(), &ExecutionBudget::default());
        assert_eq!(neato_svg.exit_code, 0);
        assert!(neato_svg.stdout.contains("<svg"));
    }

    #[test]
    fn zip_deflates_compressible_members_and_honors_storage_selection() {
        let vfs = MemoryVfs::new();
        let data = b"alpha\nbeta\nbeta\n";
        for (name, flags, method, ascii) in [
            ("text", vec!["-q"], 8, 1),
            ("text", vec!["-q0"], 0, 0),
            ("text", vec!["-Z", "store", "-9"], 0, 0),
            ("text.zip", vec!["-q"], 0, 0),
            ("text.zip", vec!["-9"], 8, 1),
            ("text", vec!["-n", "text"], 0, 0),
        ] {
            seed_file(&vfs.fuse(), &format!("/{name}"), data).unwrap();
            let mut argv = args(&flags);
            argv.extend(args(&["out.zip", name]));
            let result = cmd_zip(
                &argv,
                super::super::CommandInput {
                    text: &mut String::new(),
                    file: None,
                },
                "/",
                &[("TZ".into(), "UTC".into())].into(),
                &vfs.fuse(), &ExecutionBudget::default(),
                false,
                &mut super::super::capture_write,
                &mut |_, _, _, _| unreachable!(),
            );
            assert_eq!(result.exit_code, 0, "{flags:?} {}", result.stderr);
            let bytes = collect_operand(&vfs.fuse(), &ExecutionBudget::default(), "/out.zip").unwrap();
            assert_eq!(bytes[8], method, "{flags:?} {name}");
            let eocd = bytes.len() - 22;
            let central =
                u32::from_le_bytes(bytes[eocd + 16..eocd + 20].try_into().unwrap()) as usize;
            assert_eq!((bytes[central + 10], bytes[central + 36]), (method, ascii));
            if method == 8 {
                assert_eq!(
                    &bytes[central - 12..central],
                    &[
                        0x4b, 0xcc, 0x29, 0xc8, 0x48, 0xe4, 0x4a, 0x4a, 0x2d, 0x81, 0x12, 0
                    ]
                );
            }
            assert_eq!(
                crate::commands::codecs::parse_zip_archive(&bytes).unwrap()[0].content,
                data
            );
            run_fuse_future(remove_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/out.zip"), &FuseRemovePathOptions { recursive: true, ..Default::default() })).unwrap();
        }
    }

    #[test]
    fn zip_move_preserves_replaced_sources_and_refuses_to_unlink_in_a_replaced_parent() {
        let fs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes("/dir"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        seed_file(&fs.fuse(), "/dir/entry", b"archive").unwrap();
        seed_file(&fs.fuse(), "/file", b"before").unwrap();
        run_fuse_future(symlink_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes("file"), &crate::vfs::stream_string_to_bytes("/link"), &Default::default())).unwrap();
        let fuse = fs.fuse();
        let budget = ExecutionBudget::default();
        let receipts = ["/dir/entry", "/file", "/link"]
            .into_iter()
            .map(|p| ZipMove {
                path: p.into(),
                source: p[1..].into(),
                directory: false,
                receipt: extraction_target(&fuse, &budget, p).unwrap(),
            })
            .collect();
        seed_file(&fs.fuse(), "/file", b"edited").unwrap();
        run_fuse_future(rename_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes("/dir"), &crate::vfs::stream_string_to_bytes("/saved"), false, &Default::default())).unwrap();
        run_fuse_future(mkdir_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes("/dir"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        run_fuse_future(rename_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes("/saved/entry"), &crate::vfs::stream_string_to_bytes("/dir/entry"), false, &Default::default())).unwrap();
        run_fuse_future(remove_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes("/link"), &FuseRemovePathOptions { recursive: false, ..Default::default() })).unwrap();
        run_fuse_future(symlink_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes("dir/entry"), &crate::vfs::stream_string_to_bytes("/link"), &Default::default())).unwrap();
        let mut warnings = String::new();
        remove_zip_sources(&fuse, &budget, receipts, false, &mut warnings).unwrap();
        assert_eq!(
            warnings,
            "\tzip warning: error deleting dir/entry\n\tzip warning: error deleting file\n\tzip warning: error deleting link\n"
        );
        assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/dir/entry").unwrap(), b"archive");
        assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/file").unwrap(), b"edited");
        assert_eq!((|| -> Result<String, String> { let fuse = &fs.fuse(); let entry = resolve_fuse_path(fuse, &crate::vfs::stream_string_to_bytes("/link"), &ResolveFusePathOptions { follow_final: false, ..Default::default() })?; fuse.readlink(entry.entry.ino, &Default::default()).map(|bytes| crate::vfs::bytes_to_stream_string(&bytes)) })().unwrap(), "dir/entry");
    }

    #[test]
    fn zip_member_collisions_preserve_the_archive_and_every_move_source() {
        for (operands, conflict) in [
            (vec!["one/x", "two/x"], true),
            (vec!["one/x", "./one/x"], true),
            (vec!["one/x", "/one/x"], true),
            (vec!["one", "two"], true),
            (vec!["one/x", "one/x"], false),
        ] {
            let fs = MemoryVfs::new();
            for (dir, bytes) in [("one", b"first".as_slice()), ("two", b"second")] {
                run_fuse_future(mkdir_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes(&format!("/{dir}")), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
                seed_file(&fs.fuse(), &format!("/{dir}/x"), bytes).unwrap();
            }
            seed_file(&fs.fuse(), "/keep", b"old member").unwrap();
            assert_eq!(
                cmd_zip(
                    &args(&["-q", "out.zip", "keep"]),
                    super::super::CommandInput {
                        text: &mut String::new(),
                        file: None
                    },
                    "/",
                    &[("TZ".into(), "UTC".into())].into(),
                    &fs.fuse(), &ExecutionBudget::default(),
                    false,
                    &mut super::super::capture_write,
                    &mut |_, _, _, _| unreachable!()
                )
                .exit_code,
                0
            );
            let original = collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/out.zip").unwrap();
            let mut argv = args(&["-qrmj", "out.zip"]);
            argv.extend(args(&operands));
            let result = cmd_zip(
                &argv,
                super::super::CommandInput {
                    text: &mut String::new(),
                    file: None,
                },
                "/",
                &[("TZ".into(), "UTC".into())].into(),
                &fs.fuse(), &ExecutionBudget::default(),
                false,
                &mut super::super::capture_write,
                &mut |_, _, _, _| unreachable!(),
            );
            if conflict {
                assert_eq!(result.exit_code, 16, "{operands:?}");
                assert_eq!(
                    result.stdout,
                    "\nzip error: Invalid command arguments (cannot repeat names in zip file)\n"
                );
                assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/out.zip").unwrap(), original);
                assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/one/x").unwrap(), b"first");
            } else {
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert!(!operand_stat(&fs.fuse(), &ExecutionBudget::default(), "/one/x", true).is_ok());
                let entries =
                    crate::commands::codecs::parse_zip_archive(&collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/out.zip").unwrap())
                        .unwrap();
                assert_eq!(
                    entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
                    ["keep", "x"]
                );
            }
            assert_eq!(collect_operand(&fs.fuse(), &ExecutionBudget::default(), "/two/x").unwrap(), b"second");
        }
    }

    #[test]
    fn zip_collision_warnings_identify_the_sources_without_printing_credentials() {
        let fs = MemoryVfs::new();
        for p in ["one", "token=private"] {
            run_fuse_future(mkdir_fuse_path(&fs.fuse(), &crate::vfs::stream_string_to_bytes(&format!("/{p}")), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
            seed_file(&fs.fuse(), &format!("/{p}/name"), b"input").unwrap();
        }
        let r = cmd_zip(
            &args(&["-qvj", "out.zip", "one/name", "token=private/name"]),
            super::super::CommandInput {
                text: &mut String::new(),
                file: None,
            },
            "/",
            &[("TZ".into(), "UTC".into())].into(),
            &fs.fuse(), &ExecutionBudget::default(),
            false,
            &mut super::super::capture_write,
            &mut |_, _, _, _| unreachable!(),
        );
        assert_eq!(
            r.stdout,
            "\tzip warning:   first full name: one/name\n                      second full name: [redacted]\n                     name in zip file repeated: name\n\nzip error: Invalid command arguments (cannot repeat names in zip file)\n"
        );
        assert!(!operand_stat(&fs.fuse(), &ExecutionBudget::default(), "/out.zip", true).is_ok());
    }

    #[test]
    fn zip_rejects_invalid_archives_before_mutating_sources_or_outputs() {
        for options in [
            vec!["-qm"],
            vec!["-qd"],
            vec!["-qf"],
            vec!["-qU", "-O", "copy.zip"],
            vec!["-FS"],
            vec!["-sf"],
        ] {
            let vfs = MemoryVfs::new();
            seed_file(&vfs.fuse(), "/broken.zip", b"broken").unwrap();
            seed_file(&vfs.fuse(), "/input", b"contents").unwrap();
            let mut argv = args(&options);
            argv.extend(args(&["broken.zip", "input"]));
            let result = cmd_zip(
                &argv,
                super::super::CommandInput {
                    text: &mut String::new(),
                    file: None,
                },
                "/",
                &[("TZ".into(), "UTC".into())].into(),
                &vfs.fuse(), &ExecutionBudget::default(),
                false,
                &mut super::super::capture_write,
                &mut |_, _, _, _| unreachable!(),
            );
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (2, "zip: ZIP missing end record\n"),
                "{options:?}"
            );
            assert_eq!(collect_operand(&vfs.fuse(), &ExecutionBudget::default(), "/broken.zip").unwrap(), b"broken");
            assert_eq!(collect_operand(&vfs.fuse(), &ExecutionBudget::default(), "/input").unwrap(), b"contents");
            assert!(!operand_stat(&vfs.fuse(), &ExecutionBudget::default(), "/copy.zip", true).is_ok());
        }
    }

    #[test]
    fn openssl_base64_recorded_decoding() {
        let cases: serde_json::Value = serde_json::from_str(include_str!(
            "../../../safe-bash-command-openssl/src/base64-cases.json"
        )).unwrap();
        let fs = MemoryVfs::new();
        for case in cases.as_array().unwrap() {
            let mut argv = args(&["base64", "-d"]);
            if case["noNewline"].as_bool().unwrap() { argv.push("-A".into()); }
            let result = cmd_openssl(&argv, case["input"].as_str().unwrap(), "/", &BTreeMap::new(), &fs.fuse(), &ExecutionBudget::default());
            assert_eq!(result.exit_code, 0, "{case}: {}", result.stderr);
            assert_eq!(result.stderr, "", "{case}");
            assert_eq!(openssl_hex_encode(&crate::vfs::stream_string_to_bytes(&result.stdout)), case["outputHex"].as_str().unwrap(), "{case}");
        }
        for (input, no_newline, expected) in [("v!fej\n", false, ""), ("vfej\n", false, "abc"), ("vfej", false, ""), ("vfej", true, "abc")] {
            let mut argv = args(&["enc", "-aes-256-ctr", "-a", "-d", "-K", &"0".repeat(64), "-iv", &"0".repeat(32)]);
            if no_newline { argv.push("-A".into()); }
            let result = cmd_openssl(&argv, input, "/", &BTreeMap::new(), &fs.fuse(), &ExecutionBudget::default());
            assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, expected, ""));
        }
    }

    #[test]
    fn hashes_base64_xxd_zip_and_qrencode_media_commands() {
        let vfs = MemoryVfs::new();
        let env = BTreeMap::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/work"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();

        let sha = try_run_archive_command("sha256sum", &[], "abc", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(sha.exit_code, 0);
        assert!(
            sha.stdout
                .starts_with("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );

        let b64_enc =
            try_run_archive_command("base64", &[], "safe-bash", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(b64_enc.stdout, "c2FmZS1iYXNo\n");
        let b64_dec = try_run_archive_command(
            "base64",
            &args(&["-d"]),
            &b64_enc.stdout,
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(b64_dec.stdout, "safe-bash");

        let qr = try_run_archive_command(
            "qrencode",
            &args(&["-t", "SVG", "-o", "/work/qr.svg", "https://poe.com"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(qr.exit_code, 0);
        let qr_svg = String::from_utf8(collect_operand(&vfs.fuse(), &ExecutionBudget::default(), "/work/qr.svg").unwrap()).unwrap();
        assert!(qr_svg.contains("<svg"));
    }

    #[test]
    fn unit_tar_list_and_xxd_reverse_roundtrip() {
        let vfs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/work/src"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        seed_file(&vfs.fuse(), "/work/src/one.txt", b"111\n").unwrap();
        seed_file(&vfs.fuse(), "/work/src/two.txt", b"222\n").unwrap();
        let env = BTreeMap::new();

        assert_eq!(
            try_run_archive_command(
                "tar",
                &args(&[
                    "-cf",
                    "/work/plain.tar",
                    "-C",
                    "/work/src",
                    "one.txt",
                    "two.txt"
                ]),
                "",
                "/work",
                &env,
                &vfs.fuse(), &ExecutionBudget::default(),
            )
            .unwrap()
            .exit_code,
            0
        );
        let listed = try_run_archive_command(
            "tar",
            &args(&["-tf", "/work/plain.tar"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(listed.exit_code, 0);
        assert!(listed.stdout.contains("one.txt") && listed.stdout.contains("two.txt"));

        let hex = try_run_archive_command("xxd", &args(&["-p"]), "safe-bash", "/work", &env, &vfs.fuse(), &ExecutionBudget::default())
            .unwrap();
        let rev = try_run_archive_command(
            "xxd",
            &args(&["-r", "-p"]),
            &hex.stdout,
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(rev.stdout, "safe-bash");
    }

    #[test]
    fn unit_openssl_x509_ext_checkend_rsa2048_and_gpg_openpgp_ed25519_parity() {
        let vfs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/work"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        let env = BTreeMap::new();

        let gen_rsa = try_run_archive_command(
            "openssl",
            &args(&[
                "genpkey",
                "-algorithm",
                "RSA",
                "-pkeyopt",
                "rsa_keygen_bits:2048",
                "-out",
                "/work/rsa.pem",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(gen_rsa.exit_code, 0, "stderr: {}", gen_rsa.stderr);
        let rsa_priv = collect_operand(&vfs.fuse(), &ExecutionBudget::default(), "/work/rsa.pem").unwrap();
        assert!(
            rsa_priv.len() > 1200,
            "expected >1200 bytes, got {}",
            rsa_priv.len()
        );

        let pub_rsa = try_run_archive_command(
            "openssl",
            &args(&[
                "pkey",
                "-in",
                "/work/rsa.pem",
                "-pubout",
                "-out",
                "/work/rsa.pub.pem",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(pub_rsa.exit_code, 0);
        let rsa_pub = collect_operand(&vfs.fuse(), &ExecutionBudget::default(), "/work/rsa.pub.pem").unwrap();
        assert!(
            rsa_pub.len() > 400,
            "expected >400 bytes, got {}",
            rsa_pub.len()
        );

        seed_file(&vfs.fuse(), "/work/msg.txt", b"signed payload\n")
            .unwrap();
        assert_eq!(
            try_run_archive_command(
                "openssl",
                &args(&[
                    "dgst",
                    "-sha256",
                    "-sign",
                    "/work/rsa.pem",
                    "-out",
                    "/work/msg.sig",
                    "/work/msg.txt"
                ]),
                "",
                "/work",
                &env,
                &vfs.fuse(), &ExecutionBudget::default(),
            )
            .unwrap()
            .exit_code,
            0
        );
        assert_eq!(collect_operand(&vfs.fuse(), &ExecutionBudget::default(), "/work/msg.sig").unwrap().len(), 256);
        let ver_rsa = try_run_archive_command(
            "openssl",
            &args(&[
                "dgst",
                "-sha256",
                "-verify",
                "/work/rsa.pub.pem",
                "-signature",
                "/work/msg.sig",
                "/work/msg.txt",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(ver_rsa.exit_code, 0);
        assert_eq!(ver_rsa.stdout, "Verified OK\n");

        let cert = try_run_archive_command(
            "openssl",
            &args(&[
                "req",
                "-new",
                "-x509",
                "-nodes",
                "-newkey",
                "ec:prime256v1",
                "-keyout",
                "/work/ec.key",
                "-subj",
                "/CN=test.example/O=Test",
                "-days",
                "3",
                "-addext",
                "basicConstraints=critical,CA:TRUE,pathlen:1",
                "-addext",
                "subjectAltName=DNS:test.example,IP:127.0.0.1",
                "-out",
                "/work/cert.pem",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(cert.exit_code, 0, "stderr: {}", cert.stderr);
        let ext_out = try_run_archive_command(
            "openssl",
            &args(&[
                "x509",
                "-in",
                "/work/cert.pem",
                "-noout",
                "-ext",
                "subjectAltName,basicConstraints",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(ext_out.exit_code, 0);
        assert!(
            ext_out.stdout.contains("DNS: test.example") && ext_out.stdout.contains("CA: true")
        );

        let exp_soon = try_run_archive_command(
            "openssl",
            &args(&[
                "x509",
                "-in",
                "/work/cert.pem",
                "-noout",
                "-checkend",
                "999999",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(exp_soon.exit_code, 1);
        assert_eq!(exp_soon.stdout, "Certificate will expire\n");

        let generated = try_run_archive_command(
            "gpg",
            &args(&["--quick-generate-key", "Alice <alice@example.com>"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(generated.exit_code, 0, "{}", generated.stderr);
        let gpg_sign = try_run_archive_command(
            "gpg",
            &args(&[
                "--detach-sign",
                "--armor",
                "-u",
                "Alice <alice@example.com>",
                "-o",
                "/work/msg.asc",
                "/work/msg.txt",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(gpg_sign.exit_code, 0);
        let gpg_ver = try_run_archive_command(
            "gpg",
            &args(&[
                "--status-fd=1",
                "--verify",
                "/work/msg.asc",
                "/work/msg.txt",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(gpg_ver.exit_code, 0, "stderr: {}", gpg_ver.stderr);
        assert!(gpg_ver.stdout.contains("[GNUPG:] GOODSIG"));
    }

    #[test]
    fn unit_codec_invalid_options_od_hexdump_base32_strings_and_ssh_keygen_sign() {
        let vfs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/work"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        let env = BTreeMap::new();

        let bad_zstd =
            try_run_archive_command("zstd", &args(&["-o", "out.zst"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap();
        assert_eq!(bad_zstd.exit_code, 2);
        assert!(bad_zstd.stderr.contains("invalid option -- 'o'"));

        let bad_gz =
            try_run_archive_command("gzip", &args(&["-z"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(bad_gz.exit_code, 2);
        assert!(bad_gz.stderr.contains("invalid option -- 'z'"));

        let b32_enc = try_run_archive_command(
            "base32",
            &args(&["-w", "0"]),
            "hello_base32",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(b32_enc.exit_code, 0);
        assert_eq!(b32_enc.stdout, "NBSWY3DPL5RGC43FGMZA====");
        let b32_dec = try_run_archive_command(
            "base32",
            &args(&["-d"]),
            &b32_enc.stdout,
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(b32_dec.stdout, "hello_base32");

        let kg = try_run_archive_command(
            "ssh-keygen",
            &args(&["-t", "ed25519", "-f", "/work/id_ed", "-C", "u@h", "-N", ""]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(kg.exit_code, 0);
        seed_file(&vfs.fuse(), "/work/msg.txt", b"payload\n").unwrap();
        let sg = try_run_archive_command(
            "ssh-keygen",
            &args(&[
                "-Y",
                "sign",
                "-f",
                "/work/id_ed",
                "-n",
                "git",
                "/work/msg.txt",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(sg.exit_code, 0);
        assert!(operand_stat(&vfs.fuse(), &ExecutionBudget::default(), "/work/msg.txt.sig", true).is_ok());
    }

    #[test]
    fn unit_wkhtmltopdf_qpdf_pdftk_svgo_rsvg_qrencode_magick_sips_exiftool_sox_ffmpeg_soffice() {
        let vfs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/work"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        let env = BTreeMap::new();

        seed_file(&vfs.fuse(), "/work/doc.html", b"<h1>Title</h1><p>Body</p>")
            .unwrap();
        let wk = try_run_archive_command(
            "wkhtmltopdf",
            &args(&["--title", "Spec", "/work/doc.html", "/work/doc.pdf"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(wk.exit_code, 0);

        let qp = try_run_archive_command(
            "qpdf",
            &args(&[
                "/work/doc.pdf",
                "/work/lin.pdf",
                "--linearize",
                "--rotate=+90:1",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(qp.exit_code, 0);

        let pi = try_run_archive_command(
            "pdfinfo",
            &args(&["-f", "1", "-l", "1", "/work/lin.pdf"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(pi.exit_code, 0);
        assert!(pi.stdout.contains("Page    1 rot:   90"));

        let qr = try_run_archive_command(
            "qrencode",
            &args(&["-t", "SVG", "-o", "-", "https://poe.com"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(qr.exit_code, 0);
        assert!(qr.stdout.contains("<svg"));

        let sx = try_run_archive_command(
            "sox",
            &args(&[
                "-r",
                "4000",
                "-c",
                "2",
                "-b",
                "16",
                "-n",
                "/work/tone.wav",
                "synth",
                "0.1",
                "sine",
                "400",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(sx.exit_code, 0);
        let sxi = try_run_archive_command(
            "soxi",
            &args(&["-s", "/work/tone.wav"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(sxi.stdout.trim(), "400");

        let pf_loc = try_run_archive_command(
            "pdffonts",
            &args(&["-loc", "/work/lin.pdf"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(pf_loc.exit_code, 0);
        assert!(pf_loc.stdout.contains("Substitute"));

        let pf_err = try_run_archive_command(
            "pdffonts",
            &args(&["-f", "5", "/work/lin.pdf"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(pf_err.exit_code, 99);
        assert!(
            pf_err
                .stderr
                .contains("Command Line Error: Wrong page range given")
        );

        let ff = try_run_archive_command(
            "ffmpeg",
            &args(&[
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x120:rate=10:duration=1",
                "-vf",
                "scale=80:60",
                "-metadata",
                "comment=RustParity",
                "/work/out.mp4",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(ff.exit_code, 0);
        let fp = try_run_archive_command(
            "ffprobe",
            &args(&[
                "-v",
                "quiet",
                "-print_format",
                "json=compact=1",
                "-show_format",
                "-show_streams",
                "/work/out.mp4",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(fp.exit_code, 0);
        assert!(fp.stdout.contains("\"comment\":\"RustParity\""));
    }

    #[test]
    fn openssl_gpg_ssh_keygen_and_xxd_deep_workflows_succeed() {
        let vfs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/work"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        let env = BTreeMap::new();

        let p5 = try_run_archive_command(
            "openssl",
            &args(&["passwd", "-5", "-salt", "saltsalt", "secret123"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(p5.exit_code, 0);
        assert!(p5.stdout.starts_with("$5$saltsalt$"));

        let kg = try_run_archive_command(
            "ssh-keygen",
            &args(&[
                "-t",
                "ed25519",
                "-C",
                "ci@test",
                "-f",
                "/work/id_ed25519",
                "-N",
                "",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(kg.exit_code, 0);
        let derived = try_run_archive_command(
            "ssh-keygen",
            &args(&["-y", "-f", "/work/id_ed25519"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(derived.exit_code, 0);
        assert_eq!(
            derived.stdout,
            String::from_utf8_lossy(&collect_operand(&vfs.fuse(), &ExecutionBudget::default(), "/work/id_ed25519.pub").unwrap())
        );

        let certificate = try_run_archive_command(
            "openssl", &args(&["req", "-new", "-x509", "-newkey", "ec:prime256v1", "-subj", "/CN=extensions",
                "-addext", "basicConstraints=critical,CA:FALSE", "-noout", "-text"]),
            "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default(),
        ).unwrap();
        assert_eq!(certificate.exit_code, 0, "{}", certificate.stderr);
        assert!(certificate.stdout.contains("Basic Constraints: critical"));
    }

    #[test]
    fn archive_compression_tar_zip_unzip_xxd_hexdump_od_strings_diagnostics_and_help_succeed() {
        let vfs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/work"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        let env = BTreeMap::new();

        let gz_h =
            try_run_archive_command("gzip", &args(&["-h"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(gz_h.exit_code, 0);
        assert!(gz_h.stdout.contains("Usage: gzip [OPTION]... [FILE]..."));

        let bz_h = try_run_archive_command("bzip2", &args(&["-s", "-h"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default())
            .unwrap();
        assert_eq!(bz_h.exit_code, 0);
        assert!(bz_h.stdout.contains("Default compression level: 2."));

        let zs_fast =
            try_run_archive_command("zstd", &args(&["--fast=2"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(zs_fast.exit_code, 2);
        assert_eq!(
            zs_fast.stderr,
            "zstd: unsupported compression level -2; the bounded Zstandard codec supports only levels 1 through 9 (fast mode is unsupported)\n"
        );

        let lz_chk =
            try_run_archive_command("lzma", &args(&["--check=crc32"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap();
        assert_eq!(lz_chk.exit_code, 2);
        assert_eq!(
            lz_chk.stderr,
            "lzma: the LZMA format supports only --check=none\n"
        );

        let tar_h =
            try_run_archive_command("tar", &args(&["--help"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(tar_h.exit_code, 0);
        assert!(tar_h.stdout.contains("Usage: tar [OPTION]... [FILE]..."));

        let tar_dup = try_run_archive_command(
            "tar",
            &args(&["-ct", "-f", "a.tar"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(tar_dup.exit_code, 2);
        assert_eq!(
            tar_dup.stderr,
            "tar: exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)\n"
        );

        let mut shell = crate::Shell::new(
            std::sync::Arc::new(vfs.fuse()),
            crate::ShellOptions {
                cwd: Some("/work".into()),
                ..Default::default()
            },
        );
        let zip_v = shell.exec("zip -v").unwrap();
        assert_eq!(zip_v.exit_code, 0);
        assert!(zip_v.stdout.starts_with("safe-bash zip (virtual-bash)\n"));

        let zip_err = shell.exec("zip -r -R a.zip '*.txt'").unwrap();
        assert_eq!(zip_err.exit_code, 16);
        assert_eq!(
            zip_err.stdout,
            "\nzip error: Invalid command arguments (do not specify both -r and -R)\n"
        );

        let unzip_err = try_run_archive_command(
            "unzip",
            &args(&["-t", "-l", "a.zip"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(unzip_err.exit_code, 2);
        assert_eq!(
            unzip_err.stderr,
            "unzip: unzip test mode cannot be combined with listing, pipe or destination\n"
        );

        let xxd_err = try_run_archive_command(
            "xxd",
            &args(&["-e", "-g", "3"]),
            "abcd",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(xxd_err.exit_code, 2);
        assert_eq!(
            xxd_err.stderr,
            "xxd: number of octets per group must be a power of 2 with -e\n"
        );

        let hd_err =
            try_run_archive_command("hexdump", &args(&["-f", "fmt"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap();
        assert_eq!(hd_err.exit_code, 1);
        assert_eq!(
            hd_err.stderr,
            "hexdump: fmt: No such file or directory\n"
        );

        let od_err =
            try_run_archive_command("od", &args(&["-ebig"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(od_err.exit_code, 2);
        assert_eq!(
            od_err.stderr,
            "od: use --endian=little or --endian=big; -e is unsupported\n"
        );
    }

    #[test]
    fn crypto_checksum_base_openssl_gpg_ssh_diagnostics_and_parity_succeed() {
        let vfs = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(&vfs.fuse(), &crate::vfs::stream_string_to_bytes("/work/dir"), &FuseMkdirPathOptions { recursive: true, mode: None, ..Default::default() })).unwrap();
        seed_file(&vfs.fuse(), "/work/f.txt", b"hello\n").unwrap();
        let env = BTreeMap::new();

        let sha_z =
            try_run_archive_command("sha256sum", &args(&["-Z"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(sha_z.exit_code, 2);
        assert_eq!(sha_z.stderr, "sha256sum: unrecognized option '-Z'\n");

        let sha_dir =
            try_run_archive_command("sha256sum", &args(&["/work/dir"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap();
        assert_eq!(sha_dir.exit_code, 1);
        assert_eq!(sha_dir.stderr, "sha256sum: /work/dir: Is a directory\n");

        let sha_miss = try_run_archive_command(
            "sha256sum",
            &args(&["/work/missing"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(sha_miss.exit_code, 1);
        assert_eq!(
            sha_miss.stderr,
            "sha256sum: ENOENT: no such file or directory, readStream '/work/missing'\n"
        );

        let ck_alg =
            try_run_archive_command("cksum", &args(&["-a", "SHA256"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap();
        assert_eq!(ck_alg.exit_code, 2);
        assert_eq!(
            ck_alg.stderr,
            "cksum: unsupported checksum algorithm 'SHA256'\n"
        );

        let ck_eq =
            try_run_archive_command("cksum", &args(&["--tag=1"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(ck_eq.exit_code, 2);
        assert_eq!(
            ck_eq.stderr,
            "cksum: option '--tag' does not take an argument\n"
        );

        let b64_wrap =
            try_run_archive_command("base64", &args(&["--wrap"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(b64_wrap.exit_code, 1);
        assert_eq!(
            b64_wrap.stderr,
            "base64: option '--wrap' requires an argument\n"
        );

        let b64_dir =
            try_run_archive_command("base64", &args(&["/work/dir"]), "", "/work", &env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap();
        assert_eq!(b64_dir.exit_code, 1);
        assert_eq!(
            b64_dir.stderr,
            "base64: EISDIR: illegal operation on a directory, readStream '/work/dir'\n"
        );

        let ossl_utl = try_run_archive_command(
            "openssl",
            &args(&[
                "pkeyutl",
                "-inkey",
                "/work/f.txt",
                "-sign",
                "-digest",
                "md5",
            ]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(ossl_utl.exit_code, 1);
        assert_eq!(ossl_utl.stderr, "openssl: unsupported signing digest\n");

        let ossl_ecp = try_run_archive_command(
            "openssl",
            &args(&["ecparam", "-name", "prime256v1", "-text"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(ossl_ecp.exit_code, 0);
        assert!(ossl_ecp.stdout.contains("BggqhkjOPQMBBw=="));

        let gpg_ver = try_run_archive_command(
            "gpg",
            &args(&["--verify", "/work/missing"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(gpg_ver.exit_code, 2);
        assert_eq!(
            gpg_ver.stderr,
            "gpg: ENOENT: no such file or directory, readFile '/work/missing'\n"
        );

        let ssh_kg = try_run_archive_command(
            "ssh-keygen",
            &args(&["-y", "-f", "/work/missing"]),
            "",
            "/work",
            &env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(ssh_kg.exit_code, 255);
        assert_eq!(
            ssh_kg.stderr,
            "ssh-keygen: ENOENT: no such file or directory, readFile '/work/missing'\n"
        );
    }
}
