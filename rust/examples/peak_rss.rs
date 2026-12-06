//! Runs a command with its output discarded and prints its peak resident
//! memory in KiB (Linux). A stand-in for `/usr/bin/time -f %M`, started from
//! a small process so that the parent's own memory does not set a floor.

use std::process::{Command, Stdio};

extern "C" {
    fn getrusage(who: i32, usage: *mut [i64; 18]) -> i32;
}

const RUSAGE_CHILDREN: i32 = -1;
/// Index of `ru_maxrss` in `struct rusage`, after two `timeval`s.
const MAX_RSS: usize = 4;

fn main() {
    let mut args = std::env::args().skip(1);
    let program = args.next().expect("command");
    Command::new(program)
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .expect("command runs");
    let mut usage = [0i64; 18];
    // SAFETY: `usage` has the size and alignment of `struct rusage` on 64-bit Linux.
    let result = unsafe { getrusage(RUSAGE_CHILDREN, &mut usage) };
    assert_eq!(result, 0, "getrusage failed");
    println!("{}", usage[MAX_RSS]);
}
