# Quick View Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a third tab kind that renders one time-synced pane per watchlist symbol, toggling between price candles and MarketCycle, with a click marker spanning all panes.

**Architecture:** One `lightweight-charts` chart with one pane per symbol — the shared time axis and the cross-pane marker are properties of the pane structure, not new sync code. Panes are created up front in symbol order and left at stretch factor 1 so they divide the height equally. Data comes from `GET /series`, which carries candles and MarketCycle in one response, so the Price/MC toggle refetches nothing.

**Tech Stack:** Vue 3 + TypeScript (strict, `noUnusedLocals`), lightweight-charts 5.2.0, vitest + jsdom, Rust/rusqlite, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-09-07-quick-view-tab-design.md` — read it before starting. Its §"Verified library behaviour" contains nine measured facts that invert the obvious implementation.

**Revision note:** this plan went through two adversarial review gates. Everything below marked "verified" was checked by running it — sqlite3 against a hand-built fixture, or lightweight-charts' unminified source. Several passages exist specifically because a plausible-looking earlier version of them was wrong. Do not "simplify" those without reading the reason attached.

## Global Constraints

- **Indentation: match the file you are editing.** This repo is mixed — some `lib/` files use literal tabs, most use 4 spaces. Do not reindent wholesale.
- **Do not run `git add -A`.** Review agents left probe files under `frontend/.claude/agent-memory/`. Stage explicit paths only.
- **Do not commit.** The user commits. Each task ends green and reviewable with a suggested message.
- **Run vitest as `./node_modules/.bin/vitest`, never `npx vitest`** — a shell hook silently rewrites `npx X` to `npm run X`.
- **After any `vue-tsc -b`, delete the `.js` twins** or later edits are silently inert: `find frontend/src -name '*.js' -print0 | xargs -0 -r rm -f && rm -f frontend/vite.config.js frontend/vite.config.d.ts`.
- TypeScript is `strict` with `noUnusedLocals` / `noUnusedParameters`.
- `CompareTf` is exactly `'1m' | '15m' | '1h' | '1d' | '7d' | '30d'`.
- **Timestamps: `/series` returns `t` in milliseconds; everything at or beyond the chart boundary is seconds.** Convert once, at the mapping site.
- **Verified signatures — use these, do not guess:**
  - `fetchSeries(symbol: string, date: string, tf: CompareTf, signal?: AbortSignal)` — `useApi.ts:126`
  - `buildTicker(symbol: string, strike: number, type: 'call'|'put', expiry: string)` — `lib/ticker.ts:2` (note argument order)
  - `parseTicker(ticker)` → `{ expiry: 'YYYY-MM-DD', type: 'call'|'put', strike: number } | null` — no `symbol` field today
  - `type Watchlist` is exported from **`composables/useDesktop.ts:7`**. `useWatchlists.ts` merely imports it and does **not** re-export it.
  - `WatchlistPanel` props: `currentSymbol: string` (**required**), `isActive: boolean`, `selectedIds: string[] | null`
  - `RefreshedAgo` props: `at: number | null`, `active: boolean`

---

### Task 1: Schema v4 — accept the third tab kind

**Files:** Modify `src-tauri/src/db.rs` — the constant at `:7`, a new step after the `current < 3` block, and the tests module.

**Interfaces:** Produces a `tabs` table whose CHECK accepts `'quickview'`. Nothing else works until this lands.

**Why this is task 1 and why it is dangerous.** `db.rs:43` early-returns on `current >= SCHEMA_VERSION`. Ship the DDL without bumping the constant and the step never runs on any existing database — while every existing test, which starts from a *fresh in-memory database at version 0*, stays green. That is the failure that cost this user his portfolio twice, in mirror image. The constant and the DDL land in the same commit; if they are ever split, **the constant goes first** (constant-first fails loudly and self-corrects; DDL-first is silent).

- [ ] **Step 1: Add the v3 fixture and the tests**

Append to the `tests` module. The fixture was diffed line-by-line against the live ladder at `db.rs:50-66` and `:76-80` and confirmed faithful — keep it that way.

```rust
/// A real v3 database: the v1 DDL plus the v2/v3 positions table, stamped at 3.
/// This is the ONLY fixture that reaches `migrate` with current == 3, which is
/// the path every installed database takes. Tests built on `mem()` start at
/// version 0 and cannot catch a SCHEMA_VERSION that was never bumped.
fn v3_db() -> rusqlite::Connection {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    configure(&conn).unwrap();
    conn.execute_batch(
        "CREATE TABLE tabs (
             id       TEXT PRIMARY KEY,
             kind     TEXT NOT NULL CHECK (kind IN ('replay','watchlist')),
             position INTEGER NOT NULL,
             state    TEXT NOT NULL
         );
         CREATE TABLE app_state (
             key   TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE watchlists (
             id         TEXT PRIMARY KEY,
             name       TEXT NOT NULL,
             symbols    TEXT NOT NULL,
             position   INTEGER NOT NULL,
             updated_at INTEGER NOT NULL DEFAULT (unixepoch())
         );
         CREATE TABLE IF NOT EXISTS positions (
             symbol     TEXT PRIMARY KEY,
             qty        REAL NOT NULL,
             updated_at INTEGER NOT NULL DEFAULT (unixepoch())
         );
         INSERT INTO tabs (id, kind, position, state)
              VALUES ('r1', 'replay', 0, '{\"symbol\":\"SPY\"}'),
                     ('w1', 'watchlist', 1, '{\"symbol\":\"QQQ\"}');",
    )
    .unwrap();
    conn.pragma_update(None, "user_version", 3).unwrap();
    conn
}

#[test]
fn v3_migrates_to_4_and_preserves_rows() {
    let conn = v3_db();
    migrate(&conn).unwrap();

    // The LITERAL 4, not SCHEMA_VERSION: asserting the constant would pass if
    // someone "fixed" a failure by moving the constant instead of the DDL.
    let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
    assert_eq!(v, 4);

    let rows: Vec<(String, String, i64, String)> = conn
        .prepare("SELECT id, kind, position, state FROM tabs ORDER BY position")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(
        rows,
        vec![
            ("r1".to_string(), "replay".to_string(), 0, "{\"symbol\":\"SPY\"}".to_string()),
            ("w1".to_string(), "watchlist".to_string(), 1, "{\"symbol\":\"QQQ\"}".to_string()),
        ]
    );

    for t in ["app_state", "watchlists", "positions"] {
        let n: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1",
                [t], |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1, "table {t} missing after v4");
    }
}

#[test]
fn v4_tabs_accepts_quickview_and_still_rejects_unknown() {
    let conn = v3_db();
    migrate(&conn).unwrap();

    conn.execute(
        "INSERT INTO tabs (id, kind, position, state) VALUES ('q1','quickview',2,'{}')",
        [],
    )
    .expect("quickview must be accepted after v4");

    // Anti-cheat: a rebuild that "works" by dropping the CHECK passes the
    // assertion above and fails this one.
    assert!(
        conn.execute(
            "INSERT INTO tabs (id, kind, position, state) VALUES ('x1','bogus',3,'{}')",
            [],
        )
        .is_err(),
        "CHECK constraint was dropped by the rebuild"
    );
}

