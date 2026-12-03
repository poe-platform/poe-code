// Search cases adapted from RE2 2da0056814cf, re2/testing/search_test.cc.
// Copyright 2006-2007 The RE2 Authors. All Rights Reserved.
// The tests below fix the unanchored Boolean result for these upstream cases.
// Copyright (c) 2009 The RE2 Authors. All rights reserved.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are
// met:
//
//    * Redistributions of source code must retain the above copyright
// notice, this list of conditions and the following disclaimer.
//    * Redistributions in binary form must reproduce the above
// copyright notice, this list of conditions and the following disclaimer
// in the documentation and/or other materials provided with the
// distribution.
//    * Neither the name of Google Inc. nor the names of its
// contributors may be used to endorse or promote products derived from
// this software without specific prior written permission.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
// "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
// LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
// A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
// OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
// SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
// LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
// DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
// THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
// (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
// OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn re2_empty_matches_are_successful_boolean_searches() {
    for (pattern, text, expected) in [
        ("^", "x", true),
        ("$", "x", true),
        ("a*", "", true),
        ("a*", "aaaaaaa", true),
        ("^$", "", true),
        ("^$", "x", false),
        ("^^$", "", true),
        ("^$$", "", true),
        ("^^$", "x", false),
        ("^$$", "x", false),
        ("^^^^^^^^$$$$$$$$", "", true),
        (r"\b", "", false),
        (r"\b", "x", true),
        (r"\b\b", "x", true),
        (r"\b$", "x", true),
        (r"\b$", "y x", true),
        (r"^\b", "", false),
        (r"^\b", "x", true),
        (r"^\b\b", "x", true),
        (r"^\b$", "x", false),
        (r"\B", "", true),
        (r"\B", "x", false),
        (r"\B\B", "", true),
        (r"\B$", "", true),
        (r"\B$", "x", false),
        (r"^\B", "", true),
        (r"^\B", "x", false),
        ("^$^$", "", true),
        ("$^$", "", true),
    ] {
        let mut book = Spreadsheet::new();
        for name in ["REGEXMATCH", "REGEXTEST"] {
            let formula = format!(r#"={name}("{text}","{pattern}")"#);
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                if expected { "TRUE" } else { "FALSE" },
                "{formula}"
            );
        }
    }
}

#[test]
fn whole_cell_queries_retry_short_alternatives_and_lazy_matches() {
    let mut book = Spreadsheet::new();
    for pattern in ["fo|foo", "(fo|foo)", "|foo", ".*?", "f.*?", "foo|f"] {
        let formula =
            format!(r#"=QUERY({{"foo";"foobar"}},"select Col1 where Col1 matches '{pattern}'",0)"#);
        book.edit(&[(0, 0, 5, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "foo", "{pattern}");
        assert_eq!(
            book.display(0, 1, 5, LIMIT).unwrap(),
            if pattern.contains(".*?") {
                "foobar"
            } else {
                ""
            },
            "{pattern}"
        );
    }
}

#[test]
fn regex_lookup_matches_empty_positions_in_both_search_directions() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        (r#"=XMATCH("^",{"abc";"def"},3)"#, "1"),
        (r#"=XMATCH("$",{"abc";"def"},3,-1)"#, "2"),
        (r#"=XLOOKUP("a*",{"bbb";"aaa"},{10;20},"missing",3)"#, "10"),
        (
            r#"=XLOOKUP("a*",{"bbb";"aaa"},{10;20},"missing",3,-1)"#,
            "20",
        ),
        (r#"=REGEXTEST("é🙂","")"#, "TRUE"),
        (r#"=REGEXTEST("abc","a*?")"#, "TRUE"),
        (r#"=REGEXTEST("abc","x*")"#, "TRUE"),
        (r#"=REGEXTEST("abc","(?=b)")"#, "TRUE"),
        (r#"=REGEXTEST("abc","(?<=b)")"#, "TRUE"),
        (r#"=REGEXTEST("abc","(?=x)")"#, "FALSE"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}
