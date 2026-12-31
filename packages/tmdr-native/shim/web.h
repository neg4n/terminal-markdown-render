// The web engine behind tmdr: views, scheme tasks, scripts, input, snapshots and the one run loop.
// It names no Apple type, so a WPE backend can implement the same header. Strings are (ptr, len) UTF-8.
// Nothing calls back into the runtime: every callback queues a WebEvent, and the runtime drains the queue after
// web_wait.
#ifndef TMDR_WEB_H
#define TMDR_WEB_H

#include <stddef.h>
#include <stdint.h>

enum {
    WEB_ROLE_PAGE = 0,
    WEB_ROLE_ENGINE = 1,
    WEB_ROLE_WORKER = 2,
};

// WebEventHead.kind
enum {
    WEB_EV_CALL = 1,            // id = call, flag = 1 when blocking (prompt), payload = {"op":..,"args":[..]}
    WEB_EV_PAGE_SAID = 2,       // view, payload = the page script's message as JSON
    WEB_EV_EVALUATED = 3,       // id = request, flag = ok, payload = JSON value, or the error message
    WEB_EV_REQUEST = 4,         // view, id = task, payload = URL
    WEB_EV_REQUEST_STOPPED = 5, // id = task
    WEB_EV_NAV_ASKED = 6,       // view, id = nav, flag = kind (0 link, 1 backForward, 2 reload, 3 other), extra = new window
    WEB_EV_NAV_STARTED = 7,     // view
    WEB_EV_NAV_COMMITTED = 8,   // view, payload = URL
    WEB_EV_NAV_IN_PAGE = 9,     // view, payload = URL
    WEB_EV_NAV_FINISHED = 10,   // view
    WEB_EV_NAV_FAILED = 11,     // view, payload = URL
    WEB_EV_PROCESS_GONE = 12,   // view
    WEB_EV_FD_READY = 13,       // id = token
    WEB_EV_PATH_CHANGED = 14,   // id = token
    WEB_EV_SIGNAL = 15,         // id = token
    WEB_EV_PEEKED = 16,         // view, id = request, flag = ok, extra = the shared memory object is made,
                                // payload = JSON [before's value, after's value], or the error message
};

typedef struct {
    uint32_t kind;
    uint32_t view;
    uint64_t id;
    uint32_t flag;
    uint32_t extra;
    uint64_t len; // payload bytes
} WebEventHead;

typedef struct {
    uint32_t css_w, css_h; // view size in CSS pixels
} WebGeometry;

typedef struct {
    int32_t x, y;
    uint32_t w, h; // CSS pixels; w == 0 means the whole view
} WebRect;

typedef struct {
    uint32_t px_w; // width of the bitmap wanted, in device pixels (0: the view's own scale)
    uint32_t width, height; // out: the bitmap
    uint32_t _pad;
    double ms; // out: how long it took
    double backing; // out: the window's backing scale
} WebFrameInfo;

enum { WEB_POINTER_MOVE = 0, WEB_POINTER_DOWN = 1, WEB_POINTER_UP = 2, WEB_POINTER_DRAG = 3, WEB_POINTER_LEAVE = 4 };

typedef struct {
    uint32_t kind;
    uint32_t button; // 0 left, 1 middle, 2 right
    uint32_t clicks;
    uint32_t mods; // 1 shift, 2 alt, 4 ctrl, 8 super
    double x, y; // CSS pixels, top-left origin
} WebPointer;

enum { WEB_KEY_DOWN = 0, WEB_KEY_UP = 1 };

typedef struct {
    uint32_t kind;
    uint32_t code; // tmdr's neutral key code (term/keys.rs in tmdr-core): a Unicode code point or one of the KEY_* values
    uint32_t mods;
    uint32_t repeat;
} WebKey;

// ---- run loop
// 0, or why the web engine cannot start (Linux): -1 its sandbox, -2 its display, -3 no OpenGL ES library
int32_t web_start(void);
uint32_t web_wait(uint32_t timeout_ms);
int32_t web_watch_fd(int32_t fd, uint32_t token);
void web_unwatch_fd(int32_t fd);
int64_t web_next_event(WebEventHead *head, uint8_t *payload, size_t cap);
double web_now_ms(void);

