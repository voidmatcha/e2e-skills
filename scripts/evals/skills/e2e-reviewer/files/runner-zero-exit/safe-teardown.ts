// SPDX-License-Identifier: Apache-2.0
export default async function globalTeardown() {
  process.exitCode = 1;
}
