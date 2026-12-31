// web.h on Linux: WPE WebKit in views of a display that is only this process's memory. There is no window, so no
// Wayland compositor and no X server is needed, and none is asked.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <glib-unix.h>
#include <libsoup/soup.h>
#include <wpe/webkit.h>
#include <wpe/wpe-platform.h>

#include "events.h"
#include "plat.h"
#include "posix.h"
#include "web.h"

double web_now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}

// ------------------------------------------------------------------ the display

typedef struct { WPEView parent; } TmdrPane;
typedef struct { WPEViewClass parent; } TmdrPaneClass;
G_DEFINE_TYPE(TmdrPane, tmdr_pane, WPE_TYPE_VIEW)

typedef struct { WPEToplevel parent; } TmdrToplevel;
typedef struct { WPEToplevelClass parent; } TmdrToplevelClass;
G_DEFINE_TYPE(TmdrToplevel, tmdr_toplevel, WPE_TYPE_TOPLEVEL)

typedef struct { WPEDisplay parent; } TmdrDisplay;
typedef struct { WPEDisplayClass parent; } TmdrDisplayClass;
G_DEFINE_TYPE(TmdrDisplay, tmdr_display, WPE_TYPE_DISPLAY)

typedef struct {
    WPEView *view;
    WPEBuffer *buffer;
} Shown;

static gboolean shown(gpointer data) {
    Shown *s = data;
    wpe_view_buffer_rendered(s->view, s->buffer);
    wpe_view_buffer_released(s->view, s->buffer);
    return G_SOURCE_REMOVE;
}

static void shown_free(gpointer data) {
    Shown *s = data;
    g_object_unref(s->view);
    g_object_unref(s->buffer);
    g_free(s);
}

// Nobody looks at the frames WebKit pushes: the pixels come from snapshots, which are in step with the page's scripts.
// The page only goes on drawing once each frame counts as shown.
static gboolean pane_render(WPEView *view, WPEBuffer *buffer, const WPERectangle *damage, guint n, GError **error) {
    (void)damage;
    (void)n;
    (void)error;
    Shown *s = g_new(Shown, 1);
    *s = (Shown){g_object_ref(view), g_object_ref(buffer)};
    g_timeout_add_full(G_PRIORITY_DEFAULT, 16, shown, s, shown_free);
    return TRUE;
}

static gboolean pane_can_be_mapped(WPEView *view) {
    (void)view;
    return TRUE;
}

static void tmdr_pane_init(TmdrPane *self) { (void)self; }
static void tmdr_pane_class_init(TmdrPaneClass *c) {
    c->parent.render_buffer = pane_render;
    c->parent.can_be_mapped = pane_can_be_mapped;
}

static gboolean resize_view(WPEToplevel *top, WPEView *view, gpointer size) {
    (void)top;
    wpe_view_resized(view, ((int *)size)[0], ((int *)size)[1]);
    return FALSE;
}

static gboolean toplevel_resize(WPEToplevel *top, int w, int h) {
    int size[2] = {w, h};
    wpe_toplevel_resized(top, w, h);
    wpe_toplevel_foreach_view(top, resize_view, size);
    return TRUE;
}

static void tmdr_toplevel_init(TmdrToplevel *self) { (void)self; }
static void tmdr_toplevel_class_init(TmdrToplevelClass *c) { c->parent.resize = toplevel_resize; }

static gboolean display_connect(WPEDisplay *d, GError **error) {
    (void)d;
    (void)error;
    return TRUE;
}

static WPEView *display_create_view(WPEDisplay *d) { return g_object_new(tmdr_pane_get_type(), "display", d, NULL); }

static WPEToplevel *display_create_toplevel(WPEDisplay *d, guint max_views) {
    return g_object_new(tmdr_toplevel_get_type(), "display", d, "max-views", max_views, NULL);
}

static void tmdr_display_init(TmdrDisplay *self) { (void)self; }
static void tmdr_display_class_init(TmdrDisplayClass *c) {
    c->parent.connect = display_connect;
    c->parent.create_view = display_create_view;
    c->parent.create_toplevel = display_create_toplevel;
}

// ------------------------------------------------------------------ views

typedef struct {
    uint32_t vid, role;
    WebKitWebView *web;
    WebKitUserContentManager *content;
    WPEView *pane;
    WPEToplevel *top;
    int32_t pending;   // back/forward index of a traversal not yet committed, or -1
    uint32_t expect;   // navigations started here, allowed without asking
    gboolean provisional;
    gboolean failed;   // WebKit also says "finished" after a failure
    char *last_url;
} View;

// What waits for an answer of the runtime's, by its id.
typedef struct {
    WebKitScriptMessageReply *reply;
    JSCContext *context;
    WebKitScriptDialog *dialog;
} Call;

typedef struct {
    uint32_t vid;
    char *url;
    gboolean new_window;
    WebKitPolicyDecision *decision;
} Nav;

static WPEDisplay *display;
static WebKitNetworkSession *session;
static double view_scale = 1;
static GHashTable *views, *calls, *tasks, *navs, *peeks, *schemes;
static uint32_t next_view = 1;
static uint64_t next_id = 1;

static View *view_of(uint32_t vid) { return g_hash_table_lookup(views, GUINT_TO_POINTER(vid)); }

static gpointer key(uint64_t id) { return GSIZE_TO_POINTER(id); }

// Takes what `id` names out of `table`.
static gpointer take(GHashTable *table, uint64_t id) {
    gpointer value = NULL;
    g_hash_table_steal_extended(table, key(id), NULL, &value);
    return value;
}

static void push_str(uint32_t kind, uint32_t view, uint64_t id, uint32_t flag, uint32_t extra, const char *s) {
    web_push_event(kind, view, id, flag, extra, s, s ? strlen(s) : 0);
}

static char *str_of(const uint8_t *p, size_t n) { return g_strndup(n ? (const char *)p : "", n); }

static void json_string(GString *out, const char *s) {
    g_string_append_c(out, '"');
    for (; s && *s; s++) {
        if (*s == '"' || *s == '\\') g_string_append_c(out, '\\');
        if ((unsigned char)*s < 0x20) g_string_append_printf(out, "\\u%04x", *s);
        else g_string_append_c(out, *s);
    }
    g_string_append_c(out, '"');
}

