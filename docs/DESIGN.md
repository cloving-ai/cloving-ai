# Cloving design

Cloving keeps the authority that decides what a run may do separate from the
code that carries it out. This page describes the boundaries and the rules that
keep changes inside them. [AGENTS.md](../AGENTS.md) is the contributor
contract, and [Threat model](THREAT-MODEL.md) covers trust boundaries.

## Workflow admission and static analysis

A workflow is a TypeScript file whose exported function starts with the
`"use workflow"` directive. The directive needs the compiler of the Workflow
SDK, not TypeScript emission alone. A `<name>.declaration.json` beside the file
declares the workflow: a `workflow` object (`workflowId`, `effectLimit`,
optional `chainLimit` and `spendLimitUsd`, `capabilities`, `input`, optional
`stages`, `handoffs`, `commands`, `commandWaits`, `queue` and `schedule`) and a
top-level `methods` map that lists the allowed methods of each declared
capability, for example `{"github": ["open-pr", "merge"]}`. An optional
`template` field names the template.

Cloving checks and compiles each workflow before registering it (`cloving
workflows test`). Admission inspects the declaration, toolchain identity,
execution manifest, artifacts and resources. Static workflow checks are not
isolation or replay proof. Generated handlers are development artifacts and do
not grant authority to execute effects.

`quality/module-policy.json` records the repository's own module policy:
`roles`, `allowed`, `forbiddenReachability`, `reserved` and `automaticPaths`.
The `roles`, `allowed`, `forbiddenReachability` and `automaticPaths` maps keep
their keys in ascending code-unit order. The catalog and checker configuration
are local proposals; the quality gate runs them on every pull request.

## Effect budgets and capability boundaries

A workflow does not act on its own: it asks Cloving for one effect through
`protectedEffect`, naming a declared capability (`claude`, `github`, `command`
or `usebeads`) and a method. Admission gives each run a budget from the
declaration:

- `effectLimit` bounds the effect units of the run.
- `capabilities` names the capabilities of the run, and the declaration's
  `methods` map lists each capability's allowed methods. An effect outside
  them is refused at admission as `undeclared-effect`.
- `spendLimitUsd`, when set, bounds the recorded cost of the turns of the run.
- `handoffs` limits where the run may pass work, and `chainLimit` bounds the
  length of the chain of runs.

The authority checks every request against that budget and refuses an exhausted
budget (`budget-exhausted`), an undeclared capability or an over-limit spend
(`spend-limit`). The daemon is the only place that spends authority. Keep pure
authority logic separate from storage, broker effects, workflow hosting, the
service and adapters. Public helpers accept serializable data and never grant
authority. No implicit authority, hidden model calls or skipped checks.

## Durable execution

The durable engine is the Workflow SDK with its bundled Local World.
`cloving start` keeps the state of each run and a record of each step in a
local service; decisions, hand-offs, schedules, waits and the queue continue
after a restart.

- A GitHub step continues after a restart, and its record prevents a second
  merge. When Cloving cannot tell whether a post completed, the result is
  `post-uncertain`.
- A Claude Code or Codex turn in work resumes its recorded session, at most two
  times per turn. Native Pi and omp turns resume their recorded private
  session; after a confirmed daemon shutdown a native Pi turn can continue
  from a validated private checkpoint, at most two times per logical turn. A
  turn of another agent, or a turn with no recorded session, ends with
  `claude-turn-interrupted`, and `develop` starts the turn again once in the
  same work tree.
- A command in work does not start again. It fails with `command-interrupted`,
  because it can have written data.
- Gate IDs belong to a run, so different runs can use the same gate ID. An
  approval belongs to one exact commit or draft, so a changed commit asks
  again. `waitForDecision` survives service restarts and replay.

## Template isolation and repository boundaries

Templates ship inside the package. `cloving templates copy` writes the workflow
file, its helper folder, its declaration and its test into
`.cloving/workflows/`; the copy is your code. Each template keeps its own tests
and README, and a template change carries its test update.

- Repository workflows live in `.cloving/workflows/`, are committed, and are
  shared by the team. User workflows live in the user folder (or the private
  `workflows.folder`) and stay private.
- `.cloving/config.json` holds the project fields a team shares, such as
  `checks.beforeMerge`, `checks.required` and `merge.mode`. Each person keeps
  the agent, profiles, `privateTexts`, the notify command and tokens in a
  private settings file outside the repository. A private queue field overrides
  the same project field; after a queue-lane edit the private `queues` field
  takes precedence over `CLOVING_QUEUE_LANES` after a restart, and
  `CLOVING_QUEUES` refuses the edit.
- A run works in its own git work tree on its own branch.

## Working rules

The contributor rules in [AGENTS.md](../AGENTS.md) apply to every change:

1. **Think before coding.** Surface assumptions, ambiguity and simpler options
   before writing code. Push back when warranted.
2. **Simplicity first.** Write the minimum code the task asks for. No
   speculative features, unrequested configurability or single-use
   abstractions.
3. **Surgical changes.** Every changed line traces directly to the task. Do not
   refactor or reformat adjacent code; remove only code the change leaves
   unused.
4. **Goal-driven execution.** Turn each task into steps with a check for each.
   For a bug or validation, write and observe the intended failing test before
   implementing the minimum and refactoring.

For multi-agent work: one writer per file area (a `BOUNDARY`), a five-field
task contract (`TASK`, `OUTPUT`, `TOOLS`, `BOUNDARY`, `DONE WHEN`),
evidence-gated done (test output, browser check, reproducing test), and
failures become harness (add the missing rule, test or hook in a normal pull
request).

## Quality gate

`npm run check:lint`, `npm run check:format` and `npm run check:quality` run
before a pull request. `check:quality` checks the npm manifest, lock and
installed versions, builds the package, and runs strict compilation, the module
catalog, workflow and effect boundaries, suppression and test-integrity checks,
formatting, typed lint, structural checks, clone detection and the local test
suite. Production modules have per-file coverage thresholds, and unimported
production files fail. `npm run check` and `npm run test:concurrency` fail
closed on purpose and are not a pull request's work.