/// Structural shape, asserted through PRAGMA table_info rather than the DDL text.
/// After ALTER TABLE ... RENAME, SQLite stores the schema QUOTED as
/// `CREATE TABLE "tabs"`, so any test grepping sqlite_master.sql fails for the
/// wrong reason. table_info covers column count, order, names, declared types,
/// every NOT NULL flag, the absence of defaults and the PK in one assertion.
#[test]
fn v4_tabs_keeps_its_structure_and_constraints() {
    let conn = v3_db();
    migrate(&conn).unwrap();

    let cols: Vec<(i64, String, String, i64, i64)> = conn
        .prepare("PRAGMA table_info(tabs)")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(5)?)))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(
        cols,
        vec![
            (0, "id".to_string(),       "TEXT".to_string(),    0, 1),
            (1, "kind".to_string(),     "TEXT".to_string(),    1, 0),
            (2, "position".to_string(), "INTEGER".to_string(), 1, 0),
            (3, "state".to_string(),    "TEXT".to_string(),    1, 0),
        ]
    );

    assert!(conn.execute("INSERT INTO tabs (id,kind,position,state) VALUES ('r1','replay',9,'{}')", []).is_err(),
            "duplicate id must still be rejected");
    assert!(conn.execute("INSERT INTO tabs (id,kind,position,state) VALUES ('n1','replay',9,NULL)", []).is_err(),
            "NULL state must still be rejected");
    assert!(conn.execute("INSERT INTO tabs (id,kind,position,state) VALUES ('n2','replay',NULL,'{}')", []).is_err(),
            "NULL position must still be rejected");
    // A CHECK that evaluates to NULL PASSES in SQLite (verified), so dropping
    // NOT NULL from `kind` would sail past the anti-cheat test above. A NULL
    // kind then makes tabs.rs's `r.get(1)` into String return InvalidColumnType,
    // tabs_list returns Err, and the whole workspace sits behind the fatal banner.
    assert!(conn.execute("INSERT INTO tabs (id,kind,position,state) VALUES ('n3',NULL,9,'{}')", []).is_err(),
            "NULL kind must be rejected");
    // Do NOT add a NULL-id assertion: PRIMARY KEY does not imply NOT NULL on a
    // rowid table (verified), so a faithful rebuild accepts a NULL id.
}
```

- [ ] **Step 2: Run the tests and check which fail**

Run: `cd src-tauri && cargo test db::tests`

Expected, precisely:
- `v3_migrates_to_4_and_preserves_rows` **FAILS** on `assert_eq!(v, 4)` — left `3`, right `4`.
- `v4_tabs_accepts_quickview_and_still_rejects_unknown` **FAILS** on the `.expect` with a CHECK constraint error.
- `v4_tabs_keeps_its_structure_and_constraints` **PASSES already**, by design — it is a regression guard, not a TDD red. Do not treat its passing as a signal to stop.

- [ ] **Step 3: Bump the constant**

`src-tauri/src/db.rs:7`: `pub const SCHEMA_VERSION: i64 = 4;`

- [ ] **Step 4: Add the v4 step**

Insert after the `if current < 3 { ... }` block, before `tx.commit()`. Verified by running it against the fixture above in sqlite3 3.45.3.

```rust
    if current < 4 {
        // SQLite cannot ALTER a CHECK, so a third tab kind means rebuilding the
        // table. Columns are named on BOTH sides of the INSERT: a bare SELECT *
        // silently misassigns if the column sets ever diverge.
        //
        // No BEGIN/COMMIT and no foreign_keys toggle: `migrate` is already inside
        // conn.unchecked_transaction() (db.rs:47), where an inner BEGIN errors
        // ("cannot start a transaction within a transaction") and PRAGMA
        // foreign_keys is a verified no-op. That is also why this rebuild and its
        // version stamp are atomic under SIGKILL for free — do NOT "harden" it
        // with explicit transaction control; that is what would break it.
        tx.execute_batch(
            "CREATE TABLE tabs_new (
                 id       TEXT PRIMARY KEY,
                 kind     TEXT NOT NULL CHECK (kind IN ('replay','watchlist','quickview')),
                 position INTEGER NOT NULL,
                 state    TEXT NOT NULL
             );
             INSERT INTO tabs_new (id, kind, position, state)
                  SELECT id, kind, position, state FROM tabs;
             DROP TABLE tabs;
             ALTER TABLE tabs_new RENAME TO tabs;",
        )?;
        tx.pragma_update(None, "user_version", 4)?;
    }
```

- [ ] **Step 5: Widen the existing unknown-kind test**

Read `db.rs:272-278` first and preserve its shape; it must still be able to fail. It should now accept all three kinds and reject a fourth string.

- [ ] **Step 6: Run the full Rust suite**

Run: `cd src-tauri && cargo test`
Expected: PASS, including `migrations_apply_from_empty` (which asserts `v == SCHEMA_VERSION` and goes red with a 4-vs-3 mismatch if only one half of Steps 3-4 landed).

- [ ] **Step 7: Hand back for commit** — `feat(db): schema v4 — accept the quickview tab kind`, staging `src-tauri/src/db.rs`

---

### Task 2: Tab-kind plumbing

**Files:** Modify `useDesktop.ts:5`, `useSettings.ts`, `useTabs.ts`; test `useTabs.test.ts`.

**Interfaces produced:**
- `type TabKind = 'replay' | 'watchlist' | 'quickview'`
- `interface QuickViewTabState { date: string; tf: CompareTf; mode: 'price'|'mc'; watchlistOpen: boolean; watchlistSelectedIds: string[]|null; chartRange?: ChartRange; markerTs?: number|null }`
- `QUICKVIEW_DEFAULTS`
- `patchState` accepting `Partial<QuickViewTabState>`

**Read `useTabs.test.ts` before writing any test.** That file statically imports **only** `vitest`; every other symbol arrives through `await fresh()`, which calls `vi.resetModules()` and dynamically imports `./useTabs`. Tests written with bare top-level identifiers throw `ReferenceError` — identically on the broken and the fixed build, so the TDD loop never closes. The snippets below follow the real idiom.

- [ ] **Step 1: Write the failing tests**

```ts
describe('quickview tab state', () => {
    beforeEach(() => localStorage.clear());

    it('creates a quickview tab from its own defaults, not the watchlist branch', async () => {
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        const id = await t.createTab('quickview');
        const tab = t.tabs.value.find((x) => x.id === id)!;
        expect(tab.kind).toBe('quickview');
        expect((tab.state as Record<string, unknown>).mode).toBe('price');
        expect((tab.state as Record<string, unknown>).symbol).toBeUndefined();
    });

    it('gives each quickview tab its own selection array', async () => {
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        const a = await t.createTab('quickview');
        const b = await t.createTab('quickview');
        const sa = t.tabs.value.find((x) => x.id === a)!.state as Record<string, unknown>;
        const sb = t.tabs.value.find((x) => x.id === b)!.state as Record<string, unknown>;
        expect(sa.watchlistSelectedIds).toEqual([]);
        expect(sa.watchlistSelectedIds).not.toBe(sb.watchlistSelectedIds);
    });

    it('normalises a null selection to [] on hydrate', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        await desktop.tabsCreate('a', 'quickview', JSON.stringify({ watchlistSelectedIds: null }));
        const t = useTabs();
        await t.init();
        expect((t.tabs.value[0].state as Record<string, unknown>).watchlistSelectedIds).toEqual([]);
    });

    it('normalises an unparseable blob to [] rather than all groups', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        await desktop.tabsCreate('a', 'quickview', 'not json');
        const t = useTabs();
        await t.init();
        expect((t.tabs.value[0].state as Record<string, unknown>).watchlistSelectedIds).toEqual([]);
    });

    it('drops unknown keys but keeps mode, markerTs and chartRange', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        await desktop.tabsCreate('a', 'quickview', JSON.stringify({
            mode: 'mc', markerTs: 123, chartRange: { from: 1, to: 2 }, bogus: 1,
        }));
        const t = useTabs();
        await t.init();
        const s = t.tabs.value[0].state as Record<string, unknown>;
        expect(s.mode).toBe('mc');
        expect(s.markerTs).toBe(123);
        expect(s.chartRange).toEqual({ from: 1, to: 2 });
        expect(s.bogus).toBeUndefined();
    });

    it('resets an invalid persisted timeframe', async () => {
        // The tf guard is gated on kind === 'watchlist' today; an unextended
        // gate lets a stale tf reach windowFor and 400 on every pane.
        const { useTabs } = await fresh();
        const { QUICKVIEW_DEFAULTS } = await import('./useSettings');
        const { desktop } = await import('./useDesktop');
        await desktop.tabsCreate('a', 'quickview', JSON.stringify({ tf: '5y' }));
        const t = useTabs();
        await t.init();
        expect((t.tabs.value[0].state as Record<string, unknown>).tf).toBe(QUICKVIEW_DEFAULTS.tf);
    });

    it('leaves a tab of an unrecognised kind untouched and does not rewrite it', async () => {
        // A tab written by a NEWER binary. Rewriting its kind to 'replay' would
        // merge REPLAY_DEFAULTS into the foreign blob and the repair-persist at
        // useTabs.ts:149-152 would write that mongrel back, destroying it.
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        const blob = JSON.stringify({ somethingNew: 42 });
        await desktop.tabsCreate('a', 'futurekind' as never, blob);
        const t = useTabs();
        await t.init();
        expect(t.tabs.value[0].kind).toBe('futurekind');
        const rows = await desktop.tabsList();
        expect(rows[0].state).toBe(blob);
    });

    it('titles quickview tabs by their selected groups', async () => {
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        const id = await t.createTab('quickview');
        const tab = t.tabs.value.find((x) => x.id === id)!;
        expect(t.title(tab)).toContain('Quick View');
    });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd frontend && ./node_modules/.bin/vitest run src/composables/useTabs.test.ts`
Expected: FAIL — `createTab('quickview')` returns `WATCHLIST_DEFAULTS`, so `mode` is `undefined` and `symbol` is `'SPY'`.

- [ ] **Step 3: Widen `TabKind`** — `useDesktop.ts:5`: `export type TabKind = 'replay' | 'watchlist' | 'quickview';`

- [ ] **Step 4: Add the state type and defaults**

Append to `useSettings.ts`. It already imports `todayISO` and `CompareTf` and defines `ChartRange`, so no new imports.

```ts
export interface QuickViewTabState {
    date: string;
    tf:   CompareTf;
    mode: 'price' | 'mc';
    watchlistOpen: boolean;
    watchlistSelectedIds: string[] | null;
    chartRange?: ChartRange;
    /** Clicked marker in SECONDS — matching ChartRange and MouseEventParams.time. */
    markerTs?: number | null;
}

