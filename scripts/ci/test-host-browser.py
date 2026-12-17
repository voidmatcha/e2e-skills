#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Offline transcript guards for the opt-in Codex browser canary."""
import copy
import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('browser_canary', ROOT / 'scripts/evals/host-first-use/browser.py')
canary = importlib.util.module_from_spec(spec)
spec.loader.exec_module(canary)
PROJECT = Path('/external/project')
PLAN = '# Plan\nOpen about:blank.\n'


def transcript():
    rows = []
    for filename, text in [('SKILL.md', '# Playwright Test Generator'), ('references/thin-rules.md', '# Playwright thin rules')]:
        rows.append({'type': 'item.completed', 'item': {'type': 'command_execution', 'command': 'cat .agents/skills/playwright-test-generator/' + filename,
                     'exit_code': 0, 'aggregated_output': text}})
    calls = [('generator_setup_page', {'plan': PLAN, 'seedFile': 'tests/seed.spec.ts'}, '### Paused at end of test. ready for interaction\n- Page URL: about:blank'),
             ('browser_navigate', {'url': 'about:blank', 'intent': canary.NAVIGATE_INTENT}, '### Page\n- Page URL: about:blank'),
             ('browser_close', {'intent': canary.CLOSE_INTENT}, '### Result\nNo open tabs. Navigate to a URL to create one.')]
    for index, (tool, arguments, text) in enumerate(calls):
        item = {'type': 'mcp_tool_call', 'id': str(index), 'server': 'playwright-test', 'tool': tool, 'arguments': arguments}
        rows.append({'type': 'item.started', 'item': copy.deepcopy(item)})
        item.update(status='completed', result={'content': [{'type': 'text', 'text': text}], 'isError': False}, error=None)
        rows.append({'type': 'item.completed', 'item': item})
    rows.append({'type': 'turn.completed'})
    return rows


def assess(rows, code=0, unchanged=True):
    raw = '\n'.join(json.dumps(row) for row in rows)
    return canary.assess(raw, PROJECT, PLAN, code, unchanged)['status']


class BrowserCanary(unittest.TestCase):
    def test_success_requires_tool_evidence(self):
        self.assertEqual(assess(transcript()), 'PASS')

    def test_final_claim_is_not_tool_evidence(self):
        self.assertEqual(assess([{'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'All tools passed; browser ready'}}]), 'FAIL')

    def test_completed_mcp_error_is_failure(self):
        for mutation in ({'error': {'message': 'failed'}}, {'status': 'failed'}, {'result': {'isError': True, 'content': [{'type': 'text', 'text': 'ready'}]}},
                         {'result': {'content': [{'type': 'text', 'text': '### Error\nBrowser missing'}]}}):
            with self.subTest(mutation=mutation):
                rows = transcript()
                rows[3]['item'].update(mutation)
                self.assertEqual(assess(rows), 'FAIL')

    def test_duplicate_missing_and_inconsistent_lifecycle(self):
        rows = transcript()
        for changed in (rows[:3] + rows[4:], rows + [rows[3]], rows[:2] + [rows[2]] + rows[2:]):
            self.assertEqual(assess(changed), 'FAIL')
        rows[3]['item']['arguments'] = {'plan': 'different'}
        self.assertEqual(assess(rows), 'FAIL')

    def test_each_tool_required_in_order(self):
        for index in (2, 4, 6):
            rows = transcript()
            del rows[index:index + 2]
            self.assertEqual(assess(rows), 'FAIL')
        rows = transcript()
        rows[4:8] = rows[6:8] + rows[4:6]
        self.assertEqual(assess(rows), 'FAIL')

    def test_wrong_seed_plan_url_server_or_missing_marker(self):
        for index, key, value in [(2, 'arguments', {'plan': PLAN, 'seedFile': 'other.ts'}),
                                   (2, 'arguments', {'plan': 'tests/plan.md', 'seedFile': 'tests/seed.spec.ts'}),
                                   (4, 'arguments', {'url': 'https://example.com'}),
                                   (4, 'server', 'different')]:
            rows = transcript()
            rows[index]['item'][key] = value
            rows[index + 1]['item'][key] = value
            self.assertEqual(assess(rows), 'FAIL')
        rows = transcript()
        rows[5]['item']['result']['content'][0]['text'] = 'Navigation succeeded'
        self.assertEqual(assess(rows), 'FAIL')

    def test_required_browser_intent_cannot_be_missing(self):
        # Playwright 1.62.1 testBackend.wrapBrowserTool adds required intent.
        for index, arguments in ((4, {'url': 'about:blank'}), (6, {})):
            rows = transcript()
            rows[index]['item']['arguments'] = arguments
            rows[index + 1]['item']['arguments'] = arguments
            self.assertEqual(assess(rows), 'FAIL')
        rows = transcript()
        rows[7]['item'].update(status='failed', result={'content': [{'type': 'text', 'text': 'Invalid input: expected string, received undefined'}]})
        self.assertEqual(assess(rows), 'FAIL')

    def test_skill_path_and_successful_output_both_required(self):
        for change in ({'exit_code': 1}, {'command': 'echo SKILL.md'}, {'aggregated_output': 'read succeeded'},
                       {'command': 'cat /some/other/SKILL.md'}):
            rows = transcript()
            rows[0]['item'].update(change)
            self.assertEqual(assess(rows), 'FAIL')

    def test_mutation_host_failure_and_no_turn_are_failures(self):
        self.assertEqual(assess(transcript(), unchanged=False), 'FAIL')
        self.assertEqual(assess(transcript(), code=1), 'FAIL')
        self.assertEqual(assess(transcript()[:-1]), 'FAIL')
        self.assertEqual(assess(transcript() + [{'type': 'turn.failed'}]), 'FAIL')

    def test_malformed_transcript(self):
        for raw in ('', 'not JSON', 'null', '{"type":"item.completed","item":null}'):
            self.assertEqual(canary.assess(raw, PROJECT, PLAN, 0, True)['status'], 'FAIL')


if __name__ == '__main__':
    unittest.main()
