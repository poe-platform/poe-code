//! Excel's dual-stream compound file contains BIFF5 `Book` and BIFF8 `Workbook`.
use super::{Workbook, biff7, biff8};
use crate::ExecutionBudget;

pub(in super::super) fn write(
    book: &Workbook,
    budget: &ExecutionBudget,
) -> Result<Vec<u8>, String> {
    let memory = budget.alloc_guard.scope();
    let selected = (0..book.sheets.len()).collect::<Vec<_>>();
    let legacy = biff7::stream(book, &selected, budget)?;
    memory.reserve(legacy.capacity())?;
    let modern = biff8::stream(book, budget, true)?;
    memory.reserve(modern.capacity())?;
    compound(&legacy, &modern, budget, &memory)
}

const FREE: u32 = 0xffff_ffff;
const END: u32 = 0xffff_fffe;
const FAT: u32 = 0xffff_fffd;
const DIFAT: u32 = 0xffff_fffc;
const LIMIT: &str = "ssconvert: dual-stream XLS exceeds byte limit\n";

fn put(bytes: &mut [u8], at: usize, value: u32) {
    bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
}

fn directory(bytes: &mut [u8], name: &str, kind: u8, start: u32, size: usize) {
    for (index, unit) in name.encode_utf16().enumerate() {
        bytes[index * 2..index * 2 + 2].copy_from_slice(&unit.to_le_bytes());
    }
    bytes[64..66].copy_from_slice(&((name.len() as u16 + 1) * 2).to_le_bytes());
    bytes[66] = kind;
    bytes[67] = 1;
    for at in [68, 72, 76] {
        put(bytes, at, FREE);
    }
    put(bytes, 116, start);
    bytes[120..128].copy_from_slice(&(size as u64).to_le_bytes());
}

fn compound(
    book: &[u8],
    workbook: &[u8],
    budget: &ExecutionBudget,
    memory: &crate::budget::alloc::AllocationScope,
) -> Result<Vec<u8>, String> {
    // Zero-pad small BIFF streams to the CFB regular-stream threshold. Readers
    // stop at BIFF EOF; no mini-stream or second copy of either payload is needed.
    let sizes = [book.len().max(4096), workbook.len().max(4096)];
    let sectors = sizes.map(|size| size.div_ceil(512));
    let data = sectors[0]
        .checked_add(sectors[1])
        .and_then(|n| n.checked_add(1))
        .ok_or(LIMIT)?;
    let (mut fat, mut difat) = (0usize, 0usize);
    loop {
        budget.check_cancelled()?;
        let next_fat = data
            .checked_add(fat)
            .and_then(|n| n.checked_add(difat))
            .ok_or(LIMIT)?
            .div_ceil(128);
        let next_difat = next_fat.saturating_sub(109).div_ceil(127);
        if (fat, difat) == (next_fat, next_difat) {
            break;
        }
        (fat, difat) = (next_fat, next_difat);
    }
    let count = data
        .checked_add(fat)
        .and_then(|n| n.checked_add(difat))
        .ok_or(LIMIT)?;
    let length = count
        .checked_add(1)
        .and_then(|n| n.checked_mul(512))
        .ok_or(LIMIT)?;
    if count >= DIFAT as usize || length > budget.limits.max_output_bytes {
        return Err(LIMIT.into());
    }
    memory.reserve(length)?;
    let mut bytes = vec![0; length];
    bytes[..8].copy_from_slice(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1");
    for (at, value) in [(24, 0x3eu16), (26, 3), (28, 0xfffe), (30, 9), (32, 6)] {
        bytes[at..at + 2].copy_from_slice(&value.to_le_bytes());
    }
    put(&mut bytes, 44, fat as u32);
    put(&mut bytes, 48, 0);
    put(&mut bytes, 56, 4096);
    put(&mut bytes, 60, END);
    put(
        &mut bytes,
        68,
        if difat == 0 { END } else { (data + fat) as u32 },
    );
    put(&mut bytes, 72, difat as u32);
    for index in 0..109 {
        put(
            &mut bytes,
            76 + index * 4,
            if index < fat {
                (data + index) as u32
            } else {
                FREE
            },
        );
    }
    directory(&mut bytes[512..640], "Root Entry", 5, END, 0);
    put(&mut bytes, 512 + 76, 2);
    directory(&mut bytes[640..768], "Book", 2, 1, sizes[0]);
    bytes[640 + 67] = 0; // Red left child of the black Workbook directory entry.
    directory(
        &mut bytes[768..896],
        "Workbook",
        2,
        (1 + sectors[0]) as u32,
        sizes[1],
    );
    put(&mut bytes, 768 + 68, 1);
    for (stream, start) in [(book, 2 * 512), (workbook, (2 + sectors[0]) * 512)] {
        for (index, part) in stream.chunks(512).enumerate() {
            budget.check_cancelled()?;
            let at = start + index * 512;
            bytes[at..at + part.len()].copy_from_slice(part);
        }
    }
    let fat_start = (data + 1) * 512;
    for sector in 0..fat * 128 {
        if sector % 128 == 0 {
            budget.check_cancelled()?;
        }
        let next = if sector == 0 || sector == sectors[0] || sector == data - 1 {
            END
        } else if sector < data {
            (sector + 1) as u32
        } else if sector < data + fat {
            FAT
        } else if sector < count {
            DIFAT
        } else {
            FREE
        };
        put(&mut bytes, fat_start + sector * 4, next);
    }
    for index in 0..difat {
        budget.check_cancelled()?;
        let start = (data + fat + index + 1) * 512;
        for entry in 0..127 {
            let offset = 109 + index * 127 + entry;
            put(
                &mut bytes,
                start + entry * 4,
                if offset < fat {
                    (data + offset) as u32
                } else {
                    FREE
                },
            );
        }
        put(
            &mut bytes,
            start + 508,
            if index + 1 == difat {
                END
            } else {
                (data + fat + index + 1) as u32
            },
        );
    }
    Ok(bytes)
}
