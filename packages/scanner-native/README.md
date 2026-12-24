# Native call indexing for the 3.12.0 npm candidate

The npm launcher uses the matching Rust/Oxc package automatically. It indexes call spans, optional calls and possible direct soft assertions. Node checks every row against the TypeScript syntax tree before dispatch. TypeScript owns bindings, diagnostics, suppression and reports. A missing package, unsupported host, bad digest, timeout, parse failure or disagreement leaves the file on Node. This first version runs both parsers and makes no end-to-end speed guarantee.

The binary reads a bounded batch of source strings and extensions on stdin. Files above 1 MiB, inputs beyond 1,024 files or 4 MiB of source in a batch, and files outside the supported extension set stay on Node. The binary receives no project path. The skill launcher still uses the bundled Node scanner.

Set `E2E_SKILLS_ENGINE=node` for a control run. Set `E2E_SKILLS_ENGINE_TRACE=1` to print accepted and rejected index counts on stderr. Files skipped before row validation are in neither count.

## Build a private development package

Run from this directory on macOS or glibc Linux with Rust 1.98+, Node 22+ and npm. Use a fresh external directory. Use Node 24.21.0 and npm 11.19.1 for release packaging. The offline smoke needs both package metadata and locked tarballs.

```sh
work=$(mktemp -d)
export CARGO_TARGET_DIR="$work/target"
cargo test --locked --release
cargo build --locked --release
node collect.mjs "$work/target/release/e2e-call-index" "$work/input" "$(node -p "process.platform+'-'+process.arch")"
node stage.mjs "$work/input" "$work/stage" --local
mkdir "$work/deps"
cp ../scanner/package*.json "$work/deps"
(cd "$work/deps" && npm ci --ignore-scripts --no-audit --no-fund)
node -e 'for (const [k,v] of Object.entries(require("../scanner/package.json").dependencies)) console.log(k+"@"+v)' |
  while IFS= read -r spec; do npm cache add --ignore-scripts "$spec"; done
node smoke.mjs "$work/stage" "$work/smoke"
```

The native workflow runs on a push to `release/3.12.0-candidate` or by manual dispatch. It builds five host binaries. Node 24.21.0 and npm 11.19.1 pack the matrix once. Each host checks the npm receipts against the two archives it installs and runs the default and fallback tests. Keep all six archives and their receipts together. The matrix staging step requires all five and embeds the exact optional package versions and executable SHA-256 digests in the staged main package. The source checkout keeps its locked Node-only installation. Ordinary npm packing from the checkout does not stage Rust packages. Local builds use 3.12.0-dev.0. Matrix builds use that preview until the coordinated source version reaches 3.12.0. Review the native notices, host tests and release metadata before publication. This workflow never publishes.
