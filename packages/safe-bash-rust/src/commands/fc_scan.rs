use super::{CommandInput, CommandWriter};
use crate::budget::alloc::AllocationScope;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::FuseFileSystem;
use crate::{ExecutionBudget, ShellLimits};

pub(super) fn run(
    args: &[String],
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let mut out = BuiltinOutcome {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 1,
    };
    let result = (|| -> Result<(), String> {
        let mut format = None;
        let mut files = Vec::new();
        let mut options = true;
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            budget.tick_iteration()?;
            match arg.as_str() {
                "--" if options => options = false,
                "-f" | "--format" if options => {
                    format = Some(args.next().ok_or("option requires a format")?.as_str());
                }
                "-h" | "--help" if options => {
                    out.stdout = "Usage: fc-scan --format FORMAT font-file...\nScan TrueType family/style names from the supplied filesystem.\n".into();
                    out.exit_code = 0;
                    return Ok(());
                }
                _ if options && arg.starts_with("--format=") => format = Some(&arg[9..]),
                _ if options && arg.starts_with("-f") => format = Some(&arg[2..]),
                _ if options && arg.starts_with('-') && arg != "-" => {
                    return Err(format!("unsupported option '{arg}'"));
                }
                _ => files.push(arg),
            }
        }
        let format = format.ok_or("this profile requires --format with family/style properties")?;
        if files.is_empty() {
            return Err("no font files specified".into());
        }
        for file in files {
            budget.tick_iteration()?;
            let memory = budget.alloc_guard.scope();
            let path = crate::vfs::path::absolute_operand(cwd, file);
            let mut bytes = Vec::new();
            let mut admission: Result<(), String> = Ok(());
            let mut stdin = String::new();
            let read = CommandInput {
                text: &mut stdin,
                file: None,
            }
            .read_operand(&path, cwd, fs, budget, false, |chunk| {
                admission = (|| {
                    budget.tick_iteration()?;
                    reserve(&memory, chunk.len(), budget)?;
                    bytes
                        .try_reserve_exact(chunk.len())
                        .map_err(|_| "cannot allocate font input")?;
                    bytes.extend_from_slice(chunk);
                    Ok(())
                })();
                admission.is_ok()
            });
            admission?;
            // Fontconfig silently skips unreadable and unrecognizable files.
            // Execution failures must still abort, even after an earlier font.
            budget.check_cancelled()?;
            if read.is_err() {
                continue;
            }
            if !bytes.starts_with(&[0, 1, 0, 0]) && !bytes.starts_with(b"true") {
                continue;
            }
            let Ok(face) = ttf_parser::Face::parse(&bytes, 0) else {
                continue;
            };
            let family = name(
                &face,
                ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                ttf_parser::name_id::FAMILY,
                &memory,
                budget,
            )?;
            let style = name(
                &face,
                ttf_parser::name_id::TYPOGRAPHIC_SUBFAMILY,
                ttf_parser::name_id::SUBFAMILY,
                &memory,
                budget,
            )?;
            let mut rest = format;
            while !rest.is_empty() {
                budget.tick_iteration()?;
                let value;
                let mut literal = [0; 4];
                if let Some(property) = rest.strip_prefix("%{") {
                    let (property, tail) = property
                        .split_once('}')
                        .ok_or("unterminated format property")?;
                    value = match property {
                        "family" => family.as_str(),
                        "style" => style.as_str(),
                        _ => "",
                    };
                    rest = tail;
                } else if let Some(tail) = rest.strip_prefix("%%") {
                    value = "%";
                    rest = tail;
                } else if let Some(tail) = rest.strip_prefix('\\') {
                    let Some(character) = tail.chars().next() else {
                        break;
                    };
                    value = match character {
                        'n' => "\n",
                        'r' => "\r",
                        't' => "\t",
                        'b' => "\u{8}",
                        'f' => "\u{c}",
                        'v' => "\u{b}",
                        _ => character.encode_utf8(&mut literal),
                    };
                    rest = &tail[character.len_utf8()..];
                } else {
                    let character = rest.chars().next().unwrap();
                    value = character.encode_utf8(&mut literal);
                    rest = &rest[character.len_utf8()..];
                }
                if !write(1, &crate::vfs::shell_text(value), &mut out) {
                    return Ok(());
                }
            }
            out.exit_code = 0;
        }
        Ok(())
    })();
    if let Err(error) = result {
        out.stderr.push_str(&format!("fc-scan: {error}\n"));
        out.exit_code = 1;
    }
    out
}

fn reserve(memory: &AllocationScope, bytes: usize, budget: &ExecutionBudget) -> Result<(), String> {
    memory.reserve(bytes).map_err(|_| {
        budget.record_exceeded(ShellLimits::limit_error(
            "maxMemoryBytes",
            budget.limits.max_memory_bytes,
        ))
    })
}

fn name(
    face: &ttf_parser::Face,
    preferred: u16,
    fallback: u16,
    memory: &AllocationScope,
    budget: &ExecutionBudget,
) -> Result<String, String> {
    let mut best = None;
    for name in face.names() {
        budget.tick_iteration()?;
        let mac_roman =
            name.platform_id == ttf_parser::PlatformId::Macintosh && name.encoding_id == 0;
        if (name.name_id != preferred && name.name_id != fallback)
            || (!name.is_unicode() && !mac_roman)
        {
            continue;
        }
        let priority = (
            name.name_id == preferred,
            name.language() == ttf_parser::Language::English_UnitedStates,
            name.is_unicode(),
        );
        if best.as_ref().is_none_or(|(rank, _)| priority > *rank) {
            best = Some((priority, name));
        }
    }
    let Some((_, name)) = best else {
        return Ok(String::new());
    };
    // UTF-16 decoding holds both code units and UTF-8 output temporarily.
    reserve(memory, name.name.len().saturating_mul(3), budget)?;
    Ok(if name.is_unicode() {
        name.to_string().unwrap_or_default()
    } else {
        encoding_rs::MACINTOSH
            .decode_without_bom_handling(name.name)
            .0
            .into_owned()
    })
}
