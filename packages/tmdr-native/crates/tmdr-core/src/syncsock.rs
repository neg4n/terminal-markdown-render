//! The editors' Unix socket: accept, line framing, and the limits of src/sync.ts (64 clients, a 64 KiB line, a
//! 1 MiB queue per client). Lines go to the engine as they are; the engine parses them.

#![expect(clippy::ptr_arg, dead_code, unused_variables, reason = "not ported yet")]

use std::collections::BTreeMap;
use std::fmt;

use crate::engine::tells::Tell;
use crate::sys::{Errno, Fd, Plat, Token, Web};

pub const SYNC_LISTEN_TOKEN: Token = Token(2);
pub const SYNC_CLIENT_TOKEN_BASE: u32 = 1000;
pub const SYNC_MAX_CLIENTS: usize = 64;
pub const SYNC_MAX_LINE: usize = 65536;
pub const SYNC_MAX_QUEUED: usize = 1048576;

/// A connected editor. Ids count up from 1 and are never used again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct ClientId(pub u32);

impl fmt::Display for ClientId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

#[derive(Debug)]
pub struct SyncClient {
    pub fd: Fd,
    pub input: Vec<u8>,
    pub output: Vec<u8>,
}

#[derive(Debug)]
pub struct SyncSocket {
    /// The listener and the path it is bound to.
    listener: Option<(Fd, String)>,
    clients: BTreeMap<ClientId, SyncClient>,
    next: u32,
}

impl Default for SyncSocket {
    fn default() -> SyncSocket {
        SyncSocket { listener: None, clients: BTreeMap::new(), next: 1 }
    }
}

impl SyncSocket {
    /// Listens on `path`; EEXIST when it already listens.
    pub fn listen(&mut self, plat: &dyn Plat, web: &dyn Web, path: &str) -> Result<(), Errno> {
        todo!("syncsock.blood SyncSocket.listen")
    }

    pub fn owns(&self, token: Token) -> bool {
        todo!("syncsock.blood SyncSocket.owns")
    }

    /// Handles a readable listener or client.
    pub fn ready(&mut self, plat: &dyn Plat, web: &dyn Web, token: Token, tells: &mut Vec<Tell>) {
        todo!("syncsock.blood SyncSocket.ready")
    }

    /// Queues `line` and a newline for one client, or for every client when there is none named.
    pub fn send(
        &mut self,
        plat: &dyn Plat,
        web: &dyn Web,
        client: Option<ClientId>,
        line: &str,
        tells: &mut Vec<Tell>,
    ) {
        todo!("syncsock.blood SyncSocket.send")
    }

    /// Writes what the clients' queues hold; a client whose queue passes 1 MiB is dropped.
    pub fn flush(&mut self, plat: &dyn Plat, web: &dyn Web, tells: &mut Vec<Tell>) {
        todo!("syncsock.blood SyncSocket.flush")
    }

    /// Disconnects a client (SyncSocket.drop).
    pub fn drop_client(&mut self, plat: &dyn Plat, web: &dyn Web, id: ClientId, tells: &mut Vec<Tell>) {
        todo!("syncsock.blood drop_client")
    }

    /// Closes every client and the listener, and unlinks the socket file.
    pub fn close(&mut self, plat: &dyn Plat, web: &dyn Web, tells: &mut Vec<Tell>) {
        todo!("syncsock.blood SyncSocket.close")
    }

    pub fn has_output(&self) -> bool {
        todo!("syncsock.blood SyncSocket.has_output")
    }
}
