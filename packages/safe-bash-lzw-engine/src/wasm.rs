use crate::{Decoder, Encoder, Step};

static mut INPUT: [u8; 65536] = [0; 65536];
static mut OUTPUT: [u8; 65536] = [0; 65536];

pub struct DecodeSession {
    decoder: Decoder,
    step: Step,
}

#[unsafe(no_mangle)]
pub extern "C" fn lzw_decode_create(early_change: f64) -> *mut DecodeSession {
    Box::into_raw(Box::new(DecodeSession {
        decoder: Decoder::new(early_change),
        step: Step {
            read: 0,
            written: 0,
            status: crate::Status::Input,
        },
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_decode_push(
    session: *mut DecodeSession,
    length: usize,
    capacity: usize,
) -> u32 {
    assert!(length <= 65536 && capacity <= 65536);
    let session = unsafe { &mut *session };
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    let output = unsafe { std::slice::from_raw_parts_mut(lzw_decode_output(), capacity) };
    session.step = session.decoder.push(input, output);
    session.step.status as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn lzw_decode_output() -> *mut u8 {
    (&raw mut OUTPUT).cast()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_decode_read(session: *const DecodeSession) -> usize {
    unsafe { (*session).step.read }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_decode_written(session: *const DecodeSession) -> usize {
    unsafe { (*session).step.written }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_decode_destroy(session: *mut DecodeSession) {
    drop(unsafe { Box::from_raw(session) });
}

pub struct Session {
    encoder: Option<Encoder>,
    output: Vec<u8>,
}

#[unsafe(no_mangle)]
pub extern "C" fn lzw_input() -> *mut u8 {
    (&raw mut INPUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn lzw_create() -> *mut Session {
    Box::into_raw(Box::new(Session {
        encoder: Some(Encoder::default()),
        output: Vec::new(),
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_push(
    session: *mut Session,
    length: usize,
    final_chunk: bool,
) -> usize {
    assert!(length <= 65536);
    let session = unsafe { &mut *session };
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    session.output.clear();
    session
        .encoder
        .as_mut()
        .unwrap()
        .push(input, &mut session.output);
    if final_chunk {
        session.encoder.take().unwrap().finish(&mut session.output);
    }
    session.output.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_output(session: *const Session) -> *const u8 {
    unsafe { (*session).output.as_ptr() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_destroy(session: *mut Session) {
    drop(unsafe { Box::from_raw(session) });
}
