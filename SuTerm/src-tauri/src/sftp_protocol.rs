//! Typed SFTP v3 over raw pipes. This actor runs only on a dedicated blocking
//! thread. Its AsyncRead adapter deliberately performs blocking pipe reads;
//! the owning ToolJobs watcher kills the Job on request timeout/cancellation,
//! closing every inherited pipe before joining this thread. No pipe reader is
//! aborted midway and then reused.
use bytes::Bytes;
use openssh_sftp_client_lowlevel as low;
use serde::Serialize;
use std::{
    borrow::Cow,
    collections::VecDeque,
    io::{self, Read, Write},
    num::NonZeroUsize,
    path::Path,
    pin::Pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, ReadBuf};

pub const FRAME_LIMIT: usize = 256 * 1024;
pub const CHUNK: usize = 32 * 1024;
pub const ENTRY_LIMIT: usize = 20_000;

#[derive(Default, Debug)]
pub struct Queue(Mutex<Vec<Bytes>>);
impl Queue {
    fn take(&self) -> Vec<Bytes> {
        std::mem::take(&mut *self.0.lock().unwrap())
    }
}
impl low::Queue for Queue {
    fn push(&self, bytes: Bytes) {
        self.0.lock().unwrap().push(bytes);
    }
    fn extend(&self, head: Bytes, body: &[&[Bytes]]) {
        let mut queue = self.0.lock().unwrap();
        queue.push(head);
        for parts in body {
            queue.extend(parts.iter().cloned());
        }
    }
}

pub fn validate_frame(frame: &[u8]) -> io::Result<()> {
    let bad = || {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "SFTP 报文长度、类型或尾随数据无效",
        )
    };
    if frame.is_empty() || frame.len() > FRAME_LIMIT {
        return Err(bad());
    }
    let min = match frame[0] {
        2 => 5,
        101 => 17,
        102 => 9,
        103 => 9,
        104 => 9,
        105 => 9,
        _ => return Err(bad()),
    };
    if frame.len() < min {
        return Err(bad());
    }
    if frame[0] == 103 {
        let length = u32::from_be_bytes(frame[5..9].try_into().unwrap()) as usize;
        if length != frame.len() - 9 || length > CHUNK {
            return Err(bad());
        }
    }
    // NAME's smallest entry is two empty strings and an ATTRS flag word.
    // This is a shallow count bound; the vendored decoder owns field parsing.
    if frame[0] == 104 {
        let count = u32::from_be_bytes(frame[5..9].try_into().unwrap()) as usize;
        if count > 4096 || count > (frame.len() - 9) / 12 {
            return Err(bad());
        }
    }
    // Validate complete consumption using the same mature codec as lowlevel.
    // ErrMsg includes both v3 STATUS strings (message and language). VERSION
    // consumes extension name/revision pairs until EOF. We issue no request
    // whose valid reply is EXTENDED_REPLY, so that type is rejected above.
    if frame[0] == 2 {
        let mut de = ssh_format::Deserializer::from_bytes(frame);
        openssh_sftp_protocol::response::ServerVersion::deserialize(&mut de).map_err(|_| bad())?;
        if de.has_remaining_data() {
            return Err(bad());
        }
    } else if frame[0] != 103 {
        let (_, rest) = ssh_format::from_bytes::<openssh_sftp_protocol::response::Response>(frame)
            .map_err(|_| bad())?;
        if !rest.is_empty() {
            return Err(bad());
        }
    }
    Ok(())
}

pub struct Frames<R> {
    input: R,
    current: io::Cursor<Vec<u8>>,
    eof: Arc<AtomicBool>,
}
impl<R> Frames<R> {
    pub fn new(input: R) -> Self {
        Self {
            input,
            current: io::Cursor::new(Vec::new()),
            eof: Arc::new(AtomicBool::new(false)),
        }
    }
}
impl<R: Read + Unpin> AsyncRead for Frames<R> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        _: &mut Context<'_>,
        out: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if out.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        if self.current.position() as usize == self.current.get_ref().len() {
            let mut header = [0; 4];
            self.input.read_exact(&mut header)?;
            let size = u32::from_be_bytes(header) as usize;
            if size == 0 || size > FRAME_LIMIT {
                return Poll::Ready(Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "SFTP 报文超过预算",
                )));
            }
            let mut frame = vec![0; size];
            self.input.read_exact(&mut frame)?;
            validate_frame(&frame)?;
            // The lowlevel API maps both NAME(count=0) and STATUS(EOF) to an
            // empty vector. Preserve this protocol distinction before decoding.
            self.eof.store(
                frame[0] == 101 && frame.get(5..9) == Some(&1u32.to_be_bytes()),
                Ordering::Release,
            );
            let mut complete = Vec::with_capacity(size + 4);
            complete.extend_from_slice(&header);
            complete.extend(frame);
            self.current = io::Cursor::new(complete);
        }
        let start = self.current.position() as usize;
        let count = out.remaining().min(self.current.get_ref().len() - start);
        out.put_slice(&self.current.get_ref()[start..start + count]);
        self.current.set_position((start + count) as u64);
        Poll::Ready(Ok(()))
    }
}

