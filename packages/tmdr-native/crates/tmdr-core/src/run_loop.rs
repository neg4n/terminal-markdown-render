//! The runtime's loop: Web::wait, then the terminal, the web backend, timers, a frame, and the engine's events.

#![expect(unused_variables, reason = "not ported yet")]

use crate::app::App;

impl App<'_> {
    /// Milliseconds the loop may sleep.
    pub fn deadline(&self, now: f64) -> u32 {
        todo!("loop.blood App.deadline")
    }

    /// Timers: file polls and the socket's queues.
    pub fn tick(&mut self, now: f64) {
        todo!("loop.blood App.tick")
    }

    /// Closes everything the runtime owns.
    pub fn stop(&mut self) {
        todo!("loop.blood App.stop")
    }

    /// One turn: sleeps until something happens or a timer is due, then handles it.
    pub fn turn(&mut self) {
        todo!("loop.blood App.turn")
    }

    /// Runs until something sets the exit code, or `limit_ms` passes, and answers the exit code.
    pub fn run(&mut self, limit_ms: Option<f64>) -> u8 {
        todo!("loop.blood App.run")
    }
}
