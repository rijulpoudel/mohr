"""Gunicorn master hooks for an optional, single-instance Plaid pilot."""

import os
import signal
import subprocess
import sys
from threading import Event

import environ

INTERVAL_SECONDS = 300


def _run_command(name, *args, timeout):
    # The automatic path only reports success or failure. A database driver
    # traceback can contain sensitive provider or connection details.
    try:
        result = subprocess.run(
            [sys.executable, "manage.py", name, *args],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=timeout,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return result.returncode == 0


def on_starting(server):
    """Provision the owner after migrations and before binding any socket."""
    env = environ.Env()
    if env.bool("MOHR_PRIVATE_PILOT", default=False):
        if not _run_command("bootstrap_pilot", timeout=60):
            raise RuntimeError("Private owner setup failed. Check the pilot settings.")
        if env.bool("PLAID_ENABLED", default=False) and not _run_command(
            "plaid_preflight", "--allow-pending-exchange", timeout=60
        ):
            raise RuntimeError("Private Plaid preflight failed. Check pilot readiness.")


def when_ready(server):
    """Start once in the master, independent of worker count or restarts."""
    if environ.Env().bool("PLAID_AUTO_SYNC_ENABLED", default=False):
        server.sync_scheduler = subprocess.Popen(
            [sys.executable, "-m", "config.sync_scheduler"],
            stdin=subprocess.DEVNULL,
            start_new_session=True,
        )


def on_exit(server):
    """Terminate both the scheduler and any in-flight management command."""
    process = getattr(server, "sync_scheduler", None)
    if process is None or process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
    except ProcessLookupError:
        # The Gunicorn master can reap an exiting process before this hook.
        pass


def run_batches(stop):
    # A sleeping host runs a catch-up pass as soon as it wakes. Only the
    # management command decides which connections are eligible or due.
    while not stop.is_set():
        if not _run_command("sync_plaid_due", timeout=240) and not stop.is_set():
            print("Automatic bank sync unavailable. Retrying next cycle.", flush=True)
        if stop.wait(INTERVAL_SECONDS):
            return


if __name__ == "__main__":
    stopped = Event()
    signal.signal(signal.SIGTERM, lambda *_: stopped.set())
    run_batches(stopped)
