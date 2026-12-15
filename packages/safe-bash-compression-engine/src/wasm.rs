use crate::bzip2::Stream;
use libbz2_rs_sys::*;
use std::cell::RefCell;
use std::ptr::addr_of_mut;

const CHUNK: usize = 65536;
static mut INPUT: [u8; CHUNK] = [0; CHUNK];
static mut OUTPUT: [u8; CHUNK] = [0; CHUNK];

#[derive(Default)]
struct Bridge {
    stream: Option<Stream>,
    decode: bool,
    buffered: usize,
    flush_remaining: Option<usize>,
    taken: usize,
    made: usize,
    peak: usize,
}

thread_local! { static BRIDGE: RefCell<Bridge> = RefCell::new(Bridge::default()); }

#[unsafe(no_mangle)]
pub extern "C" fn bridge_create(
    decode: i32,
    level: i32,
    memory_low: u32,
    window_log: u32,
    small: i32,
    _ignore_check: i32,
    _alone: i32,
    memory_high: u32,
    _no_adjust: i32,
    verbosity: i32,
) -> i32 {
    BRIDGE.with_borrow_mut(|bridge| {
        let limit = (u64::from(memory_high) << 32) | u64::from(memory_low);
        if bridge.stream.is_some()
            || !(1..=9).contains(&level)
            || !(10..=30).contains(&window_log)
            || !(0..=1).contains(&small)
            || !(0..=4).contains(&verbosity)
            || (limit != 0 && limit < 1024)
        {
            return -1;
        }
        *bridge = Bridge::default();
        bridge.decode = decode != 0;
        let limit = if limit == 0 {
            usize::MAX
        } else {
            usize::try_from(limit).unwrap_or(usize::MAX)
        };
        match Stream::new(bridge.decode, level as u8, limit, small != 0, verbosity as u8) {
            Ok(stream) => {
                bridge.stream = Some(stream);
                0
            }
            Err((_, peak)) => {
                bridge.peak = peak;
                -2
            }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bridge_destroy() {
    BRIDGE.with_borrow_mut(|bridge| {
        if let Some(stream) = bridge.stream.take() {
            bridge.peak = stream.memory.peak;
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn bridge_input() -> *mut u8 {
    addr_of_mut!(INPUT).cast()
}
#[unsafe(no_mangle)]
pub extern "C" fn bridge_output() -> *mut u8 {
    addr_of_mut!(OUTPUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn bridge_step(
    input: *const u8,
    inlen: usize,
    output: *mut u8,
    outlen: usize,
    finish: i32,
) -> i32 {
    BRIDGE.with_borrow_mut(|bridge| {
        bridge.taken = 0;
        bridge.made = 0;
        let Some(stream) = bridge.stream.as_mut() else {
            return -1;
        };
        if inlen > CHUNK
            || outlen == 0
            || outlen > CHUNK
            || input != bridge_input()
            || output != bridge_output()
        {
            return -1;
        }
        let mut offered = inlen;
        let mut action = if finish != 0 { BZ_FINISH } else { BZ_RUN };
        if !bridge.decode {
            if let Some(remaining) = bridge.flush_remaining {
                if remaining > inlen {
                    return -1;
                }
                offered = remaining;
                action = BZ_FLUSH;
            } else {
                offered = offered.min(CHUNK - bridge.buffered);
                if bridge.buffered + offered >= CHUNK && (finish == 0 || offered < inlen) {
                    action = BZ_FLUSH;
                }
            }
        }
        // Only the fixed, disjoint I/O buffers above are admitted.
        let (taken, made, status) = stream.step(
            unsafe { std::slice::from_raw_parts(input, offered) },
            unsafe { std::slice::from_raw_parts_mut(output, outlen) },
            action,
        );
        bridge.taken = taken;
        bridge.made = made;
        if !bridge.decode {
            bridge.buffered += taken;
            if action == BZ_FLUSH {
                bridge.flush_remaining = Some(offered - taken);
                if status == BZ_RUN_OK {
                    bridge.buffered = 0;
                    bridge.flush_remaining = None;
                }
            }
        }
        match status {
            BZ_DATA_ERROR => -6,
            BZ_DATA_ERROR_MAGIC => -7,
            BZ_STREAM_END => 1,
            BZ_OK | BZ_RUN_OK | BZ_FINISH_OK | BZ_FLUSH_OK => {
                if taken == 0 && made == 0 && finish != 0 {
                    -4
                } else if made == outlen {
                    3
                } else {
                    2
                }
            }
            _ => -3,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bridge_consumed() -> usize {
    BRIDGE.with_borrow(|bridge| bridge.taken)
}
#[unsafe(no_mangle)]
pub extern "C" fn bridge_produced() -> usize {
    BRIDGE.with_borrow(|bridge| bridge.made)
}
#[unsafe(no_mangle)]
pub extern "C" fn bridge_used() -> usize {
    BRIDGE.with_borrow(|bridge| {
        bridge
            .stream
            .as_ref()
            .map_or(0, |stream| stream.memory.used)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn bridge_peak() -> usize {
    BRIDGE.with_borrow(|bridge| {
        bridge
            .stream
            .as_ref()
            .map_or(bridge.peak, |stream| stream.memory.peak)
    })
}