/**
 * MUST STAY FLAT, like WATCHLIST_DEFAULTS: defaultsFor() shallow-spreads this,
 * so an array literal here would be shared by every tab in the session. `null`
 * is safe; createTab() assigns a fresh [] and hydrate() normalises null to [].
 */
export const QUICKVIEW_DEFAULTS: QuickViewTabState = {
    date: todayISO(),
    // '15m', not the watchlist tab's '1d': this tab answers "what is the market
    // doing now" across many names.
    tf:   '15m',
    mode: 'price',
    watchlistOpen: true,
    watchlistSelectedIds: null,
    markerTs: null,
};
```

- [ ] **Step 5: Extend `useTabs.ts`**

**5a — the union** (`:11`): `export type TabState = ReplayTabState | WatchlistTabState | QuickViewTabState;`

**5b — `defaultsFor`** (`:19-21`). `{ ...undefined }` is `{}`, so a bare lookup miss would yield a stateless tab with no error:

```ts
const DEFAULTS_BY_KIND: Partial<Record<TabKind, () => TabState>> = {
    replay:    () => ({ ...REPLAY_DEFAULTS }),
    watchlist: () => ({ ...WATCHLIST_DEFAULTS }),
    quickview: () => ({ ...QUICKVIEW_DEFAULTS }),
};

function defaultsFor(kind: TabKind): TabState {
    const make = DEFAULTS_BY_KIND[kind];
    if (!make) {
        console.error(`unknown tab kind ${kind}; falling back to replay defaults`);
        return { ...REPLAY_DEFAULTS };
    }
    return make();
}
```

**5c — the key allow-list** (beside `WATCHLIST_KEYS` at `:36`). Only `chartRange` is genuinely hand-added; `markerTs` already has a default and so appears in `Object.keys`:

```ts
/** Keys a quickview tab may persist. `chartRange` is hand-listed because it has
 *  no default — deriving the allow-list from the defaults alone would strip it
 *  on every load, so it would be written and never survive a restart. */
const QUICKVIEW_KEYS = new Set([...Object.keys(QUICKVIEW_DEFAULTS), 'chartRange']);
```

**5d — `hydrate`.** An unrecognised kind must be returned **untouched**: no defaults merge, no date clamp, no tf reset. Anything else makes the repair-persist at `:149-152` write a mongrel blob back over a newer binary's tab state, which is unrecoverable without a file backup.

```ts
export const KNOWN_KINDS = new Set<TabKind>(['replay', 'watchlist', 'quickview']);

function hydrate(kind: TabKind, raw: string): TabState {
    let parsed: Record<string, unknown> = {};
    try {
        const v = JSON.parse(raw);
        if (v && typeof v === 'object') parsed = v as Record<string, unknown>;
    } catch { /* keep the tab; see the existing comment */ }

    // A tab written by a NEWER binary. Hand it back exactly as stored — merging
    // defaults in would make the stringified state differ from what is on disk,
    // and the repair-persist below would then overwrite it.
    if (!KNOWN_KINDS.has(kind)) return parsed as TabState;

    if (kind === 'watchlist') {
        parsed = Object.fromEntries(Object.entries(parsed).filter(([k]) => WATCHLIST_KEYS.has(k)));
    } else if (kind === 'quickview') {
        parsed = Object.fromEntries(Object.entries(parsed).filter(([k]) => QUICKVIEW_KEYS.has(k)));
    }
    const state = { ...defaultsFor(kind), ...parsed } as TabState;

    const s = state as ReplayTabState & WatchlistTabState & QuickViewTabState;
    const max = maxAvailableDate();
    if (!s.date || s.date > max) s.date = max;

    if (kind === 'watchlist' && !isCompareTf(s.tf)) s.tf = WATCHLIST_DEFAULTS.tf;
    if (kind === 'quickview' && !isCompareTf(s.tf)) s.tf = QUICKVIEW_DEFAULTS.tf;
    if (kind === 'quickview' && !Array.isArray(s.watchlistSelectedIds)) {
        // null means "all groups" — 181 symbols, so 181 panes, for this user.
        s.watchlistSelectedIds = [];
    }
    return state;
}
```

**5e — guard the repair-persist.** At `:149-152`, where a row whose hydrated state differs from what was stored is written back, skip unrecognised kinds entirely:

```ts
        if (!KNOWN_KINDS.has(r.kind)) {
            console.error(`tab ${r.id} has unknown kind ${r.kind}; leaving it untouched`);
            continue;   // never write back a newer version's state
        }
```

**5f — `createTab`** (`:162-177`). Keep line 165's date assignment. The rollback must not persist a junk active id, and must not leave a blank window:

```ts
        const state = defaultsFor(kind);
        (state as ReplayTabState & WatchlistTabState & QuickViewTabState).date = maxAvailableDate();
        if (kind === 'watchlist' || kind === 'quickview') {
            (state as WatchlistTabState | QuickViewTabState).watchlistSelectedIds = [];
        }
        tabs.value = [...tabs.value, { id, kind, state }];
        setActive(id);
        try {
            await desktop.tabsCreate(id, kind, JSON.stringify(state));
        } catch (e) {
            // An active tab with no row accepts edits that go nowhere and
            // disappears on restart. Roll it back — but assign activeId directly
            // rather than calling setActive, which would persist '' to app_state.
            tabs.value = tabs.value.filter((t) => t.id !== id);
            const next = tabs.value[0]?.id ?? null;
            activeId.value = next;
            if (next) void desktop.appStateSet(ACTIVE_KEY, next).catch(() => {});
            throw e;
        }
        return id;
