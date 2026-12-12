"""Start an installed relay in a real pseudo-terminal, wait for the UI, press Ctrl+Q.

Usage: smoke-pty.py <relay> [relay flags]   (Linux and macOS; nothing is sent to an agent)
Uses an empty HOME, so live mode also proves the first-run T3 download.
"""
import fcntl, os, pty, re, select, shutil, struct, subprocess, sys, tempfile, termios, time

ANSI = re.compile(rb"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]")
ENTER, LEAVE = b"\x1b[?1049h", b"\x1b[?1049l"
relay, flags = sys.argv[1], sys.argv[2:]
live = "--demo" not in flags
home = os.path.realpath(tempfile.mkdtemp(prefix="relay-smoke-home-"))
project = os.path.join(home, "project")
os.mkdir(project)
env = {k: v for k, v in os.environ.items() if not k.startswith(("T3CODE_", "XDG_"))}
env.update(HOME=home, TERM="xterm-256color")


def leftovers():
    rows = subprocess.check_output(["ps", "-A", "-ww", "-o", "pid=,args="], text=True).splitlines()
    return [r.strip() for r in rows if f"{home}/.t3/" in r]


pid, master = pty.fork()
if pid == 0:
    os.chdir(project)
    os.execve(relay, [relay, *flags], env)
fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
raw, quitting, status = b"", False, None
probe = b"relay-keycheck"
probing = False
deadline = time.monotonic() + (300 if live else 30)
try:
    while True:
        if time.monotonic() > deadline:
            gone = os.waitpid(pid, os.WNOHANG)
            status = gone[1] if gone[0] else None
            iflag, _, _, lflag = termios.tcgetattr(master)[:4]
            sys.exit(
                f"timed out waiting for {'exit' if quitting else 'draft echo' if probing else 'the UI'}; process gone: {bool(gone[0])}; "
                f"left alternate screen: {LEAVE in raw}; IXON: {bool(iflag & termios.IXON)}; "
                f"ICANON: {bool(lflag & termios.ICANON)}; tail: {raw[-600:]!r}"
            )
        if select.select([master], [], [], 0.2)[0]:
            try:
                chunk = os.read(master, 65536)
            except OSError:  # Linux reports EIO once the child is gone
                chunk = b""
            if not chunk:
                status = os.waitpid(pid, 0)[1]
                break
            raw += chunk
        if quitting or ENTER not in raw:
            continue
        frame = ANSI.sub(b"", raw[raw.find(ENTER):])
        # Wait for Ink to enable bracketed paste and confirm raw keyboard input
        # through an echoed draft. Never submit text, even in live mode.
        if not probing and b"Message" in frame and b"\x1b[?2004h" in raw:
            os.write(master, probe)
            probing = True
        elif probing and probe in frame:
            os.write(master, b"\x11")
            quitting, deadline = True, time.monotonic() + 30
    code = os.waitstatus_to_exitcode(status)
    assert quitting and code == 0, f"exit {code} (UI seen: {quitting}): {raw[-2000:]!r}"
    assert raw.rfind(LEAVE) > raw.rfind(ENTER), "the terminal was not restored"
    if live:
        assert os.path.exists(f"{home}/.t3/runtime/versions/0.1.15/t3"), "T3 was not downloaded"
        time.sleep(1)
        assert not leftovers(), f"processes left running: {leftovers()}"
    print(f"ok: relay {' '.join(flags)}")
finally:
    if status is None:
        os.kill(pid, 9)
    shutil.rmtree(home, ignore_errors=True)