type Writer = low::WriteEnd<Vec<u8>, Queue>;
type Reader<R> = low::ReadEnd<Frames<R>, Vec<u8>, Queue>;
pub struct Protocol<R, W> {
    tx: Writer,
    rx: Reader<R>,
    output: W,
    deadline: std::sync::Arc<crate::tool_jobs::Job>,
    pub extensions: low::Extensions,
    pub broken: bool,
    read_eof: Arc<AtomicBool>,
}
pub type Handle = low::HandleOwned;
pub type Attrs = low::FileAttrs;
pub struct DirectoryPage {
    pub entries: VecDeque<Result<Entry, String>>,
    pub eof: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub kind: String,
    pub size: Option<u64>,
    pub modified: Option<u32>,
    pub permissions: Option<u32>,
}
pub fn entry(name: String, attrs: Attrs) -> Entry {
    Entry {
        name,
        kind: kind(&attrs).into(),
        size: attrs.get_size(),
        modified: attrs.get_time().map(|(_, v)| v.into_raw()),
        permissions: attrs.get_permissions().map(|v| v.bits()),
    }
}
pub fn kind(attrs: &Attrs) -> &'static str {
    match attrs.get_filetype() {
        Some(low::FileType::RegularFile) => "file",
        Some(low::FileType::Directory) => "directory",
        Some(low::FileType::Symlink) => "symlink",
        _ => "unknown",
    }
}
pub fn path(value: &str) -> Result<&Path, String> {
    if value.is_empty() || value.len() > 16 * 1024 || value.contains('\0') {
        Err("远端路径为空或超过支持范围".into())
    } else {
        Ok(Path::new(value))
    }
}
pub fn name(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value == "."
        || value == ".."
        || value.contains(['/', '\0'])
        || value.len() > 4096
    {
        Err("文件名称不能为空、含 /、NUL，或使用 . 与 ..".into())
    } else {
        Ok(())
    }
}
pub fn join(parent: &str, child: &str) -> Result<String, String> {
    name(child)?;
    Ok(format!("{}/{}", parent.trim_end_matches('/'), child))
}
pub fn parent(value: &str) -> &str {
    value
        .trim_end_matches('/')
        .rsplit_once('/')
        .map_or("/", |(p, _)| if p.is_empty() { "/" } else { p })
}
pub fn filename(value: &str) -> &str {
    value.rsplit('/').next().unwrap_or(value)
}
pub fn safe_entry(value: &str) -> bool {
    name(value).is_ok()
}
fn error(error: impl std::fmt::Display) -> String {
    format!("SFTP：{error}")
}