```

**5g — guard the two bootstrap calls.** `init()` (`:154-157`) and `closeTab()` (`:187-189`) call `createTab('replay')` unguarded, and `init()` has already set `status = 'ready'` at `:146`. With 5f's rollback, a rejected insert would now throw out of `onMounted` and render a blank window with no banner — reachable under `./local.sh --browser`, where the store is `localStorage` and throws `QuotaExceededError`. Wrap both:

```ts
        try {
            await createTab('replay');
        } catch (e) {
            console.error('could not create the default tab', e);
            status.value = 'error';   // shows the existing fatal banner
        }
```

**5h — `patchState`** (`:201`): add `& Partial<QuickViewTabState>` to the parameter type.

**5i — `title()`** (`:208-212`). Explicit per kind with a terminal fallback — the old `? :` chain would label an unrecognised kind as Quick View while the pane below says "created by a newer version". Group names come from the store; `useWatchlists` is a `createGlobalState` singleton and importing it here creates no cycle (it imports `useDesktop` and `useApi`, neither of which imports `useTabs`).

```ts
    function title(tab: Tab): string {
        if (tab.kind === 'replay')    return `▶ ${(tab.state as ReplayTabState).symbol}`;
        if (tab.kind === 'watchlist') return `☰ ${(tab.state as WatchlistTabState).symbol}`;
        if (tab.kind === 'quickview') {
            const ids = (tab.state as QuickViewTabState).watchlistSelectedIds;
            const names = useWatchlists().listsFor(ids).map((w) => w.name);
            if (names.length === 0) return '◫ Quick View';
            // Two tabs each watching one group must be distinguishable, which a
            // bare count is not.
            return names.length <= 2 ? `◫ ${names.join(', ')}` : `◫ ${names[0]} +${names.length - 1}`;
        }
        return `? ${tab.kind}`;
    }
```

- [ ] **Step 6: Run the tests** — `cd frontend && ./node_modules/.bin/vitest run src/composables/useTabs.test.ts`. Expected: PASS, including every pre-existing case.

- [ ] **Step 7: Typecheck, then delete the twins** — `./node_modules/.bin/vue-tsc -b`, then the `xargs rm` line from Global Constraints. If the widened three-way union makes the cast at `:56` error, widen the cast; never loosen it to `any`.

- [ ] **Step 8: Hand back for commit** — `feat(tabs): quickview tab kind, state and hydration`

---

### Task 3: Pane ordering

**Files:** Create `frontend/src/lib/paneOrder.ts` and `frontend/src/lib/paneOrder.test.ts`.

**Interfaces:** Consumes `Watchlist` from **`../composables/useDesktop`** (not `useWatchlists`, which only imports it). Produces `paneOrder(lists: Watchlist[]): string[]`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from 'vitest';
import { paneOrder } from './paneOrder';

const wl = (id: string, symbols: string[]) => ({ id, name: id, symbols });

describe('paneOrder', () => {
    it('keeps group order, then symbol order within each group', () => {
        expect(paneOrder([wl('a', ['SPY', 'QQQ']), wl('b', ['IWM'])])).toEqual(['SPY', 'QQQ', 'IWM']);
    });
    it('collapses a duplicate to its FIRST occurrence', () => {
        expect(paneOrder([wl('a', ['SPY', 'QQQ']), wl('b', ['QQQ', 'IWM'])])).toEqual(['SPY', 'QQQ', 'IWM']);
    });
    it('is stable when a later group is added', () => {
        const before = paneOrder([wl('a', ['SPY', 'QQQ'])]);
        const after = paneOrder([wl('a', ['SPY', 'QQQ']), wl('b', ['IWM'])]);
        expect(after.slice(0, before.length)).toEqual(before);
    });
    it('returns an empty list for no groups and for empty groups', () => {
        expect(paneOrder([])).toEqual([]);
        expect(paneOrder([wl('a', [])])).toEqual([]);
    });
});
```

- [ ] **Step 2: Run to verify it fails** — `./node_modules/.bin/vitest run src/lib/paneOrder.test.ts`. Expected: module not found.

- [ ] **Step 3: Implement**

```ts
import type { Watchlist } from '../composables/useDesktop';

/**
 * Pane order for Quick View: groups in selection order, symbols in group order,
 * duplicates collapsed to their first occurrence. Stability matters — the user
 * learns where a name sits in the column, so adding a group must not renumber
 * the panes above it.
 */
export function paneOrder(lists: Watchlist[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const l of lists) {
        for (const s of l.symbols) {
            if (seen.has(s)) continue;
            seen.add(s);
            out.push(s);
        }
    }
    return out;
}
```

- [ ] **Step 4: Run the test** — expected PASS (4 tests).

- [ ] **Step 5: Typecheck.** `./node_modules/.bin/vue-tsc -b`, then delete the twins. **This step is not optional:** esbuild strips `import type` without resolving it, so vitest passes even when the module path is wrong, and the error would otherwise surface three tasks later in a file you are not editing.

- [ ] **Step 6: Hand back for commit** — `feat(lib): pane ordering for the quick view grid`

---

### Task 4: Shared candle palette and the readable contract formatter

**Files:** Create `lib/chartColors.ts` and `lib/ticker.test.ts`; modify `CompareChart.vue:93-96` and `lib/ticker.ts`.

- [ ] **Step 1: Write the failing tests**

Note the argument order: `buildTicker(symbol, strike, type, expiry)`.

```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildTicker, parseTicker, formatContract } from './ticker';

afterEach(() => vi.useRealTimers());

describe('parseTicker', () => {
    it('returns the underlying symbol alongside strike, type and expiry', () => {
        expect(parseTicker(buildTicker('SPY', 600, 'call', '2026-12-19')))
            .toMatchObject({ symbol: 'SPY', type: 'call', strike: 600, expiry: '2026-12-19' });
    });
});

describe('formatContract', () => {
    it('renders a same-year contract without the year', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-07T12:00:00Z'));
        expect(formatContract(buildTicker('SPY', 600, 'call', '2026-12-19'))).toBe('SPY 600C 19 Dec');
    });
    it('appends the year when the expiry is not in the current year', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-07T12:00:00Z'));
        expect(formatContract(buildTicker('SPY', 550, 'put', '2027-01-15'))).toBe('SPY 550P 15 Jan 2027');
    });
    it('keeps a fractional strike readable', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-07T12:00:00Z'));
        expect(formatContract(buildTicker('SPY', 600.5, 'call', '2026-12-19'))).toBe('SPY 600.5C 19 Dec');
    });
    it('returns the raw string unchanged when it is not a valid OCC ticker', () => {
        expect(formatContract('NOT-A-TICKER')).toBe('NOT-A-TICKER');
    });
});
```

- [ ] **Step 2: Run to verify they fail** — `formatContract` is not exported; `parseTicker` has no `symbol`.

- [ ] **Step 3: Extract the candle palette**

Create `lib/chartColors.ts` holding the object at `CompareChart.vue:93-96` copied **verbatim** — same keys, same hex values. Then delete the local const in `CompareChart.vue` and import it. Change nothing else in that file in this task.

- [ ] **Step 4: Add `symbol` to `parseTicker`, then the formatter**

