//! Work that can take long runs on threads of its own; the screen only gets
//! the results.

use std::{
    path::PathBuf,
    sync::mpsc::{Receiver, Sender, channel},
    thread,
};

use crate::{
    api::{self, Action, ApiError, Outcome},
    http::Client,
    model::{AuditEntry, DomainList, Module, ServerList, Store},
    modules,
};

#[derive(Clone)]
pub enum Job {
    Refresh,
    Modules,
    Domains {
        check: bool,
    },
    Servers,
    OlderAudit {
        before: u64,
    },
    Act(Action),
    /// `aegis <args>`
    RunModule(Vec<String>),
}

pub enum Update {
    Store(Result<Box<Store>, ApiError>),
    Modules(Result<Vec<Module>, String>),
    Domains(Result<DomainList, ApiError>),
    Servers(Result<ServerList, ApiError>),
    OlderAudit(Result<(Vec<AuditEntry>, bool), ApiError>),
    Acted(Result<Outcome, ApiError>),
    ModuleLine(String),
    ModuleDone(Result<(), String>),
}

pub struct Worker {
    socket: PathBuf,
    tx: Sender<Update>,
    rx: Receiver<Update>,
}

impl Worker {
    pub fn new(socket: PathBuf) -> Self {
        let (tx, rx) = channel();
        Self { socket, tx, rx }
    }

    pub fn start(&self, job: Job) {
        let tx = self.tx.clone();
        let socket = self.socket.clone();
        thread::spawn(move || {
            let client = Client::new(&socket);
            let update = match job {
                Job::Refresh => Update::Store(api::fetch(&client).map(Box::new)),
                Job::Modules => Update::Modules(modules::list(&socket)),
                Job::Domains { check } => Update::Domains(api::domains(&client, check)),
                Job::Servers => Update::Servers(api::servers(&client)),
                Job::OlderAudit { before } => Update::OlderAudit(api::audit_page(&client, before)),
                Job::Act(action) => Update::Acted(api::perform(&client, action)),
                Job::RunModule(args) => {
                    let lines = tx.clone();
                    Update::ModuleDone(modules::run(&args, &socket, move |l| {
                        let _ = lines.send(Update::ModuleLine(l));
                    }))
                }
            };
            let _ = tx.send(update); // nobody listens any more after quitting
        });
    }

    pub fn poll(&self) -> Option<Update> {
        self.rx.try_recv().ok()
    }
}