static char *json_of(JSCValue *value) {
    char *json = value ? jsc_value_to_json(value, 0) : NULL;
    return json ? json : g_strdup("null");
}

// ---- the engine's calls and the page script

static gboolean on_call(WebKitUserContentManager *m, JSCValue *value, WebKitScriptMessageReply *reply, View *v) {
    (void)m;
    uint64_t id = next_id++;
    Call *c = g_new0(Call, 1);
    c->reply = webkit_script_message_reply_ref(reply);
    c->context = g_object_ref(jsc_value_get_context(value));
    g_hash_table_insert(calls, key(id), c);
    char *json = json_of(value);
    push_str(WEB_EV_CALL, v->vid, id, 0, 0, json);
    g_free(json);
    return TRUE;
}

static void on_page_said(WebKitUserContentManager *m, JSCValue *value, View *v) {
    (void)m;
    char *json = json_of(value);
    push_str(WEB_EV_PAGE_SAID, v->vid, 0, 0, 0, json);
    g_free(json);
}

static gboolean on_dialog(WebKitWebView *w, WebKitScriptDialog *dialog, View *v) {
    (void)w;
    if (webkit_script_dialog_get_dialog_type(dialog) != WEBKIT_SCRIPT_DIALOG_PROMPT) return TRUE;
    if (g_strcmp0(webkit_script_dialog_get_message(dialog), "tmdr-sync") != 0) return TRUE;
    uint64_t id = next_id++;
    Call *c = g_new0(Call, 1);
    c->dialog = webkit_script_dialog_ref(dialog);
    g_hash_table_insert(calls, key(id), c);
    push_str(WEB_EV_CALL, v->vid, id, 1, 0, webkit_script_dialog_prompt_get_default_text(dialog));
    return TRUE;
}

void web_reply(uint64_t call, uint32_t ok, const uint8_t *json, size_t len) {
    Call *c = take(calls, call);
    if (!c) return;
    char *text = str_of(json, len);
    if (c->dialog) {
        GString *answer = g_string_new(ok ? "{\"ok\":" : "{\"err\":");
        if (!ok) json_string(answer, text);
        else g_string_append(answer, len ? text : "null");
        g_string_append_c(answer, '}');
        webkit_script_dialog_prompt_set_text(c->dialog, answer->str);
        webkit_script_dialog_close(c->dialog);
        webkit_script_dialog_unref(c->dialog);
        g_string_free(answer, TRUE);
    } else {
        if (ok) {
            JSCValue *value = jsc_value_new_from_json(c->context, len ? text : "null");
            if (!value) value = jsc_value_new_null(c->context);
            webkit_script_message_reply_return_value(c->reply, value);
            g_object_unref(value);
        } else {
            webkit_script_message_reply_return_error_message(c->reply, len ? text : "failed");
        }
        webkit_script_message_reply_unref(c->reply);
        g_object_unref(c->context);
    }
    g_free(text);
    g_free(c);
}

// ---- scheme tasks

static void on_request(WebKitURISchemeRequest *request, gpointer data) {
    (void)data;
    WebKitWebView *web = webkit_uri_scheme_request_get_web_view(request);
    View *v = web ? g_object_get_data(G_OBJECT(web), "tmdr") : NULL;
    uint64_t id = next_id++;
    g_hash_table_insert(tasks, key(id), g_object_ref(request));
    push_str(WEB_EV_REQUEST, v ? v->vid : 0, id, 0, 0, webkit_uri_scheme_request_get_uri(request));
}

// Takes headers and body over. `len` is what the body will give, as far as anybody knows.
static void respond(uint64_t task, uint32_t status, SoupMessageHeaders *headers, GInputStream *body, gint64 len) {
    WebKitURISchemeRequest *request = take(tasks, task);
    if (request) {
        WebKitURISchemeResponse *r = webkit_uri_scheme_response_new(body, len);
        webkit_uri_scheme_response_set_status(r, status, NULL);
        const char *type = soup_message_headers_get_one(headers, "Content-Type");
        if (type) webkit_uri_scheme_response_set_content_type(r, type);
        webkit_uri_scheme_response_set_http_headers(r, soup_message_headers_ref(headers));
        webkit_uri_scheme_request_finish_with_response(request, r);
        g_object_unref(r);
        g_object_unref(request);
    }
    soup_message_headers_unref(headers);
    g_object_unref(body);
}

void web_respond(uint64_t task, uint32_t status, const uint8_t *headers_json, size_t headers_len, const uint8_t *body,
                 size_t body_len) {
    static JSCContext *js;
    if (!js) js = jsc_context_new();
    SoupMessageHeaders *headers = soup_message_headers_new(SOUP_MESSAGE_HEADERS_RESPONSE);
    char *json = str_of(headers_json, headers_len);
    JSCValue *all = headers_len ? jsc_value_new_from_json(js, json) : NULL;
    char **names = all && jsc_value_is_object(all) ? jsc_value_object_enumerate_properties(all) : NULL;
    for (char **name = names; name && *name; name++) {
        JSCValue *value = jsc_value_object_get_property(all, *name);
        char *text = jsc_value_to_string(value);
        soup_message_headers_replace(headers, *name, text);
        g_free(text);
        g_object_unref(value);
    }
    g_strfreev(names);
    if (all) g_object_unref(all);
    g_free(json);
    respond(task, status, headers, g_memory_input_stream_new_from_data(g_memdup2(body, body_len), (gssize)body_len, g_free),
            (gint64)body_len);
}

// The system's MIME database is optional, so the images a document shows do not depend on it.
static char *mime_of(const char *path, GInputStream *file) {
    static const char *const known[][2] = {{".png", "image/png"},   {".jpg", "image/jpeg"}, {".jpeg", "image/jpeg"},
                                           {".gif", "image/gif"},   {".svg", "image/svg+xml"}, {".webp", "image/webp"},
                                           {".avif", "image/avif"}, {".mp4", "video/mp4"},  {".webm", "video/webm"}};
    char *lower = g_ascii_strdown(path, -1);
    char *mime = NULL;
    for (size_t i = 0; !mime && i < G_N_ELEMENTS(known); i++) {
        if (g_str_has_suffix(lower, known[i][0])) mime = g_strdup(known[i][1]);
    }
    g_free(lower);
    if (mime) return mime;
    char *type = g_content_type_guess(path, NULL, 0, NULL);
    if (g_content_type_is_unknown(type)) {
        // Without the database GIO still tells text from the rest, by the first bytes.
        g_free(type);
        guchar start[4096];
        gsize got = 0;
        g_input_stream_read_all(file, start, sizeof start, &got, NULL, NULL);
        g_seekable_seek(G_SEEKABLE(file), 0, G_SEEK_SET, NULL, NULL);
        type = g_content_type_guess(NULL, start, got, NULL);
    }
    mime = g_content_type_get_mime_type(type);
    g_free(type);
    return mime ? mime : g_strdup("application/octet-stream");
}

