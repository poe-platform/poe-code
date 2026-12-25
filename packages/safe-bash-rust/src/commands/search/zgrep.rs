// gzip checks pattern sources in order, deferring regular files and regexes to grep.
pub(super) fn information_option(
    args: &[String],
    stop_at_operand: bool,
    mut pattern_file: impl FnMut(&str) -> Result<(), String>,
) -> Result<Option<&'static str>, String> {
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if arg == "--" || stop_at_operand && (!arg.starts_with('-') || arg == "-") {
            break;
        }
        if let Some(name) = arg.strip_prefix("--") {
            if !name.is_empty() && "help".starts_with(name) {
                return Ok(Some("--help"));
            }
            if !name.is_empty() && "version".starts_with(name) {
                return Ok(Some("--version"));
            }
            if name.starts_with("di")
                || name.starts_with("rec")
                || name.starts_with("exc")
                || name.starts_with("inc")
                || name.starts_with("nu")
            {
                return Err(format!("option {arg} is not supported by zgrep"));
            }
            if let Some(file) = name.strip_prefix("file=") {
                pattern_file(file)?;
            }
            if name == "file" {
                if let Some(file) = args.next() {
                    pattern_file(file)?;
                }
                continue;
            }
            if !name.contains('=')
                && (name.starts_with("binary-")
                    || name.starts_with("la")
                    || name.starts_with("ma")
                    || name.starts_with("reg"))
            {
                args.next();
            }
        } else if let Some(short) = arg.strip_prefix('-') {
            let mut flags = short.char_indices().peekable();
            while let Some((offset, flag)) = flags.next() {
                if matches!(flag, 'r' | 'R' | 'd' | 'z' | 'Z') {
                    return Err(format!("option -{flag} is not supported by zgrep"));
                }
                if flag == 'V' {
                    return Ok(Some("--version"));
                }
                if flag == 'f' {
                    if let Some(file) = short.get(offset + 1..).filter(|file| !file.is_empty()) {
                        pattern_file(file)?;
                    } else if let Some(file) = args.next() {
                        pattern_file(file)?;
                    }
                    break;
                }
                if "ABCDXdefm".contains(flag) {
                    if flags.peek().is_none() {
                        args.next();
                    }
                    break;
                }
                if !"0123456789EFGHIKLPRTUVZabchilnoqrsuvwxyz".contains(flag) {
                    break;
                }
            }
        }
    }
    Ok(None)
}
