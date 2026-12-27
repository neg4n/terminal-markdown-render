// web_push_event and web_next_event, the same for every web backend. Main thread only.
#include <stdlib.h>
#include <string.h>

#include "events.h"
#include "web.h"

typedef struct QueuedEvent {
    struct QueuedEvent *next;
    WebEventHead head;
    uint8_t payload[];
} QueuedEvent;

static QueuedEvent *queue_first, *queue_last;
static uint32_t queue_count;

uint32_t web_events_waiting(void) { return queue_count; }

void web_push_event(uint32_t kind, uint32_t view, uint64_t id, uint32_t flag, uint32_t extra, const void *payload, size_t len) {
    QueuedEvent *e = malloc(sizeof(QueuedEvent) + len);
    if (!e) return;
    e->next = NULL;
    e->head = (WebEventHead){.kind = kind, .view = view, .id = id, .flag = flag, .extra = extra, .len = len};
    if (len) memcpy(e->payload, payload, len);
    if (queue_last) queue_last->next = e; else queue_first = e;
    queue_last = e;
    queue_count++;
    web_wake();
}

int64_t web_next_event(WebEventHead *head, uint8_t *payload, size_t cap) {
    QueuedEvent *e = queue_first;
    if (!e) return 0;
    if (e->head.len > cap) return -(int64_t)e->head.len;
    *head = e->head;
    if (e->head.len) memcpy(payload, e->payload, e->head.len);
    queue_first = e->next;
    if (!queue_first) queue_last = NULL;
    queue_count--;
    free(e);
    return 1;
}
