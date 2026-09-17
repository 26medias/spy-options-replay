---
name: never-probe-into-app-repo
description: Never prove a guard by touching probe files into a live repo and rm-ing them after — parameterise the walker and prove RED against mkdtemp instead
metadata:
  type: feedback
---

A guard that walks a real directory must take the root as a **parameter**, and its
"can this go red" proof must run against a `mkdtempSync` fixture torn down in a
`finally` — never against probe files written into the repo under test.

**Why:** the repo's own guidance already says review agents leaving probe files in the
tree is a recurring problem, and `git add -A` is banned partly because of it. The app
repo is routinely dirty on a feature branch, `backend/src/**.js` is **not** gitignored,
and the user is the one who commits — so a probe that survives lands in his commit. The
`touch A B && vitest ...; rm -f A B` idiom does not survive a SIGINT or a tool timeout:
bash abandons the list and the `rm` never runs. It is also fragile for an unrelated
reason here — the rtk hook rewrites `npx X` to `npm run X`, so an `npx vitest` inside
such a command fails for a reason that has nothing to do with the guard.

**How to apply:** whenever a plan step writes into a directory it is asserting is
clean, reject it and substitute the temp-dir formulation. Verified working shape:

```ts
it('detects planted twins in a throwaway tree', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'twinguard-'));
    try { /* plant twin.ts + twin.js, assert findTwins(tmp) */ }
    finally { rmSync(tmp, { recursive: true, force: true }); }
});
it('finds no twin under the app repo', () => expect(findTwins(APP_SRC)).toEqual([]));
```

Use `readdirSync(root, { withFileTypes: true })` — a bare `statSync` walk throws
ENOENT on a broken symlink and takes the guard down with a misleading error.

Related: [[stale-js-twin-resolution-order]]
