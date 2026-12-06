//! Markdown scanner: finds link destinations and heading anchors.
//!
//! This is a port of `src/mdlinks.mjs`. Where the JavaScript uses a regular
//! expression, the matching function here names it in a comment, and follows
//! its backtracking order where that changes the result. All offsets are byte
//! offsets; columns are converted to UTF-16 units at the end, because that is
//! what the JavaScript version reports.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub destination: String,
    /// 1-based line.
    pub line: usize,
    /// 1-based column in UTF-16 code units, as an editor counts it.
    pub column: usize,
}

#[derive(Debug, Clone, Default)]
pub struct Parsed {
    pub links: Vec<Link>,
    pub anchors: HashSet<String>,
}

/// JavaScript `\s` and `String.prototype.trim` whitespace.
fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

/// The characters a JavaScript `.` does not match.
fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn has_line_terminator(text: &str) -> bool {
    text.chars().any(is_line_terminator)
}

/// `[\p{L}\p{N}]`
fn is_letter_or_number(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_alphanumeric();
    }
    matches!(
        c.general_category_group(),
        GeneralCategoryGroup::Letter | GeneralCategoryGroup::Number
    )
}

/// `[\p{L}\p{M}\p{N} _-]`
fn is_slug_char(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-');
    }
    matches!(
        c.general_category_group(),
        GeneralCategoryGroup::Letter | GeneralCategoryGroup::Mark | GeneralCategoryGroup::Number
    )
}

fn char_at(text: &str, index: usize) -> Option<char> {
    text.get(index..)?.chars().next()
}

/// GitHub heading slug. `seen` carries the slugs of one document so that
/// duplicates get `-1`, `-2`.
pub fn slugify(text: &str, seen: &mut HashMap<String, u32>) -> String {
    let base: String = text
        .to_lowercase()
        .chars()
        .filter(|&c| is_slug_char(c))
        .map(|c| if c == ' ' { '-' } else { c })
        .collect();
    let mut suffix = seen.get(&base).copied().unwrap_or(0);
    let mut slug = base.clone();
    while seen.contains_key(&slug) {
        suffix += 1;
        slug = format!("{base}-{suffix}");
    }
    seen.insert(base, suffix);
    seen.insert(slug.clone(), 0);
    slug
}

/// Replaces every inline code span with NUL bytes of the same length.
fn mask_code(line: &str) -> Cow<'_, str> {
    if !line.contains('`') {
        return Cow::Borrowed(line);
    }
    let bytes = line.as_bytes();
    let mut masked = String::with_capacity(line.len());
    let mut start = 0;
    let mut index = 0;
    // Tokens: /\\[!-~]|`+/g
    while index < bytes.len() {
        if bytes[index] == b'\\' && matches!(bytes.get(index + 1), Some(0x21..=0x7e)) {
            index += 2;
            continue;
        }
        if bytes[index] != b'`' {
            index += 1;
            continue;
        }
        let open = index;
        while index < bytes.len() && bytes[index] == b'`' {
            index += 1;
        }
        if open < start {
            continue;
        }
        let run = index - open;
        // Only a run of the same length can close the span.
        let mut cursor = index;
        let mut end = None;
        while cursor < bytes.len() {
            if bytes[cursor] != b'`' {
                cursor += 1;
                continue;
            }
            let close = cursor;
            while cursor < bytes.len() && bytes[cursor] == b'`' {
                cursor += 1;
            }
            if cursor - close == run {
                end = Some(cursor);
                break;
            }
        }
        let Some(end) = end else { continue };
        masked.push_str(&line[start..open]);
        masked.extend(std::iter::repeat_n('\0', end - open));
        start = end;
    }
    masked.push_str(&line[start..]);
    Cow::Owned(masked)
}

fn is_escape(bytes: &[u8], index: usize) -> bool {
    bytes[index] == b'\\' && bytes.get(index + 1).is_some_and(u8::is_ascii_punctuation)
}

