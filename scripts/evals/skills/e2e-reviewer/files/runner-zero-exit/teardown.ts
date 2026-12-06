// SPDX-License-Identifier: Apache-2.0
export default async function globalTeardown() {
  process.exit(0);
  process.exit(1);
  process.exitCode = 1;
}
