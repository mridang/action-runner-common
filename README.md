# Runner Common Setup GitHub Action

A composite GitHub Action that bundles the common first-step setup applied at the top of every workflow across all of my repos. One `uses:` line replaces the boilerplate of hardening the runner and configuring Docker layer caching, with both upstream actions pinned by full commit SHA.

## Features

- **Runner Hardening**: Invokes [`step-security/harden-runner`](https://github.com/step-security/harden-runner) with a configurable egress policy (default `audit`) to observe or enforce outbound traffic from the runner.
- **Generic Cache**: Caches `~/.cache` across runs via `actions/cache`, under one fixed key per runner OS, and sets `XDG_CACHE_HOME=$HOME/.cache` for the rest of the job on Linux and macOS so tools that honour it write inside the cached path. Tools that write to the default Linux cache directory (pip, Cypress, `node-gyp`, `gh` CLI, Helm, oras, and others) get cross-run persistence with zero per-tool configuration.
- **Extra Path Cache**: When `cache-paths` is set, caches the listed directories (for example `~/.gradle` and `~/.m2/repository`, which Gradle and Maven use and which ignore `XDG_CACHE_HOME`) with a key built from the runner OS and a hash of your build files.
- **Docker Image Cache**: Uses an in-house stage built on `@actions/cache` to persist pulled and built Docker images across workflow runs, dramatically reducing pull time on subsequent jobs.
- **Pinned by SHA**: Every upstream action is pinned to a full commit SHA, not a floating tag, so consumer workflows never have to audit the dependency graph themselves.
- **Forward-Compatible Surface**: Future common setup steps land here behind toggle inputs, so consumer workflows pick them up by bumping the tag rather than editing each repo individually.

### Why?

- **Reusability**: This action is designed to be the universal first step in every workflow across every repo, eliminating copy-pasted setup boilerplate.
- **Supply-Chain Hygiene**: Upstream actions are pinned to full SHAs and audited once here, rather than per-workflow. Updates are reviewed and re-released centrally.
- **Forward-Compatible**: New shared concerns (extra caches, telemetry, environment setup) can be added behind toggle inputs without touching consumer workflows. Bump the tag, propagate everywhere.
- **Fast Execution**: Both bundled stages (hardening + Docker cache) are designed to add seconds, not minutes, to a job's startup time, while saving significant time on subsequent runs.

## Usage

To use this action, add it as the **first step** of every job in your workflow file.

```yaml
name: CI

on:
  push:
  pull_request:

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Runner Common Setup
        uses: mridang/action-runner-common@v1
        with:
          harden-egress-policy: 'audit' # Default is 'audit'
          docker-cache: 'true' # Default is 'true'

      - name: Checkout code
        uses: actions/checkout@v5

      # ...rest of the job
```

This action will harden the runner, prepare the Docker layer cache, and (on post) save the cache back. Toggle inputs let you opt individual stages out per job when they aren't needed (e.g. set `docker-cache: 'false'` on jobs that don't touch Docker).

To cache Gradle and Maven downloads, set `cache-paths` and `cache-key-files`:

```yaml
- name: Runner Common Setup
  uses: mridang/action-runner-common@v1
  with:
    cache-paths: |
      ~/.gradle/caches
      ~/.gradle/wrapper
      ~/.m2/repository
    cache-key-files: '**/build.gradle*, **/gradle.properties, **/pom.xml'
```

Both inputs take globs. `*` and `**` match as in a shell, a bare directory means its contents, a leading `!` excludes what the earlier lines matched, and `~` is expanded in includes and excludes alike:

```yaml
cache-paths: |
  ~/.gradle
  !~/.gradle/daemon
  !~/.gradle/**/*.lock
```

To keep several independent caches in one job, use `caches`. Each group has its own key, restores on its own and saves on its own:

```yaml
- name: Runner Common Setup
  uses: mridang/action-runner-common@v1
  with:
    caches: |
      - name: rust
        paths:
          - ~/.cache/openapi-gen/rust
          - '!~/.cache/openapi-gen/rust/target/doc'
        key-files:
          - src/main/resources/templates/rust/**/*cargo*.mustache
      - name: tools
        paths: [~/.npm]
        version: 2
```

`cache-paths` and `cache-key-files` keep working exactly as before. They make one group called `default`, and you can use them together with `caches`. A group in `caches` that is also called `default` is renamed to `default-caches`, with a warning.

| Field             | Default | Meaning                                                                                                           |
| ----------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `name`            | —       | Required and unique. Letters, digits, `.`, `_` and `-`.                                                           |
| `paths`           | —       | Path patterns to cache, as for `cache-paths`.                                                                     |
| `key-files`       | —       | Globs whose contents are hashed into the key.                                                                     |
| `version`         | `1`     | Change it to start a new cache.                                                                                   |
| `restore-keys`    | —       | Extra key prefixes to try after the automatic one.                                                                |
| `read-only`       | `false` | Restore but never save.                                                                                           |
| `min-size`        | off     | Do not save below this size, for example `1MiB`. Stops a near-empty cache from being stored.                      |
| `save-on-failure` | `false` | Save at the end of the job even when the job failed. Leave it off unless a partial cache is better than no cache. |

