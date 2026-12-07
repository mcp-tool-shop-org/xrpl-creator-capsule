# Contributing to XRPL Creator Capsule

Thank you for your interest in contributing to XRPL Creator Capsule.

## Prerequisites

- **Node.js 22+** (`engines.node >= 22.0.0`)
- **Rust stable** (for desktop backend changes under `app/src-tauri/`)

## Local Setup & Verification

```bash
npm ci
bash verify.sh
```

`verify.sh` is the single source of truth for TypeScript type checks and unit/property tests:

1. Strict TypeScript build-mode type check across all project graphs:
   `npx tsc -b tsconfig.json app/tsconfig.json artifacts/tsconfig.json`
2. Engine & CLI test suite (including deterministic `fast-check` property-based fuzz tests):
   `npx vitest run`
3. Desktop frontend test suite:
   `cd app && npx vitest run`

When modifying Rust code under `app/src-tauri/`, build the frontend bundle first (`npm --prefix app run build`), then verify with:

```bash
cd app/src-tauri
cargo check --all-targets --locked
cargo test --locked
```

When adding, removing, or moving files, verify the repository boundary map matches CI:

```bash
npx --yes @dogfood-lab/atlas@1.28.0 check
```

## Guidelines

- Keep all automated tests deterministic with zero live network calls.
- Preserve strict TypeScript compilation with zero errors (`strict: true` across all `tsconfig.json` graphs).
- Respect the Mainnet write guard (`--network mainnet --allow-mainnet-write`) and never commit wallet seeds or credentials.
- Report bugs via [GitHub Issues](https://github.com/mcp-tool-shop-org/xrpl-creator-capsule/issues/new/choose).
- Report security vulnerabilities privately per [SECURITY.md](SECURITY.md).
