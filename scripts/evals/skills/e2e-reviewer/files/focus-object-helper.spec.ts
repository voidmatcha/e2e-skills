// SPDX-License-Identifier: Apache-2.0
import { test } from '@playwright/test';

export function project(o) { const x = { only: o.only }; return x; }
const focused = { only: test.only };
focused.only('real focus', () => {});
