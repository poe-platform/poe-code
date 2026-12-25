// MS-CFB: read only root-owned Workbook/Book streams from caller-supplied bytes.
use super::{INVALID, State, u16_at, u32_at};
const END: u32 = 0xffff_fffe;
const FREE: u32 = 0xffff_ffff;
pub(super) const SIGNATURE: &[u8] = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1";

pub(super) fn workbook(bytes: &[u8], state: &mut State<'_>) -> Result<Vec<u8>, String> {
    let version = u16_at(bytes, 26)?;
    let shift = u16_at(bytes, 30)?;
    if !bytes.starts_with(SIGNATURE)
        || u16_at(bytes, 28)? != 0xfffe
        || !matches!((version, shift), (3, 9) | (4, 12))
        || u16_at(bytes, 32)? != 6
        || u32_at(bytes, 56)? != 4096
    {
        return Err(INVALID.into());
    }
    let width = 1usize << shift;
    if bytes.len() < width || !bytes.len().is_multiple_of(width) {
        return Err(INVALID.into());
    }
    let count = bytes.len() / width - 1;
    let budget = state.budget;
    let sector = |id: u32| -> Result<&[u8], String> {
        budget.tick_loop()?;
        if id as usize >= count {
            return Err(INVALID.into());
        }
        let at = (id as usize + 1) * width;
        Ok(&bytes[at..at + width])
    };
    let fat_count = u32_at(bytes, 44)? as usize;
    let difat_count = u32_at(bytes, 72)? as usize;
    let mini_count = u32_at(bytes, 64)? as usize;
    if fat_count > count || difat_count > count || mini_count > count {
        return Err(INVALID.into());
    }
    state.charge(count.checked_mul(8).ok_or(INVALID)?)?;
    let mut occupied = vec![false; count];
    let mut fat_ids = Vec::new();
    let mut add_fat = |id: u32| -> Result<(), String> {
        if id == FREE {
            return Ok(());
        }
        if id as usize >= count || fat_ids.len() >= fat_count || occupied[id as usize] {
            return Err(INVALID.into());
        }
        occupied[id as usize] = true;
        fat_ids.push(id);
        Ok(())
    };
    for at in (76..512).step_by(4) {
        add_fat(u32_at(bytes, at)?)?;
    }
    let mut difat = u32_at(bytes, 68)?;
    let mut visited = vec![false; count];
    for _ in 0..difat_count {
        let data = sector(difat)?;
        if visited[difat as usize] {
            return Err(INVALID.into());
        }
        visited[difat as usize] = true;
        for at in (0..width - 4).step_by(4) {
            add_fat(u32_at(data, at)?)?;
        }
        difat = u32_at(data, width - 4)?;
    }
    if fat_ids.len() != fat_count || (difat_count > 0 && difat != END) {
        return Err(INVALID.into());
    }
    for (index, visited) in visited.iter().enumerate() {
        if *visited {
            if occupied[index] {
                return Err(INVALID.into());
            }
            occupied[index] = true;
        }
    }
    let next = |id: u32| -> Result<u32, String> {
        if id as usize >= count {
            return Err(INVALID.into());
        }
        let fat_id = fat_ids.get(id as usize / (width / 4)).ok_or(INVALID)?;
        u32_at(sector(*fat_id)?, id as usize % (width / 4) * 4)
    };
    let mut collect =
        |start: u32, size: Option<usize>, state: &mut State<'_>| -> Result<Vec<u8>, String> {
            let maximum = size.map_or(count, |size| size.div_ceil(width));
            let mut output = Vec::new();
            let mut id = start;
            let mut sectors = 0;
            while id != END {
                let data = sector(id)?;
                if sectors >= maximum || occupied[id as usize] {
                    return Err(INVALID.into());
                }
                occupied[id as usize] = true;
                let length = size.map_or(width, |size| (size - output.len()).min(width));
                state.charge(length)?;
                output.extend_from_slice(&data[..length]);
                sectors += 1;
                id = next(id)?;
            }
            if size.is_some_and(|size| output.len() != size) {
                return Err(INVALID.into());
            }
            Ok(output)
        };
    let directory = collect(u32_at(bytes, 48)?, None, state)?;
    if version == 4 && directory.len() / width != u32_at(bytes, 40)? as usize {
        return Err(INVALID.into());
    }
    let entry = |id: u32| -> Result<&[u8], String> {
        let at = (id as usize).checked_mul(128).ok_or(INVALID)?;
        directory
            .get(at..at.checked_add(128).ok_or(INVALID)?)
            .ok_or_else(|| INVALID.into())
    };
    let size = |data: &[u8]| -> Result<usize, String> {
        if version == 4 && u32_at(data, 124)? != 0 {
            return Err(INVALID.into());
        }
        let size = u32_at(data, 120)? as usize;
        if size > bytes.len() {
            return Err(INVALID.into());
        }
        Ok(size)
    };
    let root = entry(0)?;
    if root[66] != 5 {
        return Err(INVALID.into());
    }
    let mut pending = vec![u32_at(root, 76)?];
    state.charge(directory.len())?;
    let mut seen = vec![false; directory.len() / 128];
    let (mut book, mut workbook) = (None, None);
    while let Some(id) = pending.pop() {
        state.budget.tick_loop()?;
        if id == FREE {
            continue;
        }
        let data = entry(id)?;
        if seen[id as usize] || !matches!(data[66], 1 | 2) {
            return Err(INVALID.into());
        }
        seen[id as usize] = true;
        pending.extend([u32_at(data, 68)?, u32_at(data, 72)?]);
        let length = usize::from(u16_at(data, 64)?);
        if !(2..=64).contains(&length) || length % 2 != 0 || u16_at(data, length - 2)? != 0 {
            return Err(INVALID.into());
        }
        let name = data[..length - 2]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| u16::from_le_bytes(*b))
            .collect::<Vec<_>>();
        let name = String::from_utf16(&name).map_err(|_| INVALID)?;
        if data[66] == 2 {
            let selected = if name.eq_ignore_ascii_case("Workbook") {
                &mut workbook
            } else if name.eq_ignore_ascii_case("Book") {
                &mut book
            } else {
                continue;
            };
            if selected
                .replace((u32_at(data, 116)?, size(data)?))
                .is_some()
            {
                return Err(INVALID.into());
            }
        }
    }
    let (start, length) = workbook
        .or(book)
        .ok_or("ssconvert: XLS has no workbook stream\n")?;
    if length >= 4096 {
        return collect(start, Some(length), state);
    }
    let mini_fat = collect(u32_at(bytes, 60)?, Some(mini_count * width), state)?;
    let mini_stream = collect(u32_at(root, 116)?, Some(size(root)?), state)?;
    state.charge(length)?;
    let mut result = Vec::with_capacity(length);
    let mut id = start;
    let mut seen = std::collections::BTreeSet::new();
    while id != END {
        state.budget.tick_loop()?;
        if result.len() >= length || !seen.insert(id) {
            return Err(INVALID.into());
        }
        state.charge(32)?;
        let at = (id as usize).checked_mul(64).ok_or(INVALID)?;
        let n = (length - result.len()).min(64);
        result.extend_from_slice(
            mini_stream
                .get(at..at.checked_add(n).ok_or(INVALID)?)
                .ok_or(INVALID)?,
        );
        id = u32_at(&mini_fat, (id as usize).checked_mul(4).ok_or(INVALID)?)?;
    }
    if result.len() != length {
        return Err(INVALID.into());
    }
    Ok(result)
}
