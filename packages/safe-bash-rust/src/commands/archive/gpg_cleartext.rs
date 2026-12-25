// RFC 4880 cleartext framing: unescape dash-prefixed lines, discard trailing
// spaces/tabs and exclude the framing newline. The text signature verifier
// hashes canonical CRLF line endings without expanding this payload buffer.
pub(super) fn read<'a>(
    bytes: &'a [u8],
    budget: &crate::ExecutionBudget,
) -> Result<(Vec<u8>, &'a [u8]), String> {
    let mut offset = 0;
    let mut headers = true;
    let mut payload = Vec::new();
    let mut first = true;
    for raw in bytes.split_inclusive(|&byte| byte == b'\n') {
        budget.check_cancelled()?;
        let start = offset;
        offset += raw.len();
        let text = raw.strip_suffix(b"\n").unwrap_or(raw);
        let mut text = text.strip_suffix(b"\r").unwrap_or(text);
        if headers {
            if start == 0 {
                if text != b"-----BEGIN PGP SIGNED MESSAGE-----" {
                    return Err("invalid cleartext signature header".into());
                }
            } else if text.is_empty() {
                headers = false;
            } else if !text.starts_with(b"Hash: ") {
                return Err("invalid cleartext signature header".into());
            }
            continue;
        }
        if text == b"-----BEGIN PGP SIGNATURE-----" {
            let signature = &bytes[start..];
            if !signature
                .trim_ascii_end()
                .ends_with(b"-----END PGP SIGNATURE-----")
            {
                return Err("incomplete cleartext signature".into());
            }
            return Ok((payload, signature));
        }
        if text.starts_with(b"-") {
            text = text
                .strip_prefix(b"- ")
                .ok_or("invalid cleartext dash escaping")?;
        }
        while text.last().is_some_and(|byte| matches!(byte, b' ' | b'\t')) {
            text = &text[..text.len() - 1];
        }
        if !first {
            payload.push(b'\n');
        }
        first = false;
        payload.extend_from_slice(text);
    }
    Err("incomplete cleartext signature".into())
}
