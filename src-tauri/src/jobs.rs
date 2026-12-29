//! A synchronous cancel can reach the main thread before Tauri has decoded
//! a large project in an async command. Keep this history per command type.
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const LIMIT: usize = 32;
const TTL: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(crate) struct History(VecDeque<(String, Instant, bool)>);

impl History {
    fn expire(&mut self, now: Instant) {
        self.0.retain(|(_, at, _)| now.duration_since(*at) < TTL);
    }

    fn record(&mut self, id: &str, pending: bool) {
        let now = Instant::now();
        self.expire(now);
        if id.len() > 128 || self.0.iter().any(|(key, ..)| key == id) {
            return;
        }
        if self.0.len() >= LIMIT {
            self.0.pop_front();
        }
        self.0.push_back((id.to_owned(), now, pending));
    }

    pub(crate) fn cancel_idle(&mut self, id: &str) {
        self.record(id, true);
    }

    // A duplicate cancellation after successful publication is a no-op.
    pub(crate) fn finished(&mut self, id: &str) {
        self.record(id, false);
    }

    pub(crate) fn cancelled_early(&mut self, id: &str) -> bool {
        self.expire(Instant::now());
        self.0
            .iter_mut()
            .find(|(key, ..)| key == id)
            .is_some_and(|(_, _, pending)| std::mem::take(pending))
    }
}

#[cfg(any(feature = "desktop", test))]
pub(crate) mod single {
    use super::History;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    };

    #[derive(Default)]
    struct State {
        active: Option<(String, Arc<AtomicBool>)>,
        history: History,
    }

    #[derive(Clone, Default)]
    pub(crate) struct Slot(Arc<Mutex<State>>);

    #[derive(Debug)]
    pub(crate) enum Error {
        Busy,
        Cancelled,
        Unavailable,
    }

    pub(crate) struct Task {
        slot: Slot,
        pub cancel: Arc<AtomicBool>,
    }

    impl Slot {
        pub fn begin(&self, id: String) -> Result<Task, Error> {
            let mut state = self.0.lock().map_err(|_| Error::Unavailable)?;
            if state.history.cancelled_early(&id) {
                return Err(Error::Cancelled);
            }
            if state.active.is_some() {
                return Err(Error::Busy);
            }
            let cancel = Arc::new(AtomicBool::new(false));
            state.active = Some((id, cancel.clone()));
            Ok(Task {
                slot: self.clone(),
                cancel,
            })
        }

        pub fn cancel(&self, id: &str) -> Result<(), Error> {
            let mut state = self.0.lock().map_err(|_| Error::Unavailable)?;
            if let Some((_, flag)) = state.active.as_ref().filter(|(key, _)| key == id) {
                flag.store(true, Ordering::Release);
            } else {
                state.history.cancel_idle(id);
            }
            Ok(())
        }
    }

    // The blocking worker owns the slot through cleanup, even if the
    // webview disappears and the original IPC future is dropped.
    impl Drop for Task {
        fn drop(&mut self) {
            if let Ok(mut state) = self.slot.0.lock() {
                if let Some((id, _)) = state.active.take() {
                    state.history.finished(&id);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{single::*, *};
    use std::sync::atomic::Ordering;

    #[test]
    fn early_cancels_are_bounded_expire_and_are_consumed_once() {
        let mut history = History::default();
        for i in 0..=LIMIT {
            history.cancel_idle(&i.to_string());
        }
        history.cancel_idle(&"x".repeat(129));
        assert_eq!(history.0.len(), LIMIT);
        assert!(!history.cancelled_early("0"));
        history.cancel_idle("1");
        assert!(history.cancelled_early("1"));
        assert!(!history.cancelled_early("1"));
        history.expire(Instant::now() + TTL);
        assert!(history.0.is_empty());
    }

    #[test]
    fn types_are_independent_and_late_cancels_do_not_poison_a_later_run() {
        let movie = Slot::default();
        let package = Slot::default();
        movie.cancel("clip").unwrap();
        let transfer = package.begin("clip".into()).unwrap();
        assert!(matches!(movie.begin("clip".into()), Err(Error::Cancelled)));
        let encoding = movie.begin("second".into()).unwrap();
        movie.cancel("second").unwrap();
        assert!(encoding.cancel.load(Ordering::Acquire));
        assert!(!transfer.cancel.load(Ordering::Acquire));
        drop(transfer);
        package.cancel("clip").unwrap();
        let next = package.begin("clip".into()).unwrap();
        assert!(!next.cancel.load(Ordering::Acquire));
        assert!(matches!(movie.begin("third".into()), Err(Error::Busy)));
        drop(encoding);
        assert!(movie.begin("third".into()).is_ok());
    }
}