/// Index of the `]` that closes the label opened at `start`.
fn read_label(line: &[u8], start: usize, nested: bool) -> Option<usize> {
    let mut depth = 1;
    let mut index = start + 1;
    while index < line.len() {
        if is_escape(line, index) {
            index += 1;
        } else if line[index] == b'[' {
            if !nested {
                return None;
            }
            depth += 1;
        } else if line[index] == b']' {
            depth -= 1;
            if depth == 0 {
                return Some(index);
            }
        }
        index += 1;
    }
    None
}

fn reference_key(label: &str) -> String {
    let mut collapsed = String::with_capacity(label.len());
    let mut in_space = false;
    for c in js_trim(label).chars() {
        if is_js_space(c) {
            if !in_space {
                collapsed.push(' ');
            }
            in_space = true;
        } else {
            collapsed.push(c);
            in_space = false;
        }
    }
    collapsed.to_uppercase().to_lowercase()
}

/// Link title: `"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)`.
/// Returns the index after the title.
fn match_title(line: &str, start: usize) -> Option<usize> {
    let bytes = line.as_bytes();
    let close = match *bytes.get(start)? {
        b'"' => b'"',
        b'\'' => b'\'',
        b'(' => b')',
        _ => return None,
    };
    let mut index = start + 1;
    loop {
        let byte = *bytes.get(index)?;
        if byte == b'\\' {
            let next = char_at(line, index + 1)?;
            if is_line_terminator(next) {
                return None;
            }
            index += 1 + next.len_utf8();
        } else if byte == close {
            return Some(index + 1);
        } else if byte == b'(' && close == b')' {
            return None;
        } else {
            index += 1;
        }
    }
}

/// Removes the backslash of every escaped ASCII punctuation character.
fn unescape(text: &str) -> String {
    if !text.contains('\\') {
        return text.to_owned();
    }
    let bytes = text.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if is_escape(bytes, index) {
            index += 1;
        }
        output.push(bytes[index]);
        index += 1;
    }
    // Only ASCII backslashes were removed, so the bytes are still UTF-8.
    String::from_utf8(output).expect("removing ASCII keeps UTF-8 valid")
}

/// Reads a link destination and its optional title. `inline` is the
/// `(destination "title")` form, which ends at `)`; otherwise it is a
/// reference definition, which ends at the end of the line.
fn read_destination(line: &str, start: usize, inline: bool) -> Option<(String, usize)> {
    let bytes = line.as_bytes();
    let opening = start;
    let mut start = start;
    while matches!(bytes.get(start), Some(b' ' | b'\t' | b'\n')) {
        start += 1;
    }
    if inline && start > opening {
        // An empty destination followed by a title: `[a]( "title")`.
        if let Some(mut end) = match_title(line, start) {
            while matches!(bytes.get(end), Some(b' ' | b'\t' | b'\n')) {
                end += 1;
            }
            if bytes.get(end) == Some(&b')') {
                return Some((String::new(), end + 1));
            }
        }
    }

    let mut end = start;
    let destination;
    if bytes.get(start) == Some(&b'<') {
        // /^<((?:\\[<>]|[^<>\n])*)>/. When the greedy path fails, the regex
        // backtracks and lets the most recent `\>` end the destination.
        let mut index = start + 1;
        let mut escaped_close = None;
        let close = loop {
            match bytes.get(index) {
                Some(b'\\') if matches!(bytes.get(index + 1), Some(b'<' | b'>')) => {
                    if bytes[index + 1] == b'>' {
                        escaped_close = Some(index + 1);
                    }
                    index += 2;
                }
                Some(b'>') => break index,
                Some(b'<' | b'\n') | None => break escaped_close?,
                Some(_) => index += 1,
            }
        };
        destination = &line[start + 1..close];
        end = close + 1;
    } else {
        let mut depth = 0;
        while let Some(c) = char_at(line, end) {
            if is_js_space(c) {
                break;
            }
            if c == '\\' && is_escape(bytes, end) {
                end += 2;
                continue;
            }
            if c == '(' {
                depth += 1;
            } else if c == ')' {
                if depth == 0 {
                    break;
                }
                depth -= 1;
            }
            end += c.len_utf8();
        }
        if depth != 0 || (!inline && end == start) {
            return None;
        }
        destination = &line[start..end];
    }

    // Tail: `^(?:${space}+${title})?${space}*` then `\)` (inline) or `$`.
    let is_space = |byte: &u8| *byte == b' ' || *byte == b'\t' || (inline && *byte == b'\n');
    let mut tail = end;
    while bytes.get(tail).is_some_and(is_space) {
        tail += 1;
    }
    if tail > end {
        if let Some(after_title) = match_title(line, tail) {
            tail = after_title;
            while bytes.get(tail).is_some_and(is_space) {
                tail += 1;
            }
        }
    }
    let end = if inline {
        if bytes.get(tail) != Some(&b')') {
            return None;
        }
        tail + 1
    } else {
        if tail != bytes.len() {
            return None;
        }
        tail
    };
    Some((unescape(destination), end))
}

