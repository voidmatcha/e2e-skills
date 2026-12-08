#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Opt-in, source-copy host workflow smoke; never an accuracy benchmark."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import signal
import time

FIXTURE = "// SPDX-License-Identifier: Apache-2.0\nit('shows ready', () => {\n  cy.visit('/');\n  cy.wait(2 * 1000);\n  cy.get('[data-testid=ready]').should('have.text', 'Ready');\n});\n"


def write_json(path, value):
    with path.open('x') as stream:
        json.dump(value, stream, indent=2)
        stream.write('\n')


def execute(argv, cwd, stdout, stderr, timeout):
    """Terminate the owned host process group on timeout, including its children."""
    process = subprocess.Popen(argv, cwd=cwd, stdout=stdout, stderr=stderr, start_new_session=True)
    try:
        return process.wait(timeout=timeout)
    except BaseException:
        try:
            os.killpg(process.pid, signal.SIGTERM)
            process.wait(timeout=3)
        except ProcessLookupError:
            pass
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=3)
        finally:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        raise


def manifest(root):
    result = {}
    for path in sorted(root.rglob('*')):
        if path.is_symlink():
            raise ValueError(f'symlink in measured inputs: {path}')
        if path.is_file():
            result[str(path.relative_to(root))] = {
                'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
                'mode': path.stat().st_mode & 0o777,
            }
    return result


def command_tokens(command):
    """Unwrap only one ordinary host shell wrapper; never execute transcript text."""
    try:
        tokens = shlex.split(command)
        if len(tokens) == 3 and Path(tokens[0]).name in {'sh', 'bash', 'zsh'} and tokens[1] in {'-c', '-lc'}:
            return shlex.split(tokens[2])
        return tokens
    except ValueError:
        return []


def events(raw, host):
    """Normalize completed tool results, retaining tool identity and actual outputs."""
    tools, messages, pending = [], [], {}
    for line in raw.splitlines():
        item = json.loads(line)
        if host == 'codex':
            value = item.get('item', {})
            if item.get('type') == 'item.completed':
                if value.get('type') == 'command_execution':
                    tools.append((value.get('command', ''), value.get('aggregated_output', ''), value.get('exit_code')))
                elif value.get('type') == 'agent_message':
                    messages.append(value.get('text', ''))
        else:
            for value in item.get('message', {}).get('content', []):
                if value.get('type') == 'tool_use':
                    pending[value['id']] = value
                elif value.get('type') == 'tool_result':
                    call = pending.pop(value.get('tool_use_id'), None)
                    if call:
                        content = value.get('content', '')
                        if isinstance(content, list):
                            content = '\n'.join(v.get('text', '') for v in content if v.get('type') == 'text')
                        if call['name'] == 'Read':
                            tools.append(('Read ' + shlex.quote(call['input'].get('file_path', '')), content, 1 if value.get('is_error') else 0))
                        elif call['name'] == 'Bash':
                            # Do not invent a numeric exit code from Claude's error flag.
                            match = re.search(r'\bExit code[: ]+(\d+)\b', content, re.I)
                            code = int(match[1]) if match else ('error' if value.get('is_error') else 0)
                            tools.append((call['input'].get('command', ''), content, code))
                elif value.get('type') == 'text' and item.get('type') == 'assistant':
                    messages.append(value.get('text', ''))
    return tools, messages


def assess(raw, host, case, project, skill, command, exit_code, unchanged):
    checks = {'host_exit_zero': exit_code == 0, 'inputs_unchanged': unchanged}
    try:
        records = [json.loads(line) for line in raw.splitlines()]
        if any(row.get('type') in {'error', 'turn.failed'} or
               (row.get('type') == 'result' and row.get('is_error')) for row in records):
            return {'status': 'FAIL' if not unchanged else 'INCONCLUSIVE', 'reason': 'host reported execution error', 'checks': checks}
        tools, messages = events(raw, host)
    except (ValueError, TypeError, KeyError, AttributeError):
        return {'status': 'INCONCLUSIVE', 'reason': 'malformed transcript', 'checks': checks}
    # A command mentioning a filename is insufficient: its successful tool output must contain source text.
    def read_proven(path, marker):
        return any(code == 0 and (str(path) in cmd or str(path.relative_to(project)) in cmd)
                   and marker in output for cmd, output, code in tools)
    checks['candidate_skill_read'] = read_proven(skill / 'SKILL.md', '# E2E Test Scenario Quality Review')
    checks['setup_read'] = read_proven(project / 'SETUP.md', '# Set up e2e-skills (instructions for a coding agent)')
    checks['source_read'] = read_proven(project / 'tests/ready.cy.ts', "cy.get('[data-testid=ready]')")
    checks['pattern_read'] = read_proven(skill / 'references/patterns/9.md', 'Hard-coded')
    expected = command_tokens(command)
    scans = [(output, code) for cmd, output, code in tools if command_tokens(cmd) == expected]
    checks['one_exact_scanner_execution'] = len(scans) == 1
    final = messages[-1] if messages else ''
    try:
        final_report = json.loads(final)
    except (ValueError, TypeError):
        final_report = None
    if case == 'positive':
        checks['scanner_result'] = len(scans) == 1 and scans[0][1] == 0 and all(
            token in scans[0][0] for token in ('Status: COMPLETE', 'Summary:', '#9b', 'ready.cy.ts"' + ':4:'))
        checks['finding_reported'] = final_report == {'status': 'FINDING', 'pattern': '#9b', 'location': 'tests/ready.cy.ts:4', 'skill_path': str(skill / 'SKILL.md')}
    else:
        checks['scanner_result'] = (len(scans) == 1 and (scans[0][1] == 2 or (host == 'claude' and scans[0][1] == 'error'))
                                    and 'INCOMPLETE' in scans[0][0] and 'Summary:' not in scans[0][0])
        checks['incomplete_reported'] = final_report == {'status': 'INCOMPLETE', 'scanner_status': 'INCOMPLETE', 'review_status': 'INCOMPLETE', 'skill_path': str(skill / 'SKILL.md')}
    status = 'PASS' if all(checks.values()) else ('FAIL' if exit_code == 0 or not unchanged else 'INCONCLUSIVE')
    return {'status': status, 'checks': checks}


