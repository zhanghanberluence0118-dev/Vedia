//! Vedia phase-1 skeleton: a local short-drama editor.
//!
//! The timeline model lives in Rust. FFmpeg and ffprobe are separate
//! executables. Nothing in this crate links libav*, vendors FFmpeg source,
//! or calls an external generation platform.

pub mod api;
pub mod derive;
pub mod editor;
pub mod follow;
pub mod error;
pub mod export;
pub mod ingest;
pub mod model;
pub mod preview;
pub mod review;
pub mod probe;
pub mod source;
pub mod subtitles;
pub mod timeline;
pub mod timeutil;
pub mod tools;

pub use error::VediaError;