fn scan_while(text: &str, start: usize, accept: impl Fn(char) -> bool) -> usize {
    let mut index = start;
    while let Some(c) = char_at(text, index) {
        if !accept(c) {
            break;
        }
        index += c.len_utf8();
    }
    index
}

/// Autolink at a `<`: `<(?:[a-z][a-z\d+.-]*:[^<>\s]*|[^<>\s@]+@[^<>\s@]+)>`,
/// case-insensitive. Returns the index after the `>`.
fn match_autolink(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let body = start + 1;
    if bytes.get(body).is_some_and(u8::is_ascii_alphabetic) {
        let mut index = body + 1;
        while bytes
            .get(index)
            .is_some_and(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
        {
            index += 1;
        }
        if bytes.get(index) == Some(&b':') {
            let end = scan_while(text, index + 1, |c| c != '<' && c != '>' && !is_js_space(c));
            if bytes.get(end) == Some(&b'>') {
                return Some(end + 1);
            }
        }
    }
    let part = |c: char| c != '<' && c != '>' && c != '@' && !is_js_space(c);
    let at = scan_while(text, body, part);
    if at == body || bytes.get(at) != Some(&b'@') {
        return None;
    }
    let end = scan_while(text, at + 1, part);
    if end == at + 1 || bytes.get(end) != Some(&b'>') {
        return None;
    }
    Some(end + 1)
}

type References = HashMap<String, String>;

/// Calls `on_link(destination, start, end, label)` for every link and image
/// between `from` and `to`. `masked` is `line` with code spans blanked.
fn scan_links(
    line: &str,
    masked: &str,
    references: &References,
    on_link: &mut dyn FnMut(&str, usize, usize, &str),
    from: usize,
    to: usize,
) {
    let bytes = masked.as_bytes();
    let mut index = from;
    while index < to && index < bytes.len() {
        let byte = bytes[index];
        if byte == b'\\' && is_escape(bytes, index) {
            index += 2;
            continue;
        }
        if byte == b'<' {
            index = match_autolink(masked, index).unwrap_or(index + 1);
            continue;
        }
        let image = byte == b'!' && bytes.get(index + 1) == Some(&b'[');
        if byte != b'[' && !image {
            index += 1;
            continue;
        }
        let start = index;
        let label_start = start + if image { 2 } else { 1 };
        index = label_start;
        let Some(close) = read_label(bytes, label_start - 1, true) else { continue };
        if close >= to {
            continue;
        }

        let mut link = None;
        if bytes.get(close + 1) == Some(&b'(') {
            link = read_destination(line, close + 2, true);
        }
        if link.is_none() {
            let explicit = bytes.get(close + 1) == Some(&b'[');
            let reference_end = if explicit { read_label(bytes, close + 1, false) } else { None };
            if explicit && reference_end.is_none() {
                continue;
            }
            let label = match reference_end {
                Some(end) if end > close + 2 => &line[close + 2..end],
                _ => &line[label_start..close],
            };
            if let Some(destination) = references.get(&reference_key(label)) {
                link = Some((destination.clone(), reference_end.unwrap_or(close) + 1));
            }
        }
        let Some((destination, end)) = link else { continue };
        if end > to {
            continue;
        }
        on_link(&destination, start, end, &line[label_start..close]);
        if !image && masked[label_start..close].contains("![") {
            // A link label can hold images, which are links of their own.
            scan_links(line, masked, references, on_link, label_start, close);
        }
        index = end;
    }
}

/// `text.replace(/\n[ \t]*/g, ' ')`
fn join_lines(text: &str) -> Cow<'_, str> {
    if !text.contains('\n') {
        return Cow::Borrowed(text);
    }
    let mut output = String::with_capacity(text.len());
    let mut skipping = false;
    for c in text.chars() {
        if c == '\n' {
            output.push(' ');
            skipping = true;
        } else if !(skipping && (c == ' ' || c == '\t')) {
            output.push(c);
            skipping = false;
        }
    }
    Cow::Owned(output)
}

