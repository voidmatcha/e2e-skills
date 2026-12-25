// SPDX-License-Identifier: Apache-2.0
// Playwright names several detectors look up. One list each, so that adding a
// matcher or a runner reaches every detector that uses it.

// Matchers that return a promise and wait (toPass and poll are separate).
export const ASYNC_MATCHERS = new Set((
  'toBeAttached toBeChecked toBeDisabled toBeEditable toBeEmpty toBeEnabled ' +
  'toBeFocused toBeHidden toBeInViewport toBeOK toBeVisible toContainClass ' +
  'toContainText toHaveAccessibleDescription toHaveAccessibleErrorMessage toHaveAccessibleName toHaveAttribute toHaveCSS ' +
  'toHaveClass toHaveCount toHaveId toHaveJSProperty toHaveRole toHaveScreenshot ' +
  'toHaveText toHaveTitle toHaveURL toHaveValue toHaveValues toMatchAriaSnapshot'
).split(' '));
// The subset whose subject is a Locator.
export const LOCATOR_MATCHERS = new Set([...ASYNC_MATCHERS].filter(name => !['toBeOK', 'toHaveURL', 'toHaveTitle'].includes(name)));

// Other runners' modules: their test and expect follow other rules.
export const FOREIGN_RUNNERS = new Set(['vitest', 'jest', '@jest/globals', 'node:test', 'bun:test', 'mocha', '@wdio/globals']);
