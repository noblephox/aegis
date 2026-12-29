//! A small blocking HTTP/1.1 client over a Unix socket. One connection per
//! request, no TLS, no redirects: exactly what the daemon's socket needs.

use std::{
    fmt,
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

/// A slow change can wait 16 s for another one and then for Caddy.
const TIMEOUT: Duration = Duration::from_secs(45);
const MAX_LINE: u64 = 64 * 1024;
const MAX_HEADERS: usize = 200;

#[derive(Debug)]
pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

#[derive(Debug)]
pub enum HttpError {
    /// Nobody listens on the socket.
    NoDaemon,
    /// The socket is not ours to open.
    NoAccess,
    Timeout,
    Other(String),
}

impl HttpError {
    fn from_io(err: &io::Error) -> Self {
        match err.kind() {
            io::ErrorKind::PermissionDenied => Self::NoAccess,
            io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused => Self::NoDaemon,
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => Self::Timeout,
            _ => Self::Other(err.to_string()),
        }
    }
}

impl From<io::Error> for HttpError {
    fn from(err: io::Error) -> Self {
        Self::from_io(&err)
    }
}

impl fmt::Display for HttpError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NoDaemon => f.write_str("nobody listens on the socket"),
            Self::NoAccess => f.write_str("permission denied"),
            Self::Timeout => f.write_str("no answer in time"),
            Self::Other(s) => f.write_str(s),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Client {
    socket: PathBuf,
    timeout: Duration,
}

/// Gives every read and write only the time that is left for the request, so
/// a daemon that sends a byte now and then cannot hold it forever.
struct Timed {
    stream: UnixStream,
    end: Instant,
}

impl Timed {
    fn left(&self) -> io::Result<Duration> {
        let left = self.end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        Ok(left)
    }
}

impl Read for Timed {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.stream.set_read_timeout(Some(self.left()?))?;
        self.stream.read(buf)
    }
}

impl Write for Timed {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.stream.set_write_timeout(Some(self.left()?))?;
        self.stream.write(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}

impl Client {
    pub fn new(socket: impl Into<PathBuf>) -> Self {
        Self {
            socket: socket.into(),
            timeout: TIMEOUT,
        }
    }

    #[cfg(test)]
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub fn socket(&self) -> &Path {
        &self.socket
    }

    pub fn send(
        &self,
        method: &str,
        path: &str,
        body: Option<&[u8]>,
        max_body: u64,
    ) -> Result<Response, HttpError> {
        let mut conn = Timed {
            stream: UnixStream::connect(&self.socket)?,
            end: Instant::now() + self.timeout,
        };
        let mut head = format!("{method} {path} HTTP/1.1\r\nHost: unix\r\nConnection: close\r\n");
        if let Some(b) = body {
            head.push_str(&format!(
                "Content-Type: application/json\r\nContent-Length: {}\r\n",
                b.len()
            ));
        }
        head.push_str("\r\n");
        let mut raw = head.into_bytes();
        raw.extend_from_slice(body.unwrap_or_default());
        // A daemon that refuses early closes its side while we still write;
        // its answer can be read all the same.
        let sent = conn.write_all(&raw);
        let mut reader = BufReader::new(conn);
        match read_response(&mut reader, max_body) {
            Ok(r) => Ok(r),
            Err(e) => Err(sent.err().map_or(e, HttpError::from)),
        }
    }
}

fn bad(what: &str) -> HttpError {
    HttpError::Other(format!("unexpected answer from the daemon: {what}"))
}

fn read_line(r: &mut impl BufRead) -> Result<String, HttpError> {
    let mut raw = Vec::new();
    r.take(MAX_LINE).read_until(b'\n', &mut raw)?;
    if raw.pop() != Some(b'\n') {
        return Err(bad("it ends early"));
    }
    if raw.last() == Some(&b'\r') {
        raw.pop();
    }
    String::from_utf8(raw).map_err(|_| bad("a header is not text"))
}

fn read_exact(r: &mut impl BufRead, len: u64, out: &mut Vec<u8>) -> Result<(), HttpError> {
    if r.take(len).read_to_end(out)? as u64 != len {
        return Err(bad("it ends early"));
    }
    Ok(())
}

pub fn read_response(r: &mut impl BufRead, max_body: u64) -> Result<Response, HttpError> {
    loop {
        let status_line = read_line(r)?;
        let status = status_line
            .strip_prefix("HTTP/1.")
            .and_then(|s| s.split(' ').nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .ok_or_else(|| bad("it is not HTTP"))?;
        let mut headers = Vec::new();
        loop {
            let line = read_line(r)?;
            if line.is_empty() {
                break;
            }
            let (k, v) = line.split_once(':').ok_or_else(|| bad("broken header"))?;
            headers.push((k.trim().to_string(), v.trim().to_string()));
            if headers.len() > MAX_HEADERS {
                return Err(bad("too many headers"));
            }
        }
        if (100..200).contains(&status) {
            continue;
        }
        let mut resp = Response {
            status,
            headers,
            body: Vec::new(),
        };
        resp.body = read_body(r, &resp, max_body)?;
        return Ok(resp);
    }
}

fn read_body(r: &mut impl BufRead, resp: &Response, max: u64) -> Result<Vec<u8>, HttpError> {
    let mut body = Vec::new();
    if matches!(resp.status, 204 | 304) {
        return Ok(body);
    }
    let too_big = || bad("it is too large");
    if resp
        .header("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"))
    {
        loop {
            let line = read_line(r)?;
            let size = line.split(';').next().unwrap_or_default().trim();
            let size = u64::from_str_radix(size, 16).map_err(|_| bad("broken chunk"))?;
            if size == 0 {
                while !read_line(r)?.is_empty() {} // trailers
                return Ok(body);
            }
            if size > max.saturating_sub(body.len() as u64) {
                return Err(too_big());
            }
            read_exact(r, size, &mut body)?;
            if !read_line(r)?.is_empty() {
                return Err(bad("broken chunk"));
            }
        }
    }
    if let Some(len) = resp.header("content-length") {
        let len: u64 = len.parse().map_err(|_| bad("broken length"))?;
        if len > max {
            return Err(too_big());
        }
        read_exact(r, len, &mut body)?;
        return Ok(body);
    }
    r.take(max.saturating_add(1)).read_to_end(&mut body)?;
    if body.len() as u64 > max {
        return Err(too_big());
    }
    Ok(body)
}

/// Escapes one path segment or query value.
pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::{os::unix::net::UnixListener, thread};