/// Positions of the underscores that mark emphasis:
/// `/(?<![\p{L}\p{N}_\\])(_{1,3})(?=\S)(.*?)\1(?![\p{L}\p{N}_])/gu`
fn emphasis_markers(text: &str) -> Vec<usize> {
    let bytes = text.as_bytes();
    let mut markers = Vec::new();
    let mut index = 0;
    'search: while index < bytes.len() {
        if bytes[index] != b'_' {
            index += 1;
            continue;
        }
        let before = text[..index].chars().next_back();
        if before.is_some_and(|c| is_letter_or_number(c) || c == '_' || c == '\\') {
            index += 1;
            continue;
        }
        let run = bytes[index..].iter().take_while(|&&b| b == b'_').count();
        for width in (1..=run.min(3)).rev() {
            let content = index + width;
            if char_at(text, content).is_none_or(is_js_space) {
                continue;
            }
            // Lazy `(.*?)`: try the shortest content first.
            let mut close = content;
            loop {
                if bytes[close..].starts_with(&b"___"[..width]) {
                    let end = close + width;
                    if !char_at(text, end).is_some_and(|c| is_letter_or_number(c) || c == '_') {
                        markers.extend(index..content);
                        markers.extend(close..end);
                        index = end;
                        continue 'search;
                    }
                }
                match char_at(text, close) {
                    Some(c) if !is_line_terminator(c) => close += c.len_utf8(),
                    _ => break,
                }
            }
        }
        index += 1;
    }
    markers
}

/// The text of a heading as GitHub slugs it: link syntax and emphasis
/// underscores removed.
fn heading_text(text: &str, references: &References) -> String {
    let mut output = String::with_capacity(text.len());
    let mut cursor = 0;
    let masked = mask_code(text);
    scan_links(
        text,
        &masked,
        references,
        &mut |_, start, end, label| {
            if start < cursor {
                return;
            }
            output.push_str(&text[cursor..start]);
            output.push_str(&join_lines(label));
            cursor = end;
        },
        0,
        masked.len(),
    );
    output.push_str(&text[cursor..]);

    let markers = emphasis_markers(&mask_code(&output));
    if !markers.is_empty() {
        let mut bytes = output.into_bytes();
        let mut marked = vec![false; bytes.len()];
        for marker in markers {
            marked[marker] = true;
        }
        let mut position = 0;
        bytes.retain(|_| {
            position += 1;
            !marked[position - 1]
        });
        // Only ASCII underscores were removed, so the bytes are still UTF-8.
        output = String::from_utf8(bytes).expect("removing ASCII keeps UTF-8 valid");
    }
    js_trim(&join_lines(&output)).to_owned()
}

/// A source line after its block quote markers.
struct Source<'a> {
    full: &'a str,
    raw: &'a str,
    depth: usize,
    offset: usize,
}

