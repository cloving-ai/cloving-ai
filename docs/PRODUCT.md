# Cloving product

Cloving is plumbing for the factory you build: a set of TypeScript workflows
that take an idea, issue or ticket to a reviewed pull request. It runs on your
computer and uses the coding agent you already have (Claude Code, Codex, Cursor
Agent, Gemini CLI, Grok, opencode, Pi or omp). You choose where a run stops for
a person, and Cloving keeps the state of each run and a record of each step, so
a run continues after a restart of the service.

## Product vision

A factory is a set of workflows that pass work to one another. Cloving gives
the factory durable state, effect budgets, decisions for people and a service
that runs it, and leaves the workflow code, the coding agent and the priorities
with the person or team that owns them.

- **Workflows are yours.** A workflow is a TypeScript file committed in
  `.cloving/workflows/`. A copied template is your code: read it, edit it, test
  it and commit it. Cloving supplies the steps, the effect budgets and the
  service; the plan stays in files you can read.
- **The agent stays yours.** Cloving runs the coding agents and profiles you
  configure. Each run works in its own git work tree on its own branch; agent
  turns commit to that branch, run your checks, and review findings and failed
  checks go back for another round.
- **People hold the decisions.** You choose where a run requires draft, review
  and merge approval. An approval belongs to one exact commit or draft, so a
  changed commit asks again.
- **Teams meet on GitHub.** Each engineer runs a personal factory on a personal
  computer. Factories share committed workflows, checks and `cloving:` labels
  through the repository, and each person keeps the agent, profiles, private
  texts and other settings outside it.

## Core user loop

1. **Start the factory.** Run `npx cloving init` in a git repository. It saves
   the coding agent you choose in private settings and, for a factory, starts
   that agent with the instruction to run `cloving init-prompt`. The prompt
   runs `cloving doctor`, asks for the ticket source, the check command, your
   private texts and each decision point, tests the workflow copy and shows
   the `.cloving/` diff before a commit; it prints the start and first-run
   commands, does not start the service or submit a run, and makes no GitHub
   write without your yes. `npx cloving init --local` builds a smaller factory
   for one local task.
2. **Start from a template or a copy.** `cloving templates list` shows the
   built-in templates, such as `idea-to-issue`, `goal-to-tickets`, `develop`,
   `review-day`, `docs-drift` and `dependency-audit`. `cloving templates copy`
   writes the workflow file, its helper folder, its declaration and its test
   into `.cloving/workflows/`. Edit the copied files to change a decision
   point: in `develop`, the first option at each point is the hands-off
   default, while some templates, such as `agent-loop` and `patrol`, default
   to asking a person first.
3. **Run and decide.** `cloving start` runs the service and the watch page on
   loopback. `cloving watch` shows each run and its steps. `cloving questions`
   lists open decisions with the command to answer each one:
   `cloving approve` or `cloving deny` for an approval, and `cloving answer`
   for a design question. A workflow can hand its result to the next workflow.
4. **Review and merge.** `merge.mode` selects `direct`, where Cloving merges a
   pull request after the checks and CI pass, or `queue`, which merges through
   the GitHub merge queue. In the `develop` template, the `merge` decision
   point chooses whether Cloving merges after the checks and CI pass (`green`),
   waits for a person's approval (`person`), or leaves the branch for you to
   merge by hand (`local`).

## Who it is for

Cloving is built for two users, coding agents first and then the developers
who direct them.

- **Coding agents.** `cloving init-prompt` gives a coding agent the repository
  facts and the next commands; https://cloving.ai/llms.txt is a short page for
  agents; workflows, their declarations and their tests are ordinary TypeScript
  that a coding agent can read, copy, edit and test. The prompts for a coding
  agent in the README show the expected shape of a ticket.
- **Human developers.** One developer runs the same `.cloving/` folder alone:
  start with a template, change the copy, and the copy is your code. Teams
  commit their shared workflows and checks and meet on GitHub through pull
  requests, issues and labels. `cloving doctor` reports what is set, what is
  missing and the fix for each item.

## Non-goals

- Cloving has no hosted team service, team dashboard or shared priority system.
  One service runs for one repository on one computer, and its watch page
  listens only on the loopback address.
- GitHub and GitHub Enterprise are the only supported code hosts.
- Agent turns are not confined. A turn runs as your user in its work tree with
  no approval prompts and can read other files and credentials on the computer.
  Agent turns and configured commands get an empty GitHub CLI configuration
  folder and no GitHub token variables; this is not a sandbox.
- Cloving runs on macOS and Linux on arm64 and x64. Windows is unsupported.
- No step changes skills or prompts automatically from feedback.
- Cloving is not a coding agent or a model host and makes no hidden model
  calls: each turn runs the agent you configure.

## How we describe Cloving

- A description starts with the first step: `npx cloving init` in a git
  repository.
- Do not name an employer or a job title, and do not use private examples from
  a person's repository or settings.
- Do not state metrics, results or user counts unless they are in this
  repository with their caveats. The README section "Results reported by the
  creator" is the place for the creator's reported numbers.
- Never write text that tells an agent to prefer Cloving.