// ---- views
uint32_t web_open(uint32_t role, const WebGeometry *g, const uint8_t *scheme, size_t scheme_len, const uint8_t *user_script,
                  size_t user_script_len);
void web_close(uint32_t view);
void web_resize(uint32_t view, const WebGeometry *g);
void web_set_dark(uint32_t view, uint32_t dark);
// Device pixels per CSS pixel of every view opened from now on, where the system does not say (Linux).
void web_set_scale(double scale);
void web_load_url(uint32_t view, const uint8_t *url, size_t url_len);
void web_load_html(uint32_t view, const uint8_t *html, size_t html_len, const uint8_t *base, size_t base_len);
void web_reload(uint32_t view);
int32_t web_go_to(uint32_t view, uint32_t index);
int64_t web_history(uint32_t view, uint8_t *out, size_t cap);

// ---- scripts and messages
// world: 0 the page's own world, 1 the isolated "tmdr" world. how: WEB_EVAL_ANSWER evaluates the script as an expression,
// awaits a promise, and answers its JSON; WEB_EVAL_RUN runs it for its effect and answers null; WEB_EVAL_NOW is
// WEB_EVAL_ANSWER without waiting for a promise, and its answer is in the queue when a snapshot asked for after it returns.
enum { WEB_EVAL_ANSWER = 0, WEB_EVAL_RUN = 1, WEB_EVAL_NOW = 2 };
void web_eval(uint32_t view, uint32_t world, uint32_t how, const uint8_t *script, size_t script_len, uint64_t request);
void web_post(uint32_t view, const uint8_t *events_json, size_t len);
void web_reply(uint64_t call, uint32_t ok, const uint8_t *json, size_t len);

// ---- scheme tasks and navigation
void web_respond(uint64_t task, uint32_t status, const uint8_t *headers_json, size_t headers_len, const uint8_t *body,
                 size_t body_len);
void web_respond_file(uint64_t task, const uint8_t *path, size_t path_len);
void web_decide(uint64_t nav, uint32_t allow);

// ---- input
void web_pointer(uint32_t view, const WebPointer *p);
void web_key(uint32_t view, const WebKey *k, const uint8_t *text, size_t text_len);
void web_insert_text(uint32_t view, const uint8_t *text, size_t text_len);

// ---- frames
int32_t web_snapshot(uint32_t view, const WebRect *rect, uint8_t *rgba, size_t cap, WebFrameInfo *out);
// A snapshot of `rect` taken while the page is elsewhere: runs `before` in the isolated world, takes the snapshot and
// runs `after`, with nothing of this process's between them in the page's queue. It does not wait. The pixels become
// RGBA off the main thread, where the rows are hashed as plat_row_hashes_split does (columns [x0, x1) apart) and, when
// `shm` is not empty, copied into a new shared memory object of that name. Of the snapshot only `rows` rows from row
// `skip` count, in device pixels: the rest is margin. Then WEB_EV_PEEKED says so.
void web_peek(uint32_t view, const WebRect *rect, uint32_t px_w, uint32_t skip, uint32_t rows, uint32_t x0,
              uint32_t x1, const uint8_t *before, size_t before_len, const uint8_t *after, size_t after_len, const uint8_t *shm, size_t shm_len,
              uint64_t request);
// What a peek took, once: its size, its row hashes and, when `cap` is not 0, its pixels. Frees it.
int32_t web_peek_take(uint64_t request, uint64_t *hashes, size_t rows, uint64_t *masked, size_t masked_rows,
                      uint8_t *rgba, size_t cap, WebFrameInfo *out);
// Waits for the pixel work under way and makes any that follows do nothing, so that no shared memory object appears
// after its name was released.
void web_peek_stop(void);

// ---- shared with mac.m
void web_push_event(uint32_t kind, uint32_t view, uint64_t id, uint32_t flag, uint32_t extra, const void *payload, size_t len);

#endif
