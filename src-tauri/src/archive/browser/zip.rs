//! One-disk, UTF-8 ZIP STORE with exact sizes. No compression, descriptors,
//! encryption, extended fields, comments, directories, links or Zip64.
use super::{
    cancelled, document, invalid, paths, read_error, too_large, write_error, Job, VediaError,
    BLOCK, MANIFEST, MAX_ARCHIVE, MAX_FILES,
};
use chrono::{DateTime, Datelike, Timelike, Utc};
use std::{
    collections::HashSet,
    fs::File,
    io::{BufReader, Read, Seek, SeekFrom, Write},
    sync::atomic::AtomicBool,
};

const LOCAL: u32 = 0x0403_4b50;
const CENTRAL: u32 = 0x0201_4b50;
const END: u32 = 0x0605_4b50;
const HEADER: usize = 30;
const RECORD: usize = 46;
const TRAILER: usize = 22;
const UTF8: u16 = 0x0800;
const MAX_DIRECTORY: u64 = 16 * BLOCK as u64;

fn short(b: &[u8], index: usize) -> u16 {
    u16::from_le_bytes([b[index], b[index + 1]])
}

fn long(b: &[u8], index: usize) -> u32 {
    u32::from_le_bytes([b[index], b[index + 1], b[index + 2], b[index + 3]])
}

fn put16(b: &mut [u8], index: usize, value: u16) {
    b[index..index + 2].copy_from_slice(&value.to_le_bytes());
}

fn put32(b: &mut [u8], index: usize, value: u32) {
    b[index..index + 4].copy_from_slice(&value.to_le_bytes());
}

fn broken() -> VediaError {
    invalid("工程包目录损坏或文件不完整，请选择 Vedia 保存的原始工程包。")
}

/// Minimum size includes every header, UTF-8 filename, original and the
/// complete JSON. Optional thumbnails must fit all four limits as a group.
#[derive(Clone, Copy)]
pub(super) struct Budget {
    pub bytes: u64,
    pub manifest: u64,
    directory: u64,
    count: usize,
}

impl Budget {
    pub fn new(manifest: u64) -> Result<Self, VediaError> {
        Self {
            bytes: TRAILER as u64,
            manifest,
            directory: 0,
            count: 0,
        }
        .add(MANIFEST, manifest, 0)
    }

    pub fn add(mut self, path: &str, bytes: u64, extra_json: u64) -> Result<Self, VediaError> {
        if bytes > MAX_ARCHIVE {
            return Err(too_large());
        }
        self.bytes += (HEADER + RECORD + 2 * path.len()) as u64 + bytes + extra_json;
        self.manifest += extra_json;
        self.directory += (RECORD + path.len()) as u64;
        self.count += 1;
        document::check_size(self.manifest)?;
        if self.bytes > MAX_ARCHIVE {
            return Err(too_large());
        }
        if self.count > MAX_FILES || self.directory > MAX_DIRECTORY {
            return Err(invalid(
                "工程包文件过多或目录超过 16 MiB，请拆分工程后重试。",
            ));
        }
        Ok(self)
    }
}

pub(super) struct Member {
    pub name: String,
    pub size: u64,
    offset: u64,
    header: [u8; HEADER],
}

impl Member {
    fn end(&self) -> u64 {
        self.offset + (HEADER + self.name.len()) as u64 + self.size
    }

    pub fn extract(
        &self,
        src: &mut File,
        dest: &mut impl Write,
        buf: &mut [u8],
        job: &mut Job,
    ) -> Result<(), VediaError> {
        cancelled(job.cancel)?;
        let len = HEADER + self.name.len();
        src.seek(SeekFrom::Start(self.offset))
            .and_then(|_| src.read_exact(&mut buf[..len]))
            .map_err(read_error)?;
        if buf[..HEADER] != self.header || &buf[HEADER..len] != self.name.as_bytes() {
            return Err(invalid("工程包内文件的路径、文件头与目录不一致。"));
        }
        let (crc, _) = copy(src, dest, &self.name, self.size, buf, job)?;
        if crc != long(&self.header, 14) {
            return Err(invalid(format!(
                "「{}」的 CRC32 校验失败，文件可能已损坏，请重新传输。",
                self.name
            )));
        }
        job.completed += 1;
        Ok(())
    }
}