`parseTicker` already captures the underlying as `m[1]` and drops it. Add `symbol: m[1]` to the returned object and widen the return type — purely additive.

```ts
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

/**
 * Human-readable contract for a pane badge: `SPY 600C 19 Dec`. The year is
 * appended only when it is not the current one — option aggregates reach two
 * years back and the reference chain five, so a bare day+month is ambiguous.
 * Returns the input unchanged when it does not parse, so a badge never says
 * "undefined".
 */
export function formatContract(occ: string): string {
    const p = parseTicker(occ);
    if (!p) return occ;
    const d = new Date(`${p.expiry}T00:00:00Z`);
    const suffix = d.getUTCFullYear() === new Date().getUTCFullYear() ? '' : ` ${d.getUTCFullYear()}`;
    return `${p.symbol} ${p.strike}${p.type === 'call' ? 'C' : 'P'} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${suffix}`;
}
```

- [ ] **Step 5: Run the tests and the full suite** — `./node_modules/.bin/vitest run src/lib/ticker.test.ts && ./node_modules/.bin/vitest run`. The `CompareChart` import change must break nothing.

- [ ] **Step 6: Hand back for commit** — `refactor(lib): share the candle palette, add a readable contract formatter`

---

### Task 5: `useQuickView`

**Files:** Create `composables/useQuickView.ts` and `composables/useQuickView.test.ts`.

**Interfaces produced:**

```ts
export type PaneStatus = 'loading' | 'ok' | 'error';
export interface PaneData {
    symbol: string;
    status: PaneStatus;
    bars: Bar[];
    mc: McPoint[];
    truncated: boolean;
    error: string | null;
    /** Per-pane stamp. The top bar reports the OLDEST, not the newest. */
    fetchedAt: number | null;
}
export function useQuickView(
    getState:   () => QuickViewTabState,
    getSymbols: () => string[],
    getActive:  () => boolean,
    fetcher?:   typeof fetchSeries,
): {
    panes:       ComputedRef<PaneData[]>;   // in getSymbols() order
    loading:     Ref<boolean>;
    failedCount: ComputedRef<number>;
    oldestFetchAt: ComputedRef<number | null>;
    reload:      (which: 'failed' | 'all') => Promise<void>;
};
```

**Read `useCompare.ts` in full first** — it is the reference for the seq guards, abort controllers, `isActive` suspension and dirty-flag catch-up, and `useCompare.test.ts:102` / `:127-142` are the reference tests.

**Four requirements that are easy to get wrong:**

1. **The fetch watcher keys on `[state.date, state.tf]` ONLY.** `getState()` also carries `markerTs` (patched on every click) and `chartRange` (patched on every pan). A `watch(getState, ...)` would refetch every symbol on every marker click.
2. **Membership is incremental**, and survivors keep their data. Fetch `added`, delete `removed`, leave the rest alone — do not clear the map.
3. **`PaneData` object identities are stable.** Replace only the changed entry. The chart diffs per pane; if every arrival replaces every entry, the initial load does N² `setData` calls across ~80 canvases.
4. **`fetchedAt` is per pane.** A "fetch pass" is often one symbol now, so a single `lastFetchAt` would reset to "just now" over nineteen hour-old panes — the same lie `useWatchlists` documents and guards against, and here the stamp is the only thing standing in for auto-refresh.

Also specify: the **initial** load is not debounced (only membership changes are); `loading` is true whenever any pane is in flight; `reload` aborts in-flight work **and discards queued-but-unstarted pool entries** before restarting.

- [ ] **Step 1: Write the failing tests**

The harness state is a `ref` so date/tf can actually change — a non-reactive `() => ({ ...DEFAULTS })` makes the watcher untestable and silently converts the abort test into a `reload` test.

```ts
import { describe, it, expect, vi } from 'vitest';
import { ref, nextTick } from 'vue';
import { useQuickView } from './useQuickView';
import { QUICKVIEW_DEFAULTS } from './useSettings';

const ok = () => ({ bars: [{ t: 1000, o: 1, h: 2, l: 0, c: 1, v: 10 }], mc: [{ t: 1000, v: 50 }], truncated: false });

function harness(symbols: string[], fetcher: ReturnType<typeof vi.fn>) {
    const st = ref({ ...QUICKVIEW_DEFAULTS });
    const syms = ref(symbols);
    const active = ref(true);
    const qv = useQuickView(() => st.value, () => syms.value, () => active.value, fetcher as never);
    return { qv, st, syms, active };
}

describe('useQuickView', () => {
    it('keeps two instances independent and neither stuck loading', async () => {
        const slow = vi.fn().mockImplementation(() => new Promise((r) => setTimeout(() => r(ok()), 10)));
        const a = harness(['SPY'], slow);
        const b = harness(['QQQ'], slow);
        await vi.waitFor(() => {
            expect(a.qv.loading.value).toBe(false);
            expect(b.qv.loading.value).toBe(false);
        });
        expect(a.qv.panes.value[0].status).toBe('ok');
        expect(b.qv.panes.value[0].status).toBe('ok');
    });

    it('aborts superseded requests when the timeframe changes rapidly', async () => {
        const signals: AbortSignal[] = [];
        const f = vi.fn().mockImplementation((_s, _d, _tf, signal: AbortSignal) => {
            signals.push(signal);
            return new Promise((r) => setTimeout(() => r(ok()), 50));
        });
        const h = harness(['SPY'], f);
        await nextTick();
        h.st.value = { ...h.st.value, tf: '1h' };
        await nextTick();
        h.st.value = { ...h.st.value, tf: '1d' };
        await vi.waitFor(() => expect(signals.length).toBeGreaterThan(1));
        expect(signals[0].aborted).toBe(true);
    });

    it('does NOT refetch when only the marker moves', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        f.mockClear();
        h.st.value = { ...h.st.value, markerTs: 12345 };
        h.st.value = { ...h.st.value, chartRange: { from: 1, to: 2 } as never };
        await new Promise((r) => setTimeout(r, 700));
        expect(f).not.toHaveBeenCalled();
    });

    it('leaves the other panes ok when one symbol fails', async () => {
        const f = vi.fn().mockImplementation((s: string) =>
            s === 'QQQ' ? Promise.reject(new Error('502')) : Promise.resolve(ok()));
        const h = harness(['SPY', 'QQQ', 'IWM'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        expect(Object.fromEntries(h.qv.panes.value.map((p) => [p.symbol, p.status])))
            .toEqual({ SPY: 'ok', QQQ: 'error', IWM: 'ok' });
        expect(h.qv.failedCount.value).toBe(1);
    });

    it('fetches ONLY the added symbol and leaves the survivors intact', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        f.mockClear();

        h.syms.value = ['SPY', 'QQQ', 'AMD'];
        // Poll the assertion itself — the membership watcher is debounced 500ms,
        // so waiting on `loading` or on panes.length resolves at ~0ms and would
        // assert before the fetch is ever issued.
        await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1), { timeout: 3000 });
        expect(f.mock.calls[0][0]).toBe('AMD');

        // The property that actually matters: an implementation that clears the
        // map and refetches only `added` passes the call-count assertion while
        // leaving every survivor blank forever.
        const others = h.qv.panes.value.filter((p) => p.symbol !== 'AMD');
        expect(others.every((p) => p.status === 'ok' && p.bars.length > 0)).toBe(true);
    });

    it('drops a removed symbol without refetching the survivor', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        f.mockClear();

        h.syms.value = ['SPY'];
        // Settle PAST the 500ms debounce before asserting no refetch, or a
        // wholesale-refetch implementation passes this test.
        await new Promise((r) => setTimeout(r, 900));
        expect(h.qv.panes.value.map((p) => p.symbol)).toEqual(['SPY']);
        expect(f).not.toHaveBeenCalled();
        expect(h.qv.panes.value[0].status).toBe('ok');
        expect(h.qv.panes.value[0].bars.length).toBeGreaterThan(0);
    });

    it('never has more than six requests in flight', async () => {
        let inFlight = 0, peak = 0;
        const f = vi.fn().mockImplementation(() => {
            inFlight += 1; peak = Math.max(peak, inFlight);
            return new Promise((r) => setTimeout(() => { inFlight -= 1; r(ok()); }, 5));
        });
        const h = harness(Array.from({ length: 20 }, (_, i) => `S${i}`), f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false), { timeout: 5000 });
        expect(peak).toBeLessThanOrEqual(6);
    });

    it('reload("failed") refetches only the failed panes', async () => {
        let failQQQ = true;
        const f = vi.fn().mockImplementation((s: string) =>
            s === 'QQQ' && failQQQ ? Promise.reject(new Error('502')) : Promise.resolve(ok()));
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        f.mockClear();
        failQQQ = false;

        await h.qv.reload('failed');
        await vi.waitFor(() => expect(h.qv.panes.value.every((p) => p.status === 'ok')).toBe(true));
        expect(f).toHaveBeenCalledTimes(1);
        expect(f.mock.calls[0][0]).toBe('QQQ');
    });

    it('reports the OLDEST pane stamp, not the newest', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        const before = h.qv.oldestFetchAt.value!;
        await new Promise((r) => setTimeout(r, 30));
        h.qv.panes.value[0].status = 'error';           // force one pane failed
        await h.qv.reload('failed');
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        // SPY refetched, QQQ did not — the stamp must still reflect QQQ.
        expect(h.qv.oldestFetchAt.value).toBe(before);
    });

    it('does not fetch while inactive, and catches up on reactivation', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const st = ref({ ...QUICKVIEW_DEFAULTS });
        const active = ref(false);
        const qv = useQuickView(() => st.value, () => ['SPY'], () => active.value, f as never);
        await nextTick();
        expect(f).not.toHaveBeenCalled();
        active.value = true;
        await vi.waitFor(() => expect(f).toHaveBeenCalled());
        void qv;
    });
});
```

