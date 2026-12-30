//! Running other programs.

use std::io::{self, ErrorKind, PipeReader, Read as _, Write as _};
use std::os::fd::{AsRawFd as _, RawFd};
use std::os::unix::process::{CommandExt as _, ExitStatusExt as _};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use tmdr_core::sys::{Exit, Output, Process};

/// How long a look at the pipes may last before the child's own state is looked at again.
const LOOK_MS: i32 = 2;

pub struct LiveProcess;

impl Process for LiveProcess {
    fn run(&self, bin: &str, args: &[&str], input: Option<&str>, timeout_ms: u32) -> io::Result<Output> {
        let (stdout, child_stdout) = io::pipe()?;
        let (stderr, child_stderr) = io::pipe()?;
        let mut child = Command::new(bin)
            .args(args)
            .stdin(if input.is_some() { Stdio::piped() } else { Stdio::inherit() })
            .stdout(child_stdout)
            .stderr(child_stderr)
            // A group of its own, so that what it started ends with it when its time is up.
            .process_group(0)
            .spawn()?;
        if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
            let input = input.to_owned();
            // A child that does not read its input must not stop this program. Its end closes the pipe.
            std::thread::spawn(move || {
                let _ = stdin.write_all(input.as_bytes());
            });
        }
        let mut pipes = [Pipe::new(stdout), Pipe::new(stderr)];
        let status = wait(&mut child, &mut pipes, Duration::from_millis(timeout_ms.into()))?;
        let exit = match (status.code(), status.signal()) {
            (Some(code), _) => Exit::Code(code),
            (None, signal) => Exit::Signal(signal.unwrap_or_default()),
        };
        let [stdout, stderr] = pipes.map(|pipe| String::from_utf8_lossy(&pipe.bytes).into_owned());
        Ok(Output { exit, stdout, stderr })
    }

    fn self_path(&self) -> io::Result<String> {
        Ok(std::env::current_exe()?.to_string_lossy().into_owned())
    }
}

/// Reads the pipes until the child exits, then what they still hold; or kills it once its time is up.
fn wait(child: &mut Child, pipes: &mut [Pipe; 2], limit: Duration) -> io::Result<ExitStatus> {
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            while read_ready(pipes, 0)? {}
            return Ok(status);
        }
        if started.elapsed() >= limit {
            kill_group(child);
            child.wait()?;
            return Err(ErrorKind::TimedOut.into());
        }
        read_ready(pipes, LOOK_MS)?;
    }
}

/// One of the child's output streams and what came through it.
struct Pipe {
    /// None once every writer closed it.
    reader: Option<PipeReader>,
    bytes: Vec<u8>,
}

impl Pipe {
    fn new(reader: PipeReader) -> Pipe {
        Pipe { reader: Some(reader), bytes: Vec::new() }
    }
}

/// Reads once from each pipe that has something, waiting at most `timeout_ms` for one; false when none had.
fn read_ready(pipes: &mut [Pipe; 2], timeout_ms: i32) -> io::Result<bool> {
    // poll(2) leaves out negative descriptors.
    let mut fds = [0, 1].map(|i| PollFd {
        fd: pipes[i].reader.as_ref().map_or(-1, |reader| reader.as_raw_fd()),
        events: POLLIN,
        revents: 0,
    });
    // SAFETY: `fds` is an array of `fds.len()` structs laid out as <poll.h>'s pollfd, borrowed for the call only.
    let ready = unsafe { poll(fds.as_mut_ptr(), fds.len() as NfdsT, timeout_ms) };
    if ready < 0 {
        let error = io::Error::last_os_error();
        return if error.kind() == ErrorKind::Interrupted { Ok(true) } else { Err(error) };
    }
    let mut chunk = [0; 16384];
    for (pipe, polled) in pipes.iter_mut().zip(fds) {
        let Some(reader) = pipe.reader.as_mut().filter(|_| polled.revents != 0) else { continue };
        match reader.read(&mut chunk)? {
            0 => pipe.reader = None,
            n => pipe.bytes.extend_from_slice(&chunk[..n]),
        }
    }
    Ok(ready > 0)
}

fn kill_group(child: &Child) {
    const SIGKILL: i32 = 9;
    // The child is not reaped yet, so its id still names it and the group it leads.
    if let Ok(group) = i32::try_from(child.id()) {
        killpg(group, SIGKILL);
    }
}

const POLLIN: i16 = 1;

#[repr(C)]
#[derive(Clone, Copy)]
struct PollFd {
    fd: RawFd,
    events: i16,
    revents: i16,
}

/// nfds_t.
#[cfg(target_os = "macos")]
type NfdsT = std::ffi::c_uint;
#[cfg(target_os = "linux")]
type NfdsT = std::ffi::c_ulong;

unsafe extern "C" {
    fn poll(fds: *mut PollFd, count: NfdsT, timeout_ms: i32) -> i32;
    // SAFETY: <signal.h> declares it so; it takes numbers and touches no memory of this process.
    safe fn killpg(group: i32, signal: i32) -> i32;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(script: &str, input: Option<&str>, timeout_ms: u32) -> io::Result<Output> {
        LiveProcess.run("sh", &["-c", script], input, timeout_ms)
    }

    #[test]
    fn what_a_program_wrote_and_how_it_ended() {
        let out = sh("echo out; echo err >&2; exit 3", None, 5000).unwrap();
        assert_eq!(out, Output { exit: Exit::Code(3), stdout: "out\n".into(), stderr: "err\n".into() });
        assert_eq!(sh("kill -9 $$", None, 5000).unwrap().exit, Exit::Signal(9));
    }

    #[test]
    fn input_and_output_larger_than_a_pipe() {
        let text = "0123456789abcdef".repeat(20_000);
        assert_eq!(sh("cat", Some(&text), 10_000).unwrap().stdout, text);
        assert_eq!(sh("exec 0<&-; echo ok", Some(&text), 10_000).unwrap().stdout, "ok\n");
    }

    #[test]
    fn a_program_left_behind_is_not_waited_for() {
        let started = Instant::now();
        assert_eq!(sh("sleep 5 & echo hi", None, 10_000).unwrap().stdout, "hi\n");
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn out_of_time() {
        let started = Instant::now();
        assert_eq!(sh("sleep 5 & sleep 5", None, 200).unwrap_err().kind(), ErrorKind::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn no_such_program() {
        let error = LiveProcess.run("tmdr-no-such-program", &[], None, 1000).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::NotFound);
    }
}