pub(super) fn directory(
    file: &mut File,
    len: u64,
    cancel: &AtomicBool,
) -> Result<Vec<Member>, VediaError> {
    if len > MAX_ARCHIVE {
        return Err(too_large());
    }
    let end = len.checked_sub(TRAILER as u64).ok_or_else(broken)?;
    let mut trailer = [0; TRAILER];
    file.seek(SeekFrom::Start(end))
        .and_then(|_| file.read_exact(&mut trailer))
        .map_err(read_error)?;
    let count = short(&trailer, 10) as usize;
    let size = u64::from(long(&trailer, 12));
    let start = u64::from(long(&trailer, 16));
    if long(&trailer, 0) != END
        || short(&trailer, 20) != 0
        || long(&trailer, 4) != 0
        || !(1..=MAX_FILES).contains(&count)
        || short(&trailer, 8) as usize != count
        || start + size != end
        || size < (RECORD * count) as u64
        || size > MAX_DIRECTORY
    {
        return Err(broken());
    }
    file.seek(SeekFrom::Start(start)).map_err(read_error)?;
    let mut reader = BufReader::with_capacity(64 * 1024, file.take(size));
    let mut consumed = 0;
    let mut keys = HashSet::with_capacity(count);
    let mut members = Vec::with_capacity(count);
    for _ in 0..count {
        cancelled(cancel)?;
        let mut row = [0; RECORD];
        reader.read_exact(&mut row).map_err(read_error)?;
        if long(&row, 0) != CENTRAL {
            return Err(broken());
        }
        let flags = short(&row, 8);
        let bytes = u64::from(long(&row, 24));
        let n = short(&row, 28) as usize;
        let attributes = long(&row, 38);
        let mode = attributes >> 16;
        if !matches!(short(&row, 6), 10 | 20)
            || !matches!(flags, 0 | UTF8)
            || short(&row, 10) != 0
            || long(&row, 30) != 0
            || short(&row, 34) != 0
        {
            return Err(invalid(
                "仅支持 Vedia 保存的无压缩、未加密、无扩展字段的单个工程包。",
            ));
        }
        if !(1..=MAX_ARCHIVE).contains(&bytes)
            || u64::from(long(&row, 20)) != bytes
            || !(1..=paths::MAX_NAME).contains(&n)
        {
            return Err(broken());
        }
        if attributes & 0x418 != 0 || mode & 0o7111 != 0 || !matches!(mode & 0xf000, 0 | 0x8000) {
            return Err(invalid("工程包不允许目录项、可执行文件、链接或特殊文件。"));
        }
        let mut path = vec![0; n];
        reader.read_exact(&mut path).map_err(read_error)?;
        consumed += (RECORD + n) as u64;
        if flags == 0 && !path.is_ascii() {
            return Err(invalid("文件名缺少 UTF-8 标记。"));
        }
        let name =
            String::from_utf8(path).map_err(|_| invalid("工程包文件名不是有效的 UTF-8 文本。"))?;
        if !keys.insert(paths::checked_key(&name)?) {
            return Err(invalid("工程包存在重复或同名的文件。"));
        }
        if name == MANIFEST {
            document::check_size(bytes)?;
        }
        let mut header = [0; HEADER];
        put32(&mut header, 0, LOCAL);
        header[4..].copy_from_slice(&row[6..32]);
        members.push(Member {
            name,
            size: bytes,
            offset: u64::from(long(&row, 42)),
            header,
        });
    }
    if consumed != size {
        return Err(broken());
    }
    for key in &keys {
        if key
            .match_indices('/')
            .any(|(at, _)| keys.contains(&key[..at]))
        {
            return Err(invalid("工程包的文件与目录同名。"));
        }
    }
    // No preamble or undeclared bytes between, after or inside members.
    members.sort_unstable_by_key(|m| m.offset);
    let mut next = 0;
    for entry in &members {
        if entry.offset != next {
            return Err(invalid("工程包内容重叠或存在未登记的文件。"));
        }
        next = entry.end();
    }
    if next != start {
        return Err(broken());
    }
    Ok(members)
}

fn copy(
    src: &mut impl Read,
    dest: &mut impl Write,
    name: &str,
    size: u64,
    buf: &mut [u8],
    job: &mut Job,
) -> Result<(u32, &'static str), VediaError> {
    let mut hash = crc32fast::Hasher::new();
    let mut remaining = size;
    let mut format = "";
    while remaining > 0 {
        cancelled(job.cancel)?;
        let len = remaining.min(buf.len() as u64) as usize;
        let chunk = &mut buf[..len];
        src.read_exact(chunk).map_err(read_error)?;
        if remaining == size && name != MANIFEST {
            format = paths::content(name, chunk)?;
        }
        hash.update(chunk);
        dest.write_all(chunk).map_err(write_error)?;
        remaining -= len as u64;
        job.advance(name, len)?;
    }
    Ok((hash.finalize(), format))
}