- [ ] **Step 2: Run to verify they fail** — module not found.

- [ ] **Step 3: Implement**, honouring the four requirements above plus the `useCompare` discipline (per-instance guards inside the factory, abort per generation, `isActive` suspension with dirty catch-up, pool of 6).

- [ ] **Step 4: Run the tests** — expected PASS (10 tests).

- [ ] **Step 5: Hand back for commit** — `feat(quickview): per-symbol series composable with incremental membership`

---

### Task 6: `QuickViewChart.vue`

**Files:** Create `frontend/src/components/QuickViewChart.vue`.

**Props:** `panes: PaneData[]`, `mode: 'price'|'mc'`, `range?: ChartRange`, `markerTs?: number|null`, `isActive: boolean`.
**Emits:** `update:range`, `update:markerTs`, and `pane-height` (number) — the density readout in the top bar has no other way to learn the pane height, and deriving it from `window.innerHeight` is wrong the moment the header wraps.

**This task has no automated test.** Task 10's checklist is its only gate, which is why the construction order below is not negotiable — every line prevents a specific silent defect measured in the library's source.

- [ ] **Step 1: Create the chart and its panes, in this order**

Copy `CompareChart.vue`'s `makeChart()` options (`:294`+) verbatim, and add `layout: { panes: { enableResize: false } }`. The default is `true`, and the separator handle is a 9px div at `z-index: 50` straddling 4px into each neighbouring pane — at 42px panes that swallows ~21% of every pane's clicks and a stray drag permanently rewrites the stretch factors.

```ts
// createChart already made pane 0 (addDefaultPane defaults true), so N symbols
// need N-1 more. `true` is preserveEmptyPane: without it a pane holding no data
// source is culled, so a loading or failed pane would vanish and shift every
// pane below it — and per the clamp below, the eventual re-add lands wrong.
for (let i = 1; i < props.panes.length; i += 1) chart.addPane(true);

for (const p of chart.panes()) {
    // NOT setHeight(): it no-ops at N<2, clamps against MIN_PANE_HEIGHT=30 and
    // goes NEGATIVE once the pane area drops below 30*(N-1) (reachable at 20
    // panes on a 1366x768 screen), redistributes deltas so a loop never
    // converges, and reads heights that are still 0 in the same tick.
    p.setStretchFactor(1);      // pane 0 ships at factor 2 — it must be set too
    p.setPreserveEmptyPane(true); // addPane(true) does NOT cover pane 0
}
```

Pane 0 is the one that matters most here: it is the pane the ctor created, it is unprotected by default, and the first symbol failing is an ordinary event given the upstream's burst 502s.

- [ ] **Step 2: Mount the series**

`addSeries(..., paneIndex)` **silently clamps** an out-of-range index (`Math.min(panes.length, index)`), so all panes must already exist (Step 1) before any series is added — otherwise out-of-order arrival puts candles under the wrong symbol's badge with no error.

Price mode: one candlestick series per pane, `CANDLE_COLORS` from `lib/chartColors.ts`. MC mode: one line series per pane, `gradientColor` from `lib/mcColor.ts`, mapped straight from `McPoint[]` with **no join** — a line series bridges gaps natively, which is what `CompareChart`'s MC pane already relies on.

**Always create the MC series, even with `[]` data.** A pane with no series holds no data source and becomes cull-eligible, and the pinned 0..100 scale plus the 20/50/80 level lines render from the series regardless — so an empty pane reads as "no MC here" rather than as broken.

`scaleMargins` is a **price-scale** option, not a series option: `series.priceScale().applyOptions({ scaleMargins })`. In a series options object it silently does nothing and `noUnusedLocals` will not catch it. Use `{ top: 0.07, bottom: 0.05 }` in price mode and `{ top: 0.02, bottom: 0.02 }` in MC mode, where the range is pinned 0..100 and cannot overflow. Do not touch the margins on the replay or watchlist panes.

Convert once here: `time: Math.floor(p.t / 1000) as UTCTimestamp`.

- [ ] **Step 3: Apply data by diffing per pane**

`props.panes` gets a new array identity on every arrival. Re-applying every series each time is N² `setData` calls across ~80 canvases during the initial load. Hold the last applied `PaneData` per index and call `setData` only where the identity changed — Task 5 guarantees stable identities for untouched panes.

- [ ] **Step 4: Mode switch — add before remove, per pane**

Add the new series to pane *i*, then remove the old one. Never remove first: `_cleanupIfPaneIsEmpty` fires from `removeSeries`, so a momentarily empty pane is culled, every later pane shifts index, and the re-add lands wrong.

Do **not** use `chart.remove()` + `createChart()` the way `CompareChart.rebuild()` does — 20 panes is ~80 canvases and ~64MB of backing store at dpr 2, and a full rebuild pays that twice per toggle.

Preserve the visible **time** range. MC is NaN-stripped and starts later than the candles, by a different amount per symbol, so:

```ts
// Refit only when NO pane has MC in range. `some(p => !hasMcInRange(p))` would
// refit whenever one thin name lacks MC, throwing the user's zoom away on
// nearly every toggle at 20 symbols.
if (!props.panes.some(hasMcInRange)) chart.timeScale().fitContent();
```

- [ ] **Step 5: Badges**

An absolutely-positioned span per pane inside `.wrapper`, beside the `.vline` — **not** `createTextWatermark` (it renders at `zOrder: 'bottom'`, so candles draw straight through it) and **not** `pane.getHTMLElement()` (it returns the `<tr>` row element holding three `<td>`s; a span appended there lands after the price-axis cell, and `position: relative` on a `display: table-row` is not a reliable containing block).