/// Strips block quote markers: `/^ {0,3}>[ \t]?/`, repeated.
fn quote_content(full: &str) -> Source<'_> {
    let bytes = full.as_bytes();
    let mut depth = 0;
    let mut offset = 0;
    loop {
        let marker = offset + leading_spaces(&bytes[offset..]);
        if bytes.get(marker) != Some(&b'>') {
            break;
        }
        offset = marker + 1;
        if matches!(bytes.get(offset), Some(b' ' | b'\t')) {
            offset += 1;
        }
        depth += 1;
    }
    Source { full, raw: &full[offset..], depth, offset }
}

/// Length of a ` {0,3}` prefix.
fn leading_spaces(bytes: &[u8]) -> usize {
    bytes.iter().take(3).take_while(|&&b| b == b' ').count()
}

/// Indentation as (width in columns with tab stops of 4, length in bytes).
fn indentation(raw: &str, limit: usize) -> (usize, usize) {
    let mut width = 0;
    let mut length = 0;
    for &byte in raw.as_bytes() {
        if width >= limit {
            break;
        }
        match byte {
            b'\t' => width += 4 - width % 4,
            b' ' => width += 1,
            _ => break,
        }
        length += 1;
    }
    (width, length)
}

/// `/^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/`
fn is_thematic_break(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    let start = leading_spaces(bytes);
    let Some(&marker) = bytes.get(start) else { return false };
    if !matches!(marker, b'*' | b'-' | b'_') {
        return false;
    }
    let mut count = 0;
    for &byte in &bytes[start..] {
        if byte == marker {
            count += 1;
        } else if byte != b' ' && byte != b'\t' {
            return false;
        }
    }
    count >= 3
}

/// `/^ {0,3}(?:=+|-+)[ \t]*$/`
fn is_setext_underline(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    let start = leading_spaces(bytes);
    let Some(&marker) = bytes.get(start) else { return false };
    if marker != b'=' && marker != b'-' {
        return false;
    }
    let rest = &bytes[start..];
    let run = rest.iter().take_while(|&&b| b == marker).count();
    rest[run..].iter().all(|&b| b == b' ' || b == b'\t')
}

/// List item marker: `/^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/`.
/// Returns (end of the marker, length of the whole match).
fn list_item(raw: &str) -> Option<(usize, usize)> {
    let bytes = raw.as_bytes();
    let mut index = leading_spaces(bytes);
    match *bytes.get(index)? {
        b'-' | b'+' | b'*' => index += 1,
        b'0'..=b'9' => {
            let digits = bytes[index..].iter().take_while(|b| b.is_ascii_digit()).count();
            index += digits;
            if digits > 9 || !matches!(bytes.get(index), Some(b'.' | b')')) {
                return None;
            }
            index += 1;
        }
        _ => return None,
    }
    let padding = bytes[index..].iter().take_while(|&&b| b == b' ' || b == b'\t').count();
    if padding == 0 && index != bytes.len() {
        return None;
    }
    Some((index, index + padding))
}

/// Code fence line: `/^ {0,3}(`{3,}|~{3,})(.*)$/`.
/// Returns (fence character, fence length, text after the fence).
fn fence_marker(raw: &str) -> Option<(u8, usize, &str)> {
    let bytes = raw.as_bytes();
    let start = leading_spaces(bytes);
    let marker = *bytes.get(start)?;
    if marker != b'`' && marker != b'~' {
        return None;
    }
    let length = bytes[start..].iter().take_while(|&&b| b == marker).count();
    let rest = &raw[start + length..];
    if length < 3 || has_line_terminator(rest) {
        return None;
    }
    Some((marker, length, rest))
}

