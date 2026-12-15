use std::fmt;

/// Exit codes defined in docs/CLI_SPEC.md §4.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitCode {
    General = 1,
    Validation = 2,
    Auth = 3,
    NotFound = 4,
    AlreadyExists = 5,
}

#[derive(Debug)]
pub struct AegisError {
    pub code: ExitCode,
    pub message: String,
    pub hint: Option<String>,
    /// When true, structured output was already emitted (e.g., `verify --json`);
    /// exit with `code` after normal stack unwinding so secrets drop cleanly.
    pub silent: bool,
}

impl AegisError {
    pub fn general(msg: impl Into<String>) -> Self {
        Self {
            code: ExitCode::General,
            message: msg.into(),
            hint: None,
            silent: false,
        }
    }

    pub fn validation(msg: impl Into<String>) -> Self {
        Self {
            code: ExitCode::Validation,
            message: msg.into(),
            hint: None,
            silent: false,
        }
    }

    pub fn auth(msg: impl Into<String>) -> Self {
        Self {
            code: ExitCode::Auth,
            message: msg.into(),
            hint: None,
            silent: false,
        }
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self {
            code: ExitCode::NotFound,
            message: msg.into(),
            hint: None,
            silent: false,
        }
    }

    pub fn already_exists(msg: impl Into<String>) -> Self {
        Self {
            code: ExitCode::AlreadyExists,
            message: msg.into(),
            hint: None,
            silent: false,
        }
    }

    pub fn silent(code: ExitCode) -> Self {
        Self {
            code,
            message: String::new(),
            hint: None,
            silent: true,
        }
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }
}

impl fmt::Display for AegisError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for AegisError {}

impl From<std::io::Error> for AegisError {
    fn from(err: std::io::Error) -> Self {
        Self::general(format!("I/O error: {err}"))
    }
}

pub type Result<T> = std::result::Result<T, AegisError>;