// WebKit reads the file over many turns of the main loop, and a script may cut it short meanwhile. A stream then ends
// early, where a mapping would end the process.
void web_respond_file(uint64_t task, const uint8_t *path, size_t path_len) {
    char *p = str_of(path, path_len);
    SoupMessageHeaders *headers = soup_message_headers_new(SOUP_MESSAGE_HEADERS_RESPONSE);
    GFile *at = g_file_new_for_path(p);
    GFileInfo *info = g_file_query_info(at, G_FILE_ATTRIBUTE_STANDARD_TYPE "," G_FILE_ATTRIBUTE_STANDARD_SIZE,
                                        G_FILE_QUERY_INFO_NONE, NULL, NULL);
    // Opening a pipe would wait for its other end.
    bool regular = info && g_file_info_get_file_type(info) == G_FILE_TYPE_REGULAR;
    GInputStream *file = regular ? G_INPUT_STREAM(g_file_read(at, NULL, NULL)) : NULL;
    if (file) {
        char *mime = mime_of(p, file);
        soup_message_headers_replace(headers, "Content-Type", mime);
        soup_message_headers_replace(headers, "Cache-Control", "no-store");
        g_free(mime);
        respond(task, 200, headers, file, g_file_info_get_size(info));
    } else {
        soup_message_headers_replace(headers, "Content-Type", "text/plain; charset=utf-8");
        respond(task, 404, headers, g_memory_input_stream_new(), 0);
    }
    if (info) g_object_unref(info);
    g_object_unref(at);
    g_free(p);
}

// ---- navigation

static gboolean on_policy(WebKitWebView *w, WebKitPolicyDecision *decision, WebKitPolicyDecisionType type, View *v) {
    (void)w;
    if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE || v->role != WEB_ROLE_PAGE) return FALSE;
    gboolean new_window = type == WEBKIT_POLICY_DECISION_TYPE_NEW_WINDOW_ACTION;
    WebKitNavigationAction *a =
        webkit_navigation_policy_decision_get_navigation_action(WEBKIT_NAVIGATION_POLICY_DECISION(decision));
    uint32_t kind = 3;
    switch (webkit_navigation_action_get_navigation_type(a)) {
    case WEBKIT_NAVIGATION_TYPE_LINK_CLICKED: kind = 0; break;
    case WEBKIT_NAVIGATION_TYPE_BACK_FORWARD: kind = 1; break;
    case WEBKIT_NAVIGATION_TYPE_RELOAD: kind = 2; break;
    default: break;
    }
    // A link the person clicked is never one of those, whatever the count says.
    if (v->expect > 0 && !new_window && kind != 0) {
        v->expect--;
        webkit_policy_decision_use(decision);
        return TRUE;
    }
    uint64_t id = next_id++;
    Nav *n = g_new0(Nav, 1);
    *n = (Nav){v->vid, g_strdup(webkit_uri_request_get_uri(webkit_navigation_action_get_request(a))), new_window,
               g_object_ref(decision)};
    g_hash_table_insert(navs, key(id), n);
    push_str(WEB_EV_NAV_ASKED, v->vid, id, kind, new_window, n->url);
    return TRUE;
}

void web_decide(uint64_t nav, uint32_t allow) {
    Nav *n = take(navs, nav);
    if (!n) return;
    if (allow && !n->new_window) webkit_policy_decision_use(n->decision);
    else webkit_policy_decision_ignore(n->decision);
    View *v = view_of(n->vid);
    if (allow && n->new_window && v) {
        v->expect++;
        webkit_web_view_load_uri(v->web, n->url);
    }
    g_object_unref(n->decision);
    g_free(n->url);
    g_free(n);
}

static void on_load(WebKitWebView *w, WebKitLoadEvent event, View *v) {
    switch (event) {
    case WEBKIT_LOAD_STARTED:
        v->provisional = TRUE;
        v->failed = FALSE;
        web_push_event(WEB_EV_NAV_STARTED, v->vid, 0, 0, 0, NULL, 0);
        break;
    case WEBKIT_LOAD_COMMITTED:
        v->provisional = FALSE;
        v->pending = -1;
        g_free(v->last_url);
        v->last_url = g_strdup(webkit_web_view_get_uri(w));
        push_str(WEB_EV_NAV_COMMITTED, v->vid, 0, 0, 0, v->last_url);
        break;
    case WEBKIT_LOAD_FINISHED:
        if (!v->failed) web_push_event(WEB_EV_NAV_FINISHED, v->vid, 0, 0, 0, NULL, 0);
        break;
    default: break;
    }
}

static gboolean on_load_failed(WebKitWebView *w, WebKitLoadEvent event, const char *url, GError *error, View *v) {
    (void)w;
    (void)event;
    (void)error;
    v->provisional = FALSE;
    v->failed = TRUE;
    v->pending = -1;
    push_str(WEB_EV_NAV_FAILED, v->vid, 0, 0, 0, url);
    return TRUE;
}

static void on_process_gone(WebKitWebView *w, WebKitWebProcessTerminationReason reason, View *v) {
    (void)w;
    (void)reason;
    web_push_event(WEB_EV_PROCESS_GONE, v->vid, 0, 0, 0, NULL, 0);
}

