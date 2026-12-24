#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { setCallIndexProvider } from './source.mjs';
import { nativeCalls } from './native-calls.mjs';

let accepted = 0, checked = 0;
if (process.env.E2E_SKILLS_ENGINE !== 'node') {
  setCallIndexProvider(sources => nativeCalls(sources, valid => {
    checked++;
    if (valid) accepted++;
  }));
}
await import('./cli.mjs');
if (process.env.E2E_SKILLS_ENGINE_TRACE === '1') {
  process.stderr.write('call-index rust=' + accepted + ' rejected=' + (checked - accepted) + '\n');
}
