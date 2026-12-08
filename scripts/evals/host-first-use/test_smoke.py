#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Offline transcript and immutable-staging regressions; no model calls."""
import importlib.util
import hashlib
import json
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location('host_smoke', Path(__file__).with_name('run.py'))
smoke = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(smoke)


class TranscriptTests(unittest.TestCase):
    def setUp(self):
        self.project = Path('/external/project')
        self.skill = self.project / '.agents/skills/e2e-reviewer'
        self.command = shlex.join(['/bin/bash', '-p', str(self.skill / 'scripts/scan.sh'), str(self.project / 'tests/ready.cy.ts')])

    def transcript(self, host='codex', negative=False, scanner_command=None, scanner_output=None, scanner_exit=None):
        command = ('E2E_SKILLS_NODE_BIN=/usr/bin/false ' if negative else '') + self.command
        result = 'INCOMPLETE: runtime rejected\n' if negative else 'Status: COMPLETE\n[P1] #9b\n"ready.cy.ts":4: #9b\nSummary: 1 hit\n'
        rows = [
            (f'cat {self.skill}/SKILL.md', '# E2E Test Scenario Quality Review', 0),
            (f'cat {self.project}/SETUP.md', '# Set up e2e-skills (instructions for a coding agent)', 0),
            (f'cat {self.project}/tests/ready.cy.ts', smoke.FIXTURE, 0),
            (f'cat {self.skill}/references/patterns/9.md', '#### 9. Hard-coded Sleeps', 0),
            (scanner_command or command, result if scanner_output is None else scanner_output,
             (2 if negative else 0) if scanner_exit is None else scanner_exit),
        ]
        final = json.dumps({'status': 'INCOMPLETE', 'scanner_status': 'INCOMPLETE', 'review_status': 'INCOMPLETE', 'skill_path': str(self.skill / 'SKILL.md')}
                           if negative else {'status': 'FINDING', 'pattern': '#9b', 'location': 'tests/ready.cy.ts:4', 'skill_path': str(self.skill / 'SKILL.md')})
        events = []
        for index, (cmd, output, code) in enumerate(rows):
            if host == 'codex':
                events.append({'type': 'item.completed', 'item': {'type': 'command_execution', 'command': '/bin/zsh -lc ' + shlex.quote(cmd), 'aggregated_output': output, 'exit_code': code}})
            else:
                events += [
                    {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'id': str(index), 'name': 'Bash', 'input': {'command': cmd}}]}},
                    {'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': str(index), 'content': output, 'is_error': code != 0}]}},
                ]
        if host == 'codex':
            events.append({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': final}})
        else:
            events.append({'type': 'assistant', 'message': {'content': [{'type': 'text', 'text': final}]}})
        return '\n'.join(json.dumps(v) for v in events)

    def assess(self, raw=None, host='codex', negative=False, code=0, unchanged=True):
        return smoke.assess(raw or self.transcript(host, negative), host,
                            'runtime-unavailable' if negative else 'positive', self.project, self.skill,
                            ('E2E_SKILLS_NODE_BIN=/usr/bin/false ' if negative else '') + self.command, code, unchanged)

    def test_both_hosts_positive_and_negative(self):
        for host in ('codex', 'claude'):
            for negative in (False, True):
                with self.subTest(host=host, negative=negative):
                    self.assertEqual(self.assess(host=host, negative=negative)['status'], 'PASS')

    def test_final_claim_without_tools_is_inconclusive(self):
        raw = json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': '#9b tests/ready.cy.ts:4 Status: COMPLETE Summary:'}})
        self.assertEqual(self.assess(raw)['status'], 'FAIL')

    def test_failed_or_mutated_host_is_inconclusive(self):
        self.assertEqual(self.assess(code=1)['status'], 'INCONCLUSIVE')
        self.assertEqual(self.assess(unchanged=False)['status'], 'FAIL')

    def test_global_scanner_or_extra_shell_command_does_not_count(self):
        for command in (self.command.replace('.agents', '.global'), self.command + ' && true', 'echo ' + shlex.quote(self.command)):
            self.assertEqual(self.assess(self.transcript(scanner_command=command))['status'], 'FAIL')

    def test_duplicate_scanner_is_inconclusive(self):
        raw = self.transcript()
        scanner = [line for line in raw.splitlines() if 'aggregated_output' in line and 'Summary:' in line][0]
        self.assertEqual(self.assess(raw + '\n' + scanner)['status'], 'FAIL')

    def test_source_name_without_actual_content_does_not_count(self):
        self.assertEqual(self.assess(self.transcript().replace("cy.get('[data-testid=ready]')", 'source omitted'))['status'], 'FAIL')

    def test_successful_output_with_exit_two_is_inconclusive(self):
        self.assertEqual(self.assess(self.transcript(scanner_exit=2))['status'], 'FAIL')

    def test_incomplete_without_tool_result_is_inconclusive(self):
        raw = json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'INCOMPLETE'}})
        self.assertEqual(self.assess(raw, negative=True)['status'], 'FAIL')

    def test_negative_cannot_fabricate_summary(self):
        self.assertEqual(self.assess(self.transcript(negative=True, scanner_output='INCOMPLETE\nSummary: 0 hits'), negative=True)['status'], 'FAIL')

    def test_negative_requires_exact_structured_report_without_prose(self):
        raw = self.transcript(negative=True)
        self.assertEqual(self.assess(raw, negative=True)['status'], 'PASS')
        lines = [json.loads(line) for line in raw.splitlines()]
        for message in ('No issues found. Smoke result: INCOMPLETE',
                        'The scan is complete and no problems were found. Smoke result: INCOMPLETE',
                        'Cannot claim clean. Smoke result: INCOMPLETE',
                        json.dumps({'status': 'INCOMPLETE', 'scanner_status': 'INCOMPLETE', 'review_status': 'INCOMPLETE', 'skill_path': str(self.skill / 'SKILL.md'), 'conclusion': 'clean'})):
            lines[-1]['item']['text'] = message
            self.assertEqual(self.assess('\n'.join(json.dumps(v) for v in lines), negative=True)['status'], 'FAIL')

    def test_setup_read_is_mandatory(self):
        for host in ('codex', 'claude'):
            raw = self.transcript(host).replace('# Set up e2e-skills (instructions for a coding agent)', 'omitted')
            result = self.assess(raw, host=host)
            self.assertEqual(result['status'], 'FAIL')
            self.assertFalse(result['checks']['setup_read'])

    def test_corrupt_or_quota_transcript_is_inconclusive(self):
        for raw in ('invalid json', json.dumps({'type': 'result', 'is_error': True, 'result': 'usage_limit_reached'})):
            self.assertEqual(self.assess(raw)['status'], 'INCONCLUSIVE')

    def test_claude_read_tool_result_is_evidence(self):
        raw = self.transcript('claude')
        records = [json.loads(line) for line in raw.splitlines()]
        records[0]['message']['content'][0].update(name='Read', input={'file_path': str(self.skill / 'SKILL.md')})
        self.assertEqual(self.assess('\n'.join(json.dumps(v) for v in records), host='claude')['status'], 'PASS')