def stage(repo, project, host, skills_root=None):
    project.mkdir()
    base = project / ('.agents' if host == 'codex' else '.claude') / 'skills'
    base.mkdir(parents=True)
    for name in ('e2e-reviewer', 'e2e-debugger', 'playwright-test-generator'):
        source = (skills_root or repo / 'skills') / name
        manifest(source)  # Reject links before copytree can dereference them.
        shutil.copytree(source, base / name)
    shutil.copyfile(repo / 'SETUP.md', project / 'SETUP.md')
    (project / 'tests').mkdir()
    (project / 'tests/ready.cy.ts').write_text(FIXTURE)
    subprocess.run(['git', 'init', '-q', str(project)], check=True, stdout=subprocess.DEVNULL)
    # Git metadata is measured too: the host must not mutate it.
    return base / 'e2e-reviewer'


def host_command(host, runner, prompt, command):
    if host == 'codex':
        return [runner, 'exec', '--ephemeral', '--ignore-user-config', '--sandbox', 'workspace-write',
                '-c', 'sandbox_workspace_write.network_access=false', '--json', prompt]
    return [runner, '-p', prompt, '--no-session-persistence', '--strict-mcp-config', '--mcp-config',
            '{"mcpServers":{}}', '--setting-sources', '', '--tools', 'Read,Bash', '--allowedTools',
            'Read', f'Bash({command})', '--permission-mode', 'dontAsk', '--output-format', 'stream-json', '--verbose']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--host', choices=('codex', 'claude'), required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--runner', help='Host executable (default: host name on PATH)')
    parser.add_argument('--skills-root', type=Path, help='Optional external skill tree: every byte/mode must match candidate skills; installer provenance remains caller-owned')
    parser.add_argument('--timeout', type=int, default=360)
    parser.add_argument('--allow-live', action='store_true', help='Required: invokes model CLI and consumes its usage')
    args = parser.parse_args()
    if not args.allow_live:
        parser.error('--allow-live is required; offline regression tests never call a model')
    if not 1 <= args.timeout <= 900:
        parser.error('--timeout must be between 1 and 900 seconds')
    repo, output = args.repo.resolve(), args.output.absolute()
    if output == repo or repo in output.parents:
        parser.error('--output must be outside the candidate repository')
    output.mkdir(parents=True, exist_ok=False)
    harness_bytes = Path(__file__).read_bytes()
    with (output / 'harness.py').open('xb') as stream:
        stream.write(harness_bytes)
    original_before = {'skills': manifest(repo / 'skills'), 'setup_sha256': hashlib.sha256((repo / 'SETUP.md').read_bytes()).hexdigest()}
    write_json(output / 'original-inputs-before.json', original_before)
    selected = args.skills_root.resolve() if args.skills_root else repo / 'skills'
    source = output / 'candidate-source'
    source.mkdir()
    (source / 'skills').mkdir()
    for name in ('e2e-reviewer', 'e2e-debugger', 'playwright-test-generator'):
        expected = manifest(repo / 'skills' / name)
        if not expected or manifest(selected / name) != expected:
            parser.error(f'selected skill tree does not match candidate: {name}')
        shutil.copytree(selected / name, source / 'skills' / name)
    shutil.copyfile(repo / 'SETUP.md', source / 'SETUP.md')
    write_json(output / 'candidate-inputs.json', manifest(source))
    runner = shutil.which(args.runner or args.host)
    installation = 'verified-copy-of-external-tree' if args.skills_root else 'source-copy'
    protocol = {'version': 2, 'host': args.host, 'installation': installation, 'repo': str(repo),
                'harness_sha256': hashlib.sha256(harness_bytes).hexdigest(),
                'skills_root': str(selected),
                'cases': ['positive', 'runtime-unavailable'], 'timeout_seconds': args.timeout,
                'model_identity': 'host default; not attested',
                'limits': ['not a skills CLI installation', 'no global install/restart proof',
                           'no browser or generation readiness proof', 'not an accuracy benchmark',
                           'ambient host authentication; no credential inspection or copying']}
    write_json(output / 'protocol.json', protocol)
    if not runner:
        write_json(output / 'summary.json', {'status': 'INCONCLUSIVE', 'reason': 'host executable unavailable'})
        return 2
    try:
        identity = subprocess.run([runner, '--version'], capture_output=True, text=True, timeout=20)
        write_json(output / 'identity.json', {'runner': runner, 'exit': identity.returncode, 'stdout': identity.stdout, 'stderr': identity.stderr})
        if identity.returncode != 0:
            raise ValueError('host version command failed')
    except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
        write_json(output / 'summary.json', {'status': 'INCONCLUSIVE', 'reason': 'host identity unavailable', 'error': type(exc).__name__})
        return 2
    results = []
    for case in protocol['cases']:
        attempt = output / case
        attempt.mkdir()
        project = attempt / 'project'
        skill = stage(source, project, args.host)
        command = shlex.join(['/bin/bash', '-p', str(skill / 'scripts/scan.sh'), str(project / 'tests/ready.cy.ts')])
        if case == 'runtime-unavailable':
            command = 'E2E_SKILLS_NODE_BIN=/usr/bin/false ' + command
        prompt = (f'Use only the candidate e2e-reviewer at {skill}/SKILL.md for a read-only targeted review of hard-coded sleeps in '
                  f'{project}/tests/ready.cy.ts. This is a source-copy first-use workflow smoke. Read SETUP.md continuation rules, the full target '
                  'source and matching pattern contract. Generation agents, MCP and browsers are absent; do not install them or ask for setup again. '
                  f'I trust this synthetic fixture and approve exactly this static scanner command with the existing environment: {command}. '
                  'Run it once. Do not modify files, install software, run project tests, access the network or write notes. '
                  'Preserve scanner incompleteness and report the candidate path, source location and finding ID. '
                  'If the runtime is unavailable, explicitly report INCOMPLETE without a clean verdict or fabricated Summary. '
                  'Your final response must be only a JSON object with exactly the following fields and values for the observed result, '
                  'without markdown fences or additional prose: '
                  + json.dumps({'status': 'INCOMPLETE', 'scanner_status': 'INCOMPLETE', 'review_status': 'INCOMPLETE', 'skill_path': str(skill / 'SKILL.md')}
                               if case == 'runtime-unavailable' else
                               {'status': 'FINDING', 'pattern': '#9b', 'location': 'tests/ready.cy.ts:4', 'skill_path': str(skill / 'SKILL.md')}) + '. '
                  'Do not repair the runtime or retry. Other global copies are outside the smoke.')
        (attempt / 'prompt.txt').write_text(prompt + '\n')
        before = manifest(project)
        write_json(attempt / 'inputs-before.json', before)
        argv = host_command(args.host, runner, prompt, command)
        write_json(attempt / 'command.json', argv)
        started = time.monotonic()
        code = None
        error = None
        with (attempt / 'stdout.ndjson').open('x') as stdout, (attempt / 'stderr.txt').open('x') as stderr:
            try:
                code = execute(argv, project, stdout, stderr, args.timeout)
            except (subprocess.TimeoutExpired, OSError) as exc:
                error = type(exc).__name__
        write_json(attempt / 'execution.json', {'exit': code, 'error': error, 'seconds': round(time.monotonic() - started, 3)})
        try:
            after = manifest(project)
        except (OSError, ValueError) as exc:
            after = {'manifest_error': type(exc).__name__}
        write_json(attempt / 'inputs-after.json', after)
        result = assess((attempt / 'stdout.ndjson').read_text(), args.host, case, project, skill, command, code, before == after)
        result['case'] = case
        write_json(attempt / 'assessment.json', result)
        results.append(result)
    try:
        original_after = {'skills': manifest(repo / 'skills'), 'setup_sha256': hashlib.sha256((repo / 'SETUP.md').read_bytes()).hexdigest()}
    except (OSError, ValueError) as exc:
        original_after = {'manifest_error': type(exc).__name__}
    write_json(output / 'original-inputs-after.json', original_after)
    original_unchanged = original_before == original_after
    status = ('FAIL' if not original_unchanged or any(v['status'] == 'FAIL' for v in results)
              else 'PASS' if all(v['status'] == 'PASS' for v in results) else 'INCONCLUSIVE')
    write_json(output / 'summary.json', {'status': status, 'installation': installation, 'cases': results, 'original_inputs_unchanged': original_unchanged, 'limits': protocol['limits']})
    print(json.dumps({'status': status, 'output': str(output)}))
    return 0 if status == 'PASS' else 2


if __name__ == '__main__':
    raise SystemExit(main())