fn timestamp(updated: &str) -> u32 {
    if let Ok(dt) = DateTime::parse_from_rfc3339(updated) {
        let dt = dt.with_timezone(&Utc);
        if (1980..=2107).contains(&dt.year()) {
            return ((dt.year() as u32 - 1980) << 25)
                | (dt.month() << 21)
                | (dt.day() << 16)
                | (dt.hour() << 11)
                | (dt.minute() << 5)
                | (dt.second() >> 1);
        }
    }
    0x0021_0000
}

pub(super) struct Writer {
    file: File,
    when: u32,
    members: Vec<Member>,
    next: u64,
    buffer: Vec<u8>,
}

impl Writer {
    pub fn new(file: File, updated: &str) -> Self {
        Self {
            file,
            when: timestamp(updated),
            members: Vec::new(),
            next: 0,
            buffer: vec![0; BLOCK],
        }
    }

    fn start(&mut self, path: &str, size: u64, crc: u32) -> Result<Member, VediaError> {
        let mut header = [0; HEADER];
        put32(&mut header, 0, LOCAL);
        put16(&mut header, 4, 20);
        put16(&mut header, 6, UTF8);
        put32(&mut header, 10, self.when);
        put32(&mut header, 14, crc);
        put32(&mut header, 18, size as u32);
        put32(&mut header, 22, size as u32);
        put16(&mut header, 26, path.len() as u16);
        let entry = Member {
            name: path.to_owned(),
            size,
            offset: self.next,
            header,
        };
        self.next = entry.end();
        if self.next > MAX_ARCHIVE || size == 0 {
            return Err(too_large());
        }
        self.file
            .write_all(&header)
            .and_then(|_| self.file.write_all(path.as_bytes()))
            .map_err(write_error)?;
        Ok(entry)
    }

    pub fn media(
        &mut self,
        source: &mut File,
        path: &str,
        size: u64,
        job: &mut Job,
    ) -> Result<&'static str, VediaError> {
        // Backfill CRC into the *private* file. An original is read once,
        // even on slow volumes. Never set the data-descriptor flag.
        let mut member = self.start(path, size, 0)?;
        let (crc, format) = copy(source, &mut self.file, path, size, &mut self.buffer, job)?;
        put32(&mut member.header, 14, crc);
        self.file
            .seek(SeekFrom::Start(member.offset + 14))
            .and_then(|_| self.file.write_all(&crc.to_le_bytes()))
            .and_then(|_| self.file.seek(SeekFrom::Start(self.next)))
            .map_err(write_error)?;
        self.members.push(member);
        Ok(format)
    }

    pub fn bytes(
        &mut self,
        path: &str,
        contents: &[u8],
        cancel: &AtomicBool,
    ) -> Result<(), VediaError> {
        let member = self.start(path, contents.len() as u64, crc32fast::hash(contents))?;
        for block in contents.chunks(BLOCK) {
            cancelled(cancel)?;
            self.file.write_all(block).map_err(write_error)?;
        }
        self.members.push(member);
        Ok(())
    }

    pub fn finish(mut self, budget: Budget, cancel: &AtomicBool) -> Result<File, VediaError> {
        if self.members.len() != budget.count
            || self.next + budget.directory + TRAILER as u64 != budget.bytes
        {
            return Err(broken());
        }
        for member in self.members {
            cancelled(cancel)?;
            let mut row = [0; RECORD];
            put32(&mut row, 0, CENTRAL);
            put16(&mut row, 4, 0x0314);
            row[6..32].copy_from_slice(&member.header[4..]);
            put32(&mut row, 38, 0o100644 << 16);
            put32(&mut row, 42, member.offset as u32);
            self.file
                .write_all(&row)
                .and_then(|_| self.file.write_all(member.name.as_bytes()))
                .map_err(write_error)?;
        }
        let mut trailer = [0; TRAILER];
        put32(&mut trailer, 0, END);
        put16(&mut trailer, 8, budget.count as u16);
        put16(&mut trailer, 10, budget.count as u16);
        put32(&mut trailer, 12, budget.directory as u32);
        put32(&mut trailer, 16, self.next as u32);
        self.file
            .write_all(&trailer)
            .and_then(|_| self.file.sync_all())
            .map_err(write_error)?;
        if self.file.metadata().map_err(write_error)?.len() != budget.bytes {
            return Err(broken());
        }
        Ok(self.file)
    }
}