/// ATX heading: `/^ {0,3}#{1,6}(?:[ \t]+|$)(.*)$/`. Returns the heading
/// text without a closing `#` sequence.
fn atx_heading(raw: &str) -> Option<&str> {
    let bytes = raw.as_bytes();
    let start = leading_spaces(bytes);
    let hashes = bytes[start..].iter().take_while(|&&b| b == b'#').count();
    let after = start + hashes;
    if !(1..=6).contains(&hashes) || !matches!(bytes.get(after), None | Some(b' ' | b'\t')) {
        return None;
    }
    let text = raw[after..].trim_start_matches([' ', '\t']);
    if has_line_terminator(text) {
        return None;
    }
    // text.replace(/(?:^|[ \t]+)#+[ \t]*$/, '')
    let trimmed = text.trim_end_matches([' ', '\t']);
    let before = trimmed.trim_end_matches('#');
    if before.len() == trimmed.len() {
        Some(text)
    } else if before.is_empty() || before.ends_with([' ', '\t']) {
        Some(before.trim_end_matches([' ', '\t']))
    } else {
        Some(text)
    }
}

/// `/^(?:[a-z][a-z\d+.-]*:|\/\/)/i`: a destination with a scheme or host.
fn is_external(destination: &str) -> bool {
    let bytes = destination.as_bytes();
    if bytes.starts_with(b"//") {
        return true;
    }
    if !bytes.first().is_some_and(u8::is_ascii_alphabetic) {
        return false;
    }
    let scheme = bytes
        .iter()
        .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
        .count();
    bytes.get(scheme) == Some(&b':')
}

fn utf16_len(text: &str) -> usize {
    if text.is_ascii() {
        text.len()
    } else {
        text.encode_utf16().count()
    }
}

/// A line of a paragraph or heading, with its block markers removed.
#[derive(Clone, Copy)]
struct Entry<'a> {
    full: &'a str,
    raw: &'a str,
    line: usize,
    offset: usize,
}

/// `text.split(/\r\n?|\n/)`
fn split_lines(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    let mut start = 0;
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index];
        if byte == b'\n' || byte == b'\r' {
            lines.push(&text[start..index]);
            if byte == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
                index += 1;
            }
            start = index + 1;
        }
        index += 1;
    }
    lines.push(&text[start..]);
    lines
}

