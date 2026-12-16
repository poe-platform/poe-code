use crate::models::GitObject;
use crate::utils::{apply_delta, shasum, zlib::zlib_inflate_bounded};
use std::{iter::Peekable, str::SplitInclusive};

const MAX_BYTES: usize = 64 * 1024 * 1024;
const BASE85: &[u8] =
    b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~";

pub(crate) struct BinaryPatch<'a> {
    oids: (&'a str, &'a str),
    blocks: Vec<(bool, Vec<u8>)>,
}

impl<'a> BinaryPatch<'a> {
    pub(crate) fn parse(
        lines: &mut Peekable<SplitInclusive<'_, char>>,
        oids: Option<(&'a str, &'a str)>,
    ) -> Result<Self, String> {
        let oids = oids.ok_or("binary patch requires full index object IDs")?;
        if [oids.0, oids.1]
            .iter()
            .any(|oid| oid.len() != 40 || !oid.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("binary patch requires full index object IDs".into());
        }
        let mut blocks = Vec::new();
        while blocks.len() < 2 {
            let Some(header) = lines.peek() else { break };
            let (delta, size) = if let Some(size) = header.trim_end().strip_prefix("literal ") {
                (false, size)
            } else if let Some(size) = header.trim_end().strip_prefix("delta ") {
                (true, size)
            } else {
                break;
            };
            let size = size
                .parse::<usize>()
                .map_err(|_| "invalid binary patch size")?;
            if size > MAX_BYTES {
                return Err("binary patch exceeds object byte limit".into());
            }
            lines.next();
            let mut compressed = Vec::new();
            for line in lines.by_ref() {
                let line = line.trim_end_matches(['\r', '\n']).as_bytes();
                if line.is_empty() {
                    break;
                }
                let count = match line[0] {
                    b'A'..=b'Z' => usize::from(line[0] - b'A') + 1,
                    b'a'..=b'z' => usize::from(line[0] - b'a') + 27,
                    _ => return Err("invalid binary patch line length".into()),
                };
                if line.len() != 1 + count.div_ceil(4) * 5 {
                    return Err("invalid binary patch line length".into());
                }
                if compressed.len() + count > MAX_BYTES {
                    return Err("binary patch exceeds compressed byte limit".into());
                }
                let start = compressed.len();
                for chunk in line[1..].as_chunks::<5>().0 {
                    let mut value = 0u32;
                    for byte in chunk {
                        let digit = BASE85
                            .iter()
                            .position(|b| b == byte)
                            .ok_or("invalid binary patch base85 character")?
                            as u32;
                        value = value
                            .checked_mul(85)
                            .and_then(|v| v.checked_add(digit))
                            .ok_or("binary patch base85 overflow")?;
                    }
                    compressed.extend_from_slice(&value.to_be_bytes());
                }
                compressed.truncate(start + count);
            }
            let (bytes, consumed) =
                zlib_inflate_bounded(&compressed, size).map_err(|e| e.to_string())?;
            if bytes.len() != size || consumed != compressed.len() {
                return Err("binary patch does not match declared size or zlib stream".into());
            }
            blocks.push((delta, bytes));
        }
        if blocks.is_empty() {
            return Err("missing binary patch data".into());
        }
        Ok(Self { oids, blocks })
    }

    pub(crate) fn apply(&self, body: &[u8], reverse: bool) -> Result<Vec<u8>, String> {
        let (before, after) = if reverse {
            (self.oids.1, self.oids.0)
        } else {
            self.oids
        };
        if !matches_blob(before, body) {
            return Err("binary patch source does not match index object ID".into());
        }
        let (delta, data) = self
            .blocks
            .get(usize::from(reverse))
            .ok_or("missing reverse binary patch data")?;
        let result = if *delta {
            apply_delta(data, body).map_err(|e| e.to_string())?
        } else {
            data.clone()
        };
        if !matches_blob(after, &result) {
            return Err("binary patch result does not match index object ID".into());
        }
        Ok(result)
    }
}

fn matches_blob(oid: &str, bytes: &[u8]) -> bool {
    if oid.bytes().all(|b| b == b'0') {
        bytes.is_empty()
    } else {
        oid.eq_ignore_ascii_case(&shasum(&GitObject::wrap("blob", bytes)))
    }
}
