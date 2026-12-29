use std::{
    io,
    ptr::{null, null_mut},
};
use suwifi_core::{
    probe::http::{head, StatusReader},
    settings::{ProbeProtocol, ProbeTarget},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::Semaphore,
    task::spawn_blocking,
};
use windows_sys::Win32::{
    Foundation::{SEC_E_INCOMPLETE_MESSAGE, SEC_E_OK, SEC_I_CONTINUE_NEEDED, SEC_I_RENEGOTIATE},
    Security::{Authentication::Identity::*, Credentials::SecHandle},
};

const INVALID: io::ErrorKind = io::ErrorKind::InvalidData;
pub(crate) const FLAGS: u32 =
    SCH_CRED_AUTO_CRED_VALIDATION | SCH_CRED_NO_DEFAULT_CREDS | SCH_USE_STRONG_CRYPTO;
const REQUEST: u32 = ISC_REQ_CONFIDENTIALITY
    | ISC_REQ_REPLAY_DETECT
    | ISC_REQ_SEQUENCE_DETECT
    | ISC_REQ_STREAM
    | ISC_REQ_ALLOCATE_MEMORY;
static HANDSHAKES: Semaphore = Semaphore::const_new(16);

fn success(status: i32) -> io::Result<()> {
    if status == SEC_E_OK {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(status))
    }
}

struct Client {
    credentials: SecHandle,
    context: Option<SecHandle>,
    name: Vec<u16>,
    pending: Vec<u8>,
}
impl Drop for Client {
    fn drop(&mut self) {
        unsafe {
            if let Some(ctx) = &self.context {
                DeleteSecurityContext(ctx);
            }
            FreeCredentialsHandle(&self.credentials);
        }
    }
}

fn buffer(kind: u32, bytes: &mut [u8]) -> SecBuffer {
    SecBuffer {
        BufferType: kind,
        cbBuffer: bytes.len() as u32,
        pvBuffer: bytes.as_mut_ptr().cast(),
    }
}
fn descriptor(buffers: &mut [SecBuffer]) -> SecBufferDesc {
    SecBufferDesc {
        ulVersion: SECBUFFER_VERSION,
        cBuffers: buffers.len() as u32,
        pBuffers: buffers.as_mut_ptr(),
    }
}

pub(super) fn retain_extra(input: &mut Vec<u8>, buffers: &[SecBuffer]) -> io::Result<()> {
    let extra = buffers
        .iter()
        .find(|b| b.BufferType == SECBUFFER_EXTRA)
        .map_or(0, |b| b.cbBuffer as usize);
    let consumed = input.len().checked_sub(extra).ok_or(INVALID)?;
    input.drain(..consumed);
    Ok(())
}

enum Step {
    More,
    NeedData,
    Complete,
}

impl Client {
    fn new(name: String) -> io::Result<Self> {
        let options = SCH_CREDENTIALS {
            dwVersion: SCH_CREDENTIALS_VERSION,
            dwFlags: FLAGS,
            ..Default::default()
        };
        let mut credentials = SecHandle::default();
        success(unsafe {
            AcquireCredentialsHandleW(
                null(),
                UNISP_NAME_W,
                SECPKG_CRED_OUTBOUND,
                null(),
                (&raw const options).cast(),
                None,
                null(),
                &mut credentials,
                null_mut(),
            )
        })?;
        Ok(Self {
            credentials,
            context: None,
            name: name.encode_utf16().chain([0]).collect(),
            pending: Vec::new(),
        })
    }

    fn advance(&mut self) -> io::Result<(Step, Vec<u8>)> {
        let mut input = [
            buffer(SECBUFFER_TOKEN, &mut self.pending),
            SecBuffer::default(),
        ];
        let desc = descriptor(&mut input);
        let mut out = [SecBuffer::default(); 3];
        out[0].BufferType = SECBUFFER_TOKEN;
        out[1].BufferType = SECBUFFER_ALERT;
        let mut attributes = 0;
        let mut next = self.context.unwrap_or_default();
        let status = unsafe {
            InitializeSecurityContextW(
                &self.credentials,
                self.context.as_ref().map_or(null(), std::ptr::from_ref),
                self.name.as_ptr(),
                REQUEST,
                0,
                SECURITY_NATIVE_DREP,
                if self.context.is_some() {
                    &desc
                } else {
                    null()
                },
                0,
                &mut next,
                &mut descriptor(&mut out),
                &mut attributes,
                null_mut(),
            )
        };
        let mut token = Vec::new();
        for field in out {
            if !field.pvBuffer.is_null() {
                unsafe {
                    if field.BufferType == SECBUFFER_TOKEN {
                        token.extend_from_slice(std::slice::from_raw_parts(
                            field.pvBuffer.cast(),
                            field.cbBuffer as usize,
                        ));
                    }
                    FreeContextBuffer(field.pvBuffer);
                }
            }
        }
        if status == SEC_E_INCOMPLETE_MESSAGE {
            return Ok((Step::NeedData, token));
        }
        if !matches!(status, SEC_E_OK | SEC_I_CONTINUE_NEEDED) {
            return Err(io::Error::from_raw_os_error(status));
        }
        self.context = Some(next);
        retain_extra(&mut self.pending, &input)?;
        if status == SEC_E_OK {
            if attributes & ISC_RET_CONFIDENTIALITY == 0 {
                return Err(INVALID.into());
            }
            Ok((Step::Complete, token))
        } else {
            Ok((Step::More, token))
        }
    }