// Same-document navigation: the page runs no scripts of its own, so only the fragment can change without a commit.
static void on_url(WebKitWebView *w, GParamSpec *spec, View *v) {
    (void)spec;
    const char *url = webkit_web_view_get_uri(w);
    if (v->provisional || !url || !v->last_url || !strcmp(url, v->last_url)) return;
    size_t bare = strcspn(url, "#");
    if (bare != strcspn(v->last_url, "#") || strncmp(url, v->last_url, bare) != 0) return;
    g_free(v->last_url);
    v->last_url = g_strdup(url);
    v->pending = -1;
    push_str(WEB_EV_NAV_IN_PAGE, v->vid, 0, 0, 0, url);
}

// ------------------------------------------------------------------ the main loop

typedef struct {
    uint32_t token;
    guint source;   // 0 once it said the fd is ready, until the next wait
} FdWatch;

static GHashTable *fd_watches;

// WebKit runs its processes in bubblewrap and aborts when that cannot start: without it, or where the system forbids
// user namespaces. WebKit's own variable turns the sandbox off. The options are WebKit's: naming the user namespace here
// would hide that root in a container may lack the right to make the others.
static gboolean sandbox_works(void) {
    if (g_getenv("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS")) return TRUE;
    char *argv[] = {"bwrap", "--unshare-pid", "--unshare-uts", "--unshare-net", "--ro-bind", "/", "/", "--proc", "/proc", "true", NULL};
    int status = -1;
    return g_spawn_sync(NULL, argv, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL, NULL,
                        NULL, NULL, NULL, &status, NULL) && status == 0;
}

// WebKit gives its sandbox the folder of the session bus, and aborts when an address left in the environment names a
// folder that is gone.
static void forget_missing_bus(void) {
    const char *address = g_getenv("DBUS_SESSION_BUS_ADDRESS");
    if (!address || !g_str_has_prefix(address, "unix:path=")) return;
    const char *path = address + strlen("unix:path=");
    char *socket = g_strndup(path, strcspn(path, ",;"));
    if (!g_file_test(socket, G_FILE_TEST_EXISTS)) g_unsetenv("DBUS_SESSION_BUS_ADDRESS");
    g_free(socket);
}

// GLib and WebKit say why they abort and then do. The terminal shows it once it is itself again.
static GLogWriterOutput on_log(GLogLevelFlags level, const GLogField *fields, gsize count, gpointer data) {
    if (level & G_LOG_LEVEL_ERROR) {
        char *text = g_log_writer_format_fields(level, fields, count, FALSE);
        plat_crash_note(g_strstrip(text));
        g_free(text);
    }
    return g_log_writer_default(level, fields, count, data);
}

int32_t web_start(void) {
    if (!sandbox_works()) return -1;
    // WebKit draws with it but does not link it, and Debian's package does not ask for it. It loads this by this name.
    if (!dlopen("libGLESv2.so.2", RTLD_LAZY)) return -3;
    forget_missing_bus();
    g_log_set_writer_func(on_log, NULL, NULL);
    display = g_object_new(tmdr_display_get_type(), NULL);
    if (!wpe_display_connect(display, NULL)) return -2;
    session = webkit_network_session_new_ephemeral();
    views = g_hash_table_new(NULL, NULL);
    calls = g_hash_table_new(NULL, NULL);
    tasks = g_hash_table_new(NULL, NULL);
    navs = g_hash_table_new(NULL, NULL);
    peeks = g_hash_table_new(NULL, NULL);
    schemes = g_hash_table_new(g_str_hash, g_str_equal);
    fd_watches = g_hash_table_new(NULL, NULL);
    return 0;
}

void web_wake(void) {}

static gboolean fd_ready(int fd, GIOCondition condition, gpointer data) {
    (void)fd;
    (void)condition;
    FdWatch *w = data;
    w->source = 0;
    web_push_event(WEB_EV_FD_READY, 0, w->token, 0, 0, NULL, 0);
    return G_SOURCE_REMOVE;
}

static gboolean time_is_up(gpointer data) {
    *(gboolean *)data = TRUE;
    return G_SOURCE_REMOVE;
}

// Runs the main loop until `*done` or `timeout_ms`; false when the time was up first.
static gboolean run_until(const gboolean *done, uint32_t timeout_ms) {
    gboolean late = FALSE;
    guint timer = g_timeout_add(timeout_ms, time_is_up, &late);
    while (!*done && !late) g_main_context_iteration(NULL, TRUE);
    if (!late) g_source_remove(timer);
    return *done;
}

uint32_t web_wait(uint32_t timeout_ms) {
    GHashTableIter all;
    gpointer fd, watch;
    g_hash_table_iter_init(&all, fd_watches);
    while (g_hash_table_iter_next(&all, &fd, &watch)) {
        FdWatch *w = watch;
        if (!w->source) w->source = g_unix_fd_add(GPOINTER_TO_INT(fd), G_IO_IN | G_IO_HUP | G_IO_ERR, fd_ready, w);
    }
    if (web_events_waiting()) return web_events_waiting();
    gboolean late = FALSE;
    guint timer = g_timeout_add(timeout_ms, time_is_up, &late);
    while (!web_events_waiting() && !late) g_main_context_iteration(NULL, TRUE);
    if (!late) g_source_remove(timer);
    return web_events_waiting();
}

int32_t web_watch_fd(int32_t fd, uint32_t token) {
    if (g_hash_table_contains(fd_watches, GINT_TO_POINTER(fd))) return -1;
    FdWatch *w = g_new0(FdWatch, 1);
    w->token = token;
    g_hash_table_insert(fd_watches, GINT_TO_POINTER(fd), w);
    return 0;
}

void web_unwatch_fd(int32_t fd) {
    FdWatch *w = g_hash_table_lookup(fd_watches, GINT_TO_POINTER(fd));
    if (!w) return;
    if (w->source) g_source_remove(w->source);
    g_hash_table_remove(fd_watches, GINT_TO_POINTER(fd));
    g_free(w);
}

// ------------------------------------------------------------------ opening and closing

void web_set_scale(double scale) {
    view_scale = scale;
    GHashTableIter at;
    gpointer view;
    g_hash_table_iter_init(&at, views);
    while (g_hash_table_iter_next(&at, NULL, &view)) wpe_toplevel_scale_changed(((View *)view)->top, scale);
}