The key is `<name>-<runner OS>-<arch>-<hash of key-files>`. Without key files it is `<name>-<runner OS>-<arch>-v<version>`. The restore key is the same key without the hash, so a changed build file restores the closest older cache and then saves a new one. A version other than 1 is written before the hash, so changing it starts over.

The `cache-hits` output is a JSON map from group name to `exact`, `partial` or `miss`, for example `{"default":"exact","rust":"partial"}`, and the step summary shows the same as a table. A group whose paths match nothing at the end of the job is skipped with a note. A cache error is always a warning and never fails the job.

### Inputs

- `harden-egress-policy` (optional, default: `'audit'`): Passed to `step-security/harden-runner`. One of `'audit'` or `'block'`. `'audit'` observes outbound traffic and reports it; `'block'` enforces an allowlist via `harden-allowed-endpoints`. Start with `'audit'` and graduate to `'block'` once the report is clean.
- `harden-allowed-endpoints` (optional, default: `''`): Newline-separated list of allowed endpoints, used when `harden-egress-policy` is `'block'`. Each entry is `host:port`, e.g. `api.github.com:443`.
- `harden-disable-sudo` (optional, default: `'false'`): Passed to `step-security/harden-runner`. When `'true'`, disables `sudo` on the runner. Recommended for jobs that don't need elevated privileges.
- `generic-cache` (optional, default: `'true'`): When `'false'`, skips the generic `~/.cache` cache step entirely.
- The generic cache leaves out every path that `cache-paths` or `caches` already caches, so a directory is stored once, in the group that names it. For example, with a group that caches `~/.cache/openapi-gen/go*`, the generic cache no longer contains those folders.
- `cache-version` (optional, default: `'1'`): Version of the generic cache. Change it to start a new generic cache, for example after a corrupt entry.
- `cache-paths` (optional, default: `''`): Newline-separated list of extra paths to cache. A leading `~` is expanded to the home directory, `*` and `**` are globs, a bare directory means its contents and a leading `!` excludes. When empty, the step is skipped and nothing changes for your workflow. A path that matches nothing at save time is skipped, and a failed restore or save only prints a warning. This is the cache group called `default`.
- `cache-key-files` (optional, default: `''`): Comma- or newline-separated list of globs, matched from the workspace, for example `**/build.gradle*, **/gradle.properties, **/pom.xml`. The contents of the matching files are hashed into the `default` group's key. A glob that starts with `!` excludes files.
- `cache-paths-read-only` (optional, default: `'false'`): When `'true'`, restores the `default` group but does not save it.
- `caches` (optional, default: `''`): Named cache groups as a YAML list. See the usage section above for the fields.
- `docker-cache` (optional, default: `'true'`): When `'false'`, skips the Docker cache step entirely. Set this on jobs that don't touch Docker.
- `docker-cache-key` (optional, default: `''`): Override the Docker cache key. When empty, a default is derived from `runner.os` and a slugified `github.workflow`. The job name is deliberately left out, so all jobs in a workflow share one Docker cache.
- `docker-cache-read-only` (optional, default: `'false'`): When `'true'`, restores the Docker cache but does not save it on cache miss. Recommended for PR branches to avoid cache pollution from untrusted code.

## Outputs

- `cache-hits`: A JSON map from cache group name to `exact`, `partial` or `miss`, for the groups made by `cache-paths` and `caches`. It is `{}` when neither input is set. Read it with `fromJSON(steps.<id>.outputs.cache-hits).default`.

### Stages

What this action actually does, in order:

