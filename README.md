# aegis-garuda-core

Lightweight Node.js ESM edge daemon and modular skill quarantine/lifecycle engine for local-first automation, mesh synchronization, and diagnostic/energy patrol missions.

## Overview

`aegis-garuda-core` is designed to keep core runtime operations modular, lightweight, and easy to inspect or extend by open-source contributors:

- **Entrypoint & Watchdog:** Runs via `daemon.js` (`"type": "module"`, `"main": "daemon.js"`) with `start_daemon.sh` for process supervision.
- **Connectors & Core Engine:** Organizes bus/transport, mesh sync, orchestration, policy, and connector packs cleanly under `core/` and `connectors/`.
- **Skill Quarantine & Lifecycle (`core/skill_gate.js`):** Screens incoming `.js`/`.mjs` skill files (size limits, risky pattern checks, syntax/module validation), isolates risky or broken files in quarantine, enforces retention caps, and archives stale skills.
- **Local Data Isolation:** Keeps runtime state, journals, local dashboards, and sensitive local files out of Git via `.gitignore`.

## Project Structure

```text
.
├── cli.js
├── connectors/
├── core/
├── daemon.js
├── node_b.js
├── package.json
├── start_daemon.sh
├── .gitignore
└── LICENSE