    fn parse(raw: &str) -> Result<Response, HttpError> {
        read_response(&mut raw.as_bytes(), 1024)
    }

    /// Answers one request with `answer` and returns what was asked.
    pub fn one_shot(
        dir: &Path,
        answer: Vec<u8>,
        hold: Duration,
    ) -> (PathBuf, thread::JoinHandle<String>) {
        let path = dir.join("s.sock");
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        let t = thread::spawn(move || {
            let (mut c, _) = listener.accept().unwrap();
            c.set_read_timeout(Some(Duration::from_millis(100)))
                .unwrap();
            let mut got = Vec::new();
            let mut buf = [0u8; 4096];
            while let Ok(n) = c.read(&mut buf) {
                if n == 0 {
                    break;
                }
                got.extend_from_slice(&buf[..n]);
            }
            let _ = c.write_all(&answer);
            thread::sleep(hold);
            String::from_utf8_lossy(&got).into_owned()
        });
        (path, t)
    }

    #[test]
    fn reads_every_kind_of_body() {
        let r = parse("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello-and-more").unwrap();
        assert_eq!((r.status, r.body.as_slice()), (200, b"hello".as_slice()));

        let r = parse(
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5;x=1\r\nhello\r\nA\r\n, chunked!\r\n0\r\nTrailer: 1\r\n\r\n",
        )
        .unwrap();
        assert_eq!(r.body, b"hello, chunked!");

        let r = parse("HTTP/1.0 502 Bad Gateway\r\n\r\nuntil the end").unwrap();
        assert_eq!(
            (r.status, r.body.as_slice()),
            (502, b"until the end".as_slice())
        );

        let r = parse("HTTP/1.1 204 No Content\r\nX-Aegis-Caddy: waiting\r\n\r\n").unwrap();
        assert!(r.body.is_empty());
        assert_eq!(r.header("x-aegis-caddy"), Some("waiting"));

        let r = parse("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\n\r\n{}").unwrap();
        assert_eq!(r.status, 201);
    }

    #[test]
    fn refuses_broken_and_oversized_answers() {
        for raw in [
            "",
            "SSH-2.0-OpenSSH\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\nshort",
            "HTTP/1.1 200 OK\r\nContent-Length: 2000\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nFFFFFFFFFFFFFFFF\r\n",
        ] {
            assert!(parse(raw).is_err(), "accepted {raw:?}");
        }
    }

    #[test]
    fn talks_over_a_socket_and_gives_up_in_time() {
        let dir = crate::config::TempDirGuard::new("aui-http");
        let (path, t) = one_shot(
            &dir.0,
            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}".to_vec(),
            Duration::ZERO,
        );
        let r = Client::new(&path)
            .send("PUT", "/api/v1/x", Some(b"{\"a\":1}"), 100)
            .unwrap();
        assert_eq!(r.body, b"{}");
        let asked = t.join().unwrap();
        assert!(asked.starts_with("PUT /api/v1/x HTTP/1.1\r\n"));
        assert!(asked.contains("Content-Length: 7\r\n") && asked.ends_with("{\"a\":1}"));

        // Half an answer, then silence.
        let (path, t) = one_shot(
            &dir.0,
            b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nabc".to_vec(),
            Duration::from_millis(900),
        );
        let err = Client::new(&path)
            .with_timeout(Duration::from_millis(400))
            .send("GET", "/", None, 100)
            .unwrap_err();
        assert!(matches!(err, HttpError::Timeout), "{err:?}");
        t.join().unwrap();

        // The socket file is still there, but nobody listens any more.
        let err = Client::new(&path).send("GET", "/", None, 100).unwrap_err();
        assert!(matches!(err, HttpError::NoDaemon), "{err:?}");
        let err = Client::new(dir.0.join("none"))
            .send("GET", "/", None, 100)
            .unwrap_err();
        assert!(matches!(err, HttpError::NoDaemon), "{err:?}");
    }

    #[test]
    fn escapes_path_segments() {
        assert_eq!(escape("grafana.example.com"), "grafana.example.com");
        assert_eq!(escape("a b/../c?d"), "a%20b%2F..%2Fc%3Fd");
    }
}
