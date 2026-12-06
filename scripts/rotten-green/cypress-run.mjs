#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// One bounded `cypress run` for cypress-flip.mjs (prototype, opt-in).
//
//   node cypress-run.mjs <job.json>
//
// The job names the project, the spec(s), config overrides and a result path. The outer process
// starts the real run in its own process group and kills that whole group on timeout or on a
// signal, so no Cypress/Electron process outlives a bounded run. The inner process calls the
// project's own Cypress through its Module API, which reports every test's final state.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const write = result => {
  const tmp = `${job.result}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(result));
  fs.renameSync(tmp, job.result);
};

if (process.argv[3] === '--inner') {
  const started = Date.now();
  try {
    const cypress = createRequire(path.join(job.cwd, 'package.json'))('cypress');
    const result = await cypress.run({
      // --spec is a glob list: escape glob characters so that `[id].cy.ts` selects itself.
      project: job.cwd, spec: job.specs.map(spec => spec.replace(/[[\]{}()*?!]/g, '\\$&')).join(','), quiet: true, testingType: 'e2e',
      ...(job.browser ? { browser: job.browser } : {}), ...(job.configFile ? { configFile: job.configFile } : {}),
      config: job.config, env: job.env ?? {},
    });
    write({
      seconds: (Date.now() - started) / 1000,
      launchError: result.status === 'failed' ? String(result.message ?? 'cypress could not run') : null,
      runs: (result.runs ?? []).map(run => ({
        spec: run.spec?.absolute ?? run.spec?.relative ?? null, error: run.error ?? null,
        tests: (run.tests ?? []).map(test => ({ title: test.title, state: test.state, error: test.displayError ? String(test.displayError).slice(0, 1200) : null })),
      })),
    });
    process.exit(0);
  } catch (error) {
    write({ seconds: (Date.now() - started) / 1000, launchError: String(error?.message ?? error), runs: [] });
    process.exit(1);
  }
} else {
  const log = fs.openSync(job.log, 'w');
  const child = spawn(process.execPath, [SELF, process.argv[2], '--inner'], { cwd: job.cwd, detached: true, stdio: ['ignore', log, log], env: process.env });
  const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
  // The flipper that started this run is the owner. Record the group for --recover, and stop the
  // run as soon as the owner is gone (SIGKILL, OOM): a run must not outlive it and keep using a
  // spec that --recover is about to restore.
  const owner = process.ppid;
  if (job.group) fs.writeFileSync(job.group, JSON.stringify({ pgid: child.pid, owner, job: process.argv[2] }));
  const watch = setInterval(() => {
    let alive = process.ppid === owner;
    if (alive) try { process.kill(owner, 0); } catch (error) { alive = error.code === 'EPERM'; }
    if (!alive) { killGroup(); process.exit(137); }
  }, 500);
  watch.unref();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killGroup(); }, job.timeout * 1000);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { killGroup(); process.exit(130); });
  child.on('exit', code => {
    clearTimeout(timer);
    // The Module API resolves after the browser closed, but helpers may linger: clear the group.
    killGroup();
    if (timedOut) write({ timedOut: true, seconds: job.timeout, launchError: null, runs: [] });
    process.exit(timedOut ? 124 : code ?? 1);
  });
}
