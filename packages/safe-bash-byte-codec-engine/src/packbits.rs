use crate::{Status, Step};

/// Encode complete TIFF/PSD PackBits or PDF RunLength packets without retaining input or output.
/// Nonfinal input needs 130 bytes of lookahead; retain any unread suffix.
pub fn encode(input: &[u8], output: &mut [u8], final_chunk: bool, repeat_pairs: bool) -> Step {
    let mut step = Step {
        read: 0,
        written: 0,
        status: Status::Input,
    };
    while step.read < input.len() {
        let bytes = &input[step.read..];
        if !final_chunk && bytes.len() < 130 {
            return step;
        }
        let run = bytes
            .iter()
            .take(128)
            .take_while(|&&byte| byte == bytes[0])
            .count();
        let repeated = run >= if repeat_pairs { 2 } else { 3 };
        let count = if repeated {
            run
        } else {
            let mut count = 1;
            while count < bytes.len().min(128) {
                if count + 2 < bytes.len()
                    && bytes[count] == bytes[count + 1]
                    && bytes[count] == bytes[count + 2]
                {
                    break;
                }
                count += 1;
            }
            count
        };
        let size = if repeated { 2 } else { count + 1 };
        if size > output.len() - step.written {
            step.status = Status::Output;
            return step;
        }
        let packet = &mut output[step.written..step.written + size];
        if repeated {
            packet[0] = (257 - count) as u8;
            packet[1] = bytes[0];
        } else {
            packet[0] = (count - 1) as u8;
            packet[1..].copy_from_slice(&bytes[..count]);
        }
        step.read += count;
        step.written += size;
    }
    if final_chunk {
        step.status = Status::End;
    }
    step
}