uint32_t web_open(uint32_t role, const WebGeometry *g, const uint8_t *scheme, size_t scheme_len, const uint8_t *user_script,
                  size_t user_script_len) {
    if (scheme_len) {
        char *name = str_of(scheme, scheme_len);
        if (g_hash_table_add(schemes, name)) {
            webkit_web_context_register_uri_scheme(webkit_web_context_get_default(), name, on_request, NULL, NULL);
        }
    }
    View *v = g_new0(View, 1);
    v->vid = next_view++;
    v->role = role;
    v->pending = -1;
    v->content = webkit_user_content_manager_new();
    if (role == WEB_ROLE_ENGINE) {
        g_signal_connect(v->content, "script-message-with-reply-received::call", G_CALLBACK(on_call), v);
        webkit_user_content_manager_register_script_message_handler_with_reply(v->content, "call", NULL);
    }
    if (role == WEB_ROLE_PAGE) {
        g_signal_connect(v->content, "script-message-received::tmdr", G_CALLBACK(on_page_said), v);
        webkit_user_content_manager_register_script_message_handler(v->content, "tmdr", "tmdr");
        // WebKit's scrollbars lie unseen over the page's edge and take the clicks there, such as those on the outline
        // button. A terminal has no use for them.
        WebKitUserStyleSheet *style = webkit_user_style_sheet_new("* { scrollbar-width: none !important; }", WEBKIT_USER_CONTENT_INJECT_TOP_FRAME,
                                                                  WEBKIT_USER_STYLE_LEVEL_USER, NULL, NULL);
        webkit_user_content_manager_add_style_sheet(v->content, style);
        webkit_user_style_sheet_unref(style);
        if (user_script_len) {
            char *source = str_of(user_script, user_script_len);
            WebKitUserScript *script = webkit_user_script_new_for_world(source, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME,
                                                                        WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_END, "tmdr", NULL, NULL);
            webkit_user_content_manager_add_script(v->content, script);
            webkit_user_script_unref(script);
            g_free(source);
        }
    }
    v->web = g_object_new(WEBKIT_TYPE_WEB_VIEW, "display", display, "network-session", session, "user-content-manager", v->content, NULL);
    g_object_set_data(G_OBJECT(v->web), "tmdr", v);
    v->pane = webkit_web_view_get_wpe_view(v->web);
    v->top = display_create_toplevel(display, 1);
    wpe_view_set_toplevel(v->pane, v->top);
    wpe_toplevel_scale_changed(v->top, view_scale);
    // A field shows its focus only in the active window.
    wpe_toplevel_state_changed(v->top, WPE_TOPLEVEL_STATE_ACTIVE);
    g_hash_table_insert(views, GUINT_TO_POINTER(v->vid), v);
    WebGeometry size = {g->css_w ? g->css_w : 100, g->css_h ? g->css_h : 100};
    web_resize(v->vid, &size);
    wpe_view_set_visible(v->pane, TRUE);
    wpe_view_map(v->pane);
    wpe_view_focus_in(v->pane);
    g_signal_connect(v->web, "script-dialog", G_CALLBACK(on_dialog), v);
    g_signal_connect(v->web, "decide-policy", G_CALLBACK(on_policy), v);
    g_signal_connect(v->web, "load-changed", G_CALLBACK(on_load), v);
    g_signal_connect(v->web, "load-failed", G_CALLBACK(on_load_failed), v);
    g_signal_connect(v->web, "web-process-terminated", G_CALLBACK(on_process_gone), v);
    if (role == WEB_ROLE_PAGE) g_signal_connect(v->web, "notify::uri", G_CALLBACK(on_url), v);
    return v->vid;
}

void web_close(uint32_t vid) {
    View *v = view_of(vid);
    if (!v) return;
    g_hash_table_remove(views, GUINT_TO_POINTER(vid));
    g_signal_handlers_disconnect_by_data(v->web, v);
    g_signal_handlers_disconnect_by_data(v->content, v);
    g_object_set_data(G_OBJECT(v->web), "tmdr", NULL);
    webkit_web_view_stop_loading(v->web);
    g_object_unref(v->web);
    g_object_unref(v->content);
    g_object_unref(v->top);
    g_free(v->last_url);
    g_free(v);
}

void web_resize(uint32_t vid, const WebGeometry *g) {
    View *v = view_of(vid);
    if (v) wpe_toplevel_resize(v->top, (int)g->css_w, (int)g->css_h);
}

// The colour scheme is the display's, so it is every view's. Only the page view looks at it.
void web_set_dark(uint32_t vid, uint32_t dark) {
    (void)vid;
    wpe_settings_set_value(wpe_display_get_settings(display), WPE_SETTING_DARK_MODE, g_variant_new_boolean(dark != 0),
                           WPE_SETTINGS_SOURCE_APPLICATION, NULL);
}

void web_load_url(uint32_t vid, const uint8_t *url, size_t len) {
    View *v = view_of(vid);
    if (!v) return;
    char *u = str_of(url, len);
    v->expect++;
    webkit_web_view_load_uri(v->web, u);
    g_free(u);
}

void web_load_html(uint32_t vid, const uint8_t *html, size_t len, const uint8_t *base, size_t base_len) {
    View *v = view_of(vid);
    if (!v) return;
    char *text = str_of(html, len), *b = str_of(base, base_len);
    v->expect++;
    webkit_web_view_load_html(v->web, text, *b ? b : NULL);
    g_free(text);
    g_free(b);
}

void web_reload(uint32_t vid) {
    View *v = view_of(vid);
    if (!v) return;
    v->expect++;
    webkit_web_view_reload(v->web);
}

static int back_count(WebKitBackForwardList *list) {
    int n = 0;
    while (webkit_back_forward_list_get_nth_item(list, -(n + 1))) n++;
    return n;
}

int32_t web_go_to(uint32_t vid, uint32_t index) {
    View *v = view_of(vid);
    if (!v) return -1;
    WebKitBackForwardList *list = webkit_web_view_get_back_forward_list(v->web);
    int at = (int)index - back_count(list);
    WebKitBackForwardListItem *item = webkit_back_forward_list_get_nth_item(list, at);
    if (!item) return -1;
    if (at == 0) return 0;
    v->pending = (int32_t)index;
    v->expect++;
    webkit_web_view_go_to_back_forward_list_item(v->web, item);
    return 0;
}

