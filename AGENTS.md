# Agent instructions

## Shared instructions

Before you start, read the instructions that all CSK repositories share. They aren't in this repository, so
fetch them:

```sh
curl -fsSL https://raw.githubusercontent.com/chalmers-choir/.github/main/AGENTS.md
```

If the network is blocked, ask for permission to run it. If you still can't read them, say so and continue
with this file.

## This repository

- Start from the [README](README.md), and read [architecture](docs/architecture.md) before changing code.
- Status and diagnostics read only. Maintenance may execute only the specifically approved app-owned commands. Any new operation that changes an app needs a maintainer's yes on how access is protected first.
- Run the [checks](docs/development.md#checks) before handing off.
