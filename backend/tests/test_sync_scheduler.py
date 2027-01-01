"""Exercise the container entry point without opening sockets or using a bank."""

import os
import signal
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from config import sync_scheduler as scheduler


class SchedulerTests(TestCase):
    def setUp(self):
        self.server = SimpleNamespace()
        settings = patch.dict(os.environ, {}, clear=True)
        settings.start()
        self.addCleanup(settings.stop)

    def test_container_uses_master_hooks_after_migrations(self):
        script = (Path(__file__).resolve().parents[2] / "docker/start.sh").read_text()
        self.assertLess(
            script.index("migrate --noinput"), script.index("exec gunicorn")
        )
        self.assertIn("--config python:config.sync_scheduler", script)

    @patch("subprocess.Popen")
    def test_default_or_explicitly_disabled_never_starts_any_process(self, popen):
        for value in ("", "False", "0"):
            os.environ.update(MOHR_PRIVATE_PILOT=value, PLAID_AUTO_SYNC_ENABLED=value)
            scheduler.on_starting(self.server)
            scheduler.when_ready(self.server)
            scheduler.on_exit(self.server)
        popen.assert_not_called()

    @patch("subprocess.run")
    def test_private_bootstrap_runs_even_without_automatic_sync(self, run):
        os.environ["MOHR_PRIVATE_PILOT"] = "yes"
        run.return_value.returncode = 0
        with patch("subprocess.Popen") as popen:
            scheduler.on_starting(self.server)
            scheduler.when_ready(self.server)
            popen.assert_not_called()
        self.assertEqual(
            run.call_args.args[0], [sys.executable, "manage.py", "bootstrap_pilot"]
        )
        self.assertEqual(run.call_args.kwargs["stderr"], subprocess.DEVNULL)

    @patch("subprocess.run")
    def test_enabled_private_site_must_pass_local_preflight_before_listening(self, run):
        os.environ.update(MOHR_PRIVATE_PILOT="True", PLAID_ENABLED="True")
        run.side_effect = [SimpleNamespace(returncode=0), SimpleNamespace(returncode=1)]
        with self.assertRaisesRegex(RuntimeError, "preflight"):
            scheduler.on_starting(self.server)
        self.assertEqual(
            [call.args[0][2:] for call in run.call_args_list],
            [["bootstrap_pilot"], ["plaid_preflight", "--allow-pending-exchange"]],
        )

    @patch("subprocess.run")
    def test_bootstrap_failure_stops_boot_without_child_output(self, run):
        os.environ["MOHR_PRIVATE_PILOT"] = "True"
        run.return_value.returncode = 1
        for failure in (None, OSError("do not log")):
            run.side_effect = failure
            with self.assertRaisesRegex(RuntimeError, "owner") as error:
                scheduler.on_starting(self.server)
            self.assertNotIn("do not log", str(error.exception))

    @patch("os.killpg")
    @patch("subprocess.Popen")
    def test_master_starts_one_process_group_then_stops_it(self, popen, kill):
        os.environ["PLAID_AUTO_SYNC_ENABLED"] = "1"
        scheduler.on_starting(self.server)
        scheduler.when_ready(self.server)
        popen.assert_called_once()
        self.assertEqual(
            popen.call_args.args[0], [sys.executable, "-m", "config.sync_scheduler"]
        )
        self.assertTrue(popen.call_args.kwargs["start_new_session"])
        process = popen.return_value
        process.poll.return_value = None
        process.wait.side_effect = [subprocess.TimeoutExpired("waiting", 5), 0]
        scheduler.on_exit(self.server)
        self.assertEqual(
            [call.args for call in kill.call_args_list],
            [(process.pid, signal.SIGTERM), (process.pid, signal.SIGKILL)],
        )

    @patch("subprocess.run")
    def test_immediate_bounded_batches_retry_after_failures_without_leaks(self, run):
        stop = Mock()
        stop.is_set.return_value = False
        stop.wait.side_effect = [False, False, False, True]
        run.side_effect = [
            subprocess.TimeoutExpired("do not log", 1),
            OSError("do not log"),
            SimpleNamespace(returncode=1),
            SimpleNamespace(returncode=0),
        ]
        with patch("builtins.print") as log:
            scheduler.run_batches(stop)
        self.assertEqual(run.call_count, 4)
        self.assertEqual(log.call_count, 3)
        self.assertNotIn("do not log", str(log.call_args_list))
        self.assertEqual([call.args for call in stop.wait.call_args_list], [(300,)] * 4)
        for call in run.call_args_list:
            self.assertEqual(
                call.args[0], [sys.executable, "manage.py", "sync_plaid_due"]
            )
            self.assertLess(call.kwargs["timeout"], 300)
            self.assertEqual(call.kwargs["stdout"], subprocess.DEVNULL)
            self.assertEqual(call.kwargs["stderr"], subprocess.DEVNULL)
