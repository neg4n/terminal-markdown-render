// The queue between a web backend's callbacks and web_next_event.
#ifndef TMDR_EVENTS_H
#define TMDR_EVENTS_H

#include <stdint.h>

uint32_t web_events_waiting(void);
// Written by each backend: makes the wait in web_wait end, because an event came.
void web_wake(void);

#endif
