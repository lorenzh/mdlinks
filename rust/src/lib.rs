//! mdlinks: finds broken relative links and heading anchors in Markdown files.

mod check;
mod cli;
mod parser;

pub use check::{check_folder, FsError, Issue, Report};
pub use cli::{json_error, json_report, parse_args, run, Args, USAGE};
pub use parser::{parse_markdown, slugify, Link, Parsed};
