# Changelog

User-visible changes to Cloving, newest first.

- Each pull request adds its own user-facing entry under `## Unreleased`.
- The release pull request turns `## Unreleased` into a dated
  `## X.Y.Z - YYYY-MM-DD` heading and leaves `## Unreleased` empty.

## Unreleased

## 1.11.0 - 2026-11-30

- omp (oh-my-pi) is a native harness. Select it with `harness.name` `omp`, a profile with `harness: "omp"` or `CLOVING_WORKER=omp`. It uses the Pi adapter for streamed results, usage, private sessions and recovery. Immediate steering (`cloving steer --now`) and resume after a daemon shutdown stay Pi-only; steer notes without `--now` reach the next omp turn. The default command is `omp --mode json --auto-approve`, and `CLOVING_OMP_COMMAND` replaces it. Discovery accepts omp 18 releases. A saved `omp` with `harness.turn` stays a text harness; to use native omp, run `cloving config unset harness.turn` and restart. ([#807](https://github.com/cloving-ai/cloving-ai/pull/807))
- **Upgrade note:** Cloving now uses Workflow SDK 5.6.1, which fixes a run that could hang after a failed inline step attempt. The Local World keeps its data in one SQLite file, `world.db`, and does not read the JSON World files of earlier releases. Before you upgrade, let each run finish on your current release or drop it with `cloving drop <run-id>`. When those files hold a run that is not finished, the start stops with `legacy-world-runs` and names each run and the steps to drain it with the earlier release. When all of their runs are finished, the service starts and keeps the old files. Runs started on 1.11.0 live in `world.db`, and earlier releases do not read them. After a process stop, each step that was in work goes back to the workflow queue and runs again. ([#854](https://github.com/cloving-ai/cloving-ai/pull/854))
- A retained workflow bundle built for a Local World release before 5.4.0 is refused with `pinned-workflow-unavailable`. `cloving run continue <run-id> --bundle current` continues such a run with the current workflow. ([#854](https://github.com/cloving-ai/cloving-ai/pull/854))
- A stop that reaches `cloving start` while the service is still starting, or at once after it prints "Cloving runs", now ends the service with exit code 0. Before, the service could end by the signal, and start returned 1. ([#858](https://github.com/cloving-ai/cloving-ai/pull/858))
- **Behavior change:** Cloving reads the stored Solid Objects state of an authority actor through the public Solid Objects API. A stored state with no `sequence` now reads as sequence 0. It is refused as `projection-mismatch` / `actor-sequence` when events exist, and the authority opens when there are none. Before, such a state was always refused as `authority-unavailable` with `invalid-column: sequence`. solid-objects stays at 1.0.7. ([#869](https://github.com/cloving-ai/cloving-ai/pull/869))

## 1.10.1 - 2026-11-19

- When several Cloving services start on the same new state folder at the same time, they now open it one at a time. One service starts, and the others refuse with `authority-held`. Before, every service could refuse. ([#848](https://github.com/cloving-ai/cloving-ai/pull/848))
- A note sent with `cloving steer --now` before a Claude Code turn has a conversation message, for example while start hooks run, now reaches the turn. The turn starts again in a new session with its prompt and the note, and does not resume a session that stops at once. ([#850](https://github.com/cloving-ai/cloving-ai/pull/850))

Earlier releases are listed on the [GitHub releases page](https://github.com/cloving-ai/cloving-ai/releases).
