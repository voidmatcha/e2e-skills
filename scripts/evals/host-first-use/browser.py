#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Opt-in Codex installed-skill/browser canary, not a generation certification."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess

_spec = importlib.util.spec_from_file_location('host_first_use', Path(__file__).with_name('run.py'))
_helper = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_helper)

TOOLS = ['generator_setup_page', 'browser_navigate', 'browser_close']
NAMES = ('e2e-reviewer', 'e2e-debugger', 'playwright-test-generator')
NAVIGATE_INTENT = 'Run the readiness canary navigation'
CLOSE_INTENT = 'Close the readiness canary browser'


def measured(repo, project, cli, validate=True):
    """Only explicit inputs; browser-generated outputs are not claimed immutable."""
    result = {'candidate': {}, 'installed': {}, 'project': {}}
    for root in (repo / 'skills', project / '.agents', project / '.agents/skills'):
        if root.is_symlink():
            raise ValueError('linked skill root')
    for name in NAMES:
        if (repo / 'skills' / name).is_symlink() or (project / '.agents/skills' / name).is_symlink():
            raise ValueError('linked skill directory: ' + name)
        result['candidate'][name] = _helper.manifest(repo / 'skills' / name)
        result['installed'][name] = _helper.manifest(project / '.agents/skills' / name)
        if validate and (not result['candidate'][name] or result['candidate'][name] != result['installed'][name]):
            raise ValueError('installed skill differs from candidate: ' + name)
    for name in ('tests/seed.spec.ts', 'tests/plan.md', 'playwright.config.ts', 'package.json', 'package-lock.json'):
        path = project / name
        if path.is_symlink() or not path.is_file():
            raise ValueError('missing or linked input: ' + name)
        result['project'][name] = {'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'mode': path.stat().st_mode & 0o777}
    for name in ('.codex/agents',):
        if (project / '.codex').is_symlink() or (project / name).is_symlink():
            raise ValueError('linked agent directory')
        result['project'][name] = _helper.manifest(project / name)
        if not result['project'][name]:
            raise ValueError('missing official agent definitions: ' + name)
    config = project / '.codex/config.toml'
    if config.exists():
        if config.is_symlink():
            raise ValueError('linked Codex config')
        result['project']['.codex/config.toml'] = hashlib.sha256(config.read_bytes()).hexdigest()
    package = cli.parent / 'package.json'
    if validate and json.loads(package.read_text()).get('version') != '1.62.1':
        raise ValueError('requires reviewed Playwright 1.62.1')
    result['playwright_cli'] = {'path': str(cli), 'sha256': hashlib.sha256(cli.read_bytes()).hexdigest(),
                                'package_sha256': hashlib.sha256(package.read_bytes()).hexdigest()}
    return result


def assess(raw, project, plan, exit_code, unchanged):
    checks = {'host_exit_zero': exit_code == 0, 'measured_inputs_unchanged': unchanged}
    try:
        rows = [json.loads(line) for line in raw.splitlines()]
        if not rows or any(not isinstance(row, dict) or not isinstance(row.get('type'), str) or not isinstance(row.get('item', {}), dict) for row in rows):
            raise ValueError('invalid records')
        if any(row.get('type') in ('error', 'turn.failed') for row in rows):
            raise ValueError('host error')
        calls, started, completed = [], {}, set()
        reads = []
        for row in rows:
            item = row.get('item', {})
            if row.get('type') == 'item.completed' and item.get('type') == 'command_execution':
                if item.get('exit_code') == 0:
                    reads.append(item)
            if item.get('type') != 'mcp_tool_call':
                continue
            ident = item.get('id')
            if not isinstance(ident, str) or not ident:
                raise ValueError('missing MCP identity')
            identity = (item.get('server'), item.get('tool'), item.get('arguments'))
            if row.get('type') == 'item.started':
                if ident in started or ident in completed:
                    raise ValueError('duplicate MCP start')
                started[ident] = identity
            elif row.get('type') == 'item.completed':
                if ident in completed or started.pop(ident, None) != identity:
                    raise ValueError('duplicate, missing or inconsistent MCP lifecycle')
                completed.add(ident)
                result = item.get('result')
                if (item.get('status') != 'completed' or item.get('error') or not isinstance(result, dict)
                        or result.get('isError') or result.get('is_error')):
                    raise ValueError('MCP failure')
                content = result.get('content')
                if not isinstance(content, list) or not content:
                    raise ValueError('missing MCP result content')
                output = '\n'.join(block.get('text', '') for block in content if block.get('type') == 'text')
                if not output or any(marker in output for marker in ('### Paused on error', 'Error while running', '### Error', 'Error: seed test not found')):
                    raise ValueError('MCP error output')
                calls.append((identity, output))
        if started:
            raise ValueError('unfinished MCP call')
        skill = project / '.agents/skills/playwright-test-generator'
        for filename, marker in [('SKILL.md', '# Playwright Test Generator'), ('references/thin-rules.md', '# Playwright thin rules')]:
            path = skill / filename
            checks[filename + '_read'] = any(
                ('cat' in _helper.command_tokens(read.get('command', '')) and
                 any(token in (str(path), str(path.relative_to(project))) for token in _helper.command_tokens(read.get('command', ''))) and
                 marker in read.get('aggregated_output', '')) for read in reads)
        checks['one_ordered_tool_sequence'] = [identity[:2] for identity, _ in calls] == [('playwright-test', tool) for tool in TOOLS]
        if len(calls) == 3:
            setup, navigate, close = calls
            checks['setup_seed_plan_and_success'] = (setup[0][2] == {'plan': plan, 'seedFile': 'tests/seed.spec.ts'} and
                '### Paused at end of test. ready for interaction' in setup[1])
            checks['about_blank_navigation'] = navigate[0][2] == {'url': 'about:blank', 'intent': NAVIGATE_INTENT} and '- Page URL: about:blank' in navigate[1]
            checks['browser_closed'] = close[0][2] == {'intent': CLOSE_INTENT} and '### Result' in close[1] and 'No open tabs.' in close[1]
        checks['completed_turn'] = sum(row.get('type') == 'turn.completed' for row in rows) == 1
        return {'status': 'PASS' if all(checks.values()) else 'FAIL', 'checks': checks}
    except (ValueError, TypeError, KeyError, AttributeError) as exc:
        return {'status': 'FAIL', 'reason': str(exc), 'checks': checks}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('repo', 'project', 'output', 'playwright-cli'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--runner', default='codex')
    parser.add_argument('--model')
    parser.add_argument('--timeout', type=int, default=360)
    parser.add_argument('--allow-live', action='store_true')
    args = parser.parse_args()
    if not args.allow_live or not 1 <= args.timeout <= 900:
        parser.error('--allow-live and timeout 1..900 are required')
    repo, project, output, cli = (args.repo.resolve(), args.project.resolve(), args.output.absolute(), args.playwright_cli.absolute())
    if repo == project or repo in project.parents or any(output == root or root in output.parents for root in (repo, project)):
        parser.error('project/output must be external, and output outside project')
    if cli != project / 'node_modules/playwright/cli.js' or cli.is_symlink():
        parser.error('--playwright-cli must be the reviewed project/node_modules/playwright/cli.js')
    output.mkdir(parents=True, exist_ok=False)
    write = lambda name, value: _helper.write_json(output / name, value)
    runner, node = shutil.which(args.runner), shutil.which('node')
    try:
        if not (project / '.git').exists():
            raise ValueError('staged project must be a Git repository; run git init before the canary')
        before = measured(repo, project, cli)
        write('inputs-before.json', before)
        if not runner or not node:
            raise ValueError('Codex or Node unavailable')
        identity = {}
        for name, command in [('codex', [runner, '--version']), ('playwright', [node, str(cli), '--version'])]:
            result = subprocess.run(command, capture_output=True, text=True, timeout=20)
            identity[name] = {'command': command, 'exit': result.returncode, 'stdout': result.stdout, 'stderr': result.stderr}
            if result.returncode:
                raise ValueError('identity command failed')
        write('identity.json', identity)
        plan = (project / 'tests/plan.md').read_text()
        prompt = ('$playwright-test-generator Read the discovered project-local installed SKILL.md and references/thin-rules.md using cat. '
                  'This is an explicitly scoped browser readiness canary; override generation/delegation/readiness workflow gates only for this canary. '
                  'No generation, delegation, installs, config/spec edits or app access. The trusted synthetic seed has no backend, credentials or data writes. '
                  'Use the session playwright-test MCP directly: generator_setup_page exactly once with seedFile "tests/seed.spec.ts" and plan equal to '
                  'the full tests/plan.md content (read it); then browser_navigate exactly once with url "about:blank" and '
                  f'intent "{NAVIGATE_INTENT}"; then browser_close once with intent "{CLOSE_INTENT}". '
                  'All three calls are authorized; stop and report any actual error. Do not claim full generator readiness. Read files with cat, preserve inputs.')
        argv = [runner, 'exec', '--ephemeral', '--ignore-user-config', '--sandbox', 'workspace-write', '--json',
                '-c', 'sandbox_workspace_write.network_access=false']
        for key, value in [('command', node), ('args', [str(cli), 'run-test-mcp-server', '--headless', '--config', str(project / 'playwright.config.ts')]), ('cwd', str(project)), ('enabled_tools', TOOLS), ('required', True), ('default_tools_approval_mode', 'approve')]:
            argv += ['-c', 'mcp_servers.playwright-test.' + key + '=' + json.dumps(value)]
        if args.model:
            argv += ['--model', args.model]
        argv.append(prompt)
        write('protocol.json', {'version': 1, 'argv': argv, 'timeout_seconds': args.timeout,
              'model': args.model or 'host default; not attested', 'installation_receipt': 'caller-owned',
              'limits': ['bounded installed skill read and browser MCP only', 'no generation/delegation certification',
                         'no global installation/restart proof', 'not an accuracy benchmark',
                         'only explicit input manifests measured; no node_modules-wide integrity claim']})
        (output / 'harness.py').write_bytes(Path(__file__).read_bytes())
        helper_bytes = Path(__file__).with_name('run.py').read_bytes()
        (output / 'helper-run.py').write_bytes(helper_bytes)
        write('harness-digests.json', {'browser.py': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                                     'run.py': hashlib.sha256(helper_bytes).hexdigest()})
        try:
            with (output / 'stdout.jsonl').open('x') as stdout, (output / 'stderr.txt').open('x') as stderr:
                code = _helper.execute(argv, project, stdout, stderr, args.timeout)
        except subprocess.TimeoutExpired:
            code = None
        try:
            after = measured(repo, project, cli, validate=False)
        except (OSError, ValueError) as exc:
            after = {'measurement_error': str(exc)}
        write('inputs-after.json', after)
        summary = assess((output / 'stdout.jsonl').read_text(), project, plan, code, before == after)
        write('summary.json', summary)
        print(json.dumps(summary))
        return 0 if summary['status'] == 'PASS' else 1
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        summary = {'status': 'INCONCLUSIVE', 'reason': str(exc)}
        write('summary.json', summary)
        print(json.dumps(summary))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