- **`step-security/harden-runner@0634a26`** (v2.12.0): Installs the StepSecurity agent and applies the configured egress policy. Surfaces a per-job runtime summary linking to the policy report.
- **Generic cache** ([`./stages/path-cache`](stages/path-cache/action.yml)): Restores `~/.cache` and saves it at the end of a successful job. `~/.cache/go-build` and `~/.cache/golangci-lint` are excluded, since `actions/setup-go` and `golangci-lint-action` already cache them under their own keys. The key is `generic-<workflow>-<job>-<runner.os>-<arch>-<year-week>`, with the restore key `generic-<workflow>-<job>-<runner.os>-<arch>-`. Every job gets its own cache, so a quick lint job cannot freeze the cache that a slow test job needs, and the cache is renewed once a week (ISO week). A job restores the newest older week on the first run of a new week and then saves a fresh entry. A cache below 1 MiB is never saved, so a job that wrote almost nothing cannot leave a stub behind. `cache-version` changes the key when you need a clean start.
- **Extra path cache** ([`./stages/path-cache`](stages/path-cache/action.yml)): Runs when `cache-paths` or `caches` is set. It restores every group at the start and saves each group at the end of a successful job. The restore and the save use the same path list, because the cache service derives the cache version from it, and an entry saved under a different list can never be restored. An exact hit saves nothing, and a read-only group never saves. `saveCache` can fail without throwing, and a failed save logs a warning that names the group and the key and never says the cache was saved. A group with `save-on-failure: true` is saved by a second stage, [`./stages/path-cache-always`](stages/path-cache-always/action.yml), that also runs when the job fails. A failed restore or save, or a failed hash, prints a warning and never fails the job.
- **In-house Docker image cache** ([`./stages/docker-cache`](stages/docker-cache/action.yml)): Restores cached Docker images on the pre-step and saves them back on the post-step. Built directly on `@actions/cache` + `@actions/exec`, so it works on the current GitHub cache service backend. The cache key defaults to `docker-cache-${{ runner.os }}-<slugified-workflow-name>` — deliberately excludes `github.job` so all jobs in a workflow share one cache, and slugifies the workflow display name so non-ASCII characters never reach the cache service.

The upstream action is pinned by full commit SHA. Updating it means bumping the SHA in [`action.yml`](action.yml) and cutting a new release of this action — consumers do not need to audit the change themselves.

## Known Issues

- GitHub lets a pull request run read only the caches of its own ref and of the default branch. A cache that a pull request saves is read by that pull request only. So the `cache-paths` cache is shared between pull requests only after a run on the default branch has saved it. Until then each pull request starts empty on its first run and reuses its own cache on later runs. Trigger your build workflow on pushes to the default branch, or the shared cache never appears. This is why `cache-paths-read-only` is `'false'` by default. Set it to `'true'` on jobs that must not write, and let the default-branch run write.
- A cache group is saved only when the job succeeds, so a job that fails before the end, for example on an HTTP 429 from Maven Central, saves nothing and its retry starts from the last saved cache. This is deliberate. Cache keys that contain a content hash are never overwritten, so a failed job that saved would freeze a partial cache under the exact key for everyone. Set `save-on-failure: true` on a group in `caches` only when you accept that.
- GitHub never overwrites a cache entry. A cache that restored through the restore key is saved again under the new exact key, so old entries pile up until GitHub evicts them. Large directories such as `~/.gradle` can also hold files that you do not need to keep, so list the smaller directories that matter (`~/.gradle/caches`, `~/.gradle/wrapper`) or exclude some with `!` if the cache gets too big.
- Containers that run as root and write into a mounted cache directory leave files that the runner user cannot read. The save then fails with `tar: ...: Permission denied` and, because a cache error is only a warning, you get no cache and no failure. Fix it in your workflow with a step before the end of the job, for example `sudo chown -R "$USER" ~/.cache/my-tool`. This action cannot do it for you, because it does not know which paths a container wrote, and the job may have `harden-disable-sudo` set.
- The generic cache key changes every ISO week and includes the workflow and job names, so the first run after upgrading to this version, and the first run of each new week, is cold unless an older entry matches the restore key. Renaming a workflow or a job also starts a new generic cache. Entries from the earlier fixed key `runner-common-cache-<OS>` are no longer read, and you can delete them with `gh cache delete`. Every job keeps its own generic cache, so many jobs mean many entries, and GitHub evicts the oldest first when the repository exceeds its cache quota.
- The action sets only `XDG_CACHE_HOME` (to `$HOME/.cache`, on Linux and macOS runners), because that is the only XDG directory it caches. `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME` are left alone. Tools that ignore the variable and use their own platform location (Go and pip on macOS use `~/Library/Caches`, and everything on Windows) are not covered, so the generic cache will hold little for them.
- The Docker cache key must match exactly for a hit. There is no restore-key fallback.
- `harden-egress-policy: 'block'` requires every outbound host to be listed in `harden-allowed-endpoints`, including hosts used by tools your job invokes (npm registry, package CDNs, etc.). Start with `'audit'`, review the runtime report, then graduate to `'block'`.
- This action is intended to be the **first** step of every job. Placing it after `actions/checkout` or other steps is supported but defeats the purpose of hardening the runner before user code runs.

## Useful links

- **[step-security/harden-runner](https://github.com/step-security/harden-runner):** The runner-hardening action this composite wraps. Read its docs to understand egress policies and the StepSecurity report.
- **[Pinning Actions by SHA](https://docs.github.com/en/actions/security-guides/security-hardening-for-github-actions#using-third-party-actions):** GitHub's guidance on why every third-party action in this repo is pinned by full commit SHA rather than tag.

## Contributing

If you have suggestions for how this app could be improved, or
want to report a bug, open an issue—we'd love all and any
contributions.

## License

Apache License 2.0 © 2025 Mridang Agarwalla