    fn encrypt(&self, request: &[u8]) -> io::Result<Vec<u8>> {
        let ctx = self.context.as_ref().ok_or(INVALID)?;
        let mut sizes = SecPkgContext_StreamSizes::default();
        success(unsafe {
            QueryContextAttributesW(ctx, SECPKG_ATTR_STREAM_SIZES, (&raw mut sizes).cast())
        })?;
        let mut encrypted = Vec::new();
        if sizes.cbMaximumMessage == 0 {
            return Err(INVALID.into());
        }
        for chunk in request.chunks(sizes.cbMaximumMessage as usize) {
            let mut frame =
                vec![0; sizes.cbHeader as usize + chunk.len() + sizes.cbTrailer as usize];
            let (header, rest) = frame.split_at_mut(sizes.cbHeader as usize);
            let (data, trailer) = rest.split_at_mut(chunk.len());
            data.copy_from_slice(chunk);
            let mut fields = [
                buffer(SECBUFFER_STREAM_HEADER, header),
                buffer(SECBUFFER_DATA, data),
                buffer(SECBUFFER_STREAM_TRAILER, trailer),
                SecBuffer::default(),
            ];
            success(unsafe { EncryptMessage(ctx, 0, &descriptor(&mut fields), 0) })?;
            for b in &fields[..3] {
                if b.cbBuffer != 0 {
                    encrypted.extend_from_slice(unsafe {
                        std::slice::from_raw_parts(b.pvBuffer.cast(), b.cbBuffer as usize)
                    });
                }
            }
        }
        Ok(encrypted)
    }

    fn decrypt(&mut self, reader: &mut StatusReader) -> io::Result<(Step, Option<u32>)> {
        let mut fields = [SecBuffer::default(); 4];
        fields[0] = buffer(SECBUFFER_DATA, &mut self.pending);
        let status = unsafe {
            DecryptMessage(
                self.context.as_ref().ok_or(INVALID)?,
                &descriptor(&mut fields),
                0,
                null_mut(),
            )
        };
        if status == SEC_E_INCOMPLETE_MESSAGE {
            return Ok((Step::NeedData, None));
        }
        if status == SEC_I_RENEGOTIATE {
            retain_extra(&mut self.pending, &fields)?;
            return Ok((Step::More, None));
        }
        success(status)?;
        for field in &fields {
            if field.BufferType == SECBUFFER_DATA && field.cbBuffer > 0 {
                let bytes = unsafe {
                    std::slice::from_raw_parts(field.pvBuffer.cast(), field.cbBuffer as usize)
                };
                if let Some(status) = reader.feed(bytes)? {
                    return Ok((Step::Complete, Some(status)));
                }
            }
        }
        retain_extra(&mut self.pending, &fields)?;
        Ok((Step::Complete, None))
    }

    async fn receive(&mut self, stream: &mut TcpStream) -> io::Result<()> {
        if self.pending.len() >= 65536 {
            return Err(INVALID.into());
        }
        let mut bytes = [0u8; 8192];
        let len = stream.read(&mut bytes).await?;
        if len == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        self.pending.extend_from_slice(&bytes[..len]);
        Ok(())
    }

    async fn handshake(mut self, stream: &mut TcpStream) -> io::Result<Self> {
        loop {
            // Automatic certificate validation can block. The worker owns both SSPI handles.
            let permit = HANDSHAKES.acquire().await.map_err(io::Error::other)?;
            let (client, result) = spawn_blocking(move || {
                let _permit = permit;
                let result = self.advance();
                (self, result)
            })
            .await?;
            self = client;
            let (step, token) = result?;
            stream.write_all(&token).await?;
            if matches!(step, Step::Complete) {
                return Ok(self);
            }
            if matches!(step, Step::NeedData) || self.pending.is_empty() {
                self.receive(stream).await?;
            }
        }
    }
}

pub(super) async fn probe(mut stream: TcpStream, target: &ProbeTarget) -> io::Result<u32> {
    let name = target.tls_name().ok_or(INVALID)?;
    let permit = HANDSHAKES.acquire().await.map_err(io::Error::other)?;
    let client = spawn_blocking(move || {
        let _permit = permit;
        Client::new(name)
    })
    .await??;
    let mut client = client.handshake(&mut stream).await?;
    if target.protocol == ProbeProtocol::Tls {
        return Ok(200);
    }
    stream
        .write_all(&client.encrypt(&head(target).ok_or(INVALID)?)?)
        .await?;
    let mut reader = StatusReader::default();
    loop {
        if client.pending.is_empty() {
            client.receive(&mut stream).await?;
        }
        match client.decrypt(&mut reader)? {
            (_, Some(status)) => return Ok(status),
            (Step::NeedData, None) => client.receive(&mut stream).await?,
            (Step::More, None) => client = client.handshake(&mut stream).await?,
            (Step::Complete, None) => (),
        }
    }
}
