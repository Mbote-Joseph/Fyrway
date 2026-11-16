import contextlib
import logging
import os
import signal
import time
from pathlib import Path

from django.core.management.base import BaseCommand
from django.db import close_old_connections, connection

from jobs import queue

logger = logging.getLogger("fyrway.jobs")


class Command(BaseCommand):
    help = "Run the durable job worker (SELECT … FOR UPDATE SKIP LOCKED). Safe to run several."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true", help="Process available jobs then exit.")
        parser.add_argument("--sleep", type=float, default=2.0, help="Idle poll interval in seconds.")
        parser.add_argument("--no-schedule", action="store_true", help="Do not enqueue daily maintenance jobs.")

    def handle(self, *args, **opts):
        self._stop = False

        def stop(signum, frame):
            logger.info("worker stopping (signal %s)", signum)
            self._stop = True

        signal.signal(signal.SIGTERM, stop)
        signal.signal(signal.SIGINT, stop)
        worker = queue.worker_id()
        logger.info("worker started %s", worker)
        last_schedule = 0.0
        processed = 0
        heartbeat = Path(os.environ.get("WORKER_HEARTBEAT_FILE", "/tmp/fyrway-worker-heartbeat"))  # noqa: S108
        while not self._stop:
            with contextlib.suppress(OSError):
                heartbeat.touch()
            if not connection.in_atomic_block:  # (tests run the command inside a transaction)
                close_old_connections()
            if not opts["no_schedule"] and time.monotonic() - last_schedule > 300:
                queue.schedule_periodic()
                last_schedule = time.monotonic()
            job = queue.run_once(worker)
            if job is not None:
                processed += 1
                continue
            if opts["once"]:
                break
            time.sleep(opts["sleep"])
        self.stdout.write(f"worker exiting; processed {processed} job(s)")