int64_t web_history(uint32_t vid, uint8_t *out, size_t cap) {
    View *v = view_of(vid);
    if (!v) return -1;
    WebKitBackForwardList *list = webkit_web_view_get_back_forward_list(v->web);
    int back = back_count(list), count = 0;
    GString *urls = g_string_new("[");
    WebKitBackForwardListItem *item;
    for (int i = -back; (item = webkit_back_forward_list_get_nth_item(list, i)); i++, count++) {
        if (count) g_string_append_c(urls, ',');
        json_string(urls, webkit_back_forward_list_item_get_uri(item));
    }
    if (!count && webkit_web_view_get_uri(v->web)) {
        json_string(urls, webkit_web_view_get_uri(v->web));
        count = 1;
    }
    int active = v->pending >= 0 && v->pending < count ? v->pending : back;
    char *json = g_strdup_printf("{\"active\":%d,\"urls\":%s]}", active, urls->str);
    g_string_free(urls, TRUE);
    size_t len = strlen(json);
    int64_t rc = -(int64_t)len;
    if (len <= cap) {
        memcpy(out, json, len);
        rc = (int64_t)len;
    }
    g_free(json);
    return rc;
}

// ------------------------------------------------------------------ scripts

typedef struct {
    uint32_t vid, how;
    uint64_t request;
} Eval;

static const char *world_of(uint32_t world) { return world ? "tmdr" : NULL; }

static void evaluated(GObject *web, GAsyncResult *result, gpointer data) {
    Eval *e = data;
    GError *error = NULL;
    JSCValue *value = e->how == WEB_EVAL_ANSWER
                          ? webkit_web_view_call_async_javascript_function_finish(WEBKIT_WEB_VIEW(web), result, &error)
                          : webkit_web_view_evaluate_javascript_finish(WEBKIT_WEB_VIEW(web), result, &error);
    if (error) {
        push_str(WEB_EV_EVALUATED, e->vid, e->request, 0, 0, error->message);
        g_error_free(error);
    } else {
        char *json = e->how != WEB_EVAL_RUN && value && jsc_value_is_string(value) ? jsc_value_to_string(value) : NULL;
        push_str(WEB_EV_EVALUATED, e->vid, e->request, 1, 0, json ? json : "null");
        g_free(json);
    }
    if (value) g_object_unref(value);
    g_free(e);
}

// The one argument of a script call. WebKit takes no reference of its own to it: unref it after the call.
static GVariant *argument(const char *name, const char *text) {
    GVariantDict args;
    g_variant_dict_init(&args, NULL);
    g_variant_dict_insert(&args, name, "s", text);
    return g_variant_ref_sink(g_variant_dict_end(&args));
}

void web_eval(uint32_t vid, uint32_t world, uint32_t how, const uint8_t *script, size_t len, uint64_t request) {
    View *v = view_of(vid);
    if (!v) {
        push_str(WEB_EV_EVALUATED, vid, request, 0, 0, "the view is closed");
        return;
    }
    Eval *e = g_new(Eval, 1);
    *e = (Eval){vid, how, request};
    char *src = str_of(script, len);
    if (how != WEB_EVAL_ANSWER) {
        char *whole = how == WEB_EVAL_RUN ? g_strconcat(src, "\n;void 0", NULL)
                                          : g_strconcat("JSON.stringify(", src, "\n) ?? 'null'", NULL);
        webkit_web_view_evaluate_javascript(v->web, whole, -1, world_of(world), NULL, NULL, evaluated, e);
        g_free(whole);
    } else {
        GVariant *args = argument("__tmdr_src", src);
        webkit_web_view_call_async_javascript_function(
            v->web,
            "const v = await (0, eval)(__tmdr_src); const j = v === undefined ? undefined : JSON.stringify(v);"
            " return j === undefined ? 'null' : j;",
            -1, args, world_of(world), NULL, NULL, evaluated, e);
        g_variant_unref(args);
    }
    g_free(src);
}

void web_post(uint32_t vid, const uint8_t *events_json, size_t len) {
    View *v = view_of(vid);
    if (!v) return;
    char *src = g_strdup_printf("globalThis.__tmdr && __tmdr.dispatch(%.*s);void 0", (int)len, (const char *)events_json);
    webkit_web_view_evaluate_javascript(v->web, src, -1, NULL, NULL, NULL, NULL, NULL);
    g_free(src);
}

void web_insert_text(uint32_t vid, const uint8_t *text, size_t text_len) {
    View *v = view_of(vid);
    if (!v) return;
    char *s = str_of(text, text_len);
    GVariant *args = argument("s", s);
    webkit_web_view_call_async_javascript_function(v->web, "document.execCommand('insertText', false, s)", -1, args,
                                                   "tmdr", NULL, NULL, NULL, NULL);
    g_variant_unref(args);
    g_free(s);
}

// ------------------------------------------------------------------ input

static WPEModifiers modifiers_of(uint32_t mods) {
    WPEModifiers m = 0;
    if (mods & 1) m |= WPE_MODIFIER_KEYBOARD_SHIFT;
    if (mods & 2) m |= WPE_MODIFIER_KEYBOARD_ALT;
    if (mods & 4) m |= WPE_MODIFIER_KEYBOARD_CONTROL;
    if (mods & 8) m |= WPE_MODIFIER_KEYBOARD_META;
    return m;
}

static void send(View *v, WPEEvent *event) {
    wpe_view_event(v->pane, event);
    wpe_event_unref(event);
}

void web_pointer(uint32_t vid, const WebPointer *p) {
    static const guint buttons[] = {WPE_BUTTON_PRIMARY, WPE_BUTTON_MIDDLE, WPE_BUTTON_SECONDARY};
    static const WPEModifiers held[] = {WPE_MODIFIER_POINTER_BUTTON1, WPE_MODIFIER_POINTER_BUTTON2, WPE_MODIFIER_POINTER_BUTTON3};
    View *v = view_of(vid);
    if (!v) return;
    guint32 now = (guint32)web_now_ms();
    uint32_t b = p->button < 3 ? p->button : 0;
    WPEModifiers mods = modifiers_of(p->mods);
    WPEInputSource mouse = WPE_INPUT_SOURCE_MOUSE;
    switch (p->kind) {
    case WEB_POINTER_DOWN:
        send(v, wpe_event_pointer_button_new(WPE_EVENT_POINTER_DOWN, v->pane, mouse, now, mods | held[b], buttons[b], p->x, p->y, p->clicks));
        break;
    case WEB_POINTER_UP:
        send(v, wpe_event_pointer_button_new(WPE_EVENT_POINTER_UP, v->pane, mouse, now, mods, buttons[b], p->x, p->y, 0));
        break;
    case WEB_POINTER_LEAVE:
        send(v, wpe_event_pointer_move_new(WPE_EVENT_POINTER_LEAVE, v->pane, mouse, now, mods, -1, -1, 0, 0));
        break;
    default:
        if (p->kind == WEB_POINTER_DRAG) mods |= held[b];
        send(v, wpe_event_pointer_move_new(WPE_EVENT_POINTER_MOVE, v->pane, mouse, now, mods, p->x, p->y, 0, 0));
    }
}