Offsets, verified: `top(i) = Σ_{k<i} (chart.paneSize(k).height + 1)`, where the `1` is `SeparatorConstants.SeparatorHeight`; `left = 4`. `paneSize(i)` returns the pane's plot size excluding both axes, which is the right basis. Recompute in `remeasure()` and on every pane-count change.

Text is the symbol, or `SYM · loading` / `SYM · failed` / `SYM · partial` (`partial` for `truncated` **only** — an MC warmup is normal and must not be badged partial). Bind `:title="pane.error"` so hovering a failed pane shows the upstream message.

- [ ] **Step 6: The marker**

Copy the `.vline` overlay from `CompareChart.vue:437-447` and its CSS at `:466-488`. It spans the full chart height, so it crosses every pane for free.

It **must** carry the guard from `CompareChart.vue:162-171` — `timeToCoordinate` extrapolates past the visible range rather than returning null (2717px on a 1140px chart, per that comment) — so drop the line when `x === null || x < 0 || x > width`.

`subscribeClick` emits `update:markerTs` **only when `param.time` is defined**; it is `undefined` outside the data range, which is easy to hit in a short pane's right-edge padding. Emit seconds.

On mount, restore the **range first, then the marker** — the marker's visibility test depends on an established range.

- [ ] **Step 7: Membership changes**

When `props.panes` changes length, rebuild the pane set rather than trying to patch it: `_addPane` always appends, so a symbol added to the first group cannot be inserted into the middle without walking it up with `moveTo`. A teardown is acceptable **here** (it is forbidden only for the mode switch, which must stay instant); membership changes are debounced 500 ms and already involve a fetch. After any rebuild, re-run Step 1's stretch/preserve loop and Step 5's offsets.

- [ ] **Step 8: Sizing**

Copy `remeasure()` (`:406-416`), the ResizeObserver (`:428-433`) and the `.chart { min-width: 0 }` rule with its comment (`:456-464`). Emit `pane-height` from `remeasure()`.

`remeasure()` early-returns when width and height are unchanged, so a **symbol-count change with no size change skips it** — re-apply stretch factors and badge offsets explicitly on pane-count change, not via the observer.

- [ ] **Step 9: Typecheck** — `vue-tsc -b`, delete the twins.

- [ ] **Step 10: Hand back for commit** — `feat(quickview): one-pane-per-symbol chart`

---

### Task 7: `QuickViewTopBar.vue` and `QuickViewTab.vue`

**Files:** Create both; modify `WatchlistPanel.vue` (one additive prop).

**`QuickViewTopBar` interface** — declared here so it is not invented:

```ts
defineProps<{
    date: string; tf: CompareTf; mode: 'price' | 'mc';
    symbolCount: number; paneHeight: number | null;
    failedCount: number; oldestFetchAt: number | null;
    markerTs: number | null; isActive: boolean; watchlistOpen: boolean;
}>();
defineEmits<{
    'update:date': [string]; 'update:tf': [CompareTf]; 'update:mode': ['price' | 'mc'];
    'update:watchlistOpen': [boolean]; 'clear-marker': []; reload: ['failed' | 'all'];
}>();
```

`CompareTopBar` cannot be reused — it is typed to `WatchlistTabState`, declares ten watchlist-specific emits, and hard-renders a symbol input, an Index/Portfolio control and five pane toggles.

- [ ] **Step 1: Add `selectable` to `WatchlistPanel`**

Optional, default `true`. This lands **here**, not in Task 8, because Task 7 is its only consumer and Task 7's own typecheck would otherwise fail on an unknown prop.

When false, suppress the row's `:title` tooltip, the `select-symbol` emit, the `.active` highlight **and the affordances** — `.row { cursor: pointer }`, `.row:hover` background and `.row:hover .sym` accent colour. The hand cursor and the hover highlight *are* the affordance; removing only the tooltip leaves the dead click intact.

Gate **only** the row-level select. The `×` remove button and the qty chip are `@click.stop` and must keep working — disabling the whole row body would silently remove qty editing from this tab.

- [ ] **Step 2: Build the top bar**

Controls: `DateField` (bounded by `minAvailableDate()` / `maxAvailableDate()` — **not** `<input type="date">`, which has a WebKitGTK pointer-grab bug), the tf row over `COMPARE_TFS`, a Price/MC toggle, a Watch button. Copy `CompareTopBar`'s markup idiom and classes.

Right-aligned status slot, in this order — and note it is the first thing to drop when the header wraps:

- **Density readout:** `N symbols · ~Hpx per pane` from the `paneHeight` prop. Warn **below 90px in price mode** and **below 60px in MC** — pixel rules, not a pane count: a count tuned for a 1000px window flags nothing on the 768p laptop where 20 panes are ~27.6px. Wording: "panes are too small to read — select fewer symbols" (the user may have a single 33-name group selected, so "deselect a group" is not always actionable).
- **Reload:** the button reads `Reload 4 failed` when `failedCount > 0` and `Reload all` otherwise, with a small visible `all` beside it in the failed case. Do not hide "all" behind a modifier key — an undiscoverable modifier is the same defect as an undiscoverable Escape.
- **As-of stamp:** `<RefreshedAgo :at="oldestFetchAt" :active="isActive" />`. Reuse that component — it owns its own 1 s clock and stops ticking when its tab goes inactive, and hand-rolling a second one re-incurs the re-render cost its comment documents.
- **Marker chip:** `14:32 ET ×`, formatted with `etFormatTf(ts, tf)` — `toLocaleTimeString` would print browser-local time next to an ET axis. Clicking `×` emits `clear-marker`.

- [ ] **Step 3: Build the tab shell**

Follow `WatchlistTab.vue`'s structure: column flex, `.main` as a row of `.chart-col` (flex 1, `min-width: 0`) and the sidebar. Mount `WatchlistPanel` with `:selectable="false"`, `:current-symbol="''"` (it is a **required** prop) and the usual `:selected-ids` / `@update:selectedIds` wiring.

**Do not copy `WatchlistTab.vue`'s `@media (max-width: 1023px)` rule.** It turns `.main` into a scrolling column and gives the chart `height: 45vh`, which quietly breaks the locked no-scroll decision below 1024px. Panes just get smaller instead.

```ts
const memberSymbols = computed(() =>
    paneOrder(watchlists.listsFor(settings.value.watchlistSelectedIds)));
```

Membership ignores `ui.collapsed` — collapsing a group must not remove its panes. Lazy first load on activation, as `WatchlistTab.vue:78-84`.

- [ ] **Step 4: Own the marker-drop rule**

Neither the chart nor the composable can do this: the chart has no state and the composable has no marker. **`QuickViewTab` watches `(date, tf)` and, once no pane is `loading`, clears `markerTs` if it falls outside the union of `[bars[0].t, bars.at(-1).t]` across all `ok` panes.** Without this the line is clamped away but the chip still reads `14:32 ET ×` over an invisible marker.

- [ ] **Step 5: Escape handling**

Register the window listener **on activation and remove it on deactivation**, via a `watch(() => props.isActive, ..., { immediate: true })` — the same pattern `WatchlistPanel` uses for `registerConsumer`. Under `v-show` every Quick View tab stays mounted, so a permanent window listener would clear the marker in every open Quick View tab at once.

Skip editable targets by copying `App.vue`'s `isEditableTarget` guard: `WatchlistPanel`'s qty editor binds `@keydown.esc` **without** stopping propagation, so a bubble-phase listener would cancel a qty edit and clear the marker in one press.

- [ ] **Step 6: Empty state**

