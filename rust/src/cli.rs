//! Command line: argument parsing, the text report and the `--json` report.

use std::fmt::Write as _;
use std::io::Write;

use crate::check::{check_folder, current_dir, resolve, Issue};

pub const USAGE: &str = "Usage: mdlinks [--json] [folder]";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Args {
    pub json: bool,
    pub folder: String,
    pub usage: bool,
}

/// Only the exact token `--json` is a flag; anything else starting with `-`
/// and a second folder are usage errors.
pub fn parse_args<S: AsRef<str>>(argv: &[S]) -> Args {
    let mut json = false;
    let mut folder = None;
    let mut usage = false;
    for arg in argv {
        let arg = arg.as_ref();
        if arg == "--json" {
            json = true;
        } else if arg.starts_with('-') || folder.is_some() {
            usage = true;
        } else {
            folder = Some(arg);
        }
    }
    let folder = if usage { "." } else { folder.unwrap_or(".") };
    Args { json, folder: folder.to_owned(), usage }
}

/// A string literal as `JSON.stringify` writes it.
fn json_string(text: &str) -> String {
    let mut output = String::with_capacity(text.len() + 2);
    output.push('"');
    for c in text.chars() {
        match c {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\u{8}' => output.push_str("\\b"),
            '\u{c}' => output.push_str("\\f"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            c if c < ' ' => {
                let _ = write!(output, "\\u{:04x}", c as u32);
            }
            c => output.push(c),
        }
    }
    output.push('"');
    output
}

/// The success document, with the bytes of `JSON.stringify(value, null, 2)`
/// plus a newline.
pub fn json_report(root: &str, files: usize, issues: &[Issue]) -> String {
    let mut output = String::new();
    let _ = write!(
        output,
        "{{\n  \"version\": 1,\n  \"root\": {},\n  \"files\": {files},\n  \"brokenLinks\": {},\n  \"issues\": [",
        json_string(root),
        issues.len(),
    );
    for (index, issue) in issues.iter().enumerate() {
        let _ = write!(
            output,
            "{}\n    {{\n      \"file\": {},\n      \"line\": {},\n      \"column\": {},\n      \"destination\": {},\n      \"reason\": {}\n    }}",
            if index == 0 { "" } else { "," },
            json_string(&issue.file),
            issue.line,
            issue.column,
            json_string(&issue.destination),
            json_string(issue.reason),
        );
    }
    output.push_str(if issues.is_empty() { "]\n}\n" } else { "\n  ]\n}\n" });
    output
}

/// The error document. `code` is `usage` or `io-error`.
pub fn json_error(code: &str, message: &str) -> String {
    format!(
        "{{\n  \"version\": 1,\n  \"error\": {{\n    \"code\": {},\n    \"message\": {}\n  }}\n}}\n",
        json_string(code),
        json_string(message),
    )
}

/// Writes the one JSON document; a failed write (a closed pipe) is exit 2.
fn write_json(stdout: &mut dyn Write, document: &str, exit_code: i32) -> i32 {
    match stdout.write_all(document.as_bytes()).and_then(|()| stdout.flush()) {
        Ok(()) => exit_code,
        Err(_) => 2,
    }
}

/// Runs the tool with the user's arguments (no program name) and returns the
/// exit code: 0 clean, 1 broken links, 2 usage or I/O error.
pub fn run<S: AsRef<str>>(argv: &[S], stdout: &mut dyn Write, stderr: &mut dyn Write) -> i32 {
    let Args { json, folder, usage } = parse_args(argv);
    if usage {
        if json {
            return write_json(stdout, &json_error("usage", USAGE), 2);
        }
        let _ = writeln!(stderr, "{USAGE}");
        return 2;
    }
    let root = resolve(&current_dir(), &folder);
    match check_folder(&root) {
        Ok(report) => {
            let exit_code = if report.issues.is_empty() { 0 } else { 1 };
            if json {
                return write_json(stdout, &json_report(&root, report.files, &report.issues), exit_code);
            }
            // Like Node's console, text mode ignores a closed pipe.
            for issue in &report.issues {
                let _ = writeln!(
                    stderr,
                    "{}:{}:{} {} {}",
                    issue.file,
                    issue.line,
                    issue.column,
                    issue.reason,
                    json_string(&issue.destination),
                );
            }
            let _ = stderr.flush();
            let _ = writeln!(stdout, "{} broken links in {} files", report.issues.len(), report.files);
            let _ = stdout.flush();
            exit_code
        }
        Err(error) => {
            if json {
                return write_json(stdout, &json_error("io-error", &error.message), 2);
            }
            let _ = writeln!(stderr, "{}", error.message);
            2
        }
    }
}
