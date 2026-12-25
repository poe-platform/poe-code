use crate::ExecutionBudget;
use crate::budget::alloc::AllocationScope;
use std::sync::Arc;

/// Keeps batch rows charged until the command hands its output to the shell.
pub(super) struct DateOutput<'a> {
    pub value: String,
    pub memory: Arc<AllocationScope>,
    pub budget: &'a ExecutionBudget,
    pub limit: usize,
}

impl<'a> DateOutput<'a> {
    pub fn new(budget: &'a ExecutionBudget) -> Self {
        Self {
            value: String::new(),
            memory: budget.alloc_guard.scope(),
            budget,
            limit: budget.remaining_output_bytes(),
        }
    }

    pub fn reserve(&mut self, additional: usize) -> Result<(), String> {
        self.budget.check_cancelled()?;
        let needed = self
            .value
            .len()
            .checked_add(additional)
            .filter(|n| *n <= self.limit)
            .ok_or_else(|| {
                self.budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxOutputBytes",
                    self.budget.limits.max_output_bytes,
                ))
            })?;
        if needed > self.value.capacity() {
            // Grow geometrically for batches, but never spend spare capacity
            // beyond the caller's live memory or output allowance.
            let capacity = self
                .value
                .capacity()
                .saturating_mul(2)
                .min(self.limit)
                .min(
                    self.value
                        .capacity()
                        .saturating_add(self.memory.remaining_bytes()),
                )
                .max(needed);
            self.memory
                .reserve(capacity - self.value.capacity())
                .map_err(|error| self.budget.record_exceeded(error))?;
            self.value
                .try_reserve_exact(capacity - self.value.len())
                .map_err(|_| {
                    self.budget
                        .record_exceeded("date: cannot allocate output".into())
                })?;
        }
        Ok(())
    }

    pub fn append(&mut self, parts: &[&str]) -> Result<(), String> {
        self.reserve(
            parts
                .iter()
                .fold(0usize, |size, part| size.saturating_add(part.len())),
        )?;
        for part in parts {
            self.budget.check_cancelled()?;
            self.value.push_str(part);
        }
        Ok(())
    }

    pub fn field(
        &mut self,
        text: &str,
        width: usize,
        fill: &str,
        trailing: bool,
    ) -> Result<(), String> {
        let padding = if fill.is_empty() {
            0
        } else {
            width.saturating_sub(text.len())
        };
        // Admit the whole field and the row's newline before generating padding.
        self.reserve(text.len().saturating_add(padding).saturating_add(1))?;
        let mut text = text;
        if trailing {
            self.value.push_str(text);
        } else if fill == "0" && text.starts_with(['+', '-']) {
            self.value.push_str(&text[..1]);
            text = &text[1..];
        }
        let pad = fill.chars().next().unwrap_or(' ');
        let mut remaining = padding;
        while remaining > 0 {
            self.budget.check_cancelled()?;
            let chunk = remaining.min(1024);
            self.value.extend(std::iter::repeat_n(pad, chunk));
            remaining -= chunk;
        }
        if !trailing {
            self.value.push_str(text);
        }
        Ok(())
    }
}
