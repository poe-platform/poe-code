use super::super::yq_style::Style;
use super::{Candidate, JVal, JqFault, JqScope};
use std::borrow::Cow;

// Borrow children so recursive comparisons never clone whole subtrees.
#[derive(Clone, Copy)]
pub(super) struct Node<'a> {
    pub(super) value: &'a JVal,
    pub(super) style: Option<&'a Style>,
    pub(super) spelling: Option<&'a str>,
}

impl<'a> Node<'a> {
    fn kind(self) -> &'static str {
        if self.style.is_some_and(|style| style.alias.is_some()) {
            "alias"
        } else {
            match self.value {
                JVal::Array(_) => "sequence",
                JVal::Object(_) => "mapping",
                _ => "scalar",
            }
        }
    }

    fn tag(self) -> &'a str {
        if self.kind() == "alias" {
            return "";
        }
        self.style
            .and_then(|style| {
                style
                    .custom_tag
                    .as_deref()
                    .or_else(|| style.typed.as_ref().map(|(tag, _)| *tag))
            })
            .unwrap_or_else(|| super::super::yq_tag(self.value))
    }

    fn text(self) -> Cow<'a, str> {
        self.spelling
            .or_else(|| {
                self.style.and_then(|style| {
                    style
                        .scalar_text
                        .as_deref()
                        .or_else(|| style.typed.as_ref().map(|(_, text)| text.as_str()))
                        .or_else(|| style.float.as_ref().map(|scalar| scalar.text.as_str()))
                        .or_else(|| style.null.as_ref().map(|scalar| scalar.text.as_str()))
                })
            })
            .map_or_else(
                || Cow::Owned(self.value.to_raw_string(true, false)),
                Cow::Borrowed,
            )
    }

    pub(super) fn child(self, key: &str, value: &'a JVal) -> Self {
        Self {
            value,
            style: self
                .style
                .and_then(|style| style.children.get(key).map(AsRef::as_ref)),
            spelling: None,
        }
    }

    pub(super) fn key(self, index: usize, fallback: &'a JVal) -> Self {
        self.style.and_then(|style| style.keys.get(index)).map_or(
            Self {
                value: fallback,
                style: None,
                spelling: None,
            },
            |key| Self {
                value: &key.value,
                style: key.style.as_deref(),
                spelling: None,
            },
        )
    }
}

fn step(vars: &JqScope<'_>, amount: usize) -> Result<(), JqFault> {
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(amount)
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    Ok(())
}

pub(super) fn matches<'a>(
    left: Node<'a>,
    right: Node<'a>,
    exact: bool,
    vars: &JqScope<'_>,
    depth: usize,
) -> Result<bool, JqFault> {
    if depth >= 128 {
        return Err(JqFault::Limit("maxDepth"));
    }
    vars.check_stack()?;
    step(vars, 1)?;
    if exact && left.kind() != right.kind() {
        return Ok(false);
    }
    match (left.kind(), left.value) {
        ("scalar", _) => {
            if right.kind() != "scalar" {
                return Ok(false);
            }
            let first = left.text();
            let second = right.text();
            step(vars, first.len().saturating_add(second.len()))?;
            let inferred = |node: Node<'a>, text: &str| {
                if exact && node.style.is_some_and(|style| style.custom_tag.is_some()) {
                    super::custom_numeric_tag(text).unwrap_or_else(|| {
                        super::super::yq_tag(&super::super::parse_nested_yaml(text))
                    })
                } else {
                    node.tag()
                }
            };
            if inferred(left, &first) != inferred(right, &second) {
                return Ok(false);
            }
            if left.tag() == "!!null" {
                return Ok(true);
            }
            Ok(if !exact && left.tag() == "!!str" {
                first.contains(second.as_ref())
            } else {
                first == second
            })
        }
        ("sequence", JVal::Array(items)) => {
            if exact {
                let JVal::Array(wanted) = right.value else {
                    return Ok(false);
                };
                if items.len() != wanted.len() {
                    return Ok(false);
                }
                for (index, (item, wanted)) in items.iter().zip(wanted).enumerate() {
                    let key = index.to_string();
                    if !matches(
                        left.child(&key, item),
                        right.child(&key, wanted),
                        true,
                        vars,
                        depth + 1,
                    )? {
                        return Ok(false);
                    }
                }
                return Ok(true);
            }
            if right.kind() == "sequence"
                && let JVal::Array(wanted) = right.value
            {
                for (index, wanted) in wanted.iter().enumerate() {
                    if !array_element(
                        left,
                        items,
                        right.child(&index.to_string(), wanted),
                        vars,
                        depth + 1,
                    )? {
                        return Ok(false);
                    }
                }
                Ok(true)
            } else {
                array_element(left, items, right, vars, depth + 1)
            }
        }
        ("mapping", JVal::Object(items)) => {
            if right.kind() != "mapping" {
                return Ok(false);
            }
            let JVal::Object(wanted) = right.value else {
                return Ok(false);
            };
            if exact && items.len() != wanted.len() {
                return Ok(false);
            }
            for (requested_index, (requested_key, requested)) in wanted.iter().enumerate() {
                let fallback = JVal::Str(requested_key.clone());
                let key = right.key(requested_index, &fallback);
                let mut found = false;
                for (index, (name, item)) in items.iter().enumerate() {
                    let fallback = JVal::Str(name.clone());
                    if matches(left.key(index, &fallback), key, true, vars, depth + 1)? {
                        found = matches(
                            left.child(name, item),
                            right.child(requested_key, requested),
                            exact,
                            vars,
                            depth + 1,
                        )?;
                        break;
                    }
                }
                if !found {
                    return Ok(false);
                }
            }
            Ok(true)
        }
        _ if exact => Ok(false),
        _ => Err(format!("{} not yet supported for contains", left.tag()).into()),
    }
}

fn array_element(
    left: Node<'_>,
    items: &[JVal],
    right: Node<'_>,
    vars: &JqScope<'_>,
    depth: usize,
) -> Result<bool, JqFault> {
    for (index, item) in items.iter().enumerate() {
        if matches(
            left.child(&index.to_string(), item),
            right,
            false,
            vars,
            depth,
        )? {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn contains(
    left: &Candidate,
    right: &Candidate,
    vars: &JqScope<'_>,
) -> Result<bool, JqFault> {
    let left = Node {
        value: &left.value,
        style: left.style.as_deref(),
        spelling: left.scalar_spelling(),
    };
    let right = Node {
        value: &right.value,
        style: right.style.as_deref(),
        spelling: right.scalar_spelling(),
    };
    if left.kind() != right.kind() {
        return Err(format!("{} cannot check contained in {}", right.tag(), left.tag()).into());
    }
    matches(left, right, false, vars, 0)
}