// tmdr's neutral key codes (term/keys.rs in tmdr-core) for keys that are not a character.
static guint keyval_of(uint32_t code) {
    static const guint moves[] = {WPE_KEY_Insert, WPE_KEY_Delete, WPE_KEY_Left, WPE_KEY_Right, WPE_KEY_Up, WPE_KEY_Down,
                                  WPE_KEY_Page_Up, WPE_KEY_Page_Down, WPE_KEY_Home, WPE_KEY_End};
    switch (code) {
    case 13: return WPE_KEY_Return;
    case 9: return WPE_KEY_Tab;
    case 127: return WPE_KEY_BackSpace;
    case 27: return WPE_KEY_Escape;
    default: break;
    }
    if (code >= 57348 && code < 57348 + G_N_ELEMENTS(moves)) return moves[code - 57348];
    if (code >= 57364 && code < 57364 + 12) return WPE_KEY_F1 + (code - 57364);
    return wpe_unicode_to_keyval(code);
}

void web_key(uint32_t vid, const WebKey *k, const uint8_t *text, size_t text_len) {
    View *v = view_of(vid);
    if (!v) return;
    guint keyval = keyval_of(k->code);
    // Shift and the layout are already in the text.
    gunichar typed = text_len && k->code >= 32 && k->code != 127 && k->code < 57344 ? g_utf8_get_char_validated((const char *)text, (gssize)text_len) : 0;
    if (typed >= 32 && typed < 0x110000) keyval = wpe_unicode_to_keyval(typed);
    send(v, wpe_event_keyboard_new(k->kind == WEB_KEY_UP ? WPE_EVENT_KEYBOARD_KEY_UP : WPE_EVENT_KEYBOARD_KEY_DOWN, v->pane,
                                   WPE_INPUT_SOURCE_KEYBOARD, (guint32)web_now_ms(), modifiers_of(k->mods), 0, keyval));
}

// ------------------------------------------------------------------ frames

// Rows [y, y + h) from column x of the image as RGBA rows `w` pixels wide. WebKit's are BGRA, premultiplied. With a
// scale that is no whole number the image can be a pixel or two short of the pane: those repeat its last column.
static gboolean rgba_of(WebKitImage *image, size_t x, size_t y, size_t w, size_t h, uint8_t *rgba) {
    size_t have_w = (size_t)webkit_image_get_width(image), have_h = (size_t)webkit_image_get_height(image);
    size_t stride = webkit_image_get_stride(image);
    gsize len = 0;
    const uint8_t *from = g_bytes_get_data(webkit_image_as_bytes(image), &len);
    if (!from || x >= have_w || y + h > have_h || (y + h) * stride > len) return FALSE;
    size_t copy = MIN(w, have_w - x);
    for (size_t r = 0; r < h; r++) {
        const uint32_t *in = (const uint32_t *)(from + (y + r) * stride) + x;
        uint32_t *out = (uint32_t *)rgba + r * w;
        for (size_t c = 0; c < copy; c++) out[c] = (in[c] & 0xff00ff00u) | (in[c] >> 16 & 0xffu) | (in[c] & 0xffu) << 16;
        for (size_t c = copy; c < w; c++) out[c] = out[copy - 1];
    }
    return TRUE;
}

typedef struct {
    gboolean done;
    WebKitImage *image;
} Snapshot;

static void snapshot_taken(GObject *web, GAsyncResult *result, gpointer data) {
    Snapshot *s = data;
    s->image = webkit_web_view_get_snapshot_finish(WEBKIT_WEB_VIEW(web), result, NULL);
    s->done = TRUE;
}

int32_t web_snapshot(uint32_t vid, const WebRect *rect, uint8_t *rgba, size_t cap, WebFrameInfo *out) {
    View *v = view_of(vid);
    if (!v) return -1;
    double t0 = web_now_ms(), scale = wpe_toplevel_get_scale(v->top);
    // On the heap: an answer that comes after the time is up still writes to it.
    Snapshot *s = g_new0(Snapshot, 1);
    webkit_web_view_get_snapshot(v->web, WEBKIT_SNAPSHOT_REGION_VISIBLE, WEBKIT_SNAPSHOT_OPTIONS_INCLUDE_SELECTION_HIGHLIGHTING,
                                 NULL, snapshot_taken, s);
    if (!run_until(&s->done, 5000)) return -2;
    int32_t rc = -3;
    if (s->image) {
        size_t w = (size_t)webkit_image_get_width(s->image), h = (size_t)webkit_image_get_height(s->image), x = 0, y = 0;
        if (rect->w > 0) {
            x = (size_t)lround(rect->x * scale);
            y = (size_t)lround(rect->y * scale);
            w = (size_t)lround(rect->w * scale);
            h = MIN((size_t)lround(rect->h * scale), h - MIN(y, h));
        }
        if (out->px_w > 0) w = out->px_w;
        if (w * h * 4 > cap) rc = -5;
        else rc = rgba_of(s->image, x, y, w, h, rgba) ? 0 : -4;
        out->width = (uint32_t)w;
        out->height = (uint32_t)h;
        g_object_unref(s->image);
    }
    g_free(s);
    out->ms = web_now_ms() - t0;
    out->backing = scale;
    return rc;
}

// ---- snapshots taken elsewhere in the page (web_peek)

