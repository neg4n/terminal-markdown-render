//! The editors' Unix socket: accept, line framing, and the limits of src/sync.ts (64 clients, a 64 KiB line, a
//! 1 MiB queue per client). Lines go to the engine as they are; the engine parses them.

use std::collections::BTreeMap;
use std::fmt;

use crate::engine::tells::Tell;
use crate::hostfs::WATCH_TOKEN_BASE;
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
        if self.listener.is_some() {
            return Err(Errno(17));
        }
        let fd = plat.unix_listen(path)?;
        self.listener = Some((fd, path.to_owned()));
        web.watch_fd(fd, SYNC_LISTEN_TOKEN);
        Ok(())
    }

    pub fn owns(&self, token: Token) -> bool {
        token == SYNC_LISTEN_TOKEN || (SYNC_CLIENT_TOKEN_BASE..WATCH_TOKEN_BASE).contains(&token.0)
    }

    /// Handles a readable listener or client.
    pub fn ready(&mut self, plat: &dyn Plat, web: &dyn Web, token: Token, tells: &mut Vec<Tell>) {
        if token == SYNC_LISTEN_TOKEN {
            self.accept_all(plat, web, tells);
        } else {
            self.read_client(plat, web, ClientId(token.0 - SYNC_CLIENT_TOKEN_BASE), tells);
        }
    }

    fn accept_all(&mut self, plat: &dyn Plat, web: &dyn Web, tells: &mut Vec<Tell>) {
        let Some((listener, _)) = &self.listener else { return };
        while let Ok(fd) = plat.unix_accept(*listener) {
            if self.clients.len() >= SYNC_MAX_CLIENTS {
                plat.close(fd);
                continue;
            }
            let id = ClientId(self.next);
            self.next += 1;
            self.clients.insert(id, SyncClient { fd, input: Vec::new(), output: Vec::new() });
            web.watch_fd(fd, Token(SYNC_CLIENT_TOKEN_BASE + id.0));
            tells.push(Tell::SyncConnected { client: id });
        }
    }

    fn read_client(&mut self, plat: &dyn Plat, web: &dyn Web, id: ClientId, tells: &mut Vec<Tell>) {
        let Some(client) = self.clients.get_mut(&id) else { return };
        let mut chunk = [0; 65536];
        let mut gone = loop {
            match plat.read(client.fd, &mut chunk) {
                Ok(0) => break true,
                Ok(n) => client.input.extend_from_slice(&chunk[..n]),
                Err(errno) => break errno != Errno::EAGAIN,
            }
        };
        // Cut lines as bytes, so a character split between reads decodes whole.
        let mut start = 0;
        while let Some(len) = client.input[start..].iter().position(|b| *b == b'\n') {
            if len > SYNC_MAX_LINE {
                break;
            }
            let line = String::from_utf8_lossy(&client.input[start..start + len]).into_owned();
            tells.push(Tell::SyncLine { client: id, line });
            start += len + 1;
        }
        client.input.drain(..start);
        gone |= client.input.len() > SYNC_MAX_LINE;
        if gone {
            self.drop_client(plat, web, id, tells);
        }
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
        let queue = |c: &mut SyncClient| {
            c.output.extend_from_slice(line.as_bytes());
            c.output.push(b'\n');
        };
        match client {
            Some(id) => self.clients.get_mut(&id).into_iter().for_each(queue),
            None => self.clients.values_mut().for_each(queue),
        }
        self.flush(plat, web, tells);
    }

    /// Writes what the clients' queues hold; a client whose queue passes 1 MiB is dropped.
    pub fn flush(&mut self, plat: &dyn Plat, web: &dyn Web, tells: &mut Vec<Tell>) {
        let ids: Vec<ClientId> = self.clients.keys().copied().collect();
        for id in ids {
            let Some(c) = self.clients.get_mut(&id).filter(|c| !c.output.is_empty()) else { continue };
            let gone = match plat.write(c.fd, &c.output) {
                Ok(n) => {
                    c.output.drain(..n);
                    false
                }
                Err(errno) => errno != Errno::EAGAIN,
            };
            if gone || c.output.len() > SYNC_MAX_QUEUED {
                self.drop_client(plat, web, id, tells);
            }
        }
    }

    /// Disconnects a client (SyncSocket.drop).
    pub fn drop_client(&mut self, plat: &dyn Plat, web: &dyn Web, id: ClientId, tells: &mut Vec<Tell>) {
        let Some(c) = self.clients.remove(&id) else { return };
        web.unwatch_fd(c.fd);
        plat.close(c.fd);
        tells.push(Tell::SyncClosed { client: id });
    }

    /// Closes every client and the listener, and unlinks the socket file.
    pub fn close(&mut self, plat: &dyn Plat, web: &dyn Web, tells: &mut Vec<Tell>) {
        while let Some((id, _)) = self.clients.first_key_value() {
            self.drop_client(plat, web, *id, tells);
        }
        if let Some((fd, path)) = self.listener.take() {
            web.unwatch_fd(fd);
            plat.close(fd);
            let _ = plat.unlink(&path);
        }
    }

    pub fn has_output(&self) -> bool {
        self.clients.values().any(|c| !c.output.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;
    use crate::sys::fake::Fake;

    /// A socket that listens and has accepted `n` clients, on descriptors 100 and up.
    fn with_clients(fake: &Fake, n: i32) -> SyncSocket {
        let mut sync = SyncSocket::default();
        sync.listen(fake, fake, "/s").unwrap();
        fake.accepts.borrow_mut().extend((100..100 + n).map(Fd));
        sync.ready(fake, fake, SYNC_LISTEN_TOKEN, &mut Vec::new());
        fake.calls();
        sync
    }

    fn client(id: u32) -> Token {
        Token(SYNC_CLIENT_TOKEN_BASE + id)
    }

    fn line(id: u32, line: &str) -> Tell {
        Tell::SyncLine { client: ClientId(id), line: line.to_owned() }
    }

    fn closed(id: u32) -> Tell {
        Tell::SyncClosed { client: ClientId(id) }
    }

    /// What client 1 tells when `reads` come in one turn.
    fn told(fake: &Fake, sync: &mut SyncSocket, reads: impl IntoIterator<Item = Vec<u8>>) -> Vec<Tell> {
        let mut tells = Vec::new();
        fake.reads.borrow_mut().extend(reads.into_iter().map(Ok));
        sync.ready(fake, fake, client(1), &mut tells);
        tells
    }

    #[test]
    fn it_listens_accepts_and_closes() {
        let (fake, mut sync, mut tells) = (Fake::default(), SyncSocket::default(), Vec::new());
        assert_eq!(sync.listen(&fake, &fake, "/s"), Ok(()));
        assert_eq!(sync.listen(&fake, &fake, "/s"), Err(Errno(17)));
        fake.accepts.borrow_mut().extend([Fd(100), Fd(101)]);
        sync.ready(&fake, &fake, SYNC_LISTEN_TOKEN, &mut tells);
        assert_eq!(fake.calls(), ["unix_listen /s", "watch_fd 4 2", "watch_fd 100 1001", "watch_fd 101 1002"]);
        let connected = |id| Tell::SyncConnected { client: ClientId(id) };
        assert_eq!(tells, [connected(1), connected(2)]);

        tells.clear();
        sync.close(&fake, &fake, &mut tells);
        assert_eq!(tells, [closed(1), closed(2)]);
        let clients = ["unwatch_fd 100", "close 100", "unwatch_fd 101", "close 101"];
        assert_eq!(fake.calls(), [clients.as_slice(), &["unwatch_fd 4", "close 4", "unlink /s"]].concat());
        sync.close(&fake, &fake, &mut tells);
        assert_eq!(fake.calls(), [""; 0]);
    }

    #[test]
    fn its_tokens_lie_between_the_listeners_and_the_watches() {
        let sync = SyncSocket::default();
        for (token, owned) in [(1, false), (2, true), (999, false), (1000, true), (999_999, true), (1_000_000, false)] {
            assert_eq!(sync.owns(Token(token)), owned, "{token}");
        }
    }

    #[test]
    fn the_65th_client_is_turned_away() {
        let fake = Fake::default();
        let mut sync = with_clients(&fake, 64);
        fake.accepts.borrow_mut().push_back(Fd(200));
        let mut tells = Vec::new();
        sync.ready(&fake, &fake, SYNC_LISTEN_TOKEN, &mut tells);
        assert_eq!((fake.calls(), tells), (vec!["close 200".to_owned()], vec![]));

        // Its place is free once one leaves, under an id of its own.
        sync.drop_client(&fake, &fake, ClientId(7), &mut Vec::new());
        fake.accepts.borrow_mut().push_back(Fd(201));
        sync.ready(&fake, &fake, SYNC_LISTEN_TOKEN, &mut Vec::new());
        assert_eq!(fake.calls(), ["unwatch_fd 106", "close 106", "watch_fd 201 1065"]);
    }

    #[test]
    fn a_client_that_hangs_up_is_dropped_after_its_lines() {
        let fake = Fake::default();
        let mut sync = with_clients(&fake, 1);
        assert_eq!(told(&fake, &mut sync, [b"a\nb".to_vec(), vec![]]), [line(1, "a"), closed(1)]);
        assert_eq!(fake.calls(), ["unwatch_fd 100", "close 100"]);
        assert_eq!(told(&fake, &mut sync, []), []);
    }

    #[test]
    fn a_line_over_64_kib_ends_its_client_also_when_its_end_is_there() {
        let whole =
            |len: usize| [vec![b'x'; SYNC_MAX_LINE], [vec![b'x'; len - SYNC_MAX_LINE], b"\nb\n".to_vec()].concat()];
        let fake = Fake::default();
        let mut sync = with_clients(&fake, 1);
        assert_eq!(told(&fake, &mut sync, whole(SYNC_MAX_LINE)).len(), 2);
        let long = [vec![b"a\n".to_vec()], whole(SYNC_MAX_LINE + 1).to_vec()].concat();
        assert_eq!(told(&fake, &mut sync, long), [line(1, "a"), closed(1)]);
    }

    #[test]
    fn a_line_without_an_end_may_hold_64_kib() {
        let fake = Fake::default();
        let mut sync = with_clients(&fake, 1);
        assert_eq!(told(&fake, &mut sync, [vec![b'x'; SYNC_MAX_LINE]]), []);
        assert_eq!(told(&fake, &mut sync, [b"x".to_vec()]), [closed(1)]);
    }

    #[test]
    fn lines_go_to_one_client_or_to_all() {
        let fake = Fake::default();
        let mut sync = with_clients(&fake, 2);
        let mut tells = Vec::new();
        sync.send(&fake, &fake, Some(ClientId(2)), "one", &mut tells);
        sync.send(&fake, &fake, Some(ClientId(9)), "nobody", &mut tells);
        sync.send(&fake, &fake, None, "all", &mut tells);
        assert_eq!(fake.calls(), ["write 101 one\n", "write 100 all\n", "write 101 all\n"]);
        assert_eq!(tells, []);
    }

    #[test]
    fn what_a_client_does_not_take_waits_up_to_1_mib() {
        let fake = Fake::default();
        let mut sync = with_clients(&fake, 1);
        let mut tells = Vec::new();
        fake.writes.borrow_mut().extend([Ok(2), Err(Errno::EAGAIN)]);
        sync.send(&fake, &fake, None, "abc", &mut tells);
        assert!(sync.has_output());
        sync.flush(&fake, &fake, &mut tells);
        sync.flush(&fake, &fake, &mut tells);
        assert_eq!(fake.calls(), ["write 100 abc\n", "write 100 c\n", "write 100 c\n"]);
        assert!(!sync.has_output());

        let mut refused = |len: usize| {
            fake.writes.borrow_mut().push_back(Err(Errno::EAGAIN));
            sync.send(&fake, &fake, None, &"x".repeat(len), &mut tells);
            std::mem::take(&mut tells)
        };
        assert_eq!(refused(SYNC_MAX_QUEUED - 1), []);
        assert_eq!(refused(0), [closed(1)]);
    }

    #[test]
    fn a_client_that_cannot_be_written_to_is_dropped() {
        let fake = Fake::default();
        let mut sync = with_clients(&fake, 1);
        let mut tells = Vec::new();
        fake.writes.borrow_mut().push_back(Err(Errno(32)));
        sync.send(&fake, &fake, None, "a", &mut tells);
        assert_eq!(tells, [closed(1)]);
    }

    proptest! {
        #[test]
        fn lines_cut_anywhere_come_whole(
            lines in proptest::collection::vec("[^\n]{0,8}", 0..6),
            cut in any::<prop::sample::Index>(),
        ) {
            let bytes: Vec<u8> = lines.iter().flat_map(|l| [l.as_bytes(), b"\n"].concat()).collect();
            let (head, tail) = bytes.split_at(cut.index(bytes.len() + 1));
            let fake = Fake::default();
            let mut sync = with_clients(&fake, 1);
            // An empty read is the end of the connection.
            let mut tells = Vec::new();
            for read in [head, tail].into_iter().filter(|read| !read.is_empty()) {
                tells.extend(told(&fake, &mut sync, [read.to_vec()]));
            }
            let expected: Vec<Tell> = lines.iter().map(|l| line(1, l)).collect();
            prop_assert_eq!(tells, expected);
        }
    }
}
