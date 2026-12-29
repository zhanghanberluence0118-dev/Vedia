//! Consume sidecar output on a reader thread while keeping the worker free
//! to cancel a long decode. Readers process bounded chunks, never a full track.
use std::{
    io::Write,
    process::{ChildStdout, Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

pub(super) fn read<T: Send>(
    cmd: Command,
    cancel: &AtomicBool,
    timeout: Duration,
    consume: impl FnOnce(ChildStdout) -> Option<T> + Send,
) -> Option<T> {
    exchange(cmd, None, cancel, timeout, consume)
}

// Feed a bounded PCM pass while draining its successor. Separate readers
// and writers prevent filling one OS pipe while waiting on the other.
pub(super) fn exchange<T: Send>(
    mut cmd: Command,
    input: Option<&[u8]>,
    cancel: &AtomicBool,
    timeout: Duration,
    consume: impl FnOnce(ChildStdout) -> Option<T> + Send,
) -> Option<T> {
    if cancel.load(Ordering::Acquire) {
        return None;
    }
    if input.is_some() {
        cmd.stdin(Stdio::piped());
    }
    let mut child = cmd
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let started = Instant::now();
    thread::scope(|scope| {
        let mut writer = input.and_then(|bytes| {
            let mut pipe = child.stdin.take()?;
            thread::Builder::new()
                .spawn_scoped(scope, move || pipe.write_all(bytes))
                .ok()
        });
        let output = child.stdout.take();
        let mut reader = thread::Builder::new()
            .spawn_scoped(scope, move || consume(output?))
            .ok();
        while reader.is_some()
            && (input.is_none() || writer.is_some())
            && !cancel.load(Ordering::Acquire)
            && started.elapsed() < timeout
        {
            match child.try_wait() {
                Ok(Some(status)) => {
                    if !status.success() {
                        return None;
                    }
                    if let Some(task) = writer.take() {
                        task.join().ok()?.ok()?;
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
    fn cancelling_a_streamed_mix_also_releases_the_input_writer() {
        let cancel = AtomicBool::new(false);
        let mut cmd = Command::new(crate::media::resolve_binary("ffmpeg").unwrap());
        cmd.args([
            "-nostdin", "-v", "error", "-f", "f32le", "-ar", "48000", "-ac", "2", "-i", "pipe:0",
            "-c:a", "copy", "-f", "f32le", "pipe:1",
        ]);
        let pcm = vec![0; 1024 * 1024];
        let result = exchange(
            cmd,
            Some(&pcm),
            &cancel,
            Duration::from_secs(10),
            |mut stream| {
                let mut frame = [0; 8];
                stream.read_exact(&mut frame).ok()?;
                cancel.store(true, Ordering::Release);
                Some(frame)
            },
        );
        assert!(cancel.load(Ordering::Acquire));
        assert!(result.is_none());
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
