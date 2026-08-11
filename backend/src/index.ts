import { serve } from '@hono/node-server';
import { app } from './app.js';

// PORT=0 lets the OS choose a free port, which Rust reads off the line below.
// Rust picking the port itself would be a TOCTOU race: bind, close, spawn, and
// anything can take the port in the gap.
const port = Number(process.env.PORT ?? 0);

serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, (info) => {
    // Machine-readable and load-bearing: the parent parses this line, and
    // receiving it is the proof the listener is accepting connections.
    console.log(`FINDATA_PORT=${info.port}`);
});

// tauri-plugin-shell only kills tracked children on clean exit paths. A SIGKILL
// of the shell, a Rust panic, or a `tauri dev` hot-restart all orphan us, so we
// watch the parent ourselves. signal 0 tests existence without delivering.
const ppid = Number(process.env.FINDATA_PARENT_PID ?? 0);
if (ppid > 0) {
    setInterval(() => {
        try { process.kill(ppid, 0); } catch { process.exit(0); }
    }, 2000).unref();
}
