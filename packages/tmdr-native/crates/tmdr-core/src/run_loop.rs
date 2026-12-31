//! The runtime's loop: Web::wait, then the terminal, the web backend, timers, a frame, and the engine's events.

use crate::app::App;
use crate::text::float;

impl App<'_> {
    /// Milliseconds the loop may sleep.
    pub fn deadline(&self, now: f64) -> u32 {
        if !self.looked_at.is_empty() {
            return 0;
        }
        let mut wait = self.watches.deadline(now, 1000.0);
        if self.sync.has_output() {
            wait = wait.min(10.0);
        }
        wait.min(self.screen_deadline(now)) as u32 + 1
    }

    /// Timers: file polls and the socket's queues.
    pub fn tick(&mut self, now: f64) {
        for id in self.watches.poll(self.sys.plat, now) {
            self.tell_changed(id);
        }
        if self.sync.has_output() {
            self.sync.flush(self.sys.plat, self.sys.web, &mut self.tells);
        }
        self.screen_tick(now);
    }

    /// Closes everything the runtime owns.
    pub fn stop(&mut self) {
        let (web, plat) = (self.sys.web, self.sys.plat);
        self.leave_screen();
        self.sync.close(plat, web, &mut self.tells);
        self.watches.clear(plat);
        if let Some(client) = self.test_client {
            plat.close(client);
        }
        while let Some((id, _)) = self.workers.first_key_value() {
            self.close_worker(*id);
        }
        for view in [self.page, self.engine].into_iter().flatten() {
            web.close(view);
        }
    }

    /// One turn: sleeps until something happens or a timer is due, then handles it.
    pub fn turn(&mut self) {
        let web = self.sys.web;
        web.wait(self.deadline(web.now_ms()));
        self.drain_web();
        self.tick(web.now_ms());
        self.flush_engine();
    }

    /// Runs until something sets the exit code, or `limit_ms` passes, and answers the exit code.
    pub fn run(&mut self, limit_ms: Option<f64>) -> u8 {
        let started = self.sys.web.now_ms();
        let code = loop {
            self.turn();
            if let Some(code) = self.exit {
                break code;
            }
            if let Some(limit) = limit_ms.filter(|limit| self.sys.web.now_ms() - started > *limit) {
                self.log(&format!("gave up after {} ms", float(limit)));
                break 1;
            }
        };
        self.stop();
        code
    }
}
