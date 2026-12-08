#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Coverage, bounded concurrency, isolation and failure propagation contracts."""
import importlib.util
import io
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('frozen_suites', ROOT / 'scripts/ci/run-frozen-suites.py')
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class FrozenRunnerTests(unittest.TestCase):
    def test_original_twelve_invocations_and_class_filter_remain(self):
        expected = (
            ('test-scanner-scope-graph.py',), ('test-scanner-scope-watch.py',),
            ('test-scanner-scope-lexer.py',), ('test-scanner-scope-paths.py',),
            ('test-scanner-scope-worker.py',), ('test-scanner-worker-integration.py',),
            ('test-scanner-catch-discovery.py',), ('test-scanner-conditional-discovery.py',),
            ('test-scanner-conditional-integration.py',), ('test-scanner-assertion-token-guard.py',),
            ('test-scanner-rule-scope-predicate-cache.py',),
            ('test-scanner-bounded-rule-v1.py', 'LegacyBoundedRuleTests'),
        )
        self.assertEqual(runner.SUITES, expected)

    def test_ci_runs_runner_and_its_contracts(self):
        source = (ROOT / 'scripts/ci/ci-local.sh').read_text()
        legacy = source.split('if selected legacy; then', 1)[1].split('\nfi\n', 1)[0]
        self.assertIn('run_python scripts/ci/run-frozen-suites.py || fail', legacy)
        self.assertIn('run_python scripts/ci/test-frozen-suite-runner.py || fail', source)

    def test_empty_inventory_and_unbounded_pool_fail_closed(self):
        for workers in (0, 3, 128):
            with self.assertRaises(ValueError):
                runner.run_suites(workers=workers, output=io.StringIO())
        with self.assertRaises(ValueError):
            runner.run_suites((), output=io.StringIO())

    def fixtures(self, root, exits):
        directory = root / 'scripts/ci'
        directory.mkdir(parents=True)
        (root / 'state.json').write_text(json.dumps({'active': 0, 'peak': 0, 'done': []}))
        source = '''import fcntl,json,sys,time
from pathlib import Path
assert __debug__ and sys.flags.isolated == 1 and sys.dont_write_bytecode
root=Path(__file__).resolve().parents[2]
name=Path(__file__).name
assert sys.argv[1:] == ['literal;$(command)']
def update(start):
    with (root/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        state=json.loads((root/'state.json').read_text())
        state['active'] += 1 if start else -1
        state['peak']=max(state['peak'],state['active'])
        if not start: state['done'].append(name)
        (root/'state.json').write_text(json.dumps(state))
update(True)
try:
    print('STDOUT '+name,flush=True)
    print('STDERR '+name,file=sys.stderr,flush=True)
    time.sleep(0.25)
finally: update(False)
sys.exit(EXIT_CODE)
'''
        suites = []
        for index, code in enumerate(exits):
            name = f'fixture{index}.py'
            (directory / name).write_text(source.replace('EXIT_CODE', str(code)))
            suites.append((name, 'literal;$(command)'))
        return tuple(suites)

    def run_fixture(self, workers, exits):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            suites = self.fixtures(root, exits)
            output = io.StringIO()
            code = runner.run_suites(suites, workers=workers, root=root, output=output)
            state = json.loads((root / 'state.json').read_text())
            return code, output.getvalue(), state, suites

    def assert_all_logs(self, text, suites):
        names = [arguments[0] for arguments in suites]
        self.assertEqual(re.findall(r'^-- frozen suite: (\S+)', text, re.M), names)
        for name in names:
            self.assertIn('STDOUT ' + name, text)
            self.assertIn('STDERR ' + name, text)

    def test_two_workers_run_every_suite_with_private_isolated_processes(self):
        code, text, state, suites = self.run_fixture(2, (0, 0, 0, 0))
        self.assertEqual(code, 0, text)
        self.assertEqual(state['active'], 0)
        self.assertEqual(state['peak'], 2)
        self.assertCountEqual(state['done'], [suite[0] for suite in suites])
        self.assert_all_logs(text, suites)

    def test_serial_control_has_identical_coverage(self):
        code, text, state, suites = self.run_fixture(1, (0, 0, 0, 0))
        self.assertEqual(code, 0, text)
        self.assertEqual(state['peak'], 1)
        self.assertEqual(state['done'], [suite[0] for suite in suites])
        self.assert_all_logs(text, suites)

    def test_multiple_failures_do_not_hide_later_suites(self):
        code, text, state, suites = self.run_fixture(2, (7, 0, 9, 0))
        self.assertEqual(code, 1, text)
        self.assertEqual(len(state['done']), 4)
        self.assertIn('exit=7', text)
        self.assertIn('exit=9', text)
        self.assertIn('Frozen suite failures: fixture0.py', text)
        self.assertIn('fixture2.py literal;$(command)', text)
        self.assert_all_logs(text, suites)

    def test_binary_log_bytes_are_preserved(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            directory = root / 'scripts/ci'
            directory.mkdir(parents=True)
            (directory / 'binary.py').write_text("import os; os.write(1, bytes([255,10]))")
            buffer = io.BytesIO()
            output = io.TextIOWrapper(buffer, encoding='utf-8', write_through=True)
            self.assertEqual(runner.run_suites((('binary.py',),), root=root, output=output), 0)
            self.assertIn(bytes([255,10]), buffer.getvalue())

    def test_launch_error_is_nonzero_and_does_not_hide_other_invocations(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            suites = self.fixtures(root, (0, 0))
            output = io.StringIO()
            original = subprocess.run
            def fail_first(command, **kwargs):
                if command[3].endswith('fixture0.py'):
                    raise OSError('launch failure')
                return original(command, **kwargs)
            with mock.patch.object(runner.subprocess, 'run', side_effect=fail_first):
                self.assertEqual(runner.run_suites(suites, workers=2, root=root, output=output), 1)
            self.assertIn('Cannot execute frozen suite: launch failure', output.getvalue())
            self.assertIn('STDOUT fixture1.py', output.getvalue())


if __name__ == '__main__':
    unittest.main(verbosity=2)
