//! Consume sidecar output on a reader thread while keeping the worker free
//! to cancel a long decode. Readers process bounded chunks, never a full track.
use std::{
    process::{ChildStdout, Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

pub(super) fn read<T: Send>(
    mut cmd: Command,
    cancel: &AtomicBool,
    timeout: Duration,
    consume: impl FnOnce(ChildStdout) -> Option<T> + Send,
) -> Option<T> {
    if cancel.load(Ordering::Acquire) {
        return None;
    }
    let mut child = cmd
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let started = Instant::now();
    thread::scope(|scope| {
        let output = child.stdout.take();
        let mut reader = thread::Builder::new()
            .spawn_scoped(scope, move || consume(output?))
            .ok();
        while reader.is_some() && !cancel.load(Ordering::Acquire) && started.elapsed() < timeout {
            match child.try_wait() {
                Ok(Some(status)) => {
                    if !status.success() {
                        return None;
                    }
                    let data = reader.take()?.join().ok()??;
                    return (!cancel.load(Ordering::Acquire) && started.elapsed() < timeout)
                        .then_some(data);
                }
                Ok(None) => thread::sleep(Duration::from_millis(12)),
                Err(_) => break,
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        None
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn input() -> Command {
        let mut cmd = Command::new(crate::media::resolve_binary("ffmpeg").unwrap());
        cmd.args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=8000:cl=mono:d=60",
            "-f",
            "s16le",
            "pipe:1",
        ]);
        cmd
    }

    #[test]
    fn cancellation_and_expiry_never_return_a_partial_waveform() {
        let cancel = AtomicBool::new(false);
        let value = read(input(), &cancel, Duration::from_secs(20), |mut samples| {
            let mut data = [0; 512];
            samples.read_exact(&mut data).ok()?;
            cancel.store(true, Ordering::Release);
            // The child is still producing PCM when the task is cancelled.
            Some(data)
        });
        assert!(cancel.load(Ordering::Acquire));
        assert!(value.is_none());
        cancel.store(false, Ordering::Release);
        assert!(read(input(), &cancel, Duration::ZERO, |_| Some(1)).is_none());
    }
}
