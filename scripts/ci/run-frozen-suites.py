#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Run every frozen mechanism suite, with bounded independent fixture work."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from typing import TextIO

ROOT = Path(__file__).resolve().parents[2]
# Same invocations as the original serial ci-local.sh legacy group, in order.
SUITES = (
    ('test-scanner-scope-graph.py',),
    ('test-scanner-scope-watch.py',),
    ('test-scanner-scope-lexer.py',),
    ('test-scanner-scope-paths.py',),
    ('test-scanner-scope-worker.py',),
    ('test-scanner-worker-integration.py',),
    ('test-scanner-catch-discovery.py',),
    ('test-scanner-conditional-discovery.py',),
    ('test-scanner-conditional-integration.py',),
    ('test-scanner-assertion-token-guard.py',),
    ('test-scanner-rule-scope-predicate-cache.py',),
    ('test-scanner-bounded-rule-v1.py', 'LegacyBoundedRuleTests'),
)


def run_suites(suites=SUITES, *, workers=2, root=ROOT, output: TextIO | None = None):
    """Await every suite and retain all logs, including failures, in input order."""
    if not suites:
        raise ValueError('frozen suite inventory must not be empty')
    if workers not in (1, 2):
        raise ValueError('frozen suites require one or two workers')
    started = time.monotonic()
    output = sys.stdout if output is None else output
    print(f'frozen suites: {len(suites)} invocations, workers={workers}', file=output, flush=True)

    def invoke(arguments):
        started = time.monotonic()
        # Files avoid pipe backpressure and interleaved unittest stderr. Each
        # suite restores its own verified oracle and owns its temporary roots.
        with tempfile.TemporaryFile() as log:
            try:
                result = subprocess.run(
                    [sys.executable, '-I', '-B', str(root / 'scripts/ci' / arguments[0]), *arguments[1:]],
                    cwd=root, stdout=log, stderr=subprocess.STDOUT, check=False,
                )
                code = result.returncode
            except OSError as error:
                log.write(f'Cannot execute frozen suite: {error}\n'.encode())
                code = 1
            log.seek(0)
            return code, log.read(), time.monotonic() - started

    failed = []
    # No environment override can enlarge this pool. Internal test timeouts,
    # Python isolation flags and assertion enablement remain unchanged.
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(invoke, arguments) for arguments in suites]
        for arguments, future in zip(suites, futures):
            code, log, elapsed = future.result()
            name = ' '.join(arguments)
            print(f'-- frozen suite: {name} --', file=output)
            output.flush()
            if hasattr(output, 'buffer'):
                output.buffer.write(log)
                output.buffer.flush()
            else:
                output.write(log.decode('utf-8', errors='backslashreplace'))
            if not log.endswith(b'\n'):
                output.write('\n')
            print(f'-- frozen result: {name}: exit={code}, {elapsed:.2f}s --', file=output, flush=True)
            if code:
                failed.append(name)
    print(f'frozen suites complete: {len(suites)} invocations, {len(failed)} failed, '
          f'{time.monotonic() - started:.2f}s elapsed', file=output, flush=True)
    if failed:
        print('Frozen suite failures: ' + ', '.join(failed), file=output, flush=True)
    return 1 if failed else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workers', type=int, choices=(1, 2), default=2)
    arguments = parser.parse_args()
    return run_suites(workers=arguments.workers)


if __name__ == '__main__':
    raise SystemExit(main())
