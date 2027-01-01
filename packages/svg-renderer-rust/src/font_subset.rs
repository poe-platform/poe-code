//! TrueType outline subsets for PDF CIDFontType2 resources.
//! Keep original glyph IDs so caller CID maps and composite references stay valid.
use super::*;
use mcp_protocol_rust::cooperate::yield_now;
use std::collections::BTreeMap;

/// Embed only selected outlines and their composite dependencies. The result is
/// a PDF font program, without cmap, shaping, naming or variation tables; decode
/// it with `Font::from_glyphs`, using the original glyph IDs. Metrics, `.notdef`
/// and hinting programs are preserved. The output budget is checked before its
/// allocation; malformed/cyclic composites fail without producing a font.
pub async fn subset_glyphs_async(
    data: &[u8],
    glyphs: &[u16],
    output_limit: usize,
) -> Result<Vec<u8>, Error> {
    let font = Font::from_glyphs(data)?;
    let mut kept = vec![0; usize::from(font.glyphs)];
    mark(&font, &mut kept, 0, 0)?;
    for (i, &glyph) in glyphs.iter().enumerate() {
        if i % 256 == 0 {
            yield_now().await;
        }
        mark(&font, &mut kept, glyph, 0)?;
    }
    let mut glyf_len = 0usize;
    for (i, &state) in kept.iter().enumerate() {
        if state != 0 {
            let len = font.location(i as u16 + 1)? - font.location(i as u16)?;
            glyf_len = glyf_len
                .checked_add((len + 1) & !1)
                .ok_or("font subset exceeds limit")?;
        }
    }
    // The PDF CID mapping selects glyphs directly. These are the TrueType
    // geometry, metrics and hinting tables required by that representation.
    let mut tables = BTreeMap::new();
    for i in 0..usize::from(u16(data, 4)?) {
        let at = 12 + i * 16;
        let tag: [u8; 4] = bytes(data, at, 4)?.try_into().unwrap();
        if !matches!(
            &tag,
            b"cvt "
                | b"fpgm"
                | b"gasp"
                | b"glyf"
                | b"head"
                | b"hhea"
                | b"hmtx"
                | b"loca"
                | b"maxp"
                | b"prep"
        ) {
            continue;
        }
        let body = bytes(
            data,
            u32(data, at + 8)? as usize,
            u32(data, at + 12)? as usize,
        )?;
        if tables.insert(tag, body).is_some() {
            return Err("duplicate TrueType table");
        }
    }
    let mut total = 12 + tables.len() * 16;
    for (tag, body) in &tables {
        let len = if tag == b"glyf" { glyf_len } else { body.len() };
        total = total
            .checked_add(len.checked_add(3).ok_or("font subset exceeds limit")? & !3)
            .filter(|&n| n <= output_limit && n <= u32::MAX as usize)
            .ok_or("font subset exceeds limit")?;
    }
    let mut out = vec![0; total];
    out[..4].copy_from_slice(&0x00010000u32.to_be_bytes());
    let count = tables.len() as u16;
    out[4..6].copy_from_slice(&count.to_be_bytes());
    let power = count.ilog2() as u16;
    let search = (1u16 << power) * 16;
    out[6..8].copy_from_slice(&search.to_be_bytes());
    out[8..10].copy_from_slice(&power.to_be_bytes());
    out[10..12].copy_from_slice(&(count * 16 - search).to_be_bytes());
    let mut at = 12 + tables.len() * 16;
    let mut head_at = 0;
    for (index, (tag, body)) in tables.iter().enumerate() {
        yield_now().await;
        let len = if tag == b"glyf" { glyf_len } else { body.len() };
        let dest = &mut out[at..at + len];
        if tag == b"glyf" || tag == b"loca" {
            let mut offset = 0;
            for (i, &state) in kept.iter().enumerate() {
                if i % 256 == 0 {
                    yield_now().await;
                }
                if tag == b"loca" {
                    write_location(dest, i, offset, font.long_loca)?;
                }
                if state != 0 {
                    let start = font.location(i as u16)?;
                    let end = font.location(i as u16 + 1)?;
                    if tag == b"glyf" {
                        dest[offset..offset + end - start].copy_from_slice(&font.glyf[start..end]);
                    }
                    offset += (end - start + 1) & !1;
                }
            }
            if tag == b"loca" {
                write_location(dest, kept.len(), offset, font.long_loca)?;
            }
        } else {
            dest.copy_from_slice(body);
            if tag == b"head" {
                head_at = at;
                dest[8..12].fill(0);
            }
        }
        let sum = checksum(dest);
        let record = 12 + index * 16;
        out[record..record + 4].copy_from_slice(tag);
        out[record + 4..record + 8].copy_from_slice(&sum.to_be_bytes());
        out[record + 8..record + 12].copy_from_slice(&(at as u32).to_be_bytes());
        out[record + 12..record + 16].copy_from_slice(&(len as u32).to_be_bytes());
        at += (len + 3) & !3;
    }
    let adjustment = 0xb1b0afbau32.wrapping_sub(checksum(&out));
    out[head_at + 8..head_at + 12].copy_from_slice(&adjustment.to_be_bytes());
    Ok(out)
}

fn checksum(data: &[u8]) -> u32 {
    data.chunks(4).fold(0u32, |sum, chunk| {
        let mut word = [0; 4];
        word[..chunk.len()].copy_from_slice(chunk);
        sum.wrapping_add(u32::from_be_bytes(word))
    })
}
fn write_location(out: &mut [u8], index: usize, offset: usize, long: bool) -> Result<(), Error> {
    if long {
        out[index * 4..index * 4 + 4].copy_from_slice(&(offset as u32).to_be_bytes());
    } else {
        let offset = u16::try_from(offset / 2).map_err(|_| "font subset location overflow")?;
        out[index * 2..index * 2 + 2].copy_from_slice(&offset.to_be_bytes());
    }
    Ok(())
}
fn mark(font: &Font<'_>, kept: &mut [u8], glyph: u16, depth: usize) -> Result<u8, Error> {
    let state = kept
        .get(usize::from(glyph))
        .ok_or("glyph index outside font")?;
    if *state == 1 || depth > 32 {
        return Err("cyclic or excessive composite glyph");
    }
    if *state >= 2 {
        let height = *state - 2;
        if depth + usize::from(height) > 32 {
            return Err("excessive composite glyph depth");
        }
        return Ok(height);
    }
    let mut height = 0;
    kept[usize::from(glyph)] = 1;
    let start = font.location(glyph)?;
    let end = font.location(glyph + 1)?;
    let data = &font.glyf[start..end];
    if !data.is_empty() {
        bytes(data, 0, 10)?;
        let contours = i16(data, 0)?;
        if contours < -1 {
            return Err("invalid TrueType contour count");
        }
        if contours == -1 {
            let mut at = 10;
            loop {
                let flags = u16(data, at)?;
                let component = u16(data, at + 2)?;
                let transforms = flags & (8 | 64 | 128);
                if transforms.count_ones() > 1 {
                    return Err("invalid composite glyph transform");
                }
                let len = 4
                    + if flags & 1 != 0 { 4 } else { 2 }
                    + match transforms {
                        8 => 2,
                        64 => 4,
                        128 => 8,
                        _ => 0,
                    };
                bytes(data, at, len)?;
                height = height.max(mark(font, kept, component, depth + 1)? + 1);
                at += len;
                if flags & 32 == 0 {
                    if flags & 256 != 0 {
                        bytes(data, at + 2, usize::from(u16(data, at)?))?;
                    }
                    break;
                }
            }
        }
    }
    kept[usize::from(glyph)] = height + 2;
    Ok(height)
}