pub fn parse_markdown(text: &str) -> Parsed {
    let mut references = References::new();
    let source: Vec<Source> = split_lines(text).into_iter().map(quote_content).collect();
    let mut blocks: Vec<Vec<Entry>> = Vec::new();
    let mut headings: Vec<Cow<str>> = Vec::new();
    let mut list_indents: Vec<usize> = Vec::new();
    let mut fence: Option<(u8, usize)> = None;
    let mut quote_depth = 0;
    let mut paragraph: Vec<Entry> = Vec::new();

    fn flush<'a>(paragraph: &mut Vec<Entry<'a>>, blocks: &mut Vec<Vec<Entry<'a>>>) {
        if !paragraph.is_empty() {
            blocks.push(std::mem::take(paragraph));
        }
    }

    let mut index = 0;
    while index < source.len() {
        let Source { full, mut raw, depth, mut offset } = source[index];
        let line = index + 1;
        index += 1;
        if fence.is_some() && depth > quote_depth {
            // Additional quote markers inside a fence are code, not new containers.
            continue;
        }
        if depth != quote_depth {
            flush(&mut paragraph, &mut blocks);
            list_indents.clear();
            fence = None;
            quote_depth = depth;
        }
        if js_trim(raw).is_empty() {
            flush(&mut paragraph, &mut blocks);
            continue;
        }

        let (indent, _) = indentation(raw, usize::MAX);
        while list_indents.last().is_some_and(|&item| indent < item) {
            fence = None;
            list_indents.pop();
            flush(&mut paragraph, &mut blocks);
        }
        let mut content_indent = list_indents.last().copied().unwrap_or(0);
        let indented_code = indent >= content_indent + 4;
        let (_, prefix) = indentation(raw, content_indent);
        raw = &raw[prefix..];
        offset += prefix;

        let thematic_break = is_thematic_break(raw);
        let setext = !paragraph.is_empty() && is_setext_underline(raw);
        if fence.is_none() && !indented_code && !thematic_break && !setext {
            if let Some((marker_end, item_end)) = list_item(raw) {
                flush(&mut paragraph, &mut blocks);
                let padding = item_end - marker_end;
                let item_prefix = marker_end + if padding > 4 { 1 } else { padding };
                content_indent += (marker_end + 1).max(item_prefix);
                list_indents.push(content_indent);
                raw = &raw[item_prefix..];
                offset += item_prefix;
                if indentation(raw, usize::MAX).0 >= 4 {
                    continue;
                }
            }
        }

        let marker = fence_marker(raw);
        if let Some((open, length)) = fence {
            if let Some((close, close_length, rest)) = marker {
                if !indented_code
                    && close == open
                    && close_length >= length
                    && rest.bytes().all(|b| b == b' ' || b == b'\t')
                {
                    fence = None;
                }
            }
            continue;
        }
        if indented_code {
            flush(&mut paragraph, &mut blocks);
            continue;
        }
        if let Some((open, length, rest)) = marker {
            if open == b'~' || !rest.contains('`') {
                fence = Some((open, length));
                flush(&mut paragraph, &mut blocks);
                continue;
            }
        }

        // Reference definition: `[label]: destination "title"`.
        let label_start = leading_spaces(raw.as_bytes());
        if raw.as_bytes().get(label_start) == Some(&b'[') {
            let masked = mask_code(raw);
            let masked = masked.as_bytes();
            let label_end = read_label(masked, label_start, false)
                .filter(|&end| masked.get(end + 1) == Some(&b':'));
            if let Some(end) = label_end {
                let key = reference_key(&raw[label_start + 1..end]);
                let mut link = None;
                if !key.is_empty() {
                    link = read_destination(raw, end + 2, false);
                    // The destination may stand alone on the next line.
                    let next = source.get(index).filter(|next| next.depth == depth);
                    if let (None, Some(next)) = (&link, next) {
                        let (next_indent, _) = indentation(next.raw, usize::MAX);
                        if js_trim(&raw[end + 2..]).is_empty()
                            && next_indent >= content_indent
                            && next_indent < content_indent + 4
                        {
                            link = read_destination(next.raw, 0, false);
                            if link.is_some() {
                                index += 1;
                            }
                        }
                    }
                }
                if let Some((destination, _)) = link {
                    references.entry(key).or_insert(destination);
                    flush(&mut paragraph, &mut blocks);
                    continue;
                }
            }
        }

        let entry = Entry { full, raw, line, offset };
        if let Some(heading) = atx_heading(raw) {
            headings.push(Cow::Borrowed(heading));
            flush(&mut paragraph, &mut blocks);
            blocks.push(vec![entry]);
        } else if setext {
            let lines: Vec<&str> = paragraph.iter().map(|line| js_trim(line.raw)).collect();
            headings.push(Cow::Owned(lines.join("\n")));
            flush(&mut paragraph, &mut blocks);
        } else if thematic_break {
            flush(&mut paragraph, &mut blocks);
        } else {
            paragraph.push(entry);
        }
    }
    flush(&mut paragraph, &mut blocks);

    let mut links = Vec::new();
    for block in &blocks {
        let buffer: Cow<str> = match block.as_slice() {
            [only] => Cow::Borrowed(only.raw),
            lines => Cow::Owned(lines.iter().map(|line| line.raw).collect::<Vec<_>>().join("\n")),
        };
        let masked = mask_code(&buffer);
        let mut current = 0;
        let mut line_start = 0;
        scan_links(
            &buffer,
            &masked,
            &references,
            &mut |destination, start, _, _| {
                if is_external(destination) {
                    return;
                }
                while start > line_start + block[current].raw.len() {
                    line_start += block[current].raw.len() + 1;
                    current += 1;
                }
                let entry = block[current];
                let position = entry.offset + start - line_start;
                links.push(Link {
                    destination: destination.to_owned(),
                    line: entry.line,
                    column: utf16_len(&entry.full[..position]) + 1,
                });
            },
            0,
            masked.len(),
        );
    }

    let mut seen = HashMap::new();
    let anchors = headings
        .iter()
        .map(|heading| slugify(&heading_text(heading, &references), &mut seen))
        .collect();
    Parsed { links, anchors }
}