No group selected, or selected groups hold no symbols → render no chart and one line: "select a watchlist group in the panel to the right". **Keep `WatchlistPanel`'s own empty text as well** — the two are not duplicates (the panel's says how to use the dropdown, this one says why the chart is empty) and suppressing it would need a second prop on that component, which Task 1's boundary rules out.

- [ ] **Step 7: Typecheck** — `vue-tsc -b`, delete the twins.

- [ ] **Step 8: Hand back for commit** — `feat(quickview): tab shell and top bar`

---

### Task 8: Wire the tab into the shell

**Files:** Modify `frontend/src/App.vue`.

- [ ] **Step 1: Replace the render switch**

`App.vue:101-115` is a `v-if` / `v-else` pair, so an unrecognised kind renders as a `WatchlistTab` with a state blob of the wrong shape. Make it explicit per kind with **no `v-else`**, and render a one-line "this tab was created by a newer version of the app" notice for anything unrecognised. Task 2's `hydrate` deliberately leaves such a tab's state untouched, so this branch is genuinely reachable and is the only thing that tells the user what happened.

- [ ] **Step 2: Check the two kind-gated handlers**

`App.vue:23-43` (`onKeyDown`) early-returns for non-replay tabs — correct, leave it. `App.vue:47-54` (`onClose`, the open-trade confirm) is replay-only — confirm a Quick View tab closes with no spurious prompt.

- [ ] **Step 3: Typecheck and run the suite** — `vue-tsc -b && ./node_modules/.bin/vitest run`, delete the twins.

- [ ] **Step 4: Hand back for commit** — `feat(app): render the quickview tab kind explicitly`

---

### Task 9: The `+` menu entry — last

**Files:** Modify `frontend/src/components/TabBar.vue:31-37`.

**Must land after Tasks 1 and 8.** `TabBar` emitting `create: 'quickview'` against a v3 table hits the CHECK constraint.

- [ ] **Step 1:** Add a `◫ Quick View` button beside `▶ Replay` and `☰ Watchlist`, following the existing markup exactly.
- [ ] **Step 2:** Run `./local.sh`; the `+` menu offers three kinds and a Quick View tab survives a restart.
- [ ] **Step 3: Hand back for commit** — `feat(tabs): offer Quick View in the new-tab menu`

---

### Task 10: Badges on the other two charts, and browser verification

**Files:** Modify `CompareChart.vue`, `ChartStack.vue`.

- [ ] **Step 1: Add a DOM badge per pane in both components**

Same mechanism as Task 6 Step 5, created inside each component's mount path (like `createPriceLine`, badges do not survive a teardown). Pane indices come from `comparePaneLayout` / `chartPaneLayout` in `lib/chartPanes.ts`, and the pane set changes with the toggles, so badges rebuild whenever the layout does.

| Component | Pane | Badge |
|---|---|---|
| `CompareChart` | symbol price | the symbol |
| `CompareChart` | aggregate | `Index` or `Portfolio`, following `state.aggregate` |
| `CompareChart` | MC symbol | `<symbol> · MC` |
| `CompareChart` | MC aggregate | `Index · MC` / `Portfolio · MC` |
| `CompareChart` | option | `formatContract(ticker)` |
| `ChartStack` | price | the underlying |
| `ChartStack` | volume | `Volume` |
| `ChartStack` | MC tiers | `MC fast` / `MC mid` / `MC slow` |
| `ChartStack` | option | `formatContract(ticker)` |

The aggregate badge must follow the mode — `buildIndex` is chain-linked from 100, `buildPortfolio` is dollars, and naming the wrong one is worse than no badge.

- [ ] **Step 2: Browser verification**

Run `./local.sh`. Tasks 6 and 7 carry every remaining blocker and have no automated tests, so this checklist is their only gate.

**Layout and panes**
- [ ] Pane count and order match watchlist order, duplicates collapsed.
- [ ] **Every pane is the same height, including the first** — pane 0 ships at stretch factor 2, so an unequal first pane means Task 6 Step 1 did not take.
- [ ] At ~12 and ~20 panes: no scrollbar, time axis still visible, density readout reflects the count.
- [ ] **On a 1366×768 window at 20 panes** — the case the library analysis models, and where the design is most likely to break. No scrollbar, badges legible at ~27px, readout in its warning state.
- [ ] **Below 1024px width**: still no scroll (the `WatchlistTab` breakpoint was deliberately not copied).
- [ ] MC mode at 20 panes: the 20/50/80 lines are still distinguishable.

**Correctness of the binding — the check that catches the worst defect**
- [ ] Throttle devtools to Slow 3G, select ~12 symbols, wait for every pane to fill, then verify three panes **by content**: hover a pane and compare the crosshair price against that symbol's quote in the sidebar. Pick clearly different magnitudes (SPY ~600, F ~11, BRK.B ~450). Reading the badge sequence proves nothing — badges are generated from `paneOrder` and are correct by construction; only content catches series landing in the wrong pane.

**Badges**
- [ ] Drawn **over** the candles, not under them.
- [ ] Hovering a failed pane shows the upstream error in a tooltip.

**Interaction**
- [ ] Click near the top, middle, bottom and close to a pane boundary — the marker lands every time. Then hover slowly across a boundary and confirm the cursor **never** becomes `row-resize` (that cursor is set only by the separator handle, so its absence is positive proof `enableResize: false` took).
- [ ] The marker lands at the same instant on every pane; Escape clears it; Escape while editing a qty cancels the edit **without** clearing the marker.
- [ ] **Two Quick View tabs, a marker in each: Escape in one leaves the other's marker intact.**
- [ ] Change the timeframe so the marker falls outside the window — the line goes **and the chip goes with it**.

**Mode switch**
- [ ] Instant at 12 panes with **zero** network requests (devtools network tab).
- [ ] Toggle five times at 20 panes: pane count, order and badges unchanged each time.
- [ ] At `tf=30d`, zoom to the left edge in price mode then switch to MC — not blank (the fallback fired). At `tf=1d` mid-window, switch — the view does **not** jump (the fallback did not over-trigger).

**Failure and freshness**
- [ ] Kill the backend and reload: failed panes hold their slots. **Make the first symbol one of the failures** — pane 0 is the one whose protection is easiest to get wrong.
- [ ] The failed count appears in the top bar, not only on the panes, and the "all" reload is findable without being told it exists.
- [ ] With 4 panes failed, hit Reload and confirm the as-of stamp does **not** reset to "just now" for the 8 that did not refetch. Add a symbol to a group and confirm the other panes neither blank nor reset the stamp.

**Sidebar and state**
- [ ] In Quick View, a symbol row has no hand cursor, no hover accent, no tooltip, and does nothing when clicked — but `×` and the qty chip still work. In a **replay** tab, clicking a row still changes the symbol.
- [ ] Close and reopen the app: tab, groups, timeframe, mode, range **and marker** all restore.
- [ ] Two Quick View tabs watching one group each are distinguishable in the tab bar.
- [ ] The replay and watchlist tabs have their new badges, the aggregate badge follows Index/Portfolio, and nothing else about those tabs changed.

- [ ] **Step 3: Hand back for commit** — `feat(charts): name badge on every pane`

---

## Notes for the executor

- The spec's §"Verified library behaviour" is the reference for every "why" in Task 6. If one of those facts turns out to be wrong in the browser, **say so and stop** rather than working around it — they were measured from the library's source, and one being wrong changes the design.
- Leave `frontend/.claude/agent-memory/` alone. Never `git add -A`.
- The tree already carries unrelated uncommitted work (app icon, `tauri.conf.json`, `CompareChart.vue`, `WatchlistTab.vue`). Do not revert or stage it.
