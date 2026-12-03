#!/usr/bin/env python3
"""Report a progress bar to the turn-progress mod. Standard library only.

As a module:

    from status_bar import StatusBar
    with StatusBar("import photos", total=len(files)) as bar:
        for f in files:
            process(f)
            bar.step(detail=f.name)
    # leaving the block marks the bar done; an exception marks it failed

As a command (from any language, or from a shell loop):

    python status_bar.py "import photos" start 240
    python status_bar.py "import photos" 17/240 "IMG_0017.jpg"
    python status_bar.py "import photos" +1
    python status_bar.py "import photos" waiting "rate limited" --reset-in 300
    python status_bar.py "import photos" done "240 imported"
    python status_bar.py "import photos" fail "disk full"

Each bar is one JSON file in $CLAUDE_STATUS_DIR (default
~/.claude/turn-progress/status), replaced atomically. A progress bar must
never break the work it reports on, so every write error is swallowed.
"""
import json
import os
import re
import sys
import time
from pathlib import Path

MIN_WRITE_S = 0.5  # running updates closer together than this are coalesced


def now_ms():
    return int(time.time() * 1000)


def status_dir():
    d = os.environ.get("CLAUDE_STATUS_DIR", "").strip()
    if d.lower() == "off":
        return None
    return Path(d) if d else Path.home() / ".claude" / "turn-progress" / "status"


def slug(name):
    s = re.sub(r"[^a-z0-9._-]+", "-", str(name).strip().lower())
    return re.sub(r"-{2,}", "-", s).strip("-.")[:80] or "progress"


def session():
    """The Claude Code session this runs under, or None outside Claude Code.
    A stamped bar shows only in that session's box; an unstamped one in all."""
    return os.environ.get("CLAUDE_CODE_SESSION_ID", "").strip() or None


def path_for(name):
    d = status_dir()
    if not d:
        return None
    sid = re.sub(r"[^a-z0-9]", "", (session() or "").lower())[:8]
    return d / (f"{slug(name)}.{sid}.json" if sid else f"{slug(name)}.json")


def read(name):
    p = path_for(name)
    try:
        return json.loads(p.read_text(encoding="utf-8")) if p else None
    except (OSError, ValueError):
        return None


def write(record):
    p = path_for(record["name"])
    if not p:
        return
    record["updatedAt"] = now_ms()
    if session():
        record["session"] = session()
    # the temp name starts with "." so the mod never reads a half-written file
    tmp = p.with_name(f".{p.name}.{os.getpid()}.tmp")
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(json.dumps(record), encoding="utf-8")
        os.replace(tmp, p)
    except OSError:
        try:
            tmp.unlink()
        except OSError:
            pass


class StatusBar:
    def __init__(self, name, total=0, detail=""):
        t = now_ms()
        self.r = {"name": name, "done": 0, "total": total, "detail": detail, "state": "running",
                  "startedAt": t, "paceDone": 0, "paceAt": t}
        self._last = 0.0
        write(self.r)

    def _put(self, force=False, **fields):
        self.r.update(fields)
        if force or time.monotonic() - self._last >= MIN_WRITE_S:
            self._last = time.monotonic()
            write(self.r)

    def step(self, n=1, detail=None):
        self.update(done=self.r["done"] + n, detail=detail)

    def update(self, done=None, total=None, detail=None):
        fields = {k: v for k, v in (("done", done), ("total", total), ("detail", detail)) if v is not None}
        if self.r["state"] == "waiting":  # resumed: restart the pace baseline
            fields.update(state="running", paceDone=self.r["done"], paceAt=now_ms(), resetAt=None)
            return self._put(force=True, **fields)
        self._put(**fields)

    def wait(self, detail="", reset_at_ms=None):
        self._put(force=True, state="waiting", detail=detail, resetAt=reset_at_ms)

    def done(self, detail=None):
        self._put(force=True, state="done", **({"detail": detail} if detail is not None else {}))

    def fail(self, detail=""):
        self._put(force=True, state="fail", detail=detail)

    def __enter__(self):
        return self

    def __exit__(self, kind, err, tb):
        if kind:
            self.fail(f"{kind.__name__}: {err}")
        elif self.r["state"] in ("running", "waiting"):
            self.done()
        return False


def cli(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    name, verb, rest = argv[0], argv[1], argv[2:]
    reset_at = None
    if "--reset-in" in rest:
        i = rest.index("--reset-in")
        reset_at = now_ms() + int(float(rest[i + 1]) * 1000)
        rest = rest[:i] + rest[i + 2:]
    detail = " ".join(rest)
    t = now_ms()
    r = read(name) or {"name": name, "done": 0, "total": 0, "detail": "", "state": "running",
                       "startedAt": t, "paceDone": 0, "paceAt": t}
    if verb == "start":
        r = {"name": name, "done": 0, "total": int(rest[0]) if rest else 0, "detail": "",
             "state": "running", "startedAt": t, "paceDone": 0, "paceAt": t}
    elif verb in ("done", "fail"):
        r.update(state=verb, detail=detail or r.get("detail", ""))
    elif verb == "waiting":
        r.update(state="waiting", detail=detail, resetAt=reset_at)
    else:
        if r.get("state") == "waiting":
            r.update(paceDone=r.get("done", 0), paceAt=t, resetAt=None)
        m = re.fullmatch(r"\+(\d+)", verb) or re.fullmatch(r"(\d+)/(\d+)", verb) or re.fullmatch(r"(\d+(?:\.\d+)?)%", verb)
        if not m:
            print(f"unknown verb {verb!r}; see --help", file=sys.stderr)
            return 2
        if verb.startswith("+"):
            r["done"] = r.get("done", 0) + int(m.group(1))
        elif "/" in verb:
            r["done"], r["total"] = int(m.group(1)), int(m.group(2))
        else:
            r["done"], r["total"] = float(m.group(1)), 100
        r.update(state="running", detail=detail or r.get("detail", ""))
    write(r)
    return 0


if __name__ == "__main__":
    sys.exit(cli(sys.argv[1:]))