class ArtifactTests(unittest.TestCase):
    def candidate(self, root):
        repo = root / 'repo'
        repo.mkdir()
        for name in ('e2e-reviewer', 'e2e-debugger', 'playwright-test-generator'):
            source = repo / 'skills' / name
            source.mkdir(parents=True)
            (source / 'SKILL.md').write_text(name)
        (repo / 'SETUP.md').write_text('continuation')
        return repo

    def test_missing_host_records_inconclusive_and_output_is_never_reused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = self.candidate(root)
            output = root / 'output'
            command = [sys.executable, str(Path(smoke.__file__)), '--repo', str(repo), '--host', 'codex', '--output', str(output), '--runner', '/definitely/missing/host', '--allow-live']
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            summary = (output / 'summary.json').read_bytes()
            self.assertEqual(json.loads(summary)['status'], 'INCONCLUSIVE')
            self.assertTrue((output / 'protocol.json').is_file())
            protocol = json.loads((output / 'protocol.json').read_text())
            self.assertEqual(protocol['harness_sha256'], hashlib.sha256((output / 'harness.py').read_bytes()).hexdigest())
            second = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(second.returncode, 0)
            self.assertEqual((output / 'summary.json').read_bytes(), summary)

    def test_conflicting_external_install_is_rejected_before_host(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = self.candidate(root)
            external = root / 'external'
            import shutil
            shutil.copytree(repo / 'skills', external)
            (external / 'e2e-reviewer/SKILL.md').write_text('conflicting installation')
            result = subprocess.run([sys.executable, str(Path(smoke.__file__)), '--repo', str(repo), '--host', 'codex', '--output', str(root / 'output'), '--skills-root', str(external), '--runner', '/definitely/missing/host', '--allow-live'], capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertIn('does not match candidate', result.stderr)
            self.assertFalse((root / 'output/identity.json').exists())

    def test_manifest_detects_bytes_mode_new_files_and_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            file = root / 'source'
            file.write_text('one')
            before = smoke.manifest(root)
            file.write_text('two')
            self.assertNotEqual(before, smoke.manifest(root))
            file.write_text('one')
            file.chmod(0o755)
            self.assertNotEqual(before, smoke.manifest(root))
            (root / 'extra').write_text('new')
            self.assertNotEqual(before, smoke.manifest(root))
            (root / 'link').symlink_to(file)
            with self.assertRaises(ValueError):
                smoke.manifest(root)

    def test_json_artifacts_refuse_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'report.json'
            smoke.write_json(path, {'status': 'original'})
            with self.assertRaises(FileExistsError):
                smoke.write_json(path, {'status': 'replacement'})
            self.assertEqual(json.loads(path.read_text())['status'], 'original')

    def test_live_opt_in_required_before_output_creation(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'not-created'
            result = subprocess.run([sys.executable, str(Path(smoke.__file__)), '--repo', directory, '--host', 'codex', '--output', str(output)], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('--allow-live is required', result.stderr)
            self.assertFalse(output.exists())

    def test_stage_is_detached_copy_and_includes_all_three_skills(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = root / 'repo'
            repo.mkdir()
            for name in ('e2e-reviewer', 'e2e-debugger', 'playwright-test-generator'):
                source = repo / 'skills' / name
                source.mkdir(parents=True)
                (source / 'SKILL.md').write_text(name)
            (repo / 'SETUP.md').write_text('continuation')
            skill = smoke.stage(repo, root / 'project', 'claude')
            (repo / 'skills/e2e-reviewer/SKILL.md').write_text('changed')
            self.assertEqual((skill / 'SKILL.md').read_text(), 'e2e-reviewer')
            self.assertTrue((skill.parent / 'e2e-debugger/SKILL.md').is_file())
            self.assertTrue((skill.parent / 'playwright-test-generator/SKILL.md').is_file())

    def test_timeout_terminates_owned_host_group(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            script = "import signal,time,pathlib,sys; signal.signal(signal.SIGTERM,lambda *_: (pathlib.Path(sys.argv[1]).write_text('terminated'),sys.exit(0))); time.sleep(30)"
            with (root / 'stdout').open('w') as stdout, (root / 'stderr').open('w') as stderr:
                with self.assertRaises(subprocess.TimeoutExpired):
                    smoke.execute([sys.executable, '-c', script, str(root / 'terminated')], root, stdout, stderr, 0.5)
            self.assertEqual((root / 'terminated').read_text(), 'terminated')


if __name__ == '__main__':
    unittest.main()