impl<R: Read + Unpin, W: Write> Protocol<R, W> {
    fn response_error(&mut self, failure: low::Error) -> String {
        // A server STATUS failure is a definitive operation failure. An
        // unexpected response shape cannot be safely reused for another task.
        if !matches!(failure, low::Error::SftpError(..)) {
            self.broken = true;
        }
        error(failure)
    }
    pub fn new(
        input: R,
        output: W,
        deadline: std::sync::Arc<crate::tool_jobs::Job>,
    ) -> Result<Self, String> {
        let tx = low::connect::<Vec<u8>, _, _>(Queue::default(), ()).map_err(error)?;
        let frames = Frames::new(input);
        let read_eof = frames.eof.clone();
        let rx = low::ReadEnd::new(frames, NonZeroUsize::new(4096).unwrap(), (*tx).clone());
        let mut this = Self {
            tx,
            rx,
            output,
            deadline,
            extensions: low::Extensions::empty(),
            broken: false,
            read_eof,
        };
        this.flush()?;
        this.extensions =
            tauri::async_runtime::block_on(this.rx.receive_server_hello()).map_err(error)?;
        this.deadline.request_deadline(false);
        Ok(this)
    }
    fn flush(&mut self) -> Result<(), String> {
        for bytes in self.tx.queue().take() {
            self.output.write_all(&bytes).map_err(error)?;
        }
        self.output.flush().map_err(error)
    }
    fn receive(&mut self) -> Result<(), String> {
        self.deadline.request_deadline(true);
        let result = self.flush().and_then(|_| {
            tauri::async_runtime::block_on(self.rx.read_in_one_packet()).map_err(error)
        });
        // A local hash or durable checkpoint after an acknowledged response is
        // not a remote request stall. The next receive arms a fresh deadline.
        self.deadline.request_deadline(false);
        if result.is_err() {
            self.broken = true;
        }
        result
    }
    pub fn realpath(&mut self, value: &str) -> Result<String, String> {
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_realpath_request(id, Cow::Borrowed(path(value)?))
            .map_err(error)?;
        self.receive()?;
        let (_, result) =
            tauri::async_runtime::block_on(pending.wait()).map_err(|e| self.response_error(e))?;
        result
            .to_str()
            .map(str::to_owned)
            .filter(|v| v.starts_with('/') && path(v).is_ok())
            .ok_or_else(|| "服务器返回非 UTF-8 POSIX 绝对路径或路径超过预算".into())
    }
    pub fn lstat(&mut self, value: &str) -> Result<Attrs, String> {
        self.lstat_optional(value)?
            .ok_or_else(|| "远端文件不存在".into())
    }
    pub fn lstat_optional(&mut self, value: &str) -> Result<Option<Attrs>, String> {
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_lstat_request(id, Cow::Borrowed(path(value)?))
            .map_err(error)?;
        self.receive()?;
        match tauri::async_runtime::block_on(pending.wait()) {
            Ok((_, attrs)) => Ok(Some(attrs)),
            Err(low::Error::SftpError(low::SftpErrorKind::NoSuchFile, _)) => Ok(None),
            Err(e) => Err(self.response_error(e)),
        }
    }
    pub fn open(&mut self, value: &str, write: bool) -> Result<Handle, String> {
        self.open_mode(value, write, false)
    }
    pub fn open_verified_part(&mut self, value: &str) -> Result<Handle, String> {
        self.open_mode(value, true, true)
    }
    fn open_mode(&mut self, value: &str, write: bool, read_write: bool) -> Result<Handle, String> {
        let id = self.tx.create_response_id();
        let options = low::OpenOptions::new()
            .read(!write || read_write)
            .write(write);
        let params = if write {
            options.create(
                Cow::Borrowed(path(value)?),
                low::CreateFlags::Excl,
                Attrs::new(),
            )
        } else {
            options.open(Cow::Borrowed(path(value)?))
        };
        let pending = self.tx.send_open_file_request(id, params).map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait())
            .map(|(_, handle)| handle)
            .map_err(|e| self.response_error(e))
    }
    pub fn opendir(&mut self, value: &str) -> Result<Handle, String> {
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_opendir_request(id, Cow::Borrowed(path(value)?))
            .map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait())
            .map(|(_, handle)| handle)
            .map_err(|e| self.response_error(e))
    }
    pub fn readdir_page(&mut self, handle: &Handle) -> Result<DirectoryPage, String> {
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_readdir_request(id, Cow::Borrowed(handle))
            .map_err(error)?;
        self.receive()?;
        let (_, entries) =
            tauri::async_runtime::block_on(pending.wait()).map_err(|e| self.response_error(e))?;
        let eof = self.read_eof.load(Ordering::Acquire);
        let entries = entries
            .into_vec()
            .into_iter()
            .filter_map(|e| {
                if let Some(raw) = e.invalid_filename {
                    return Some(Err(format!(
                        "非 UTF-8 名称（原始字节前64个）：{:02x?}",
                        &raw[..raw.len().min(64)]
                    )));
                }
                let text = match e.filename.to_str() {
                    Some(v) => v.to_owned(),
                    None => {
                        return Some(Err(format!(
                            "非 UTF-8 名称（原始字节前64个）：{:02x?}",
                            &e.filename.as_os_str().as_encoded_bytes()
                                [..e.filename.as_os_str().as_encoded_bytes().len().min(64)]
                        )))
                    }
                };
                if text == "." || text == ".." {
                    return None;
                }
                if !safe_entry(&text) {
                    return Some(Err("安全阻断：服务器返回非法目录名称，已停止列表".into()));
                }
                Some(Ok(entry(text, e.attrs)))
            })
            .collect();
        Ok(DirectoryPage { entries, eof })
    }
    pub fn read(&mut self, handle: &Handle, offset: u64) -> Result<Vec<u8>, String> {
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_read_request(
                id,
                Cow::Borrowed(handle),
                offset,
                CHUNK as u32,
                Some(Vec::new()),
            )
            .map_err(error)?;
        self.receive()?;
        let (_, result) =
            tauri::async_runtime::block_on(pending.wait()).map_err(|e| self.response_error(e))?;
        match result {
            low::Data::Buffer(bytes) => Ok(bytes),
            low::Data::AllocatedBox(bytes) => Ok(bytes.into_vec()),
            low::Data::Eof => Ok(Vec::new()),
        }
    }
    pub fn write(&mut self, handle: &Handle, offset: u64, bytes: &[u8]) -> Result<(), String> {
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_write_request_buffered(id, Cow::Borrowed(handle), offset, Cow::Borrowed(bytes))
            .map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait())
            .map(|_| ())
            .map_err(|e| self.response_error(e))
    }
    pub fn close(&mut self, handle: Handle) -> Result<(), String> {
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_close_request(id, Cow::Owned(handle))
            .map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait())
            .map(|_| ())
            .map_err(|e| self.response_error(e))
    }
    pub fn fstat(&mut self, handle: &Handle) -> Result<Attrs, String> {
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_fstat_request(id, Cow::Borrowed(handle))
            .map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait())
            .map(|(_, v)| v)
            .map_err(|e| self.response_error(e))
    }
    /// Mode-only attributes omit size, ownership and timestamps.
    pub fn chmod(&mut self, value: &str, mode: u32) -> Result<(), String> {
        let mut attrs = Attrs::new();
        attrs.set_permissions(low::Permissions::from_bits_truncate(mode & 0o7777));
        let id = self.tx.create_response_id();
        let pending = self.tx.send_setstat_request(id, Cow::Borrowed(path(value)?), attrs).map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait()).map(|_| ()).map_err(|e| self.response_error(e))
    }
    pub fn fchmod(&mut self, handle: &Handle, mode: u32) -> Result<(), String> {
        let mut attrs = Attrs::new();
        attrs.set_permissions(low::Permissions::from_bits_truncate(mode & 0o7777));
        let id = self.tx.create_response_id();
        let pending = self.tx.send_fsetstat_request(id, Cow::Borrowed(handle), attrs).map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait()).map(|_| ()).map_err(|e| self.response_error(e))
    }
    pub fn copy_data(
        &mut self,
        source: &Handle,
        destination: &Handle,
        offset: u64,
        count: u64,
    ) -> Result<(), String> {
        if !self.extensions.contains(low::Extensions::COPY_DATA) {
            return Err(
                "服务器不支持 copy-data；请明确选择从头重新传输，不会续写旧临时文件".into(),
            );
        }
        if count == 0 || count > CHUNK as u64 {
            return Err("复制范围超过预算".into());
        }
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_copy_data_request(
                id,
                Cow::Borrowed(source),
                offset,
                count,
                Cow::Borrowed(destination),
                offset,
            )
            .map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait())
            .map(|_| ())
            .map_err(|e| self.response_error(e))
    }
    pub fn remove(&mut self, value: &str, directory: bool) -> Result<(), String> {
        let id = self.tx.create_response_id();
        let pending = if directory {
            self.tx.send_rmdir_request(id, Cow::Borrowed(path(value)?))
        } else {
            self.tx.send_remove_request(id, Cow::Borrowed(path(value)?))
        }
        .map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait())
            .map(|_| ())
            .map_err(|e| self.response_error(e))
    }
    pub fn mkdir(&mut self, value: &str) -> Result<(), String> {
        let id = self.tx.create_response_id();
        let pending = self
            .tx
            .send_mkdir_request(id, Cow::Borrowed(path(value)?), Attrs::new())
            .map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait())
            .map(|_| ())
            .map_err(|e| self.response_error(e))
    }
    pub fn rename(
        &mut self,
        from: &str,
        to: &str,
        overwrite: bool,
        publish: bool,
    ) -> Result<(), String> {
        let id = self.tx.create_response_id();
        let a = Cow::Borrowed(path(from)?);
        let b = Cow::Borrowed(path(to)?);
        let pending = if publish && !overwrite {
            if !self.extensions.contains(low::Extensions::HARDLINK) {
                return Err("服务器不支持 hardlink v1，无法安全发布新文件".into());
            }
            self.tx.send_hardlink_request(id, a, b)
        } else if overwrite {
            if !self.extensions.contains(low::Extensions::POSIX_RENAME) {
                return Err("服务器不支持原子替换，已保留原文件".into());
            }
            self.tx.send_posix_rename_request(id, a, b)
        } else {
            self.tx.send_rename_request(id, a, b)
        }
        .map_err(error)?;
        self.receive()?;
        tauri::async_runtime::block_on(pending.wait())
            .map(|_| ())
            .map_err(|e| self.response_error(e))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_preserve_posix_characters() {
        let text = join("/home/中文", "a\\b:'\"*\n").unwrap();
        assert_eq!(text, "/home/中文/a\\b:'\"*\n");
        assert_eq!(path(&text).unwrap().to_str(), Some(text.as_str()));
        assert!(!safe_entry(".."));
        assert!(!safe_entry("a/b"));
        assert_eq!(parent("/a"), "/");
    }
    #[test]
    fn hostile_frames_and_nested_strings_are_bounded() {
        assert!(validate_frame(&[104, 0, 0, 0, 1, 255, 255, 255, 255]).is_err());
        assert!(validate_frame(&[103, 0, 0, 0, 1, 0, 0, 0, 2, 1]).is_err());
        let data = [255, 255, 255, 255];
        assert!(ssh_format::from_bytes::<String>(&data).is_err());
        let data = [104, 0, 0, 0, 1, 255, 255, 255, 255];
        assert!(
            ssh_format::from_bytes::<openssh_sftp_protocol::response::Response>(&data).is_err()
        );
    }
    #[test]
    fn complete_codec_rejects_trailing_and_nested_claims() {
        let valid = [
            vec![2, 0, 0, 0, 3],
            vec![101, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            vec![102, 0, 0, 0, 1, 0, 0, 0, 3, 0, 255, 128],
            vec![104, 0, 0, 0, 1, 0, 0, 0, 0],
            vec![105, 0, 0, 0, 1, 0, 0, 0, 0],
        ];
        for frame in valid {
            validate_frame(&frame).unwrap();
            let mut trailing = frame;
            trailing.push(255);
            assert!(validate_frame(&trailing).is_err());
        }
        // A STATUS with both message and language is legal v3, including UTF-8.
        let mut status = vec![101, 0, 0, 0, 1, 0, 0, 0, 3];
        for text in ["拒绝", "zh-CN"] {
            status.extend((text.len() as u32).to_be_bytes());
            status.extend(text.as_bytes());
        }
        validate_frame(&status).unwrap();
        for kind in [101, 102, 104, 105] {
            let mut frame = vec![kind, 0, 0, 0, 1];
            frame.extend(u32::MAX.to_be_bytes());
            frame.resize(20, 0);
            assert!(validate_frame(&frame).is_err());
        }
    }
    #[test]
    fn name_codec_preserves_invalid_bytes_without_an_operable_placeholder() {
        let mut frame = vec![104, 0, 0, 0, 1, 0, 0, 0, 2];
        for name in [b"bad-\xff".as_slice(), b"good.txt".as_slice()] {
            frame.extend((name.len() as u32).to_be_bytes());
            frame.extend(name);
            frame.extend(0u32.to_be_bytes()); // longname
            frame.extend(0u32.to_be_bytes()); // ATTRS flags
        }
        validate_frame(&frame).unwrap();
        let (response, rest) =
            ssh_format::from_bytes::<openssh_sftp_protocol::response::Response>(&frame).unwrap();
        assert!(rest.is_empty());
        let openssh_sftp_protocol::response::ResponseInner::Name(entries) = response.response_inner
        else {
            panic!("not NAME");
        };
        assert_eq!(
            entries[0].invalid_filename.as_deref(),
            Some(b"bad-\xff".as_slice())
        );
        assert!(path(entries[0].filename.to_str().unwrap()).is_err());
        assert_eq!(entries[1].filename.to_str(), Some("good.txt"));
        assert!(entries[1].invalid_filename.is_none());
    }
    #[test]
    fn frames_preserve_fragmented_and_coalesced_boundaries() {
        use tokio::io::AsyncReadExt;
        struct Fragment {
            input: io::Cursor<Vec<u8>>,
            maximum: usize,
        }
        impl Read for Fragment {
            fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
                let n = out.len().min(self.maximum);
                std::io::Read::read(&mut self.input, &mut out[..n])
            }
        }
        let first = vec![2, 0, 0, 0, 3];
        let second = vec![101, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let mut stream = Vec::new();
        for frame in [&first, &second] {
            stream.extend((frame.len() as u32).to_be_bytes());
            stream.extend(frame);
        }
        for maximum in [1, usize::MAX] {
            let mut frames = Frames::new(Fragment {
                input: io::Cursor::new(stream.clone()),
                maximum,
            });
            tauri::async_runtime::block_on(async {
                for frame in [&first, &second] {
                    let mut length = [0; 4];
                    frames.read_exact(&mut length).await.unwrap();
                    assert_eq!(u32::from_be_bytes(length) as usize, frame.len());
                    let mut actual = vec![0; frame.len()];
                    frames.read_exact(&mut actual).await.unwrap();
                    assert_eq!(&actual, frame);
                }
            });
        }
    }
}
