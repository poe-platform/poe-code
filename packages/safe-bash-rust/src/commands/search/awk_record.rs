use super::{RxSearch, ZeroRegex, find_binary_literal};
use crate::ExecutionBudget;

impl ZeroRegex {
    pub(in crate::commands) fn awk_record_separator(
        &self,
        text: &[u8],
        previous: Option<u8>,
        eof: bool,
        budget: &ExecutionBudget,
    ) -> Result<Option<(usize, usize)>, String> {
        budget.tick_iteration()?;
        if let Some(literal) = &self.literal
            && !literal.is_empty()
            && literal.is_ascii()
        {
            return Ok(find_binary_literal(text, literal.as_bytes())
                .map(|start| (start, start + literal.len())));
        }
        let memory = budget.alloc_guard.scope();
        memory
            .reserve(
                text.len()
                    .saturating_add(1)
                    .saturating_mul(size_of::<(usize, char)>()),
            )
            .map_err(|error| budget.record_exceeded(error))?;
        // Keep ^ and word assertions relative to the input, rather than
        // treating the beginning of each record as a new input stream.
        let mut hay = Vec::with_capacity(text.len() + 1);
        if let Some(byte) = previous {
            hay.push((0, char::from(byte)));
        }
        let first = hay.len();
        let mut offset = 0;
        for chunk in text.utf8_chunks() {
            hay.extend(chunk.valid().char_indices().map(|(i, c)| (offset + i, c)));
            offset += chunk.valid().len();
            for &byte in chunk.invalid() {
                hay.push((offset, char::from(byte)));
                offset += 1;
            }
        }
        let byte_at = |i| hay.get(i).map_or(text.len(), |&(byte, _)| byte);
        for start in first..hay.len() {
            let mut best = None;
            for program in &self.branches {
                let scratch = budget.alloc_guard.scope();
                let matched = program.run(
                    &hay,
                    start..=hay.len(),
                    false,
                    if eof {
                        RxSearch::Longest
                    } else {
                        RxSearch::AwkRecord
                    },
                    true,
                    false,
                    |bytes| {
                        budget
                            .tick_iteration()
                            .and_then(|()| scratch.reserve(bytes))
                            .map_err(|error| budget.record_exceeded(error))
                            .ok()
                    },
                    |end| end > start,
                );
                budget.check_exceeded()?;
                if let Some(matched) = matched {
                    // An earlier candidate may still win, or a greedy separator
                    // may grow. Retry after another input chunk arrives.
                    if matched.incomplete || !eof && matched.pos == hay.len() {
                        return Ok(None);
                    }
                    best = Some(best.map_or(matched.pos, |end: usize| end.max(matched.pos)));
                }
            }
            if let Some(end) = best {
                return Ok(Some((byte_at(start), byte_at(end))));
            }
        }
        Ok(None)
    }
}
