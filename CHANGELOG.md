# Changelog

## 0.1.0 (2026-12-23)

The first release: the version built for the WeMakeDevs Night Shift hackathon.

**What it does**

- Audits each commit merged to `main` overnight: SonarQube issues and mutation testing on the changed lines.
- Tirion writes the missing tests and fixes. Nothing merges without green CI and a passed SonarQube quality gate.
- Runs as a checkpointed Omega workflow. After a kill it continues at the interrupted step, and a ledger keeps
  external effects such as pull requests and merges from being repeated.
- Four optional Omega agents advise; fixed code decides which lines may change and what merges.
- Leaves a morning report as Markdown, HTML and an image, with an optional Slack message.
- Supports TypeScript and JavaScript (StrykerJS) and Python (mutmut), on Linux, macOS and WSL2.

**Proof:** the [official 8-hour run](https://github.com/Ishaan2053/night-audit/blob/main/reports/2026-12-20.md) audited
54 commits, merged 5 test pull requests and had no restarts. Mutants caught went from 80% to 99%.

**Install** (Node.js 22.18 or newer):

```sh
npm install -g --registry=https://registry.npmjs.org/ \
  https://github.com/Ishaan2053/night-audit/releases/download/v0.1.0/night-audit-0.1.0.tgz
nightaudit demo
```

What it cannot do yet: [Limits](https://github.com/Ishaan2053/night-audit/blob/main/docs/GUIDE.md#limits).