typedef struct {
    uint64_t request;
    uint32_t vid, skip, rows, x0, x1;
    double started, ms;
    int left;           // answers still to come: before, the snapshot, after
    char *before, *after, *error, *shm;
    gboolean shm_made;
    WebKitImage *image;
    size_t x, y, w;     // of the first row that counts
    uint8_t *rgba;      // the rows that count
    uint64_t *hashes;   // the whole rows', then the masked ones
} Peek;

static GThreadPool *peek_pool;
static gint peek_stopped;

static void peek_free(Peek *k) {
    g_clear_object(&k->image);
    g_free(k->before);
    g_free(k->after);
    g_free(k->error);
    g_free(k->shm);
    g_free(k->rgba);
    g_free(k->hashes);
    g_free(k);
}

static gboolean peek_say(gpointer data) {
    Peek *k = data;
    k->ms = web_now_ms() - k->started;
    if (k->error) {
        push_str(WEB_EV_PEEKED, k->vid, k->request, 0, 0, k->error);
        peek_free(k);
        return G_SOURCE_REMOVE;
    }
    char *json = g_strdup_printf("[%s,%s]", k->before, k->after);
    g_hash_table_insert(peeks, key(k->request), k);
    push_str(WEB_EV_PEEKED, k->vid, k->request, 1, k->shm_made, json);
    g_free(json);
    return G_SOURCE_REMOVE;
}

// On the pool's thread.
static void peek_pixels(gpointer data, gpointer unused) {
    (void)unused;
    Peek *k = data;
    if (g_atomic_int_get(&peek_stopped)) return;
    size_t bytes = k->w * k->rows * 4;
    k->rgba = g_try_malloc(bytes);
    if (!k->rows || !k->rgba || !rgba_of(k->image, k->x, k->y, k->w, k->rows, k->rgba)) {
        k->error = g_strdup("too few rows");
    } else {
        k->hashes = g_new0(uint64_t, (size_t)k->rows * 2);
        plat_row_hashes_split(k->rgba, bytes, (uint32_t)k->w, 0, k->x0, k->x1, k->hashes, k->rows, k->hashes + k->rows, k->rows);
        if (*k->shm) k->shm_made = plat_shm_put((const uint8_t *)k->shm, strlen(k->shm), k->rgba, bytes) == 0;
    }
    g_idle_add_full(G_PRIORITY_DEFAULT, peek_say, k, NULL);
}

static void peek_answered(Peek *k) {
    if (--k->left > 0) return;
    if (!k->error && !k->image) k->error = g_strdup("no snapshot");
    if (k->error) peek_say(k);
    else g_thread_pool_push(peek_pool, k, NULL);
}

static char *peek_value(GObject *web, GAsyncResult *result, Peek *k) {
    GError *error = NULL;
    JSCValue *value = webkit_web_view_evaluate_javascript_finish(WEBKIT_WEB_VIEW(web), result, &error);
    if (error) {
        if (!k->error) k->error = g_strdup(error->message);
        g_error_free(error);
    }
    char *json = json_of(value);
    if (value) g_object_unref(value);
    return json;
}

static void peek_before(GObject *web, GAsyncResult *result, gpointer data) {
    ((Peek *)data)->before = peek_value(web, result, data);
    peek_answered(data);
}

static void peek_after(GObject *web, GAsyncResult *result, gpointer data) {
    ((Peek *)data)->after = peek_value(web, result, data);
    peek_answered(data);
}

static void peek_snapshot(GObject *web, GAsyncResult *result, gpointer data) {
    ((Peek *)data)->image = webkit_web_view_get_snapshot_finish(WEBKIT_WEB_VIEW(web), result, NULL);
    peek_answered(data);
}

void web_peek(uint32_t vid, const WebRect *rect, uint32_t px_w, uint32_t skip, uint32_t rows, uint32_t x0,
              uint32_t x1, const uint8_t *before, size_t before_len, const uint8_t *after, size_t after_len, const uint8_t *shm, size_t shm_len,
              uint64_t request) {
    View *v = view_of(vid);
    if (!v) {
        push_str(WEB_EV_PEEKED, vid, request, 0, 0, "the view is closed");
        return;
    }
    if (!peek_pool) peek_pool = g_thread_pool_new(peek_pixels, NULL, 1, FALSE, NULL);
    double scale = wpe_toplevel_get_scale(v->top);
    Peek *k = g_new0(Peek, 1);
    *k = (Peek){.request = request, .vid = vid, .skip = skip, .rows = rows, .x0 = x0, .x1 = x1, .started = web_now_ms(), .left = 3};
    k->shm = str_of(shm, shm_len);
    k->x = (size_t)lround(rect->x * scale);
    k->y = (size_t)lround(rect->y * scale) + skip;
    k->w = px_w;
    webkit_web_view_evaluate_javascript(v->web, (const char *)before, (gssize)before_len, "tmdr", NULL, NULL, peek_before, k);
    webkit_web_view_get_snapshot(v->web, WEBKIT_SNAPSHOT_REGION_VISIBLE, WEBKIT_SNAPSHOT_OPTIONS_INCLUDE_SELECTION_HIGHLIGHTING,
                                 NULL, peek_snapshot, k);
    webkit_web_view_evaluate_javascript(v->web, (const char *)after, (gssize)after_len, "tmdr", NULL, NULL, peek_after, k);
}

int32_t web_peek_take(uint64_t request, uint64_t *hashes, size_t rows, uint64_t *masked, size_t masked_rows,
                      uint8_t *rgba, size_t cap, WebFrameInfo *out) {
    Peek *k = take(peeks, request);
    if (!k) return -1;
    size_t bytes = k->w * k->rows * 4;
    out->width = (uint32_t)k->w;
    out->height = k->rows;
    out->ms = k->ms;
    int32_t rc = -5;
    if (rows >= k->rows && masked_rows >= k->rows && (!cap || cap >= bytes)) {
        memcpy(hashes, k->hashes, k->rows * sizeof(uint64_t));
        memcpy(masked, k->hashes + k->rows, k->rows * sizeof(uint64_t));
        if (cap) memcpy(rgba, k->rgba, bytes);
        rc = 0;
    }
    peek_free(k);
    return rc;
}

void web_peek_stop(void) {
    g_atomic_int_set(&peek_stopped, 1);
    if (peek_pool) g_thread_pool_free(peek_pool, FALSE, TRUE);
    peek_pool = NULL;
}
