# Pixels — Decentralized Privacy-Auditable Federated Learning & Edge-SLM Living Lab

A local-first peer-to-peer (P2P) research testbed designed for the **Centre for Applied & Responsible AI (CARA)** to empirically study **differential privacy, Byzantine robustness, demographic group fairness, and sovereign on-device SLM auditing** over real local area networks or reproducible headless sweeps.

---

## Core Research Questions Supported

1. **Robustness–Fairness Tradeoff under Non-IID Skew**:
   *When nodes hold demographically skewed private data (`majority_heavy`, `minority_heavy`, `label_skew`), how do Byzantine-robust aggregators (Krum, Multi-Krum, Coordinate-wise Median, Trimmed Mean) affect minority-group accuracy and Demographic Parity / Equalized Odds compared to FedAvg and FedProx?*
2. **Privacy–Utility–Attack-Success Tradeoff**:
   *What is the empirical utility cost and Membership Inference Attack (MIA ROC-AUC) reduction achieved by $L_2$-clipped Gaussian Differential Privacy with Rényi Differential Privacy (RDP) accounting across $(\varepsilon, \delta)$ budgets?*
3. **Sovereign On-Device SLM Governance**:
   *Can quantized local Small Language Models (via local Ollama) audit structured FL telemetry, explain fairness/robustness shifts, and synthesize Responsible AI Model Cards without sending sensitive data to external cloud APIs?*

---

## Architecture & Security Guarantees

- **Loopback-Isolated Local Control Plane** ([src/server/httpServer.js](src/server/httpServer.js)):
  - Static UI ([public/](public/index.html)) and local APIs (`/api/local-token`, `/api/audit-ledger`, `/api/ollama/generate`, `WS /local-api`) reject non-loopback HTTP/WS requests (`403 Forbidden`) and require a per-session `sessionToken`.
  - `POST /api/ollama/generate` enforces strict loopback-only host validation (`localhost`, `127.0.0.1`, `::1`) to prevent SSRF.
  - Strict `Content-Security-Policy` (`script-src 'self'`) with zero inline event handlers and XSS-safe DOM rendering ([public/js/dom.js](public/js/dom.js)).
- **Ed25519 Signed P2P Flood Mesh** ([src/server/mesh.js](src/server/mesh.js), [src/server/crypto.js](src/server/crypto.js)):
  - Every node generates an Ed25519 keypair, signs outbound `mesh-broadcast` envelopes over canonicalized JSON, and drops unsigned/tampered peer messages before delivery or relay.
  - Bounded `seenReliable` / `seenEphemeral` deduplication + TTL decrement eliminate cyclic broadcast storms.
- **SHA-256 Hash-Chained Audit Ledger** ([src/server/ledger.js](src/server/ledger.js)):
  - Records FL updates, global aggregations, cohort simulations, benchmark sweeps, and MIA audits in an append-only hash chain verifiable via `/api/audit-ledger` or the Research Lab UI.

---

## Quick Start

### Prerequisites
- Node.js `>= 20` (tested on Node `v26.0.0`)
- Optional: local [Ollama](https://ollama.com) instance running on `http://localhost:11434` for live local SLM inference (falls back cleanly to built-in offline telemetry analysis).

### Install & Run
```sh
npm install
npm start            # Launch Electron desktop node
npm run start:server # Or launch standalone Node HTTP/WS node on http://127.0.0.1:3000
```

### Run Automated Tests
```sh
npm test
```

### Run Headless Reproducible Benchmarks
```sh
npm run benchmark -- --preset robustness_vs_fairness --rounds 4 --out results
npm run benchmark -- --preset privacy_utility_tradeoff --rounds 4 --out results
npm run benchmark -- --manifest experiments/robustness-vs-fairness.json --out results
```

Each benchmark run writes three artifacts to `--out`:
- `<id>-seed<seed>-results.csv` (tidy round-by-round telemetry for pandas / R / LaTeX)
- `<id>-seed<seed>-model-card.md` (Mitchell-style Responsible AI Model Card)
- `<id>-seed<seed>-report.json` (full experiment trajectories + manifest + audit bundle)

---

## Repository Layout

```text
├── main.js                          # Hardened Electron main process (sandboxed renderer)
├── server.js                        # Node entrypoint wrapper
├── src/server/
│   ├── config.js                    # Loopback checks, SSRF validation, LAN subnet detection
│   ├── crypto.js                    # Ed25519 identity & canonical JSON signature verification
│   ├── discovery.js                 # UDP LAN discovery service (port 41234)
│   ├── httpServer.js                # Loopback-isolated HTTP/WS server + token auth
│   ├── ledger.js                    # SHA-256 hash-chained audit provenance ledger
│   └── mesh.js                      # Ed25519-verified P2P flood mesh with PEX
├── public/
│   ├── index.html                   # CSP-strict UI shell
│   ├── styles/main.css              # Neo-brutalist research UI styles
│   └── js/
│       ├── mlp.js                   # 2-layer MLP forward/backprop & FedProx support
│       ├── datasets.js              # Salary, Churn, Credit Fairness (8→16→1), 8x8 Digits (64→20→10)
│       ├── dpAccountant.js          # L2 clipping, Gaussian mechanism, Rényi DP accountant
│       ├── aggregators.js           # FedAvg, FedProx, Median, Trimmed Mean, Krum, Multi-Krum
│       ├── fairness.js              # Demographic Parity (DPD), Equalized Odds (EOD), Client Fairness
│       ├── privacyAudit.js          # Empirical Membership Inference Attack (ROC-AUC)
│       ├── experimentRunner.js      # Deterministic seeded multi-condition sweep runner
│       ├── exporters.js             # CSV, Model Card (.md), and Audit Bundle (.json) generators
│       ├── federated.js             # Interactive Responsible FL Lab UI controller
│       ├── researchLab.js           # Benchmark sweep, chart, exports & ledger UI controller
│       └── ...                      # Chat, Feed, Code Lab, Sync-Board, SLM Assistant, Network
├── experiments/                     # Version-controlled JSON experiment manifests
├── scripts/run-benchmark.mjs        # Headless CLI benchmark & artifact generator
└── tests/                           # Node built-in test suites (security, mesh, FL, research harness)
```
