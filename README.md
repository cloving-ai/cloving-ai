# Cloving: plumbing for software and chief of staff factories

[![CI](https://img.shields.io/github/actions/workflow/status/cloving-ai/cloving-ai/ci.yml?branch=main&label=CI)](https://github.com/cloving-ai/cloving-ai/actions/workflows/ci.yml) [![npm version](https://img.shields.io/npm/v/cloving)](https://www.npmjs.com/package/cloving) [![npm downloads](https://img.shields.io/npm/dm/cloving)](https://www.npmjs.com/package/cloving) [![License: MIT](https://img.shields.io/github/license/cloving-ai/cloving-ai)](LICENSE) [![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/cloving-ai/cloving-ai/badge)](https://scorecard.dev/viewer/?uri=github.com/cloving-ai/cloving-ai)

Cloving is plumbing for the factory you build. A factory is a set of workflows. A workflow is a TypeScript file that plans, implements, reviews, revises or ships a piece of work, hands the result to the next workflow, and stops for a person at the decisions you choose. Cloving keeps the state of each run and a record of each step, and a run continues after a restart of the service.

Cloving runs on your computer. It takes a task or a ticket, has the coding agent you already use (Claude Code, Codex, Cursor Agent, Gemini CLI, Grok, opencode, Pi or omp) make the change on a new branch in its own git work tree, runs your checks, and can stop for your review when you choose that option. You choose where to require draft, review and merge approvals. A run keeps its state and continues after a restart of the service.

```sh
npx cloving init
```

Run this command in a git repository. [First run](#first-run) gives the requirements and tells what the command does.

**For teams.** Commit your workflows and checks in the `.cloving/` folder of your repository. Each engineer runs the factory on their own computer, and the factories meet on GitHub through pull requests, issues and labels. Each person keeps their own agent, profiles and private texts in a private settings file outside the repository. Merge through a shared queue, or let each person merge their own pull requests.

**For one developer.** The same folder works alone. Start with a template, change the copy, and the copy is your code.

**What Cloving does, and what stays yours.** Cloving runs the coding agent you already use (native workers for Claude Code, Codex, Cursor Agent, Gemini CLI, Grok, opencode, Pi and omp). It starts each agent turn in its own git work tree, runs your checks, and sends review findings and failed checks back for another round. You choose the priorities and where to require draft, review and merge approvals. An approval belongs to one exact commit or draft, so a changed commit asks again.

**Limits.** Cloving has no hosted team service, team dashboard or shared priority system. A service runs for one repository on one computer. GitHub and GitHub Enterprise are the only supported code hosts. Agent turns are not confined: a turn runs as your user and can read other files on the computer. See [Limits](#limits).

- [How a factory works](#how-a-factory-works)
- [First run](#first-run)
- [Make the factory yours](#make-the-factory-yours)
- [Use Cloving in a team](#use-cloving-in-a-team)
- [Results reported by the creator](#results-reported-by-the-creator)
- [Limits](#limits)
- [Reference](#reference)

The homepage is [cloving.ai](https://cloving.ai). Cloving uses the [MIT license](LICENSE).

Guides for a first run and an issue-to-reviewed-PR path are at https://cloving.ai/docs. A short page for coding agents is https://cloving.ai/llms.txt.

## How a factory works

A factory is a set of workflows that pass work to one another. The table shows each stage of the work, the template that does it and the built-in steps that it uses. The last column shows where a person can decide. During `cloving init`, the setup agent asks about these decision points. `cloving templates copy` alone keeps the defaults; edit the copied files to change them.

| Stage     | Template        | What Cloving does                                                                                                                                                               | A person can                                     |
| --------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Plan      | `idea-to-issue` | An agent turn researches an idea and writes a draft issue. A review turn or a person checks the draft. Cloving posts the issue.                                                 | Read the draft. Approve the post.                |
| Implement | `develop`       | An agent turn works on a new branch in its own git work tree.                                                                                                                   | Select the ticket.                               |
| Review    | `develop`       | A code review app scores the pull request (Greptile at 5/5 in the default), a review turn of your agent reviews it, or a person reviews it.                                     | Accept the work, or deny it with feedback.       |
| Revise    | `develop`       | The review findings and the output of a failed check, merge conflict or CI run go to the next agent turn.                                                                       | Tell the agent what to do with partial work.     |
| Ship      | `develop`       | Cloving merges the pull request after the checks and CI pass. Other options wait for your approval, or leave the branch for you.                                                | Approve the merge, or merge the branch yourself. |
| Feedback  | `review-day`    | Each day, Cloving runs `cloving report` and your read-only commands. One agent turn analyzes the evidence and a second turn critiques it. Cloving posts the report as an issue. | Approve one improvement, or none.                |

### The templates connect

```text
an idea ─> idea-to-issue ──hand-off──> develop ─> merged pull request
                                                         │
                                                  cloving report
                                                         v
  an issue that waits <── idea-to-issue <── one improvement ── review-day
  for you to queue it     (posts only)      that you approve   (each day)
```

- `idea-to-issue` hands the issue that it posts to `develop`. Its other options put the issue in the queue with the label `cloving: ready`, or leave it for you.
- `goal-to-tickets` plans a large goal as 1 to 12 linked tickets and posts them in dependency order. By default, it adds the label `cloving: ready` to each ticket, and the queue starts each ticket after its blockers close. Its other options hand the first ticket with no blocker to `develop`, or leave the tickets for you.
- `review-day` runs on a daily schedule. It hands the improvement that you approve to a copy of `idea-to-issue` with the `next.nothing` option. That copy posts the issue and stops, so you decide when the work goes to `develop`.
- `review-day` hands work to the workflow ID `idea-to-issue`. To keep both copies of `idea-to-issue`, give the first copy another ID with `cloving templates copy idea-to-issue --id <id>`.
- The three templates are in the package, and each template has its own tests. A copy is your code. Change it as you want.

Open issues plan more built-in steps. Two of these steps are available: the `panel` option of `develop` adds a review panel ([#619](https://github.com/cloving-ai/cloving-ai/issues/619)), and the `answer-review` template answers review threads on pull requests that have no run ([#633](https://github.com/cloving-ai/cloving-ai/issues/633)).

### An example of a larger factory

> This example is illustrative. Its workflows do not ship with Cloving. You can write them with the same built-in steps.

1. A scheduled `triage` workflow reads new requests through a command that you supply. It asks you which request to plan.
2. `idea-to-issue` researches the request and posts an issue.
3. A `size-ticket` workflow decides if the issue is small. A large issue goes back to the plan stage as smaller issues.
4. `develop` implements, reviews, revises and merges each small issue.
5. A `review-requests` workflow reviews the pull requests of your teammates and asks you before it posts (see [Use Cloving in a team](#use-cloving-in-a-team)).
6. `review-day` reads the results and proposes the next improvement.

The creator of Cloving uses a private factory of 12 connected workflows. It takes work from a feature idea to a merged merge request. Its workflows are not public.

### Where you stay in control

- A decision point is a step that waits for a person: `waitForDecision`, `reviewByPerson` or `mergeByPerson`. The run waits for your answer, also across restarts of the service.
- An approval belongs to one exact commit or draft. A changed commit or draft opens a new approval.
- `cloving questions` lists the open decisions with the complete commands to answer them: `cloving approve`, `cloving deny --text "FEEDBACK"`, `cloving deny` to stop a partial-work question, and `cloving answer`. The watch page shows the same commands. An MCP client can answer through the Cloving tools.
- The defaults of `develop` are hands off: the queue selects the ticket, Greptile accepts the work at 5/5 and Cloving merges after the checks. Select the person options at the points where you want to decide.
- Read the diff before you approve.

## First run

```sh
npx cloving init
```

Run the command in a git repository. You need these items:

- macOS or Linux on arm64 or x64. Windows is not supported.
- Node 24.22.1 or a later Node 24 version, or Node 26.9.0 or a later Node 26 version (see [Install](#install)).
- A git repository.
- A coding agent on the search path, with its login: `claude`, `codex`, `cursor-agent`, `gemini`, `grok`, `opencode`, `pi` or `omp`. Another agent needs a one-shot command form. A native agent is `claude`, `codex`, `cursor-agent`, `gemini`, `grok`, `opencode`, `pi`, `omp` or `amp`, found as the bare name on the search path or as the saved `harness.path` or `harness.command` of that agent. Cloving checks its version. Any other path is a custom command, whatever its basename. Any other agent is supported through a one-shot command in `harness.turn`. Cloving runs that command only inside a turn, in the work tree of a run. It never runs it during setup or checks, and it does not check its version.
- For workflows that use GitHub: the `gh` command with a login, and an `origin` remote on GitHub or GitHub Enterprise. Cloving supports no other code host.

The command does these steps:

1. On a terminal, it asks you to try one task locally or to build your factory. `--local` and `--factory` select the path and skip that question. With no terminal, the command builds the factory.
2. It asks which coding agent to use for setup. `--harness <name or path>` skips that question.
3. It saves that agent in your private settings for this repository, outside the repository.
4. For one local task, it copies `develop` with the choices in [A first useful run](#a-first-useful-run). It prints the next commands. It does not start the agent. When you run `init --local` again and the repository holds the local first-run copy of `develop`, it keeps every workflow file as it is, even one you edited, saves the chosen agent, says that the `develop` workflow already exists and was not changed, and prints the same next commands. When the repository holds a `develop` workflow that is not the local first-run copy, for example one made by `cloving templates copy develop`, it stops before it saves the agent, changes no file, and prints `workflow-exists` with the path of the file and a fix line. The fix line offers two ways on: keep the workflow and change only the agent with `cloving config set harness.name <name> --private`, or move the `develop` files in `.cloving/workflows` away and run `npx cloving init --local` again.
5. For a factory, it starts the agent in your terminal with the first message ``run `cloving init-prompt` ``. The agent can use the `cloving` command in that session.

`cloving init-prompt` gives the agent the facts of the repository and the setup steps. The agent then works with you, one question at a time:

1. It runs `cloving doctor` and fixes the failed checks with you.
2. It asks for the ticket source, the check command and your private texts.
3. It can look at your local agent chats to find work that you repeat. It asks for your consent first. The chat text that it reads goes to the provider of that agent. This is one way to find your first workflows. You can also select a template directly.
4. It copies a template and asks about each decision point.
5. It runs the workflow tests and shows the diff of `.cloving/` before it asks about a commit.
6. It prints the start command and the first run command. It does not start the service or submit a run. It makes no GitHub write without a yes from you.

When `cloving init` refuses, it prints the refusal code and a second line with the fix and the command to run, for example `cloving init --harness claude` when no terminal can ask the agent question. `cloving init --harness <name or path>` skips the agent question. When a name matches more than one working entry, `harness-ambiguous` lists each path and its type (a shim, the real binary, or a shell function or alias) and the `--harness` flag that picks one, including `--harness shell:<name>` for a shell function or alias. A later `cloving init` lists your current default first. The agent stays attached to your terminal, uses its normal permissions and returns its exit status when the session ends.

Each run works in a git work tree, and git writes the data of each work tree in the `.git` folder of the repository. When git cannot write there, for example in a sandbox that mounts `.git` read-only, a run fails at its first step with `work-tree-not-available`. Cloving checks this before the first run: `cloving doctor` fails the `work-tree` check, `cloving init --local` prints a warning, and `cloving run` refuses before it makes a run. Each one shows the first line of the git error and one fix line. When git reports a permission failure, for example `Permission denied` or `Read-only file system`, the fix is: allow writes to `.git` for the session, or run Cloving from a terminal that can write there, then run `cloving doctor`. For another git error, the fix line tells you to fix that error so that `git worktree add` works.

### A first useful run

For a first run, select these options of `develop`:

- input: **A task text** (`task-text`)
- select: **A person** (`person`)
- verify: **No additional verification** (`none`)
- accept: **A person** (`person`)
- merge: **A person merges the local branch** (`local`)
- partial: **A person decides** (`person`)
- recovery: **Stop as today** (`stop`)
- lessons: **No lessons** (`none`)
- demo: **No demo** (`none`)

With these options, Cloving does not push, open a pull request or merge. You see the work of the agent before it goes to GitHub. The agent still sends your code to the provider of its model, as it does without Cloving.

Start the service in one terminal:

```sh
cloving start
```

Submit a small task in a second terminal:

```sh
cloving run develop --prompt "Add a test for the date parser"
cloving questions
```

The init command prints the next commands for this program and this repository.

Open `http://127.0.0.1:3663/` to watch the run. The run stops at your review of the commit of the agent. Read the diff of that commit. Then copy one of the commands that `cloving questions` prints:

- `cloving approve ...` completes the run. Merge the branch yourself.
- `cloving deny ... --text "FEEDBACK"` sends your feedback to the agent for another round.
- `cloving deny ...` stops a partial-work question; any feedback text is ignored. The run ends blocked, keeps the last commit and leaves any pull request as it is.

When you trust a step, change it to a hands-off option. Ask the setup agent again with `cloving init --factory`, or edit the copy yourself. Then run `cloving workflows test develop` and `cloving reload`. After the first local run completes, the same command adds review, a plan, and regular maintenance.

### Keep the `cloving` command

`npx` puts `cloving` on the search path only for the agent session that `cloving init` starts. In a new terminal, use `npx cloving start`, or install the command:

```sh
npm install --global cloving --ignore-scripts
```

When Cloving runs from `npx`, these commands start with `npx cloving@<version>`:

- The commands for a second terminal that `cloving start` prints, for example `npx cloving@<version> --repository <repository> status`.
- The decision commands that `cloving questions` prints.
- The decision, resume and status commands in a notification.
- The fixes that `cloving doctor` prints.
- The start and first-run commands in the last message of the setup agent.

The version is the version of the running package. These commands work in a new terminal, and they keep the client and the service on the same release. Other messages and the usage text show the `cloving` form. A global or project-local installation prints the `cloving` form for all commands.

`npx` runs the install scripts of three dependencies: `esbuild`, `@swc/core` and the optional `cbor-extract`. To install with no scripts, run the command above first. Then run `cloving init`.

## Make the factory yours

### Start from a template

```sh
cloving templates list
cloving templates show develop
cloving templates copy develop
cloving workflows test develop
```

`cloving templates copy` writes the workflow file, its helper folder, its declaration and its test into `.cloving/workflows/`. `--id <workflow-id>` makes a copy with another ID. The first option at each decision point is the hands-off default. `cloving templates show <name> --json` lists each option with the source edit that it needs.

A workflow in `.cloving/workflows/` belongs to the repository, and you can commit it. A workflow in your user folder stays private. By default, the user folder is `~/.config/cloving/workflows/`. The private setting `workflows.folder` selects a different folder.

### Change a workflow

A workflow is an exported async function with the `"use workflow"` directive. A `<name>.declaration.json` file beside it names the capabilities, methods, hand-off targets, commands and effect limit of the workflow. Cloving checks and compiles each workflow before it registers it. The steps come from `cloving/workflows`:

| Step                              | What it does                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| `protectedEffect`                 | Asks Cloving for one effect, for example an agent turn or a GitHub operation.      |
| `waitForDecision`                 | Opens a decision for a person and waits for the answer.                            |
| `reviewByAgent`, `reviewByPerson` | Get a review of an exact commit or draft from Greptile, a review turn or a person. |
| `mergeWhenGreen`, `mergeByPerson` | Merge a pull request after the checks and CI pass, with or without your approval.  |
| `runCommand`, `waitForCommand`    | Run a command that you configure, one time or as a durable wait.                   |
| `handoff`, `waitForRun`           | Start a run of a declared workflow, and wait for its outcome.                      |
| `sleep`                           | Pause the workflow for a number of seconds.                                        |

A turn profile sets the agent, the model and the environment of one kind of turn. For Claude Code, a profile can also set the spend limit and the allowed tools. A read-only review turn is one example. Your workflow code also sets the number of rounds, the effect limit and each decision point.

Run `cloving workflows test <workflow-id>` after each change. Run `cloving reload` to use the change in a service that runs. A change of the queue workflow or of a schedule needs a restart. [Develop a workflow](#develop-a-workflow) gives the full contract.

### Connect workflows

- `handoff({ workflowId, input })` starts a run of another workflow. The target must be in the `handoffs` list of the declaration. The target checks the input with its normal input contract.
- `waitForRun({ runId, maximumWaitSeconds })` waits for the outcome of a run that this run started. The workflow can select its next step from that outcome, for example from its `promotionId`.
- A chain of hand-offs has at most five runs. The first run of the chain counts. Cloving records the parent and the chain of each run, and the watch page links them.
- A `schedule` in the declaration starts a workflow at a fixed interval. `review-day` uses a schedule.
- A workflow with `"queue": true` or a `queue` object takes ready tickets from its feed or tracker commands, in up to 16 lanes. The queue starts with the service and needs no interval setting.
- The label `cloving: ready` can connect workflows through GitHub. `idea-to-issue` can add it, and the `develop` feed selects the issues that have it.

## Use Cloving in a team

Engineers on teams at large technology companies use Cloving every day. Some of these teams use their factories to review one another's work. Each engineer runs a personal factory on a personal computer. The factories meet on GitHub and through the commands that each engineer configures.

**Built in:**

- Commit shared workflows and checks in `.cloving/` of the repository: `.cloving/workflows/` and `.cloving/config.json`. The project file sets fields such as `checks.beforeMerge`, `checks.required` and `merge.mode`.
- Each engineer keeps the agent, the profiles, the private texts and the notify command in a private settings file outside the repository.
- `merge.mode: "queue"` merges through the GitHub merge queue of a shared default branch.
- Pull requests, issues and the `cloving:` labels are visible to the team on GitHub.
- Cloving refuses a push or post that contains the path of your home folder or a text from `privateTexts`.

**Your own workflow:** Cloving has no built-in step that posts a review on the pull request of a teammate. You can write a workflow for it with built-in steps:

1. A `schedule` starts the workflow, for example each hour.
2. `runCommand` runs a command that you supply. The command lists the pull requests that wait for your review and prints their changes.
3. `reviewByAgent` with a turn reviewer runs your review profile on that text as a draft.
4. `reviewByPerson` shows you the exact review text. Nothing posts without your approval.
5. `runCommand` runs a second command that you supply, which posts the approved text.

Commands run without your GitHub login, as agent turns do. A command that reads from or writes to GitHub must supply its own credentials. A workflow can read issues with the GitHub method `issues` instead (see "Develop a workflow"). A workflow can also wait for the review of a teammate: `waitForCommand` can poll a read-only status command for up to 30 days.

**Not built:** Cloving has no shared team service, team dashboard or shared priority system. Each service runs for one repository on one computer, and its watch page listens only on the loopback address. No step changes skills or prompts automatically from feedback.

## Results reported by the creator

The creator of Cloving compared a personal factory with the creator's earlier agentic engineering process. The baseline is that agentic process, not code written by hand. The creator reports these changes:

- Active time to drive the harness for each merge request: 47 minutes before, 6 minutes after. This is about 87% less. It is not the total engineering time.
- Token cost for each merge request: 40% less.
- Throughput of merge requests: 5 times as high.

These are the observations of one person. They are not from a controlled study, and they do not measure code quality. Your results can be different.

Cloving develops itself through `develop`, a private copy of the develop template, with a Greptile review and an automatic merge. The pull requests of this repository from branches that start with `cloving/task-` come from that workflow.

## Limits

- **The agents are not confined.** Each turn runs as the current user in its work tree, with no approval prompts. A turn can read other files and credentials on the computer.
- **GitHub credentials.** Agent turns and configured commands get an empty GitHub CLI configuration folder and no GitHub token variables. This is not a sandbox. Cloving pushes, posts and merges with your `gh` login and git credentials.
- **Public text.** In a public repository, the text of a pull request or issue is public. The privacy check refuses the path of your home folder and the texts of `privateTexts`. A private name that is not on the list can still pass.
- **Cost.** The default Claude Code command has a spend limit of 5 USD for each attempt of a turn. A retry starts a new attempt with its own limit. Cloving sets no spend limit for the other agents. A run can have many turns, and its workflow code sets the number of rounds. `queue.dailySpendLimitUsd` holds new queue runs at 85% of a daily limit, but runs in work continue.
- **Recovery after a restart.** Workflow state, decisions, hand-offs, schedules, waits and the queue continue after a restart of the service. A GitHub step continues, and its record prevents a second merge. When Cloving cannot tell if a post completed, the result is `post-uncertain`. Check GitHub before you try again.
- **Agent turns after a restart.** A Claude Code or Codex turn in work resumes its recorded session, at most two times for each turn. A turn of another agent, or a turn with no recorded session, cannot resume. It ends with `claude-turn-interrupted`, and `develop` starts the turn again one time in the same work tree.
- **Commands after a restart.** A command in work does not start again. It fails with `command-interrupted`, because it can have written data.
- **One computer, one code host.** A service runs for one repository on one computer. GitHub and GitHub Enterprise are the only supported code hosts.
- **Platforms.** Cloving runs on macOS and Linux on arm64 and x64. Windows is unsupported. See [Install](#install) for the supported Node.js versions.

## Reference

- [Install](#install): platforms, Node.js ranges, global and checkout installs, repository settings and `cloving doctor`.
- [Run the service](#run-the-service): `cloving start`, the runtime folders, the watch page and its read API, themes, MCP clients, phones and `cloving report`.
- [Daily development](#daily-development): reloads, the ticket command, the queue, the agent workers, turn profiles, the pull requests of `develop`, queue control and the GitHub merge queue.
- [Continuous process](#continuous-process): one ticket after the next with `develop`.
- [Prompts for a coding agent](#prompts-for-a-coding-agent): prompts for a continuous process and for tickets.
- [Develop a workflow](#develop-a-workflow): the workflow contract, the steps, declarations, commands, hand-offs, stages, schedules and kept bundles.
- [Development of Cloving](#development-of-cloving): checks and tests for contributors.

## Install

Cloving supports macOS and Linux on arm64 and x64. It supports Node 24.22.1 or a later Node 24 version, or Node 26.9.0 or a later Node 26 version. Workflow admission accepts the same Node versions. On an unsupported Node, each command stops with `unsupported-node` and exit status 1 before it does other work. The message names the supported Node versions and the fix. These commands still run: `cloving doctor`, `--help`, `--version` and the help of each command. A source checkout also needs npm 11.19.1 or a later npm 11 version. The `devEngines` field of `package.json` holds the Node and npm ranges, and npm checks them for `install`, `ci` and `run` in the checkout. CI runs the developer gate and packed-install checks on macOS 15 arm64 and Ubuntu 24.04 x64 with Node 26.9.0 and npm 11.19.1. On a push to `main`, CI also runs the Ubuntu checks with Node 24.22.1. The `quality_linux` check passes only when each Ubuntu job of the run passes. A pull request runs the Ubuntu checks on Node 26.9.0 only, and it runs only the platform tests on macOS (see [Development of Cloving](#development-of-cloving)). Windows is unsupported.

The published package also has an `engines.node` field with the same Node range, and no npm range. On an unsupported Node, npm shows an `EBADENGINE` warning for this field. npm refuses the install only when the `engine-strict` setting is on. That setting is off by default, so an install of `cloving@latest` or of a named version still continues. The CLI then stops with `unsupported-node`, as described above. On an unsupported Node, an install with no tag or version can select an earlier 1.x release that has no `engines` field.

A run needs these tools:

- `git`.
- The command of a supported coding agent on the search path (see [First run](#first-run)). The worker runs it as the current user.
- For workflows that use GitHub: the `gh` command with a login. Workflows that select Greptile review also need Greptile on the repository. The worker uses the `gh` login and the git credentials of the current user.

`npx cloving init` runs the package with no installation (see [Keep the `cloving` command](#keep-the-cloving-command)). Install the executable from npm to keep the command:

```sh
npm install --global cloving --ignore-scripts
cloving --version
```

This package replaces the older Cloving CLI under the same npm name. The installed package includes startup, the watch command, workflow templates and the SDK compiler integration. It starts without a source checkout or development dependencies, using the installed runtime dependencies. Installation runs no scripts and starts no service.

For checkout development, get the code and install the dependencies:

```sh
git clone https://github.com/cloving-ai/cloving-ai.git ~/cloving
cd ~/cloving
npm ci --ignore-scripts
```

The runtime dependencies include the Workflow SDK (`workflow`), its directive compiler (`@workflow/builders`), Solid Objects (`solid-objects`), Entities (`entities`) and Preact (`preact`), which the watch page loads. Startup runs the SDK compiler to transform workflow and step directives. Development dependencies are needed to build the package, but an installed tarball runs without them.

The Local World of the Workflow SDK keeps the runs, steps, events, hooks, waits and streams of the workflow host in one SQLite file, `world.db`, in the World folder of the daemon state. Releases with Workflow SDK 5.1 and earlier kept them in JSON files (`runs`, `events`, `steps`, `hooks`, `waits`, `streams`, `snapshots` and `.locks`). The SQLite World does not read these files. Before the service starts the World, it reads `runs/*.json` in that folder:

- When a run in these files is not finished, the start stops with `legacy-world-runs`. The message names each run and the steps to drain it: start the earlier release on the same state, let each run finish or drop it with `cloving drop`, stop that service, then start this release again. Use `cloving restart --update --at gap` to update after all runs end.
- When all runs in these files are finished, the service starts. It keeps the old files and does not copy them into `world.db`.

After a process stop, the Local World gives each step that was in work back to the workflow queue, and the step runs again.

### The `cloving` command

For checkout development, put a launcher for `src/cli.ts` in a directory of the search path. The launcher must use a Node version in the supported range. This example is for a checkout in `~/cloving` and a launcher in `~/.local/bin`:

```sh
mkdir -p ~/.local/bin
cat > ~/.local/bin/cloving <<'EOF'
#!/bin/sh
exec node "$HOME/cloving/src/cli.ts" "$@"
EOF
chmod +x ~/.local/bin/cloving
cloving --version
```

If the `node` program of the search path has a different version, write the full path of the correct `node` program in the launcher.

To install a built tarball, build and pack it in the checkout:

```sh
npm run build
npm pack --ignore-scripts
```

Then install the resulting tarball in your project using its absolute location:

```sh
npm install --ignore-scripts --omit=dev /path/to/TARBALL
./node_modules/.bin/cloving --help
./node_modules/.bin/cloving start
```

The installed executable includes JavaScript for startup, the watch command and workflow support. It uses the installed runtime dependencies, including the SDK compiler, without a source checkout. Runtime state and generated workflow artifacts use the configured runtime location outside the installation. Installation scripts are unnecessary. The checkout launcher above remains supported, including its existing checkout self-update behavior; installing a tarball does not add package self-updates.

For a project-local tarball installation, use `./node_modules/.bin/cloving` wherever the examples below say `cloving`, or add your project's `node_modules/.bin` to the search path. After a build, `npm link` also supplies the executable.

### Repository settings

`cloving start` reads `.cloving/config.json` in the selected repository and a private file at `<config>/cloving/projects/<name>-<id>.json`. The name and ID match the repository's runtime directory. `<config>` is an absolute `XDG_CONFIG_HOME`, or `~/.config` otherwise. Missing files keep the existing defaults. Restart after changing a file.

Each file requires `"version": 1`. Environment settings override private settings, which override project settings, which override built-in defaults. The start guide names each configured field's source: `environment`, `private` or `project`. For each environment value that hides a file value, the start guide prints a warning, for example `Warning: CLOVING_MERGE_MODE in the environment hides merge.mode in the private file.` At each start, the service records the source of each setting: `environment`, `private`, `project` or `default`. `cloving status --json` shows them in `settingSources`, and the `service` check of `cloving doctor` names the settings that come from the environment.

The project file supports `checks.beforeMerge`, `checks.required`, `checks.redGreen`, `merge.mode`, `tickets.command`, `tickets.nextCommand`, `tickets.readyCommand`, `queue.everySeconds`, `queue.lanes`, `queue.workingLanes`, `queue.globalLanes`, `queue.globalWorkingLanes`, `queue.maxLoadPerCore`, `queue.maxMemoryPressure`, `queue.dailySpendLimitUsd`, `queues`, `spend.scope`, `limits.effects`, `limits.chain`, `effects.reserved`, `usebeads.tracker`, `usebeads.url`, `usebeads.workerActor` and `usebeads.readyLabel` (see "Use Cloving with a UseBeads board"). The private file supports these same fields plus `harness.name`, `harness.kind`, `harness.path`, `harness.command`, `harness.turn`, `harness.output`, `profiles`, `fallbackModels`, `tokenPrices`, `privateTexts`, `notify.command`, `watch.port`, `watch.actions`, `watch.theme`, `selfUpdate.everySeconds`, `github.command`, `usebeads.token`, `workflows.folder`, `retention.days`, `retention.action`, `retention.archiveFolder`, `turns.environment`, `turns.commitSignatures`, `commands`, `commandSeconds`, `schedules` and `demo.tool`. Commands are arrays of arguments; seconds, lanes, spend limits and ports are numbers. The memory pressure limit is `"normal"` or `"warn"`. `queues` maps a workflow ID to an object with `state` (`"on"` or `"off"`), `everySeconds` (10 to 3600), `lanes` (1 to 16) and `workingLanes` (1 to `lanes`), as `schedules` does for schedules (see "The ticket queue"). A watch port can also be `"off"`; watch actions are `"on"` or `"off"`. A watch theme is a theme name or `"auto"`; the default is `"auto"` (see "Themes of the watch page"). The retention days are a whole number of at least 1, or `null` to keep all records and workflow bundles; the default is 30. The retention action is `"archive"` or `"delete"`; the default is `"archive"`. The archive folder is an absolute path, or `null` for the `archive` folder in the state folder. The turn environment is a list of variable names, or `"inherit"`; the default is an empty list (see "What a turn can reach"). The commit signature setting `turns.commitSignatures` is `"keep"` or `"off"`; the default is `"keep"` (see "What a turn can reach"). The demo tool `demo.tool` is the absolute path of the instruction file or folder of a demo tool; it has no default (see the demo option in `templates/develop/README.md`). The merge mode is `"direct"` or `"queue"`; the default is `"direct"` (see "The GitHub merge queue"). The operator maximums `limits.effects` (1 to 1000, default 100, `CLOVING_LIMIT_EFFECTS`) and `limits.chain` (2 to 50, default 5, `CLOVING_LIMIT_CHAIN`) bound what a workflow declaration can ask for. A change of these maximums needs a service restart.

For example, a shared `.cloving/config.json` can contain:

```json
{
  "version": 1,
  "checks": { "beforeMerge": ["npm", "test"] }
}
```

The private file can contain `{"version": 1, "privateTexts": ["acme"]}`. With `CLOVING_CHECK_COMMAND='["make", "check"]'`, the environment command takes priority. `harness.command` belongs to `harness.name`: `CLOVING_CLAUDE_COMMAND` overrides it for Claude, `CLOVING_CODEX_COMMAND` for Codex and `CLOVING_OPENCODE_COMMAND` for opencode and `CLOVING_PI_COMMAND` for native Pi. Without a saved command, `harness.path` replaces the program in that worker's default command. `harness.kind` accepts `file` or `shell`; shell harnesses run through `SHELL -l -i -c`, with command parts passed as separate arguments. `profiles` contains the profile map directly; `CLOVING_PROFILES` still selects a separate profiles file and overrides that map.

Read and change settings with the configuration commands:

```sh
cloving config list
cloving config get checks.beforeMerge --json
cloving config set checks.beforeMerge '["npm","test"]'
cloving config set privateTexts '["acme"]'
cloving config set queue.lanes 2 --private
cloving config unset queue.lanes --private
```

All four commands accept `--json` and `--repository <directory>`. Use the setting names listed above; `profiles` and `tokenPrices` are whole JSON maps, and dictionary subpaths are unknown settings. Values are parsed as JSON, falling back to text. Changes are validated before writing and go to the field's default file; `--private` writes an override in the private file. `list` and `get` show each value's source, including `default`, and all hidden file values. Secret settings, such as `usebeads.token`, always show `[redacted]` in `list` and `get`, including in `hidden`. JSON results have `schemaVersion: 1`; list returns a `settings` array, get returns `field`, `value`, `source` and `hidden`. A default `null` means no configured value. Mutation results include `field`, `scope`, `action` and `notice`; notice is null when no service is running.

Each change holds a file lock from read through atomic replacement, keeping the previous bytes as `<file>.bak`. A first write needs no backup. Private files, backups and temporary files have mode 0600. Locks from stopped processes are reclaimed; a live lock waits at most ten seconds, then exits with `settings-locked`. Invalid settings and unknown fields exit with status 2 without changing a file. For a running service, the result explains whether to run `cloving reload` or to restart to use the new value, or whether an environment or private source will keep hiding it after a restart. Settings do not reload automatically.

Changing or unsetting `harness.name` clears kind, path and command. Changing or unsetting kind clears path and command; changing or unsetting path clears command. This keeps the previous harness's configuration from carrying into a new selection.

The package includes [the project schema](src/project-config.schema.json) and [the private schema](src/private-config.schema.json), also installed under `dist/src/`. Unknown fields fail with `unknown-setting: <field>`, invalid values with `invalid-setting: <field>`, and unsupported or missing versions with `unsupported-config-version: version`. Private fields in the project file fail with `private-setting-in-project-file: <field>`. Files cannot set runtime directories, ownership leases, host bounds or the watch repository; those remain environment settings.

Run `cloving doctor` from the repository before starting the service. It lists each requirement with a fixed code, `ok`, `warn`, `fail` or `skip`, and a fixing command. Required failures and skipped prerequisites exit with status 1. A warning does not change the exit status. `cloving doctor --json` prints the same checks as `{ "version": 1, "checks": [...] }` for setup agents.

The required `no-workflow` check fails when neither the project nor the user folder has a workflow declaration. Its fix is `cloving init`. During `cloving init-prompt` setup, defer this check to the template step, copy or create the workflow, then run doctor again. `no-workflow` must report `ok` before setup is ready.

The optional `queue-feed` check warns with the workflow IDs of declared queues that have no feed, including queues turned off in settings. Its fix is `Add a feed function to the queue declaration`. Queues without a feed keep the ticket command fallback. The warning does not change the exit status; missing commands still fail their required checks.

The optional `retention` check shows the size and the folder count of `journal/` and `github/` in the state folder, the size and the bundle count of `workflow-bundles/`, the age of the oldest kept record folder, and the values of `retention.days`, `retention.action` and `retention.archiveFolder`. The size includes all files in the three folders. The folder count and the age include only the record folders that the retention rule can archive or delete. The bundle count includes only the folders with a bundle digest as name. The age of a folder starts at the change time of its newest file. The check gives `warn` when `retention.days` is `null` and the three folders together are larger than 1 GB (1,000,000,000 bytes). An invalid retention setting fails the check and names the variable.

The optional `harness-login` check asks the selected agent whether it is logged in, with the status command of the agent itself, and never starts a turn. It runs `claude auth status` for `claude`, `codex login status` for `codex`, and `cursor-agent status --format json` for `cursor-agent`. `ok` means the agent reports a login. `fail` means it reports that it is logged out, and the fix names its login command, for example `Log in to codex: codex login; then run: cloving doctor`. `skip` always starts with `login not checked` and gives the reason. Cloving does not check `gemini`, `pi`, `omp` or `grok`: gemini and omp have no login status command, pi checks a login only for a named provider, and `grok whoami` did not accept `XAI_API_KEY` in testing. For `codex` and `cursor-agent` the check is also skipped when `CODEX_API_KEY` or `CURSOR_API_KEY` is set, because their status commands do not read these variables. The check is skipped for a shell harness, a generic `harness.turn`, and a custom command, which includes a command that keeps the name of the agent but runs with other arguments than the default, because those arguments may select other login settings. It is not required, so it does not change the exit status. For `gemini`, `grok`, `pi` and `omp`, the `skip` line names the login command of that agent, the same text that `cloving status <run-id>` prints after a failed turn, for example `If you are not logged in to grok: grok login; then run: cloving doctor`.

The `harnesses` check lists each agent that Cloving found. The human output shows one entry per agent with its name, path, version and whether it works, and the shell reason when there is one, for example `claude ~/.local/bin/claude 2.1.1 (Claude Code) works`. `cloving doctor --json` keeps the discovery result as JSON in `detail`.

When every installed workflow is local-only, that is, no installed workflow declares the GitHub or UseBeads capability, a queue or a ticket input, the local workflow does not use `gh-login`, `github-origin`, `ticket-command`, `next-command`, `check-command` and `queue-interval`. A `fail` of `gh-login` or `github-origin`, and a `fail` of the other four when the setting is not set, becomes `skip` with `not used by the local <workflow> workflow` and the fix `To add the factory: npx cloving init --factory`. When `privateTexts` is not set, `private-texts` becomes `skip` with `optional: masks texts you list in run transcripts; none set`, because local runs still mask the private texts you list in their transcripts. A value that you set and that is invalid still fails. When any installed workflow needs GitHub, UseBeads, a queue or a ticket, these checks keep their results and required marks. The exit status does not change.

The optional `turn-environment` check names the variables of the environment of `cloving doctor` that a turn does not get. It shows the names only, never the values. It does not name the `CLOVING_*` settings, `GH_CONFIG_DIR` or the GitHub token variables, because a turn never got them from the service. When a project needs a variable from the list, add its name to `turns.environment`. The check gives `warn` when `turns.environment` is `"inherit"`. An invalid value fails the check and names the variable.

The required `commit-signatures` check finds commit signatures that a turn cannot make. When `turns.commitSignatures` is `"off"`, the check gives `ok` with `Turns commit with no signature (turns.commitSignatures off)`. Otherwise the check reads `git config --get commit.gpgsign` in the repository with the environment of a turn. This is the environment that the `turn-environment` check describes. When the harness of a turn is a shell alias or function, the check runs git through the login shell of the turn, in one shell call, as a turn does, so `BASH_ENV` has no effect. A variable that the login shell exports, for example `SSH_AUTH_SOCK`, has an effect. The check reads only the output and the exit status of git, between two marker lines, so the messages and exit hooks of the shell start files have no effect. When the login shell does not run git, the check fails with `the login shell <shell> did not run git`. When a profile has a `seatbelt` or `container` runner, `env` values, or a `harness` that changes whether a turn starts through the login shell, the check also reads the setting in the runner and with the environment of that profile. It reads the profiles in the same way as the `turn-runners` check. It does not test a profile whose runner cannot start, because the `turn-runners` check reports that profile. When no turn gives `true`, the check gives `ok` with `Commit signatures are off`. For each turn that gives `true`, the check makes one test signature. A failure names each profile that cannot sign, for example `profile boxed: A turn cannot sign commits (gpg.format ssh): ...`. A profiles file that is not valid skips the check. A `commit.gpgsign` value that git cannot read fails the check with the first line of the git error. An invalid `turns.commitSignatures` fails the check and names the variable.

The test signature runs `git commit-tree -S` on the empty tree in the repository. This writes one commit object that no ref points to. It changes no ref, no index and no work tree. The test process has no controlling terminal and no standard input, so no passphrase prompt can show or wait. After 10 seconds, the check stops the signer, and for a `container` runner it removes the test container with `ENGINE rm -f`. A failure gives `fail` with `gpg.format` and the first line of the error; the fix names the two choices of "What a turn can reach".

The optional `turn-runners` check reads the profiles of `CLOVING_PROFILES`, or else of the private settings file. For each `seatbelt` runner, it runs `srt --version`, or `runner.command` with `--version`. For each `container` runner, it runs `ENGINE --version`, `ENGINE image inspect IMAGE` and a test mount `ENGINE run --rm -v REPOSITORY:REPOSITORY:ro IMAGE test -d REPOSITORY`. The check fails and names the profile when a command is not found, the image is not found or the test mount fails. A profiles file that the check cannot read or that is not valid fails the check.

The optional `command-gh-no-login` check gives `warn` when an entry of `CLOVING_COMMANDS` has an executable with the file name `gh`, and names each such entry. A command gets no GitHub login, so its `gh` calls fail. The fix names the methods of the `github` capability that a workflow can use instead. An invalid `CLOVING_COMMANDS` fails the check and names the variable.

The optional `demo-tool` check reads the private setting `demo.tool` (`CLOVING_DEMO_TOOL`). The `record` option of the `demo` point of the `develop` template lists this check in its `needs`, so the `cloving init-prompt` setup requires `ok` for it with that option. The GitHub method `attach-asset` alone does not need a demo tool. The check gives `skip` when the setting is not set. It fails when the setting is not an absolute path, or names a file or folder that Cloving cannot read.

Doctor probes harness versions and effective executable paths without running a turn. Shell scripts and simple `node script` wrappers receive `--version` from the repository folder; unsupported launcher arguments fail the probe. GitHub login and reads use the origin's host, including GitHub Enterprise. GitHub calls are reads limited to ten seconds each; a service probe waits at most five seconds. Recent Greptile activity does not establish that a usable review is available, and missing activity does not prove the app is absent.

## Run the service

[First run](#first-run) tells how `cloving init` sets up a repository.

### The service and its settings

`cloving start` starts one Cloving service for the git repository of the current directory, with the workflow host, the agent workers and the watch page. `--repository` selects a different repository. Stop the service with Control-C. A stop of the service stops a turn in work. After the next start, a Claude Code or Codex turn resumes its session, and `develop` starts a turn of another agent again (see [Limits](#limits)).

Each repository has its own default runtime directory: `<root>/cloving/<name>-<id>/run`. The root is `XDG_RUNTIME_DIR`, then `XDG_STATE_HOME`, then `~/.local/state`. The name keeps only letters, digits, `-` and `_` from the git top-level folder name, up to 24 characters. The ID is the first eight hexadecimal characters of the SHA-256 digest of that folder's real path. Commands in the repository find its service automatically; outside it, use `--repository <directory>` or `CLOVING_RUNTIME_DIR`. The start guide prints commands with the service repository already selected. `CLOVING_RUNTIME_DIR` overrides both the recorded adoption and the default for clients and start.

On start, Cloving keeps the old default runtime path only when all retained workflow bundles beside it validate for this repository. It records that choice under `<state>/cloving/adopted-runtime/<name>-<id>.json`, where state is `XDG_STATE_HOME` or `~/.local/state`. Clients reuse the record. With no bundles, foreign or mixed repositories, or damaged bundles, start uses the new default and prints a note with the old path. No state moves. The directory above the runtime directory still holds the authority state, Local World data, turn records and git work trees. Set a different `CLOVING_WATCH_PORT` for a second service.

`cloving start --workspace` serves several repositories from one start. It reads the workspace file `<config>/cloving/workspace.json`, the folder of the private settings and the user workflows, for example `{"version": 1, "repositories": [{"path": "/work/app", "name": "app"}, {"path": "/work/app-ios"}]}`. Each repository needs an absolute path. The optional name has 1 to 64 letters, digits, dots, dashes or underscores; the default is the last part of the path. Each repository gets its own daemon, runtime directory and settings, as with one start, and no watch page of its own, also after a restart. The start serves one watch page for all repositories on the watch port (`CLOVING_WATCH_PORT`, default 3663), after each repository has its runtime directory. When the watch page ends with an error, the start reports it and starts the page again after 1 second, at most 5 times; then the repositories keep running with no watch page, and the start ends with status 1. The approve and deny commands on the page select the repository of each decision. The floor shows one group of lines for each repository, Needs you names the repository of each item, and the Today panel shows the totals and one row for each repository. The workspace page is read only. While the workspace runs, `cloving status` lists one summary line for each repository, and `--repository <name>` selects one repository by its workspace name for each command. Control-C stops all repositories, and their runs resume after the next start. When one repository stops with an error, Cloving stops the other repositories. A workspace start refuses a path that is not a git repository, two entries for the same repository, a `CLOVING_RUNTIME_DIR` that gives two repositories one runtime directory, and a second workspace start while a workspace supervisor runs. Of two workspace starts at the same time, only one starts the repositories.

The workspace file can also set two limits for the whole machine: `lanes` (the setting `workspace.lanes`, a whole number from 1 to 64) and `dailySpendLimitUsd` (the setting `workspace.dailySpendLimitUsd`, a number above 0), for example `{"version": 1, "repositories": [...], "lanes": 2, "dailySpendLimitUsd": 40}`. Before a repository admits a queue run, its daemon asks the supervisor for a permit. The supervisor reads the active queue runs and the spend of the last 24 hours from each repository; the spend scope of each repository applies. The supervisor holds the run in these conditions:

- The active queue runs of all repositories and the permits in use fill the workspace lanes.
- The spend of all repositories is at 85 percent of the workspace daily spend limit or more.
- The supervisor cannot read a repository.

A permit counts as one active run until the daemon has its run. The hold shows in the queue status of the repository, for example `Held: 2 of 2 workspace lanes busy`. The lanes and the spend limit of each repository also apply.

`cloving watch` serves a local page on `http://127.0.0.1:3663/` (`--port` selects a different port). The page shows the runs, the events, the work of the worker as it occurs, and each pending decision with its approve and deny commands. `cloving start` starts the page too; `CLOVING_WATCH_PORT` selects its port, and the value `off` starts none.

The page opens on the **Floor**. Each workflow is one line with its name, its count of active runs, its stations and the line end. The stations are the declared stages of the workflow in order. Each active run is a token under the station of its current step. A token shows the worker initial (`Y` when the run needs you), the ticket number (`Draft` for a run with no ticket) and the time at that step. Select a token to open the run.

The diamond lamp of a station shows the most urgent state of its runs: stopped (red), needs you (blue), waiting (yellow), then running (green). A station with no run has an empty lamp. The line end of a scheduled workflow shows its next run time. When the service has a ready-ticket command, the line end of the queue workflow shows the count of ready tickets and the oldest wait. The count does not include a ticket that is in work or that waits for a dependency. Select a workflow name to open its board with its columns and cards. The header shows the count of active runs and the count of items in the **Needs you** panel. This count includes the decisions and the stopped runs. Each declared queue has compact controls on its floor row and workflow board: in-progress and ready counts, an always-visible segmented lane meter, then **Lanes − / count / +**, **Drain** or **Resume**, and **More**. The **Drain** and **Resume** of a card send the workflow ID of that queue, so a drain from a card waits only for the runs of that queue. Lanes mean maximum concurrent runs; occupied lanes remain visible above a lowered limit. **More** contains detailed status, polling, skipped tickets, source/inheritance controls and the advanced active-work cap. Workflows without a queue show **No queue configured**. The right-hand Today panel shows **Global queue** with actual aggregate occupancy and its own Lanes control. Saving applies automatically through live reload, checks the effective running pair, and briefly shows **Saved**. Errors stay visible. An uncertain reply retains one request ID for an explicit retry; another edit to that scope waits until it is resolved.

When the repository has exactly one queue, the header also shows a repository queue control: **Drain queue** when the queue state is `running`, and **Resume queue** for each other state. This control sends the command with no workflow ID, the same as `cloving queue drain` and `cloving queue resume` without `--workflow`. Thus a drain from the header waits for a repository gap, and a drained queue is a safe point for a restart. With more than one queue, or with a queue that is off, the header has no queue control.

The **Needs you** panel under the floor lists each pending decision, each paused run, and each failed or blocked run with no continuation, with the count of items. A decision has a blue mark. A paused, failed or blocked run has a red mark. Each item shows the run title, one sentence that tells you what to do, the workflow and the wait time. A paused run also shows the reason of the pause, for example `Why it paused: operator-pause: The operator paused the run.`, and its run detail shows the same reason at the top. The item that waited longest is first. With watch actions on, an approval has **Approve** and **Deny** buttons, and a partial-work question has a **Deny** button. **Answer** opens the link `#run=<run-id>&decision=<decision-id>`. The page scrolls to the decision and puts the focus in its text field. **Open run** opens the run with its stop reason. With no item, the panel shows "Nothing needs you."

The run detail has a banner with the state of the run. The banner stays at the top of the window when you scroll the run. The first item of the banner is a back link. From the floor, the link shows `← Floor` and opens the floor. When the theme gives a word for the floor title, the link shows that word. From a board, the link shows `← <workflowId>` and opens that board. In a workspace, the link keeps the repository of the board.

The banner also shows the label and the title of the run, with a pencil that edits both in place: Enter saves and Escape cancels. Under them, one line shows the state, the current phase and its time, and the next line shows the activity of the turn in work or the reason of the state in plain words. For a turn in work, that line ends with the first line of the latest agent output as plain text, cut at the banner width. The full output shows when the pointer rests on it. One action bar holds **Steer**, **Pause** or **Resume**, and a `⋯` menu with **Rename** and **Drop**. The menu opens when the pointer rests on `⋯` or when `⋯` has the keyboard focus. The menu is the same popover as the token menu of the floor. A pick in it closes it at once. It also closes a moment after the pointer leaves, or with Escape. Under the banner, one line shows the pull request with its latest review score, the cost and the place of the run in its chain. A fact that is not known does not show. The run detail does not show the skipped tickets of the queue; the queue cards on the floor show them.

The run detail shows a pending decision at the top, above the phases, under the heading `Your decision`. The heading names the kind of the decision and the wait time, for example `Your decision · approval · waiting 12m`. The full text of the request shows open, as text only, with the same masks as the rest of the page. With watch actions on, the decision has these controls:

- An approval has **Approve** and **Deny** buttons. **Deny** sends no feedback text.
- A question has a text field and **Send the answer**. An answer has 1 to 4000 characters after trimming. The page refuses a blank answer and sends no request. A partial-work question also has a **Deny** button that sends no feedback text and stops the work.

The CLI commands with their copy buttons stay below the controls. A control sends the same `decision` request as `cloving_approve`, `cloving_deny` and `cloving_answer`, with the `reference`, `expectedRevision`, `generation` and `subjectDigest` of the decision. Each click has its own random command ID. When the reply is lost or is `outcome-unknown`, the next click of the same control sends the same command ID again. So the receipt of a page control is the receipt of the MCP tool call with the same command ID.

After a click, the section shows the reply of the service in one line, `Approved`, `Denied` or `Answer sent`, and the run detail refreshes. A refusal shows its code and detail, for example `decision-not-pending: No pending decision matches run-1/review-1.` When the decision changed (another revision, generation or subject digest), the line shows `The decision changed. Read it again.`, and the section shows the new decision. A private question, for example a question of `analyze-chats`, shows only its preview and no text field, and the page says that the full text is on your paired phones.

The panel leaves out a failed or blocked run when its work is finished:

- the GitHub issue of its ticket is closed;
- its pull request is merged;
- a later run of the same ticket completed with a handoff, with no `Ticket status: partial` and no failed issue update;
- it ended more than `retention.days` ago;
- a person dismissed it.

With watch actions on, each failed or blocked run in the panel has a **Dismiss** button. The button sends the same command as `cloving dismiss <run-id>`. The service records the dismissal as the event `run.dismissed` of the run, so the run stays out of the panel after a restart. A dismissal does not change the state, the files or the pull request of the run. When the run did not end, the service refuses the dismissal with `run-active`.

With watch actions on, the run detail of an active run has **Pause** in its action bar and **Drop** in its `⋯` menu. When the run is paused, **Resume** replaces **Pause**. The card of an active run on a board has the same controls in a small menu (`⋯`). The token of an active run on the floor has these controls and **Rename** in a menu at the right end of the token (`⋯`). The menu opens when the pointer is on the `⋯`, when the `⋯` has the keyboard focus, or with a click or a tap, and it stays open while the pointer moves into it or while one of its fields has the focus. Escape, a click outside and the pointer leaving close it. Each paused run in **Needs you** has **Resume** and **Drop**. A run that ended has no control. Each control is a button that you can reach and press with the keyboard.

- **Pause**, **Resume** and **Drop** send the same request as `cloving pause`, `cloving resume` and `cloving drop`, with the revision of the run on the page.
- **Drop** first shows the line `Drop this run? Its work tree and pull request stay.` with **Drop the run** and **Keep it**, and the focus moves to **Keep it**. **Keep it** sends nothing and moves the focus back to **Drop**. Only the control that you pressed shows the line. A dropped run ends as `cancelled`. Its work tree and its pull request stay.
- After a click, the control shows the reply of the service in one line: `Paused`, `Resumed` or `Dropped`. A refusal shows its code and its detail. When the run changed after the page read it, the line says `The run changed. Look again and try again.`, and the page reads the run again. The reply of **Drop** stays after the run ends: the run detail shows it, and the board and the floor show it in one line with the title of the run.
- Each click has its own random command ID. When the reply is lost or late (status 503), the next click of the same control sends the same command ID and the same revision again, so the service does the command only one time. When the page shows a new revision of the run, the next click gets a new command ID.

The endpoints `actions/pause`, `actions/resume` and `actions/drop` use the write rules of the other watch actions.

The header count and the panel use only the runs of the floor. When a link opens an older run, that run does not change the count.

The watch reads the state of an issue and of a pull request with the GitHub command of `CLOVING_GH_COMMAND` (default `gh`). It reads one item at a time. It reads an open issue again after one minute, and it does not read a closed issue again. Until the first read of an issue completes, the panel shows the run.

The **Today** panel at the side of the floor shows the numbers of the day: the runs completed, the cost, the cost per completed run and the stopped runs. A stopped run is a run that ended as failed, cancelled or blocked. Under the completed runs and the cost, the panel shows the values of yesterday. A bar chart shows the completed runs of each of the last 7 days, today last. A table shows the completed runs and the cost of today for each workflow.

The floor shows each loop in the right cell of the line of its workflow. A loop is a schedule of the service. The cell shows the state (`active`, `paused` or `stopped`) and the rule, for example `active · every 30 min` or `stopped · Mondays at 07:00 America/Los_Angeles`. An active loop shows its next run in the local time of the browser, for example `next run 04:57 PM` or `next run 06:05 AM tomorrow`. A paused or stopped loop has no next run. The cell also shows the last run of the loop as a link to its run detail, with a short end time and a mark, for example `last run 05:00 PM yesterday ✓` or `last run 05:00 PM · failed`. The link title gives the state, the outcome and the end time. The last run is the latest scheduled run or `manual from loop` run of the workflow. The cell shows the failures in a row only when the count is not 0. The cell refreshes on each poll of the page.

With watch actions on, each loop cell has a switch and a **Run now** button:

- The switch of an active loop sends the same command as `cloving schedule pause <workflowId>`.
- The switch of a paused or stopped loop sends the same command as `cloving schedule resume <workflowId>`. A resume also sets the failures in a row to 0.
- **Run now** sends the same command as `cloving schedule run <workflowId>`. The service admits one manual run with the input of the schedule. The run shows `manual from loop` in status, on its card and in the run detail. The next run of the schedule does not change.

When a run of the workflow is active, the service refuses **Run now** with `run-active`. The cell shows the reply of the service. Each click has its own random command ID. When the reply is lost, is late (status 503) or is `outcome-unknown`, the next click of the same control sends the same command ID again, so the service does not admit a second run. A click of the other control of the cell does not change that command ID. A repeated command ID gives the stored run, also after the input of the schedule changes or the schedule is removed.

A day starts at local midnight of the computer that runs the service. The panel counts a run on the day that the run ends. It uses the same events, outcomes and run costs as `cloving report`. The cost is the sum of the known run costs. When the cost of a run is not known, the cost shows as "at least $129.93", and a line under it shows the count, for example "4 runs with no cost". The rows of the table show their cost in the same way. The cost per completed run is the known cost of the day divided by the count of completed runs with a known cost.

Below the floor, the **Completed today** shelf shows the count of runs that completed today, and one tile for each run, the newest first. The shelf uses the same day as the Today panel. A blocked run has no tile. A tile shows the ticket number, the pull request number, the title in at most two lines, the workflow, the time from start to end and the cost. The left edge of a tile has the color of the line of its workflow. When the run attached a video (`.mp4` or `.webm`) with the GitHub method `attach-asset`, the tile also shows **Play demo** with a small frame of the video. Select it to play the video in a player on the page. Press Esc or click outside the player to close it. The shelf scrolls sideways when the tiles do not fit. With no completed run, the shelf shows "No run completed today."

Each workflow board with supported inputs has **+ Add a card** at the bottom of its first column, including an empty board. The form uses the string and ticket fields of the workflow's registered declaration. Ticket fields are labeled **Ticket ID**; other fields use their declared names, and optional fields can be left out. Unsupported inputs have no control. Select **Add card** or press Enter in a field to send. **Cancel** and Esc close the form. The service reply shows the admitted run ID or a refusal code; admitted cards arrive through the existing live stream.

The form sends the same run request as the CLI and retains its random command ID for retries, including a lost reply. Retry the same form to avoid duplicate runs. The write endpoint accepts at most 16 KiB of JSON, requires the page's random token, matching Origin and a loopback/localhost Host with the bound port, and allows no cross-origin preflight. The header queue control and the card **Drain** and **Resume** use `actions/queue`. Lane and advanced-cap edits use the closed typed endpoint `actions/queue-settings`, with an explicit global or eligible workflow scope and a retained command ID. Both endpoints use the same authentication rules. Each queue status includes `nextCheckAt`. The switches and the **Run now** buttons of the loops on the floor use the same write rules. The decision controls (endpoint `actions/decision`) use the same write rules too. `CLOVING_WATCH_ACTIONS=off` removes the form control, the queue switches and lane buttons, the loop controls, the run controls and their endpoints; actions are enabled by default. It also removes the header queue control, the decision controls and the endpoint `actions/decision`. The loops stay on the floor. Decisions then use their displayed CLI commands with the copy buttons.

`cloving start` reads its settings from the environment. `cloving start --help` gives the form and the default of each setting:

- `CLOVING_RUNTIME_DIR`: the runtime directory.
- `CLOVING_TICKET_COMMAND`: the ticket command (see "Daily development").
- `CLOVING_NOTIFY_COMMAND`: a JSON list naming a command to notify the operator about pending decisions, paused runs, blocked runs, failed runs and stopped schedules. It has no default.
- `CLOVING_NEXT_COMMAND`: a JSON list of a command and its arguments that prints the next ready ticket ID for `--next`. It has no default.
- `CLOVING_READY_COMMAND`: a JSON list of a command and its arguments that prints the list of ready tickets for the watch page (see "Daily development"). It has no default.
- `CLOVING_CLAUDE_COMMAND`: a replacement of the `claude` command of the worker.
- `CLOVING_PROFILES`: a JSON file of named turn profiles. The service reads it at the start and at each `cloving reload`.
- `CLOVING_COMMANDS`: a JSON object mapping command names to argument arrays, such as `{"review-requests":["/opt/cloving/scan-reviews.mjs"]}`. Names contain 1–64 ASCII letters, digits or hyphens; the first argument must be an absolute executable path. Unset means no commands. Invalid values stop startup with `invalid-commands`. A command gets no GitHub login; use the methods of the `github` capability to read or change GitHub.
- `CLOVING_COMMAND_SECONDS`: a whole number from 1 to 3600, default 60. Invalid values stop startup with `invalid-command-seconds`. A command exceeding the deadline fails with `command-timeout`.
- `CLOVING_WATCH_ACTIONS`: `off` disables starting runs from the board, the header queue control, the queue switches and lane buttons, the loop controls and the run controls; default `on`.
- `CLOVING_WATCH_PORT`: the port of the watch page, or `off`.
- `CLOVING_WATCH_REPOSITORY`: repository context for a separate watch process. `start` sets this from its service repository. The watch process uses its local origin and has no current-directory default.
- `CLOVING_WORKSPACE_PERMITS`: the permit socket of the workspace supervisor. A workspace start sets it for each repository.
- `CLOVING_OWNERSHIP_LEASE_SECONDS` and `CLOVING_HOST_BOUND`: limits of the workflow host.
- `CLOVING_GH_COMMAND`, `CLOVING_CHECK_COMMAND` and `CLOVING_PRIVATE_TEXTS`: settings of `develop`; the GitHub command and private-text list also apply to `idea-to-issue`.

A command setting is a JSON list of texts, for example `CLOVING_CHECK_COMMAND='["npm", "test"]'`.

The notify command receives no added argument. Its standard input receives one JSON object with `event` (`decision`, `paused`, `blocked`, `failed` or `schedule-stopped`), `runId`, `workflowId`, `subject` and `body`. A failed or blocked run that has a continuation or that you dismissed gives no notification. `cloving mcp --channel` uses the same events (see "Get alerts in Claude Code"). The body contains the decision or outcome text already shown by `cloving questions` or `cloving status`, with complete response commands, up to 4000 characters. The daemon checks every 15 seconds. The first check with no notification record only records existing events.

The private `notify-events.json` journal records a notification as `pending` before calling the command and as `sent` after exit code 0. A failed command retries the same message after 1, 5, 15 and 60 minutes, with five attempts in total and a 30-second limit per attempt. The journal records attempt times and fixed failure reasons without command arguments or output. Pending and retryable failed entries resume after restart. Exhausted delivery logs one line naming its key. Old key-only records migrate as sent without sending them again.

Journal updates use a temporary file and rename. Sent and exhausted failed delivery details expire after seven days; their keys remain to prevent later duplicate delivery. Unfinished deliveries remain until resolved. A crash after command success but before recording that success can repeat delivery. Decisions opened and closed between checks can be missed.

#### Stalls of the thread pool

On macOS, a libuv defect can stop the thread pool of a long-running Node process (libuv issue 5280). Sockets and timers continue to work, but file reads never end. Cloving finds such a stall, logs it and recovers the watch page:

- Each reply of the watch page has a deadline of 10 seconds. A reply that does not end before the deadline gets status 503, and the watch page logs `watch-reply-timeout path=<route> ms=<elapsed>`. For the read API, the 503 reply is `application/problem+json` with the code `timeout`. The event streams `/events` and `/api/v1/stream` stay open.
- The watch page and the daemon check the thread pool at their start and then every 60 seconds. The check reads the status of `package.json` of the install with `fs.promises.stat`. When the check has no answer after 5 seconds, the process logs `threadpool-stalled ms=<elapsed> resources=<name>:<count>,...` with the counts of `process.getActiveResourcesInfo()`.
- After a stall, the watch page stops with exit code 70. A normal exit waits for the stalled threads, so the watch page replaces its process with a new Node process that exits with code 70.
- `cloving start` starts the watch page again when it stops while the daemon runs, and logs `watch-restart code=<exit code> delay=<wait>ms` for each restart. The first wait is 1 second. Each exit less than 60 seconds after the start doubles the wait. After 5 restarts in 10 minutes, the next exit stops the restarts with the line `watch-restart-stopped code=<exit code> reason=restart-limit restarts=5 window=600000ms`. A stop of the daemon also stops the watch page, and the watch page does not start again.
- The daemon does not stop after a stall. `cloving status` shows `Thread pool: stalled;` with the time of the check, and `cloving status --json` has the latest check in `threadPool`. To recover the daemon, stop the service with Control-C and start it again.
- `http://127.0.0.1:3663/health.json` gives `{ "threadPool": <latest check or null> }` from memory, with no file read.
- The `thread-pool` check of `cloving doctor` asks the running daemon and the running watch page for their latest check. It fails when a check is stalled, and it warns when the watch page does not send a full answer in 5 seconds. The check is not required.

#### Read API of the watch page

The watch page has a read API at `http://127.0.0.1:3663/api/v1`. Its OpenAPI 3.1 document is at `http://127.0.0.1:3663/api/v1/openapi.json`. OpenAPI client generators can read the document and make a typed client. The API accepts only `GET` and needs no authentication. An error reply is `application/problem+json` with a `code` member, for example `not-found` or `invalid-query`.

- `GET /api/v1/` gives the version of the API and its endpoints.
- `GET /api/v1/openapi.json` gives the OpenAPI document.
- `GET /api/v1/service` tells if the Cloving service answers.
- `GET /api/v1/workflows` gives the workflows with their counts and card fields.
- `GET /api/v1/schedules` gives the loops of the floor: the workflow, the rule, the state, the next run, the failures in a row and the last run. When the service answers but its scheduler does not, the route answers 503 with the code `schedules-unavailable`.
- `GET /api/v1/runs` gives one page of runs, newest first. The query parameters `workflowId`, `state`, `limit` (1 to 200, default 50) and `cursor` select the runs. The `nextCursor` of a page gives the next page.
- `GET /api/v1/runs/{runId}` gives one run with its phases, open decisions, reviews and agent turns.
- `GET /api/v1/runs/{runId}/events` gives the events of one run, the lowest sequence first. The query parameter `after` (default 0) gives only the events with a higher sequence.
- `GET /api/v1/runs/{runId}/turns/{operationId}/transcript` gives one page of the transcript of one agent turn, the lowest position first. The query parameter `after` (default 0) gives only the entries with a higher position. A page has at most 200 entries and 256 KiB, with `nextAfter` for the next page and `open` (`true` while the turn works). The `operationId` of each turn is in the run detail.
- `GET /api/v1/runs/{runId}/turns/{operationId}/transcript-stream` sends Server-Sent Events. Each new entry is one message with the event `entry`, the entry as its data and the position as its event ID. The header `Last-Event-ID` resumes after its position, so a lost connection loses no entry and gets no entry two times. When the turn ends, the stream sends one message with the event `end` and the data `{"nextAfter":<position>}`, and closes. When the service refuses the turn after the stream opens, for example because the retention removed its journal folder, the stream sends one message with the event `refused` and the problem as its data, and closes.
- `GET /api/v1/stream` sends Server-Sent Events. Each message has the event `change` and the data `{"updatedAt":"<time>"}`. Read the runs again when a message arrives.

Replace `<run-id>` with the ID of a run of `develop`, for example from the run list. Replace `<operation-id>` with the URL-encoded `operationId` of a turn from the run detail:

```sh
curl http://127.0.0.1:3663/api/v1/
curl http://127.0.0.1:3663/api/v1/openapi.json
curl http://127.0.0.1:3663/api/v1/service
curl http://127.0.0.1:3663/api/v1/workflows
curl http://127.0.0.1:3663/api/v1/schedules
curl 'http://127.0.0.1:3663/api/v1/runs?workflowId=develop&state=waiting_gate&limit=20'
curl 'http://127.0.0.1:3663/api/v1/runs/<run-id>'
curl 'http://127.0.0.1:3663/api/v1/runs/<run-id>/events?after=40'
curl 'http://127.0.0.1:3663/api/v1/runs/<run-id>/turns/<operation-id>/transcript?after=200'
curl -N 'http://127.0.0.1:3663/api/v1/runs/<run-id>/turns/<operation-id>/transcript-stream'
curl -N http://127.0.0.1:3663/api/v1/stream
```

The run list has the active runs and the runs of the last 7 days. The run detail reads each run, also a run older than 7 days. The events endpoint gives no event payloads, and the API has no write endpoint.

#### Transcript of an agent turn

The run detail has one tab bar, with the tabs **Transcript**, **Pull request**, **Events** and **Details**. **Transcript** is selected by default. It shows a transcript for each agent turn, and the code review of each round shows under its turn. **Pull request** shows the pull request with the score and the commit of each review round, and the CI reruns. **Events** shows the command effects and the list of all events, open at once with no further click, with the count in the tab name. **Details** shows the run totals, the reason code and text, the run ID, the turn target, the workflow, the effect units, the chain and the sources of the label and the title. Under them, one block for each agent turn shows its state, its time, its cost, its branch, its work tree, its harness, its token counts and its attempts. A value that is not known does not show. The selected tab stays selected when the page refreshes, and a link with a turn selects **Transcript**.

The head of each transcript names its turn with its state, its time and its cost, for example `Turn 2 · in work · 2 h 37 min · 4.10 USD`. The transcript shows the turn as the terminal of Claude Code shows it, in a dark terminal panel. The panel is dark in each theme. It has its own color tokens (see the themes below). The lines of an open turn take at most 500 pixels of height, with their own scroll bar. A short turn takes only the height of its lines. The expand button `⤢` at the right end of the head of the turn shows all its lines in the page, and the collapse button `⤡` returns to 500 pixels. The full-screen view has no limit and no expand button. An expanded turn does not scroll the page by itself. When the end of the turn is below the window, **Jump to the end** counts the new entries and scrolls the page to the end of the turn.

The turn in work is expanded and follows the stream while the agent works. When no turn is in work, the last agent turn (the turn that started last) is expanded. The other turns open with **Show**. The **Link** of a turn opens `#run=<run-id>&turn=<operation-id>`: the run detail with that turn expanded in place of the last turn. **Full screen** opens `#run=<run-id>&turn=<operation-id>&view=terminal`: only the panel of that turn, at the full size of the window, and with watch actions on the note box beside it. A transcript that you show or hide keeps that state until you leave the run detail.

The service reads the `turn.jsonl` file of the journal folder of the turn and makes one entry from each line. The worker also keeps the prompt of each attempt in the file `turn-prompts.jsonl` of the same folder, with mode 600 and the same retention as `turn.jsonl`. The file has one line for each attempt, with the number of the attempt and its prompt. The watch page does not read the journal. An entry has one of these kinds:

- `prompt`: the prompt of an attempt. It is the first entry of the attempt, after the `Attempt N` notice of a later attempt. The view shows `> ` and the first 12 lines of the prompt, and `… +N lines` opens the rest. An attempt from before Cloving kept the prompt has no `prompt` entry, also when a later attempt of the same turn has one.
- `assistant`: the text of the agent. The view shows `⏺` and the text with its Markdown: bold, italic and code text, headings, lists, fenced code and links. A run of blank lines shows as one gap.
- `thinking`: the thinking of the agent. The view shows `✻ Thinking…`, closed until you open it.
- `tool-call`: a tool call. The view shows `⏺ Tool(argument)` with the tool name in bold, and a click opens the full input. The argument is the first line of the command for `Bash` (at most 120 characters), the file path relative to the work tree for `Read`, `Write`, `Edit`, `MultiEdit` and `NotebookEdit`, the pattern and the path for `Grep`, the pattern for `Glob`, the URL for `WebFetch`, the query for `WebSearch` and the description for `Task` and `Agent`. For another tool, it is the first text field of the input.
- `tool-result`: the output of a tool. The view folds it to one dim count at the end of the line of its call: `⎿` and the count of lines, for example `⎿ 42 lines`. Thus each tool call takes one line. A click on the count opens all the lines of the output under the call. An error result shows `⎿ Error · N lines` in red. An empty output shows `⎿ (No content)` and does not fold.
- `notice`: a system event, for example a started or ended background task, a retry or a rate limit. A line of another harness, or a line that the service cannot read, becomes a notice with its raw text. The view shows one dim line.
- `result`: the end of the turn with its cost, its turns and its stop reason.

Each `tool-call` and `tool-result` entry has the field `callId`: the `tool_use` ID of Claude stream JSON, or the item ID of a Codex command. The field is `null` for the other kinds. The view shows each result directly under its call, also when the agent runs several calls at the same time. A result with no matching call shows alone.

Some tools have their own form under the call:

- `Edit` and `MultiEdit`: `⎿ Updated <path> with N additions and M removals`, then the changed lines of the call input. Removed lines show in red with `-`, and added lines show in green with `+`.
- `Write`: `⎿ Wrote N lines to <path>`, then the first 4 lines of the content.
- `TodoWrite`: `⏺ Update Todos`, then one line for each item. A pending item has `☐`, the item in progress has `☐` in bold, and a completed item has `☒` and a line through its text.

The view shows these forms after the tool gives a successful result. Before the result, the view shows only the call. When one of these tools fails, the view shows the error result in place of its form. When the input of an edit does not give the old and the new text, the view shows `⎿ Updated <path>` with no counts and no changed lines.

Cloving reads Claude stream JSON. The worker translates the stream of another harness to Claude stream JSON before it writes `turn.jsonl`, so the transcript shows what that translation keeps. For a Codex turn, that is the agent messages, the commands with the last 2000 characters of their output, and the changed files. A Codex command shows as `⏺ Bash(<command>)` with its output after `⎿`, and a changed file shows as `⏺ Edit(<path>)`. The journal keeps no Codex reasoning. The lines of other harnesses keep their notice lines. Each attempt of a resumed turn starts with a line such as `Attempt 2 (resumed after a restart)`. The service leaves out frequent status events, for example the token counts of thinking and the progress of a tool.

The view scrolls with new entries while you are at the end. When you scroll up, it stops, and **Jump to the end** shows the count of new entries. The page keeps at most 2000 entries, and **Load earlier entries** loads the entries before them.

The view never renders HTML from a transcript: HTML in a text shows as text. A link opens in a new tab only when its address starts with `http://` or `https://`; another link shows as text. The service removes terminal control sequences, and replaces GitHub token patterns (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_` and `github_pat_`) and the texts of the private setting `privateTexts` with `[hidden]`. A text above 64 KiB is cut, and the entry tells how many bytes the cut left out. When the retention archived or removed the journal folder of a turn, the section shows `The transcript of this turn is not kept`, and the routes reply `410` with the code `transcript-not-kept`. When a read fails, the section shows the reason and a **Retry** button. The page does not read a failed or removed transcript again by itself.

#### Themes of the watch page

A theme gives the watch page other colors, sizes, fonts, art and words. A theme contains only data: it cannot add CSS text, selectors or JavaScript. Cloving checks each theme before use, and a theme with a refusal code is not usable. The Cloving logo and its colors do not change with a theme.

A theme is a folder with a `theme.json` file and an optional `assets` folder. Cloving finds themes in three places:

1. The built-in themes of the package: `floor`, `floor-at-night` and `workshop` (see "Built-in themes").
2. The user folder `<config>/cloving/themes/<name>`. `<config>` is an absolute `XDG_CONFIG_HOME`, or `~/.config` otherwise.
3. The project folder `.cloving/themes/<name>` in the repository. The watch process of `start` uses the service repository in `CLOVING_WATCH_REPOSITORY`.

A project theme replaces a user theme with the same name, and a user theme replaces a built-in theme. A refused theme also replaces the theme of the same name. The folder name is the name of the theme. It has 1 to 64 lowercase letters, digits and single hyphens, and starts with a letter. The name `auto` is reserved.

`cloving themes list` shows each theme with its name, its place, `usable` or its refusal codes, the places that it replaces and the `name` in `theme.json`. `cloving themes list --json` prints the same data as one JSON list of `{ name, place, title, colorScheme, usable, codes, replaces }`. The places are `project`, `user` and `built-in`. When Cloving cannot read a place folder, the command stops with `unreadable-theme-folder`. The private setting `watch.theme` selects a theme by its name, or `auto`. The default is `auto`. The `theme` check of `cloving doctor` reports a selected theme that is missing or refused.

```sh
cloving themes list
cloving config set watch.theme workshop
cloving doctor
```

The header of the watch page has a theme menu. The menu shows `Auto` and each usable theme. A choice in the menu applies at once, and the browser keeps it for the next visits. With no choice in the browser, the page uses `watch.theme`. `auto` uses the theme `floor` when the browser uses a light color scheme, and `floor-at-night` when it uses a dark color scheme. When the selected theme is refused or missing, the page uses the default theme and shows a short notice, for example "The page uses the default theme: the theme workshop is refused: invalid-color." When `auto` finds no `floor` or `floor-at-night` theme, the page uses the default theme with no notice.

##### Built-in themes

Cloving has three built-in themes. Each one is a theme folder in the `themes` folder of the package, in the same theme format as your own themes (see [The theme format](#the-theme-format)). Copy a built-in folder to the user folder or to the project folder to start a theme of your own.

- **Floor** (`floor`) is the default for a light browser. It has concrete and steel colors and the safety colors for the states: green for running, yellow for waiting, blue for needs you and red for stopped. Buttons and run tokens have angled corners (`shape.cut` of 7 px). It uses the fonts Barlow and Barlow Semi Condensed.
- **Floor at night** (`floor-at-night`) is the default for a dark browser. It has the same structure as Floor, with colors for a dark room.
- **Workshop** (`workshop`) shows how far a theme can go with only tokens, art and words. It has a tile floor, a brick header, pennant banners, benches as stations, worker sprites as run tokens and a shoe badge on the tiles of the Completed today shelf. Its words include "Workshop", "Bulletin board", "Inspector", "Help desk" and "shoes". It uses the pixel fonts Silkscreen and Pixelify Sans.

In each built-in theme, the text colors have a contrast of at least 4.5:1 on the page and panel colors. The package includes the font files with their licenses in `assets/watch-fonts`. All the fonts use the SIL Open Font License 1.1.

![Floor](https://github.com/user-attachments/assets/bd6afd21-8e26-4330-bb3f-bc0d520cc51c)

![Floor at night](https://github.com/user-attachments/assets/ef7b02fa-c51b-41d1-a491-4705429e8146)

![Workshop](https://github.com/user-attachments/assets/d16acc47-e27e-4f76-a09e-8b8ce11deffc)

##### How the page applies a theme

The watch server puts each usable theme on the page as CSS custom properties, one for each token. The name of a property is the token name with `-` in place of `.`, for example `--color-state-running` and `--shape-cut`. The page takes its colors, corner cuts, borders, text size, gaps and fonts from these properties. Only the logo, the colors of the workflow lines, the text on state colors and the error text in code windows keep fixed colors. Each art slot that a theme sets becomes the page class `art-<slot>`, for example `art-station`, and the custom properties `--art-<slot>`, `--art-<slot>-repeat` and `--art-<slot>-rendering`, for example `--art-station`, `--art-station-repeat` and `--art-station-rendering`. A slot in `mask` mode also gives the class `art-<slot>-mask`, for example `art-station-mask`. The server serves the art files at `/themes/<name>/assets/<path>`, only for a usable theme and only for the files of its art slots.

| Art slot          | Place on the page                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `floor`           | The background of the floor.                                                                  |
| `header`          | The background of the header.                                                                 |
| `line-banner`     | The background of the name of each workflow line.                                             |
| `station`         | Each station, in place of the lamp. A small state mark at the corner keeps the state visible. |
| `run-token`       | Each run token, in place of the worker initial. The token keeps its state color.              |
| `completed-badge` | A badge on each tile of the Completed today shelf.                                            |

An `image` slot shows the file as it is. A `mask` slot uses the file as a shape and fills it with a color of the theme: the state color for a station, the text color on a state for a run token, the completed color for a badge and the line color for a background. The state mark of a station stays outside the shape.

##### The theme format

`theme.json` uses the W3C Design Tokens Format Module 2025.10. The tokens are in groups. Each token has a `$value` and a `$type`, or it gets the `$type` of its group. A group `$type` is `color`, `dimension` or `fontFamily`. A token or a group can also have a `$description` text. Cloving refuses all other `$` properties and aliases. A token or group name cannot contain `.`, `{` or `}`. The theme data that is not a token is in `$extensions` under the key `ai.cloving.theme`:

- `name`: the name that people see, plain text of 1 to 60 characters.
- `colorScheme`: `light` or `dark`.
- `art`: optional art slots.
- `words`: optional words.

```json
{
  "color": {
    "page": {
      "$type": "color",
      "$value": {
        "colorSpace": "srgb",
        "components": [0.843, 0.855, 0.835],
        "hex": "#D7DAD5"
      }
    },
    "state": {
      "running": {
        "$type": "color",
        "$value": {
          "colorSpace": "srgb",
          "components": [0.122, 0.616, 0.333],
          "hex": "#1F9D55"
        }
      }
    }
  },
  "shape": {
    "cut": { "$type": "dimension", "$value": { "value": 7, "unit": "px" } }
  },
  "$extensions": {
    "ai.cloving.theme": {
      "name": "Workshop",
      "colorScheme": "light",
      "art": {
        "station": {
          "src": "assets/bench.svg",
          "mode": "image",
          "pixelated": true
        }
      },
      "words": { "completed.unit": { "one": "shoe", "other": "shoes" } }
    }
  }
}
```

A theme can set only these token names. All tokens are optional.

| Tokens                                                                                                                                        | `$type`      | Values               |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | -------------------- |
| `color.page`, `color.surface`, `color.panel`, `color.ink`, `color.muted`, `color.line`                                                        | `color`      | A color              |
| `color.accent`, `color.accent-strong`, `color.on-accent`, `color.warn`, `color.bad`                                                           | `color`      | A color              |
| `color.code.background`, `color.code.header`, `color.code.text`, `color.code.line`, `color.code.muted`                                        | `color`      | A color              |
| `color.terminal.background`, `color.terminal.text`, `color.terminal.dim`, `color.terminal.red`, `color.terminal.green`, `color.terminal.tool` | `color`      | A color              |
| `color.state.running`, `color.state.waiting`, `color.state.attention`, `color.state.completed`, `color.state.failed`                          | `color`      | A color              |
| `shape.cut`, `shape.radius`                                                                                                                   | `dimension`  | 0 to 32 px           |
| `shape.border`                                                                                                                                | `dimension`  | 0 to 8 px            |
| `size.text`                                                                                                                                   | `dimension`  | 10 to 24 px          |
| `size.gap`                                                                                                                                    | `dimension`  | 0 to 48 px           |
| `font.ui`, `font.heading`, `font.code`                                                                                                        | `fontFamily` | A list of font names |

A color is a hex value `#RRGGBB` or `#RRGGBBAA`, or a color object. A color object has the `colorSpace` `srgb` and three `components` from 0 to 1. It can also have an `alpha` from 0 to 1 and a `hex` value `#RRGGBB`. A dimension is an object with a `value` in the range of its token and the `unit` `px`. A font family is a list of 1 to 8 font names. A font name has 1 to 64 letters, digits, spaces, `_` and `-`, and starts and ends with a letter or a digit. The watch page includes the fonts Barlow, Barlow Semi Condensed, Fira Code, Heebo, Pixelify Sans, Silkscreen and Space Grotesk. A theme can use other font names only for fonts that the computer of the browser has.

A theme can set art in these slots: `floor`, `header`, `line-banner`, `station`, `run-token` and `completed-badge`. Each slot is an object with these fields:

- `src`: the path of a file in the `assets` folder, for example `assets/bench.svg`, with at most 200 characters. Each part of the path has letters, digits, `.`, `_` and `-`, and starts with a letter, a digit, `_` or `-`. A path cannot contain spaces.
- `mode`: `image` or `mask`.
- `repeat`: optional, `none`, `x`, `y` or `both`.
- `pixelated`: optional, `true` or `false`.

An art file is SVG, PNG or WebP, with the extension `.svg`, `.png` or `.webp`. Its content must agree with its extension, and its size is at most 512 KB (524288 bytes). A symbolic link in `assets` must not point out of the `assets` folder.

An SVG file is UTF-8 text with the root element `svg`. Cloving checks it with these rules:

- Only these elements: `svg`, `g`, `defs`, `symbol`, `use`, `title`, `desc`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `text`, `tspan`, `linearGradient`, `radialGradient`, `stop`, `pattern`, `clipPath`, `mask`, `marker`, `filter`, and the filter elements `feBlend`, `feColorMatrix`, `feComponentTransfer`, `feComposite`, `feConvolveMatrix`, `feDiffuseLighting`, `feDisplacementMap`, `feDistantLight`, `feDropShadow`, `feFlood`, `feFuncA`, `feFuncB`, `feFuncG`, `feFuncR`, `feGaussianBlur`, `feMerge`, `feMergeNode`, `feMorphology`, `feOffset`, `fePointLight`, `feSpecularLighting`, `feSpotLight`, `feTile` and `feTurbulence`. Thus an SVG file has no `script`, `style`, `foreignObject`, `image`, `a` or animation element, and no element with a prefix.
- No event attribute such as `onload`. An attribute name has no prefix, but `xlink:href`, `xml:space`, `xml:lang` and `xmlns:xlink` are permitted. `xmlns` must be `http://www.w3.org/2000/svg`, and `xmlns:xlink` must be `http://www.w3.org/1999/xlink`.
- No external reference: an `href` or `xlink:href` is `#` and an element ID, and a `url(` refers only to an element in the same file, for example `url(#shade)`. An attribute value can use only the functions `rgb`, `rgba`, `hsl`, `hsla`, `translate`, `scale`, `rotate`, `matrix`, `skewX`, `skewY`, `var` and `calc`.
- No comment, no CDATA section, no character reference such as `&#117;`, no entity other than `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&apos;`, no backslash, no `DOCTYPE` or `ENTITY`, and no processing instruction other than the XML declaration. Each attribute value is in quotation marks.
- One complete `svg` root element. Each element closes with a tag of the same name or with `/>`. Outside the root, the file has only spaces, tabs and line breaks. An attribute value has no `<`, and an element has each attribute name one time only.

A theme can set only these words:

| Word key          | Form   | Place on the page                                                                    |
| ----------------- | ------ | ------------------------------------------------------------------------------------ |
| `workflows.title` | text   | The heading of the floor, now "Floor"                                                |
| `column.done`     | text   | The name of the board column "Done"                                                  |
| `column.stopped`  | text   | The name of the board column "Stopped"                                               |
| `state.attention` | text   | The mark of a board card that needs attention, now "Needs attention"                 |
| `state.decision`  | text   | The mark of a board card with a waiting decision, now "Decision waiting"             |
| `station.agent`   | text   | The name of an agent step on the floor and on the board, now "Agent turn"            |
| `station.review`  | text   | The name of a review step on the floor and on the board, now "Your review"           |
| `totals.label`    | text   | The label of the totals of a board card, now "Totals"                                |
| `today.title`     | text   | The heading of the Today panel, now "Today"                                          |
| `needs.title`     | text   | The heading of the Needs you panel, now "Needs you"                                  |
| `ready.count`     | plural | The count of ready tickets at the end of a workflow line, now "3 ready"              |
| `completed.unit`  | plural | The unit of the count on the Completed today shelf                                   |
| `run.unit`        | plural | The unit of the count on the Completed today shelf, when `completed.unit` is not set |
| `ticket.unit`     | plural | The unit of the count of skipped tickets of the queue                                |

A text word is plain text of 1 to 60 characters, with no control characters and no `<`, `>`, `{` or `}`. A plural word is an object with the forms `one` and `other`. Each form is plain text of 1 to 60 characters and can contain `{count}`. The page uses `one` for a count of 1 and `other` for all other counts. A form with `{count}` gets the count in its place; a form with no `{count}` comes after the count, for example "3 shoes".

| Refusal code             | Cause                                                                                                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing-theme-file`     | The folder has no `theme.json` file, or `theme.json` is a symbolic link.                                                                                                         |
| `theme-file-too-large`   | `theme.json` is larger than 256 KB.                                                                                                                                              |
| `invalid-theme-json`     | `theme.json` is not valid JSON.                                                                                                                                                  |
| `invalid-folder-name`    | The folder name is not a theme name.                                                                                                                                             |
| `reserved-theme-name`    | The folder name is `auto`.                                                                                                                                                       |
| `invalid-theme-folder`   | The theme folder is a symbolic link.                                                                                                                                             |
| `missing-theme-data`     | `$extensions` has no `ai.cloving.theme` object.                                                                                                                                  |
| `unknown-extension`      | `$extensions` has a key that is not `ai.cloving.theme`.                                                                                                                          |
| `unknown-theme-field`    | `ai.cloving.theme` has a field that is not `name`, `colorScheme`, `art` or `words`.                                                                                              |
| `invalid-name`           | `name` is not plain text of 1 to 60 characters.                                                                                                                                  |
| `invalid-color-scheme`   | `colorScheme` is not `light` or `dark`.                                                                                                                                          |
| `unknown-token`          | A token or a group has a name that is not in the token table.                                                                                                                    |
| `invalid-token`          | A token has no `$value` or no `$type`, or a token or a group has an unknown `$` property.                                                                                        |
| `token-type-mismatch`    | The `$type` of a token is not the type of its name.                                                                                                                              |
| `invalid-color`          | A color token has a value that is not a color.                                                                                                                                   |
| `invalid-dimension`      | A dimension token is not in `px` or is out of its range.                                                                                                                         |
| `invalid-font-family`    | A font family token is not a list of font names.                                                                                                                                 |
| `css-text`               | A text contains `url(`, `expression(`, `@import`, `javascript:` or a tag.                                                                                                        |
| `unknown-art-slot`       | `art` has a slot that is not in the slot list.                                                                                                                                   |
| `invalid-art`            | An art slot has an unknown field, no `mode`, or a value that is not permitted.                                                                                                   |
| `invalid-asset-path`     | An art `src` is not a path in `assets`, or it points out of `assets`.                                                                                                            |
| `invalid-asset-type`     | An art file is not SVG, PNG or WebP, or its content does not agree with its extension.                                                                                           |
| `missing-asset`          | An art file is not there, or it is not a file.                                                                                                                                   |
| `unreadable-file`        | Cloving cannot read `theme.json` or an art file.                                                                                                                                 |
| `asset-too-large`        | An art file is larger than 512 KB.                                                                                                                                               |
| `svg-script`             | An SVG file has a `script` element or a `javascript:` text.                                                                                                                      |
| `svg-event-attribute`    | An SVG file has an event attribute.                                                                                                                                              |
| `svg-foreign-object`     | An SVG file has a `foreignObject` element.                                                                                                                                       |
| `svg-element`            | An SVG file has an element that is not in the element list.                                                                                                                      |
| `svg-attribute`          | An SVG file has an attribute or a function that is not permitted.                                                                                                                |
| `svg-external-reference` | An SVG file refers to another file or address.                                                                                                                                   |
| `svg-doctype`            | An SVG file has a `DOCTYPE` or an `ENTITY`.                                                                                                                                      |
| `svg-markup`             | An SVG file has a comment, CDATA, a character reference, a backslash, a processing instruction, a tag that is not complete, or tags that do not make one complete `svg` element. |
| `unknown-word`           | `words` has a key that is not in the word table.                                                                                                                                 |
| `invalid-word`           | A word is not plain text of 1 to 60 characters, or it does not have its form.                                                                                                    |

### Use Cloving from an MCP client

`cloving mcp --repository <directory>` serves Cloving tools to an MCP client over standard input and output. The server connects to the service of that repository. Start the service with `cloving start` before the client calls a tool.

To use a workflow computer from a harness on another machine, install the Cloving relay integration package on both machines. On the workflow computer, run `cloving integrations connect mcp`, choose workflows, and open the link to connect it to your Cloving account. On the harness machine, run `cloving integrations pair mcp --name studio`. After signing in, copy the pairing code to `cloving integrations approve mcp` on the workflow computer, then keep `cloving integrations serve mcp` running there.

Configure the harness to launch `cloving-mcp --connection studio`, or `cloving mcp --connection studio`. The pairing command prints a complete configuration. Private keys stay at the endpoints, and cloving.ai carries encrypted messages. The bridge requires a harness that can launch a local MCP process. The `cloving.ai/mcp` page explains setup; it is not a URL-only MCP endpoint.

Remote access starts with workflow discovery, workflow starts, status, questions, and events. To grant additional tools, add `--allow-control`, `--allow-answer`, or `--allow-approvals` when connecting the workflow computer. Only explicitly selected workflows are accessible. Remove a grant with `cloving integrations remove mcp CONNECTION_ID`; unpair a saved harness credential with `cloving integrations unpair mcp --name studio`.

Register the server in Claude Code:

```sh
claude mcp add cloving -- cloving mcp --repository <directory>
```

Register the server in Codex with this table in `~/.codex/config.toml`:

```toml
[mcp_servers.cloving]
command = "cloving"
args = ["mcp", "--repository", "<directory>"]
```

The server has seventeen tools:

- `cloving_status`, `cloving_questions` and `cloving_events` read the runs, the pending decisions and the events, as `cloving status`, `cloving questions` and `cloving events` do.
- `cloving_run` submits a run, as `cloving run` does. Give exactly one source: `prompt`, `ticket` (a ticket ID or `next`) or `input` (a JSON object, not a file path).
- `cloving_answer`, `cloving_approve` and `cloving_deny` record a decision. Read `reference`, `expectedRevision`, `generation` and `subjectDigest` from `cloving_questions`.
- `cloving_pause`, `cloving_resume` and `cloving_drop` send a run command with the `expectedRevision` of the run.
- `cloving_continue` continues a failed or blocked run, as `cloving run continue` does. The arguments `from` and `bundle` are optional.
- `cloving_dismiss` dismisses a failed or blocked run, as `cloving dismiss` does.
- `cloving_steer` sends a note to an active run, as `cloving steer` does. The arguments `now` and `from` are optional.
- `cloving_schedules`, `cloving_schedule_pause`, `cloving_schedule_resume` and `cloving_schedule_run` list, pause, resume and run the loops, as `cloving schedule`, `cloving schedule pause`, `cloving schedule resume` and `cloving schedule run` do. They take the `workflowId` of the schedule.

Each of the eleven tools that admit a command requires a `commandId`. `cloving_schedule_pause` and `cloving_schedule_resume` need no command ID, because a second pause or resume changes nothing. The server never makes a command ID. After a lost reply (`outcome-unknown`), send the same request with the same `commandId` again. The service then gives the stored receipt, also when the first request came from the CLI. A tool gives the same JSON object as the CLI command with `--json`. A refusal of the service gives `isError: true`, and an argument that is not valid gives the JSON-RPC error `-32602`. A cancel of a tool call stops the wait for the reply, but it does not cancel a command that the service admitted.

A tool call cannot start the service and cannot select a different repository. The server binds to one repository when it starts.

While a workspace runs, `cloving mcp --workspace` serves all repositories of the workspace from one server. The server adds the read tool `cloving_repositories`, which lists the repositories with the service state, the active runs and the pending decisions of each. Each tool gets a `repository` argument with the names of the workspace. A tool that changes state needs the `repository` argument when the workspace lists more than one repository; with no argument, it gives `repository-required`. A read tool with no `repository` argument reads each repository and gives one result for each repository. With no running workspace, the server stops with `workspace-not-running`.

### Get alerts in Claude Code

`cloving mcp --channel` tells a connected Claude Code session when a run needs you. The server sends one message for each new pending decision, paused run, failed or blocked run with no continuation, and stopped schedule. These are the same events as the events of `CLOVING_NOTIFY_COMMAND`. The message gets to the agent on its next turn, also when the session is idle, and the terminal shows a one-line summary.

Register the server for the current repository, then start Claude Code with the channel:

```sh
claude mcp add --scope local --transport stdio cloving-local -- cloving mcp --repository "$PWD" --channel
claude --dangerously-load-development-channels server:cloving-local
```

A message has one or two sentences with the run title and the next step, for example `Run run-60c4… (#701 CLV-336: Answer decisions in the browser) waits for your approval: Approve the change? Answer with cloving_questions and cloving_approve or cloving_deny.` Its attributes are `run_id`, `kind` (`decision`, `paused`, `failed`, `blocked` or `schedule_stopped`), `workflow`, and `ticket` and `decision_id` when they exist. The agent answers with the tools of the server, not over the channel. The `initialize` result gives instructions that explain the messages and the tools that answer them.

While a workspace runs, `cloving mcp --workspace --channel` sends the alerts of all repositories of the workspace from one server. Each message then has the `repository` attribute with the workspace name of the repository. The agent gives that name as the `repository` argument of the tool. The server uses the private texts and the record of sent events of each repository.

The text of a message comes from the run, so it is not trusted. The server uses the run title and fixed sentences, cuts each text at 300 characters, and hides token patterns and the private texts (`privateTexts`). A private question, for example of `analyze-chats`, shows only its preview, as on the watch page.

The server sends each event one time. The private file `channel-events.json` in the runtime directory records the sent events. After a restart, the server sends only the open items that it did not send before. A stopped schedule is open while its state is stopped. A run that pauses again after a resume gives a new message. The server learns of changes from the event stream of the service, and it reads the stopped schedules every 15 seconds. If the server cannot read a changed run, it tries again every 15 seconds. Two sessions of the same repository share the record and hold a lock while they change it.

Claude Code first asks a server for MCP protocol revision `2026-07-28` (`server/discover`). Claude Code does not register a channel on that revision. The Cloving server refuses that request, and Claude Code then connects on the earlier handshake with revision `2025-11-25`, where the channel registers. You do not need `MCP_PROTOCOL_NEGOTIATION=legacy`.

Limits of the channels research preview of Claude Code:

- Channels work only in an interactive session. A session with `-p` or the Agent SDK does not register the channel.
- `--dangerously-load-development-channels` shows a confirmation dialog at the start.
- On Team and Enterprise plans, an admin must turn on channels (the `channelsEnabled` setting).
- A channel message gives no desktop alert. Use `CLOVING_NOTIFY_COMMAND` for a desktop alert.

### Answer decisions from a phone

Cloving can send its pending decisions to the Cloving app on your phone, and the phone can answer them. `cloving start` runs the phone relay as a child process. `CLOVING_PHONE_RELAY` with the value `off` starts no relay. `CLOVING_RELAY_ORIGIN` selects the relay server; the default is `https://cloving.ai`.

To connect a phone:

1. On the watch page, click **Connect a phone**. The page shows a QR code for 10 minutes.
2. Scan the code with the camera of the phone, or with **Pair a computer** in the app. Sign in to cloving.ai in the app when it asks.
3. In the app, click Connect. The watch page and the app show the name of the phone and the same 6-digit code.
4. Click **Accept** on the watch page only when the two codes are the same. The app checks the signed receipt of the computer, and the page shows **Connected**.

After that, each new decision goes to the connected phones. Answer a question with text. Approve or deny an approval with Face ID, a fingerprint or the screen lock of the phone; the phone signs approvals with a key for approvals only. Before the relay sends a decision, it checks the signature, the device, the age of the answer (10 minutes at most) and the prompt that the phone saw. The decision records the actor `device:<device ID>`, and `cloving status <run-id>` shows it. When a decision closes on the computer or expires, the phone removes it.

`cloving phone list` lists the phones. `cloving phone remove <device-id>` removes one phone. `cloving phone reset` removes the registration with cloving.ai and all phones. A removed phone gets no more decisions, and the relay refuses its answers.

What cloving.ai sees: the names of the computer and of each phone, the public keys, the times of the messages, the sizes of the sealed messages (padded to 1, 4, 16 or 64 KiB) and opaque IDs. The decisions, the prompts and the answers are end-to-end encrypted between this computer and your phones (HPKE with P-256 keys that stay on the devices), and each message is signed. cloving.ai cannot read or change them.

The questions of `analyze-chats` are private. Their full text goes only to your own paired phones, end-to-end encrypted, and the app shows it only after it opens the message. The preview for the lock screen keeps a fixed text.

### Daily loop facts

Run `cloving report --since 24 --json` for a versioned JSON report, or omit `--json` for text. `--since` accepts whole hours from 1 to 168 and defaults to 24. The window includes its start and excludes its end; the command captures the end time once. It reads the daemon's committed events and individual run status through the control socket. It also reads the stored results of the `wait-review` and `merge` effects through the control socket. The service gives a stored result only for a digest that an `effect.reported` event of the run names, and only up to 64 KiB. Set `CLOVING_WATCH_REPOSITORY` to the service repository to enable GitHub reads; its local origin supplies the host, owner and repository. There is no current-directory fallback. `CLOVING_GH_COMMAND` selects the GitHub command as a JSON argument array, defaulting to `gh`.

The implemented report values are:

| JSON value                                     | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `metrics.tickets.completed`                    | Issue close events with reason `completed` in the window. Reopened issues retain their completed closes. Each completed close counts, including repeated closes. Pull requests and other close reasons are excluded. `semantics.tickets` is `closed-completed-in-window`.                                                                                                                                                                                                                                   |
| `metrics.pullRequests.merged`                  | Pull requests with a GitHub merge timestamp in the window. Closed, unmerged pull requests are excluded.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `metrics.runs.completed`                       | Terminal `run.completed` events with no outcome or with `handoff_requested`, excluding partial ticket handoffs.                                                                                                                                                                                                                                                                                                                                                                                             |
| `metrics.runs.partial`                         | Handoffs explicitly marked with partial ticket status.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `metrics.runs.blocked`                         | Terminal `run.completed` events with the blocked outcome.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `metrics.runs.failed`                          | Terminal `run.failed` events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `metrics.runs.cancelled`                       | Terminal `run.cancelled` events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `metrics.cost.medianRunUsd`                    | Median lifetime actual turn cost among runs ending in the window. Any unknown run cost makes this value unavailable.                                                                                                                                                                                                                                                                                                                                                                                        |
| `runCosts`                                     | Each ended run's outcome, end time, actual total USD cost, individual turn operation IDs and actual prices, plus the historical daily median run-cost baseline. All of a run's turn cost is attributed to its end time, including turns before the window. Estimates never replace unknown actual prices. An observed run with no worker turns and settled effects has cost zero. A cancelled run that is still draining, or any unresolved effect, leaves its total unavailable. Active runs are excluded. |
| `metrics.fixRounds.medianPerMergedPullRequest` | Median count of `run-turn` operations after the first `open-pr` request, for each successful merge in the window. Evidence includes the run ID, pull request number, merge operation ID and fix-round count. Unmerged runs do not contribute. When the report cannot read the stored merge result, the datum is null and its evidence has a `reason`.                                                                                                                                                       |
| `metrics.leadTime.medianHours`                 | Median hours from the last `cloving: ready` label before each completed ticket's close to that close. The command reads all issue timeline pages, including labels before the window. Evidence includes issue numbers and label and close times. An unreadable timeline or missing ready label leaves the value unavailable.                                                                                                                                                                                |
| `metrics.phases.workerTurn.medianMinutes`      | Median minutes from request to report for `run-turn` operations that end in the window, including failed operations. Evidence includes run IDs and operation IDs.                                                                                                                                                                                                                                                                                                                                           |
| `metrics.phases.codeReview.medianMinutes`      | Median request-to-report minutes for `wait-review` operations that end in the window.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `metrics.phases.merge.medianMinutes`           | Median request-to-report minutes for `merge` operations that end in the window. This duration includes the merge check and CI wait; separate times are unavailable.                                                                                                                                                                                                                                                                                                                                         |
| `metrics.cost.medianCompletedTicketUsd`        | Median total actual run cost for tickets that close as completed in the window. Each ticket includes all of its ended attempts at report time, including older partial, blocked, failed and cancelled attempts.                                                                                                                                                                                                                                                                                             |
| `completedTicketCosts`                         | Each completed ticket's issue number, close time, total USD cost, contributing runs and turn prices, evidence and historical daily median ticket-cost baseline. An unknown turn price, unreadable run identity or absent run history leaves the cost null. Estimates never replace actual prices.                                                                                                                                                                                                           |
| `metrics.flow.busyLaneShare`                   | Queue run active milliseconds divided by current lanes times window milliseconds. Runs start at `run.started` and end at their terminal event; crossing and ongoing runs are clipped to the window. Evidence names the workflow, current lanes and runs.                                                                                                                                                                                                                                                    |
| `metrics.flow.loadHoldHours`                   | Hours in the window in which any queue held a new run because of the load average or the memory pressure. Overlapping holds across queues count once as repository elapsed time. The service keeps the hold periods of the last 30 days, at most 1000. Open holds end at the window end. The value is unavailable for a window that starts before the service began to record holds, or before the end of a period that the service removed.                                                                |
| `metrics.flow.idleLaneHoursWithReadyTicket`    | Elapsed hours with fewer active queue runs than lanes and at least one eligible ready ticket. An interval counts once even when several lanes are idle or several tickets are eligible.                                                                                                                                                                                                                                                                                                                     |
| `metrics.flow.readyWaitHours.dependency`       | Sum of ticket-hours carrying `cloving: ready` while at least one issue in the ticket's current `Needs` lines is open. Tickets without `Needs` have no dependency wait. Evidence names tickets and dependencies.                                                                                                                                                                                                                                                                                             |
| `metrics.flow.readyWaitHours.noLane`           | Sum of eligible ticket-hours while all current queue lanes are occupied. Eligibility requires the ready label and every needed issue closed.                                                                                                                                                                                                                                                                                                                                                                |
| `metrics.flow.peakActiveRuns`                  | Largest simultaneous active run count across all workflows in the window, with the run IDs at the first peak.                                                                                                                                                                                                                                                                                                                                                                                               |
| `metrics.flow.scheduleSkips`                   | Total `schedule.skipped` events in the window. `metrics.flow.scheduleSkips.<workflowId>` gives the count for each observed workflow, with workflow IDs and event sequences.                                                                                                                                                                                                                                                                                                                                 |
| `metrics.flow.unsuccessfulStreak.current`      | Number of consecutive last-ended runs whose outcome was not completed at the window end, including a streak starting before the window. Terminal time orders runs, with event sequence breaking ties. Evidence names the streak's runs.                                                                                                                                                                                                                                                                     |
| `metrics.flow.unsuccessfulStreak.longest`      | Longest unsuccessful streak among runs ending in the window. A completed outcome resets both streaks; partial, blocked, failed and cancelled outcomes extend them.                                                                                                                                                                                                                                                                                                                                          |
| `ci.jobMinutes.localMacos`                     | Median job duration in minutes. The same key is available for `localLinux`, `hostedMacos` and `hostedLinux`. Evidence gives job IDs, run IDs, attempts, names, duration and limit.                                                                                                                                                                                                                                                                                                                          |
| `ci.jobLimitShare.localMacos`                  | Median of each job's duration divided by its own `timeout-minutes`. Also reported for `localLinux`, `hostedMacos` and `hostedLinux`. A job with no known limit contributes duration without a share.                                                                                                                                                                                                                                                                                                        |
| `ci.runnerWaitMinutes.localMacos`              | Median minutes from job creation to start, also reported for `localLinux`, `hostedMacos` and `hostedLinux`.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ci.timeouts`                                  | Jobs with conclusion `timed_out`, or duration at least their known limit. Each job counts once, with job and run IDs as evidence.                                                                                                                                                                                                                                                                                                                                                                           |
| `ci.reruns`                                    | Workflow runs whose latest attempt number exceeds one. Each run counts once at the latest attempt start (`run_started_at`, falling back to `updated_at`). Evidence includes run IDs and attempt numbers.                                                                                                                                                                                                                                                                                                    |
| `operator.merges`                              | Merged pull requests with no completed daemon `merge` effect reporting `merged: true` or the daemon's merge commit SHA for that pull request number before report end. When the report cannot read the result of a daemon `merge` effect, the pull request of that effect is null and its evidence has a `reason`. When the pull request number of that effect is also not known, each pull request that no daemon merge matches is null.                                                                   |
| `operator.labelChanges`                        | `labeled` and `unlabeled` events for `cloving:` labels with no daemon `label` effect ending within two minutes for the same issue. This is a time match, recorded in `semantics.operatorLabels`; it does not identify the actor. Evidence gives issue numbers, event IDs, label and change type.                                                                                                                                                                                                            |
| `quality.mainFirstPassShare`                   | CI runs on `main` that passed on attempt 1, divided by all CI runs created in the window. Later successful attempts do not count as first passes. No runs gives unavailable. Evidence includes run IDs, commits and first-attempt conclusions.                                                                                                                                                                                                                                                              |
| `quality.flakyFailures`                        | Failed job names and commits with a later successful attempt. Each job-name and commit pair counts once. Evidence includes test names from the failed logs, the commit, run IDs and failed and successful job IDs.                                                                                                                                                                                                                                                                                          |
| `quality.realFailures`                         | Failed job names and commits without a later successful attempt. Repeated failed attempts count once per job-name and commit pair. Evidence includes the failed job IDs and test names.                                                                                                                                                                                                                                                                                                                     |
| `quality.revertedPullRequests`                 | Merged pull requests in the window whose title starts with `Revert "`. Evidence gives the pull request numbers.                                                                                                                                                                                                                                                                                                                                                                                             |
| `quality.reopenedTickets`                      | Reopened issue events in the window after an earlier completed close. Evidence gives issue numbers, event IDs and the earlier close time.                                                                                                                                                                                                                                                                                                                                                                   |
| `quality.reviewScore.round1`                   | Median score reported by the first `wait-review` operation in each run. `round2` and later keys use the operation order in that run. The report time selects the window. Evidence includes run IDs, operation IDs, event sequences and scores. When the report cannot read a stored result, the score is null and its evidence has a `reason`.                                                                                                                                                              |

Quality values have the same metric fields and seven-day baseline as other metrics. First-pass shares compare directly with daily shares. Failure, revert and reopen counts compare their daily equivalents. Review scores compare daily medians. CI data comes from the workflow named `CI` on `main`, with each run attempt read separately. Closure reasons come from issue events, with a GraphQL close-event read when REST omits the reason. An unreadable close reason leaves closure and reopen values unavailable.

Failure metrics use job completion times. The report scans all run pages and selects recent run activity, including completions and reruns of older runs. First-pass shares use run creation times. Ticket costs count each ticket once at its latest completed close before the report end. Repeated completed closes still count separately toward ticket throughput.

The report reads at most 50 distinct failed job logs, with a 2 MB output limit for each log. `quality.jobLogs` gives `read`, `notRead`, `limit` and `maximumBytes`. Each failed job without readable names uses `unknown`. Unread and unreadable logs do not erase known job failures. Logs use the `Failed tests:` list from the quality gate.

Flow uses the current queue workflow and lane setting and the current ticket bodies, as recorded in `semantics`; earlier settings and bodies are not reconstructed. Ready-label intervals come from all issue timeline pages, including removed and reapplied labels. Dependency closure times come from the current issue records; an open dependency remains blocking. Issue discovery includes every issue so an old, still-ready ticket is retained. This definition uses the label and dependency conditions regardless of ticket closure or assignment. Ready wait sums ticket-hours, while idle time measures elapsed hours. Hours and skip counts compare their per-day equivalent with the baseline; busy share, peak and streak values compare directly. Ready-history baselines start at repository creation; idle and no-lane baselines require both GitHub and daemon history. Unreadable timelines, dependencies or queue identity leave affected values unavailable while independent daemon values remain readable.

Every metric has `value`, `comparisonValue`, `baseline` and `evidence`. Counts retain their requested-window totals in `value`; `comparisonValue` is their equivalent per 24 hours. Medians are not scaled. The baseline uses the seven consecutive 24-hour periods immediately before the window, anchored at the same time of day in UTC. It contains the median and the band from median minus three times the median absolute deviation to median plus three times that deviation. Only values strictly outside the band receive `mark: "outside"`. Individual run and ticket costs use their respective daily median cost bands. With fewer than five complete observed days, `history` is `short`, the median and band are null, and there is no mark. Empty observed days count as zero for counts; days without samples, or with an unknown sample, do not establish a daily median. An unrepresentable numeric band has unavailable history and no mark. Daemon history starts at its earliest retained event; GitHub history starts at repository creation. Ticket-cost history starts at the later of those two dates.

Evidence includes the contributing run IDs and event sequences, issue numbers or pull request numbers. Baseline evidence is separate from current-window evidence. Run cost details also expose each turn's operation ID. The daemon event read is pinned to the first page's latest sequence; later appended events are excluded. Run status and GitHub sources are separate reads, so the report is not an atomic cross-source snapshot.

Each GitHub read uses the existing retry rules: transient network errors and HTTP 500, 502, 503 and 504 receive up to three attempts, with growing waits of 30 and 60 seconds. Read failure, invalid data, an unknown actual price or missing repository context is represented as `unavailable` with a null metric value, rather than zero. A failed source does not hide readable sources. `sources` shows which reads succeeded; the command exits zero when it produces a report, including one with unavailable sources. Invalid command arguments exit two.

CI usage reads the workflow named `CI` on every branch, including every attempt of runs with recent activity. Job completion time selects job samples. Labels containing `self-hosted` identify local runners; other runners are hosted. macOS and Linux come from explicit system labels, falling back for hosted runners to the workflow's image (`runs-on`). Unrecognized runner data leaves job metrics unavailable. Limits come from the workflow file at the run's commit through the GitHub contents API. Only JSON documents are parsed; non-JSON workflows and jobs without numeric limits have duration and wait samples without shares. An unreadable workflow leaves shares and timeouts unavailable while duration, wait and rerun values remain independent. An unreadable job source preserves rerun counts. Unreadable run activity makes CI usage unavailable. `sources.github.ciUsage` reports the all-branch run read. `sources.github.ciUsageJobs` and `sources.github.ciUsageWorkflows` report its job and workflow reads, with failure reasons. These statuses are separate from `ci` and `jobs`, which report quality reads on `main`.

Operator values combine GitHub merges and repository issue-label events with daemon `effect.reported` events joined to their requests. Missing daemon history makes operator values unavailable. Their baselines start at the later of daemon history and repository creation. CI and operator values use the same seven-day median, band, evidence and short-history rules as other report values. CI durations, limit shares and waits compare daily medians; timeout, rerun and operator counts compare daily equivalents. The `coverage` object has no remaining unimplemented report sections. The report performs no model call, writes no state and changes no queue.

## Daily development

`cloving start` compiles and registers only project and user workflows. The start guide lists each registered workflow with a run command that matches its input contract. With no workflow, the service still starts and prints "No workflow. Run: cloving init". Status continues to show stored runs after their workflows have been removed.

To add, change or remove a workflow file while the service runs, run `cloving reload`. The service checks and compiles the workflow files again in a child process. New runs use the new bundle. A run that started before the reload stays on the bundle of its pin, and its agent turn continues. When a workflow file gets a new refusal, for example a compile error, the reload keeps the current workflows and shows the reason. A change of the queue workflow or of a schedule needs a restart. After you remove all workflow files, a reload removes all workflows. `cloving status --json` shows the current `bundleDigest`. See [Pinning, reload and run recovery](#pinning-reload-and-run-recovery) for what a run keeps across a reload and how a stopped run continues on the current workflow.

The reload also reads the settings files and the profiles file again. It applies changes of `profiles`, `fallbackModels`, `tokenPrices`, `workflows.folder`, `queue.lanes`, `queue.workingLanes`, `queue.globalLanes`, `queue.globalWorkingLanes`, `queue.maxLoadPerCore`, `queue.maxMemoryPressure` and `effects.reserved`. It also applies the `lanes` and `workingLanes` of each workflow in `queues`. A change of `state` or `everySeconds`, or an added or removed entry in `queues`, puts `queues` in `restartFields`. Lane edits within an existing entry apply without a restart. New turns and new queue starts use the new values. Fewer lanes stop new starts and do not stop active runs. A turn in work keeps the values of its start. A changed `workflows.folder` applies to the workflow part of the same reload. The reply lists these fields in `reloadedFields`. It lists each other changed field in `restartFields`, and the service keeps the old value of that field until a restart. The environment variables of the start keep their precedence over the files. An invalid settings file, an invalid profiles file or a profile that names a harness with no worker at the start of the service refuses the reload with its code, for example `invalid-config-json`, `invalid-profiles` or `harness-no-worker`. Then nothing changes.

Use `cloving init` to choose and configure a template. The `develop` template supports ticket input, queue selection, review and merge choices. The `idea-to-issue` template researches an idea and hands the resulting issue to a declared development workflow. The commands below assume those templates have been copied and configured:

```sh
cloving start                                  # terminal 1, in the repository
cloving run develop --ticket TICKET_ID         # terminal 2
cloving run develop --next                     # select the next ready ticket
printf '%s\n' '{"idea":"Show the cost of each run on the watch page"}' > idea.json
cloving run idea-to-issue --input idea.json
cloving watch                                  # the live page, also started by cloving start
cloving questions
cloving approve DECISION_REF --expected-revision N --generation N --subject-digest DIGEST
cloving deny DECISION_REF --text "FEEDBACK" --expected-revision N --generation N --subject-digest DIGEST
cloving deny DECISION_REF --expected-revision N --generation N --subject-digest DIGEST   # stops a partial-work question
```

The rule: read the diff before you approve.

To run `develop` from a trusted GitHub label to a handoff label, with no merge by Cloving, see [Trusted-label loop to a handoff](#trusted-label-loop-to-a-handoff).

Claude turns have web research tools by default, an empty GitHub CLI configuration folder, and no GitHub token environment variables. The PRD refusal rules catch the listed private text and common sensitive forms; unlisted private names can pass. A `post-uncertain` result requires checking GitHub before trying another run.

### What a turn can reach

A turn runs on the host as the operator user, unless its profile sets a runner. Then the turn runs in a sandbox or a container. See [Turn runners](#turn-runners).

A turn gets only these variables of the service environment:

- The base list: `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TERM`, `TMPDIR`, `TZ`, `LANG`, `LC_ALL`, `LC_CTYPE`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME` and `XDG_STATE_HOME`.
- The login variables of its own harness. Claude gets `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_OAUTH_TOKEN` and `CLAUDE_CONFIG_DIR`. Codex gets `CODEX_HOME`, `OPENAI_API_KEY` and `OPENAI_BASE_URL`. Gemini gets `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_LOCATION`, `GOOGLE_CLOUD_PROJECT` and `GOOGLE_GENAI_USE_VERTEXAI`. Grok gets `GROK_API_KEY` and `XAI_API_KEY`. OpenCode gets `OPENCODE_CONFIG` and `OPENCODE_CONFIG_DIR`. Cursor Agent gets `CURSOR_API_KEY`. A shell or file harness gets no login variables.
- The `env` values of its profile.
- The variables that the private setting `turns.environment` names.

Cloving also sets `CLOVING_TURN_ID`, `CLOVING_ATTACHMENTS_DIRECTORY` and an empty `GH_CONFIG_DIR`. When the private setting `demo.tool` is set, a turn also gets its value in `CLOVING_DEMO_TOOL`. A turn never gets `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` or `GITHUB_ENTERPRISE_TOKEN`. A turn does not get the other variables, for example `SSH_AUTH_SOCK`, cloud keys or other secrets of the shell that started the service. A shell harness starts a login shell, and the startup files of that shell can set more variables. Run `cloving doctor` to see the names that a turn does not get.

Many repositories sign each commit: the git setting `commit.gpgsign` is `true`. With `gpg.format ssh`, git calls `ssh-keygen`, which uses the SSH agent through `SSH_AUTH_SOCK` or reads the key file. A key file with a passphrase needs the agent. A turn does not get `SSH_AUTH_SOCK`, so the `git commit` of a turn fails, and a run stops before its first commit. The required doctor check `commit-signatures` finds this problem before the first run. When it fails, select one of two fixes:

- Recommended: let turns commit with no signature: `cloving config set turns.commitSignatures off --private`. Then Cloving adds `commit.gpgsign=false` and `tag.gpgsign=false` to the git configuration of each turn. It uses `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`. These entries come after the git entries that the turn environment or a turn runner already sets, for example `safe.directory`. A turn does not get the SSH agent. Before a merge, you can sign the commits again, or merge with a squash and sign that commit.
- Give turns the SSH agent: add `SSH_AUTH_SOCK` to `turns.environment`. Then each turn can use each key in the SSH agent, also for `git push` and `ssh`.

The default value `"keep"` of `turns.commitSignatures` keeps the signature settings of the repository. Cloving does not sign commits, and it does not sign them again at a merge.

`cloving init` reads `commit.gpgsign` and `gpg.format` with `git config --get` in the repository, so a repository value wins over a global value. When `commit.gpgsign` is `true` and `gpg.format` is `openpgp`, `ssh` or not set, and `turns.commitSignatures` is not `"off"`, init explains the problem and asks whether to turn signing off for turns in this repository. Only an answer of `y` or `yes` writes `turns.commitSignatures` `"off"` to the private file of the repository. Init never changes the git configuration, global or local. When `CLOVING_TURN_COMMIT_SIGNATURES` is set to `keep` in the environment, it overrides the saved setting, and init says so and names the variable to unset. With no terminal, init prints the fix line and changes nothing. When a run fails and a worker turn report holds `Couldn't get agent socket` or `gpg failed to sign the data`, `cloving status <run-id>` prints a `Cause` line and the same fix line after the reason, with the `--repository` option of the command when you select a repository.

For one release, `turns.environment` can have the value `"inherit"`. Then a turn gets the whole service environment except the GitHub tokens, as in earlier versions. A later release removes this value. Commands of `CLOVING_COMMANDS` keep the whole service environment except the GitHub tokens, and they get an empty `GH_CONFIG_DIR`. Thus a command gets no GitHub login.

A turn can still reach these things:

- All files that the operator user can read or write, which includes the main checkout, the home folder and the credential files in it. The instruction to not change the main checkout is only text in the turn prompt.
- The network, which includes the local network.
- The keychain and the other services of the operator session.
- The credentials of a login that the harness itself stores, for example in its configuration folder.

When a turn ends, Cloving stops each process whose current folder is in the work tree of the run and that started after the start of the turn, except the processes of another active turn in the same work tree. Thus a shell that the operator opened in the work tree before the turn stays, and so does a turn of another run on the same branch. A process belongs to an active turn when it is the root process of the turn, a descendant of that root by parent process ID, or a member of the process group that the root leads. A turn that a restart keeps running stays an active turn while its start program runs: through the stop of the old service, and in the new service from its start, before the new service connects to the turn. A process that the ending turn left behind stays a leftover of that turn, also when its parent is now launchd or init. Cloving signals a process group only when all processes of the group are new processes in the work tree and none of them belongs to another active turn. Cloving sends SIGTERM, and after 15 seconds SIGKILL to each process that did not stop. It writes one log line for each stopped process, with its process ID, its command name and the run of the ending turn: `turn: stopped process <pid> (<command>) that run <run-id> left in the work tree <path>`. It writes one line for each process that it keeps because another active turn owns it: `turn: kept process <pid> (<command>) of the active run <run-id> in the work tree <path>`. A process that changes its current folder to a place outside the work tree stays.

`cloving status --active` lists only the runs that are not `completed`, `failed` or `cancelled`. It uses the same order and format as `cloving status`. The service selects the active runs before it builds a run view. Thus it makes no view query for a finished run. The number of queries does not change with the number of finished runs, but the service still reads the stored state of each run. `--active` works with `--json`, `--limit` and `--after`. With `--json`, one request returns one page of active runs and its `next` cursor.

`cloving status RUN_ID --json` includes `run.input`, and `cloving status --json` includes `input` on each listed run. It is the normalized submission admitted with the run, such as `{"ticket":"297"}` for a ticket workflow or the submitted fields of another declared workflow. It survives service restarts and excludes resolver-added ticket text and repository paths. Older runs without a stored submission show `null`. The text status of one run shows `Input:` as compact JSON, limited to the first 200 characters with `…` appended when longer. Terminal control and hidden format characters are escaped.

### Turn runners

A profile can set `runner`. The runner tells where the turns of the profile run. With each runner, the work tree, the commits and the journal files `started.json`, `turn.jsonl`, `turn.stderr.log` and `result.json` stay the same. The service writes the journal files from the output of the turn, so watch, report and resume work as with `host`.

```json
{
  "profiles": {
    "boxed": {
      "runner": {
        "kind": "seatbelt",
        "network": ["api.anthropic.com", "registry.npmjs.org", "github.com"]
      }
    },
    "contained": {
      "runner": {
        "kind": "container",
        "engine": "docker",
        "image": "cloving-turn:1"
      }
    }
  }
}
```

- `host` is the default. The turn runs as a process of the operator user.
- `seatbelt` runs the turn under `srt`, the Anthropic sandbox runtime. `command` is the path of `srt`, with the default `srt`. `network` is the list of hosts that the turn can reach. An entry can start with `*.` or end with `:PORT`. The list starts empty, so a turn with no list has no network.
- `container` runs the turn in a container of `image`. `engine` is the command of the container engine, for example `docker` or `podman`. The two fields are necessary.

A `seatbelt` turn can write only to these folders:

- The work tree.
- The attachments folder.
- A temp folder of the turn. `srt` gives it in `TMPDIR`, and Cloving removes it when the turn ends.
- The git common folder of the repository, so that the turn can commit. The turn cannot write to `hooks` and `config` in it.

The turn can read all files, which includes the main checkout. The harness, the gate and each command of the turn run in the sandbox. All network traffic goes through the proxy of `srt`, which refuses each host that is not in `network`. Put the model API host of the harness in `network`, for example `api.anthropic.com` for Claude. On macOS, Docker and git over SSH do not work in the sandbox. The sandbox also refuses writes of the harness to its own state folder in the home folder, for example `~/.claude`. Make sure that the harness can run with this limit before you set the runner on a profile.

A `container` turn starts `ENGINE run --rm -i` with these mounts:

- The work tree and the git common folder, each at the same absolute path. Thus the `.git` file of the work tree points to a real folder.
- `hooks` and `config` of the git common folder, read-only.
- The attachments folder.
- The volume `cloving-modules-<work tree name>-<digest>` on `node_modules` of the work tree. The digest is the first 16 hexadecimal digits of the SHA-256 of the work tree path. Thus the packages do not go through the slow bind mount, and two repositories with the same work tree name do not share packages.

The engine command gets the environment of the service and the turn variables. Thus `DOCKER_HOST`, `DOCKER_CONTEXT` and `DOCKER_CONFIG` select the same engine as for `cloving doctor`. The container gets only the turn variables with `-e NAME`. It does not get `PATH`, `HOME`, `SHELL`, `TMPDIR`, `USER`, `LOGNAME`, `GH_CONFIG_DIR` or the `XDG_*` variables, because they name places on the host. Git in the container gets `safe.directory=*`, because the files of a mount can have a different owner in the container. The `GIT_CONFIG_*` entries of the turn variables come after `safe.directory`. When `turns.commitSignatures` is `"off"`, git in the container also gets `commit.gpgsign=false` and `tag.gpgsign=false` after these entries. Cloving gives each `GIT_CONFIG_*` variable to the container one time. A Linux VM cannot read the macOS keychain. Thus the harness login must come from a token variable, for example `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` for Claude. The image must have `sh`, `git` and the harness. Cloving names the container `cloving-<turn ID>-<time>` and removes it with `ENGINE rm -f` when the turn ends. If the service stops before the turn ends, remove the container with `ENGINE rm -f`.

Before the harness starts, the runner checks that the turn can write to the git common folder. If it cannot, the runner writes the line `runner-git-readonly` to standard error and stops with exit code 78. Then the turn ends with the refusal `runner-git-readonly` and has no harness result, with each harness. These engines and settings work:

- Docker Desktop and Podman share the home folder with write access by default.
- Lima shares the home folder read-only by default. Set `writable: true` on that mount. Colima uses a Lima VM, so check the `mounts` of its configuration.
- The repository and the state folder must both be in a folder that the engine VM shares with write access.

Cloving uses the options `run`, `--rm`, `-i`, `--name`, `-v`, `-w` and `-e` of the Docker command line. Podman accepts the same options. For another engine, for example Apple `container`, make sure that it accepts `-e NAME` with no value.

| Runner      | Added start time                                                                           | File speed                                                                      | Network rules                            | License                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host`      | None                                                                                       | Native                                                                          | None                                     | Not applicable                                                                                                                                                                                                   |
| `seatbelt`  | About 0.2 s for `srt`                                                                      | Native                                                                          | Only the hosts in `network`              | `srt`: Apache-2.0, beta                                                                                                                                                                                          |
| `container` | About 0.25 s for `docker run` with a local image. The first pull of an image takes longer. | Bind mounts go through the VM and are slower. `node_modules` stays on a volume. | The network of the engine. No host list. | Docker Desktop: a paid plan for a company with 250 or more people or $10M or more in revenue. Colima: MIT. Lima: Apache-2.0. Podman: Apache-2.0. Apple `container`: Apache-2.0, Apple silicon and macOS 26 only. |

The start times are from an Apple M2 Ultra with Docker Engine 29.

### The ticket command

`CLOVING_TICKET_COMMAND` (a JSON list of texts) names the ticket command. The contract of a ticket command:

- It gets a ticket ID as its last argument and prints the text of the ticket.
- The `develop` template uses the first ticket line as the pull request title, removes leading Markdown heading markers and limits it to 200 characters.
- For `develop`, a line `GitHub issue: <owner>/<repository>#<number>` makes the pull request reference that issue. Cloving closes it after a merge only when the worker reports complete work.

The daemon runs the ticket command when it admits a run. The printed text becomes the stored input of the run, so a later change of the ticket does not change the run. A ticket that the command does not give is refused with `ticket-not-available`. With no ticket command, `develop` is refused with `ticket-source-not-configured`. A ticket ID has letters, digits and the characters `. _ : -` only.

This example ticket command reads a GitHub issue. Save it as `~/.local/bin/github-ticket`, and make it executable:

```sh
#!/bin/sh
set -eu
repository=OWNER/REPOSITORY
title=$(gh issue view "$1" --repo "$repository" --json title --jq .title)
body=$(gh issue view "$1" --repo "$repository" --json body --jq .body)
printf '# %s\n\nGitHub issue: %s#%s\n\n%s\n' "$title" "$repository" "$1" "$body"
```

Then start the service with the setting:

```sh
CLOVING_TICKET_COMMAND='["github-ticket"]' cloving start
```

`cloving run develop --next` uses the reserved ticket ID `next`, just like `--ticket next`. Set `CLOVING_NEXT_COMMAND` to a JSON list naming your selection command and its arguments. The daemon adds no argument. The command chooses a ready ticket in your tracker and prints its ID; the daemon trims it and reads the ticket with `CLOVING_TICKET_COMMAND`. Both commands share the resolver's 30-second deadline. Selection logic stays in your command, and each invocation submits only one run.

#### The ticket queues

Each workflow declares its own queue with `"queue": true` or with a `queue` object, for example `"queue": { "everySeconds": 120, "lanes": 1 }`. Both fields of the object are optional. `everySeconds` is a whole number from 10 to 3600, and `lanes` is a whole number from 1 to 16. `"queue": true` preserves the legacy activation rule: without `queue.everySeconds` or `CLOVING_QUEUE_SECONDS`, it stays inactive, even when both ticket commands are set. To select the new polling defaults explicitly, use a queue object, including `"queue": {}`, or add that workflow to the `queues` setting, for example `"queues": { "develop": {} }`. Those choices use 120 seconds and 1 lane when no source gives a value. An active queue starts with the service when its input contract is valid and it has an admitted feed or both ticket commands are set. A feed queue needs no ticket commands. Without a feed or the ticket commands, the queue does not start, unless an interval setting or a `queues` entry asks for it; then the start stops with `queue-needs-next-command` or `queue-needs-ticket-command`. If no workflow declares a queue, no queue starts, even when an interval is set.

The repository keeps its existing guard of 16 active queue runs across all workflow queues. The optional `queue.globalLanes` (`CLOVING_QUEUE_GLOBAL_LANES`, 1 to 16) sets a shared ceiling below that guard; it is unset on existing installations. The old `queue.lanes` remains a default for individual workflow queues. Each admission must fit both its workflow cap and the shared cap, including racing requests to different queues. The optional `queue.globalWorkingLanes` (`CLOVING_QUEUE_GLOBAL_WORKING_LANES`) sets a shared active-work cap, otherwise following the global total. Queued commands and agents acquire work capacity through the existing broker; CI polling and unrelated manual or scheduled runs retain their existing limits and reserves. Reducing a cap retains admitted runs and held work. Workspace lanes, host pressure, budgets and broker capacity still apply.

`cloving status --json` lists each queue in `queues`, in workflow ID order. Each entry includes `workflowId` and the queue state fields. The `queue` field holds the first entry for one release. Text status shows each queue with its workflow ID when several queues exist. The watch page continues to show the first queue. Disabled queues stay in `queues` with state `off` and the setting that disabled them.

Each queue stores its journal and holds in `queues/<workflowId>` below the service state folder. At the first start with only one declared queue, the service moves the previous journal and holds into that folder. The move preserves a drain in progress.

Cloving takes each queue value from the first source that gives it:

1. `queues.<workflow>.lanes` or `queues.<workflow>.everySeconds` (source `queues setting`).
2. `queue.lanes` or `queue.everySeconds` in a settings file (source `queue setting`), or `CLOVING_QUEUE_LANES` or `CLOVING_QUEUE_SECONDS` in the start environment (source `environment`).
3. The `lanes` or `everySeconds` of the declaration (source `declaration`).
4. 1 lane and 120 seconds (source `default`).

The working lanes come from `queues.<workflow>.workingLanes`, then `queue.workingLanes` or `CLOVING_QUEUE_WORKING_LANES`, and else they are equal to the lanes. `queues.<workflow>.state: "off"` stops the start of that queue; `cloving status` then shows `Queue: off for <workflow> (queues setting)`, and the doctor names the setting. `cloving status --json` and `cloving queue --json` show each value with its source in `queue.settings`, for example `"lanes": { "value": 3, "source": "queues setting" }`. The text output shows the line `Queue settings: every 120 s (default), 1 lanes (declaration), 1 working lanes (default)`.

The lanes set the number of simultaneous runs, from 1 to 16. For example, 4 lanes admit at most one new ticket each cycle until four lanes are busy. Each run has its own branch and work tree. Manual submissions to the queue workflow share this limit and receive `workflow-active` when all lanes are busy. A ticket already being developed receives `ticket-active`. After a restart with only one queue, active runs of earlier queue workflows still occupy lanes and exclude their tickets. The queue settings of this section without a queue stop the start, for example `queue-lanes-needs-queue`.

Set `queue.dailySpendLimitUsd` in project or private configuration, or `CLOVING_QUEUE_DAILY_SPEND_USD`, to a positive finite USD limit. It requires a queue. At 85 percent of this limit, the queue holds new runs until spend falls below the threshold. Spend covers worker turns of queue workflows settled in the last 24 hours, using each reported price or its token-price estimate. Runs in work continue, so spend can exceed the limit. Status and watch show spend, the limit, unknown costs and turns in work. Unknown costs are never counted as zero; when every settled turn has unknown cost, they show `Price not known`. The window and hold are reconstructed from stored settlements after restart. Runs of other workflows do not count, unless `spend.scope` is `all`. Set `spend.scope` in project or private configuration, or `CLOVING_SPEND_SCOPE`, to `queue` (the default) or `all`. With `all`, the spend counts the worker turns of every workflow, and the hold refuses the admission of every workflow with `queue-spend-limit`, also a manual run. The daily limit then does not need a queue.

A workflow declaration can also set `spendLimitUsd`, a number above 0, as the spend limit of each of its runs. The admission of a run records the limit, so a reload does not change it, and a continuation of the run keeps it. The recorded cost of a run is the sum of the reported price of each ended turn, or its estimate. Turns with no known price do not count. When the recorded cost has reached the limit, the authority refuses each new turn effect of the run with `spend-limit`, and the workflow receives `{ kind: "refused", reason: "spend-limit" }`. The authority reads the limit and the recorded cost in the same step that decides the effect, so a turn that ends just before the request counts. It does not use a cost that the request gives. A turn in work continues, so the cost can pass the limit. `cloving status <runId>` shows the limit after the cost, as `Cost: 1.20 USD (spend limit 1.00 USD)` in text and `spendLimitUsd` in JSON. The watch run detail shows the same text. A turn effect that the authority refused does not count as a turn in the cost of the run.

The optional declaration field `queue` is a boolean or an object with the optional whole numbers `everySeconds` (10 to 3600) and `lanes` (1 to 16), plus the feed fields below. Another value, an unknown key or a number out of bounds refuses the workflow with `invalid-queue-shape`. A declared queue requires a field named `ticket` with `"type": "ticket"` (`queue-needs-ticket-field`), and every other input field must be optional (`queue-input-incomplete`). Several workflows can declare queues. Each queue has its own journal, holds, ready list, controls and failure count. For each declared queue, `cloving doctor` requires `queue-interval`. It requires `next-command` only for a queue without a feed whose state in the `queues` setting is not `off`. `queue-interval` requires an interval for a legacy boolean queue. With an explicit queue object or a per-workflow `queues` entry, it can use the default and name its source, for example `120 seconds from the default`. A change between a boolean queue and a queue object, or adding or removing a feed, needs a service restart. Reload refuses these changes with `reload-needs-restart` and keeps the current queue source.

When no queue requires `next-command` and `tickets.nextCommand` is not set, the `next-command` check reports one of these results:

- `ok` when at least one queue with a feed is not `off`. The check names each feed that selects the tickets, for example `The feed of the queue selects the tickets: develop (developFeed)`.
- `fail` in all other cases. This failure is not required, so it does not change the exit status.

Workflow admission accepts a feed declaration such as `"queue": { "lanes": 2, "feed": "triageFeed", "feedEffectLimit": 10 }`. The feed must be a second exported async function with `"use workflow"` in the same file as the work function. A missing function gives `queue-feed-missing`. The bundle retains a separate compiled manifest for each function. The daemon admits both manifests and retains the feed's effect limit, commands and bundle identity. A missing or invalid feed manifest refuses the registration of the queue.

The feed has an independent effect budget. The optional `feedEffectLimit` is a whole number from 1 to 1000, bounded by the operator maximum. It defaults to the work function's `effectLimit`; the two counts stay separate. Admission permits the GitHub methods `issues`, `issue-states` and `review-threads`, the UseBeads methods `ready` and `get`, and commands in the workflow's `commands` declaration. It refuses methods that change data, agent turns, and workflow control effects with `feed-method-not-read-only`. The same checks apply through imported helpers.

For example, a feed in the work workflow's file can return ordered picks and skipped items:

```ts
export async function triageFeed() {
  "use workflow";
  return {
    picks: [
      { id: "800", text: "# 800: Check the issue title" },
      { id: "802", text: "# 802: Triage this issue" },
    ],
    skipped: [{ id: "801", reason: "needs a title" }],
  };
}
```

The `develop` template declares `"queue": { "everySeconds": 120, "lanes": 1, "feed": "developFeed" }`. Its feed reads up to 100 open issues with the label `cloving: ready` through bounded pages, then reads the states of their `Needs #<number>` blockers under `## Dependencies`. It selects the oldest issues first, then the lowest number. An open or missing blocker gives `waits for #<number>`. An unsafe blocker number skips only its ticket with `invalid blocker number`. Blocker reads share the 87-effect budget with issue pages. The feed checks tickets oldest first and skips a blocker list that cannot fit the remaining budget, leaving its first unresolved blocker as `waits for #<number>` and continuing with other tickets. A body omitted from a GitHub page gives `issue result too large`. The feed returns up to 20 picks and 50 skipped items. It skips ticket text above 65,536 UTF-8 bytes with `ticket too large` and defers picks with `feed result too large` to keep the JSON result within 256 KiB. Each pick includes the title, the GitHub issue reference from its URL and the body in the ticket-command text form. The service skips active tickets with `in work` before admission. No next or ready command is necessary. Manual `--ticket` runs still need `tickets.command`.

The template keeps `develop/next-ticket.mts` and `develop/ready-tickets.mts` for one release. The feed replaces these scripts. `cloving init` and `cloving templates copy` no longer set `tickets.nextCommand` or `tickets.readyCommand` for `develop`. `cloving doctor` does not require `next-command` for this queue.

The service accepts a work submission with `source: "feed"` and `submission: { ticket: { id, text } }` for a queue with an admitted feed. The work function receives `input.ticket` with that exact ID and text. This source bypasses the ticket commands. An ID has 1 to 64 letters, digits or the characters `. _ : -`, and cannot be `next`. Text has at most 65,536 UTF-8 bytes. A malformed pick gives `invalid-feed-result`. The service retains the source and pick in the submission document. A retry with the same command ID reuses its receipt; changed text or source gives `conflicting-command`.

When a feed queue has a free lane and no feed run is active, the next queue check starts an internal run of the feed function with no arguments. Feed runs use their own effect limit and retained compiled manifest. They do not consume a work lane or appear as cards on the floor. The service validates the complete return value before admitting any pick and records the valid result as a document of the feed run. A result must contain exactly `picks` and `skipped`. There can be at most 20 picks and 50 skipped items. Each pick has exactly `id` and `text`; each skipped item has exactly `id` and `reason`, using the same ID rules. A reason has at most 200 Unicode characters. The entire JSON result has at most 256 KiB in UTF-8, including JSON escaping and field names. Exceeding any limit or returning a malformed value stops the cycle with `invalid-feed-result` in queue status.

The queue tries picks in their returned order. Before each admission it checks current free lanes, the repository maximum of 16 lanes, workspace capacity and ownership, spending, drain and update holds, and active tickets. An active ticket is skipped with `in work`; the queue continues with the next pick. It stops admitting the result when a capacity or spending check refuses admission, without waiting for a lower load. Work receives `{ ticket: { id, text } }` inside its declared input with source `feed`; no ticket command runs. Submitted picks and completed feed results survive a service restart, and admission retries retain their command IDs.

An empty result delays the next feed by four queue intervals, capped at fifteen minutes. The end of a queue work run clears this delay so a free lane can be fed at the next interval. A failed or cancelled feed, or an invalid result, stops the queue with its error and retires that feed's saved command. After correcting the feed, restart the service to try a new feed run. Queue status includes `feed.at`, `feed.picks` and `feed.skipped`; skipped reasons also appear in the queue's skipped list. The queue card shows a line such as `last feed 9:40 AM: 2 picks, 1 skipped` and the skipped ticket reasons. A queue without a feed retains the ticket-command fallback, and manual `--ticket` requests still use `tickets.command`, including on a feed queue.

Set `tickets.readyCommand`, or `CLOVING_READY_COMMAND`, to a JSON list naming a command that lists the ready tickets. The setting requires a queue; without one, startup stops with `ready-command-needs-queue`. The daemon runs the command with no added argument when the queue starts. After each run ends, the daemon waits one queue interval and runs the command again. The command prints a JSON list of objects. Each object has the ticket `id` and the `readyAt` UTC time when the ticket became ready, such as `2026-11-03T07:30:00Z`. Only one run of the command occurs at a time. The command has a 30-second deadline, and the queue checks do not wait for it. `cloving status --json` and the watch page then show the count of ready tickets and the oldest wait. The count does not include the tickets in the skipped list of the queue, and it counts each ticket ID one time. Output that is not a valid list shows `Ready list failed` on the watch page. For GitHub issues with a `ready` label, the command can be as follows. This example uses the time when the issue was opened as the ready time:

```sh
gh issue list --label ready --limit 1000 --json number,createdAt --jq 'map({id: (.number | tostring), readyAt: .createdAt})'
```

For a queue without a feed, update the next-ticket command to honor `CLOVING_SKIP_TICKETS` before enabling more than one lane. Cloving sets this environment variable to space-separated IDs of active tickets and tickets waiting for dependencies. The command must never print an ID from that list. It should print nothing when no eligible ticket remains. The service also checks selected tickets before admission.

In the ticket text returned by `CLOVING_TICKET_COMMAND`, each `#N` in a sentence starting with **Needs** inside `## Dependencies` is a hard dependency. For example, `Needs #123 and #124.` waits until both GitHub issues close. Other references and sections do not create dependencies. Cloving reads dependency state with `CLOVING_GH_COMMAND` (default `gh`); an unavailable or invalid response prevents admission. An open dependency returns `ticket-dependency-open` and puts the ticket in the skip list. Waiting tickets are checked again each cycle with a free lane, so a closed dependency makes its ticket eligible again.

A ticket names its blockers in a `## Dependencies` section, with one line `Needs #<number>` for each blocker:

```markdown
## Dependencies

Needs #586
Needs #590
```

The `develop` template keeps two reference scripts for one release. They honor this dependency section. `cloving templates copy develop` copies them without machine settings. The `developFeed` function replaces them:

- `develop/next-ticket.mts` is for `tickets.nextCommand`. It prints the oldest open issue with the `cloving: ready` label whose blockers are all closed. It never prints an ID from `CLOVING_SKIP_TICKETS`.
- `develop/ready-tickets.mts` is for `tickets.readyCommand`. It prints the same issues as a JSON list of `id` and `readyAt`. The ready time is the later of the time when the issue was opened and the time when its last blocker closed.

The scripts find blockers with the same `Needs` rule as the service. They run `gh` in the current folder of the service, and `gh` finds the repository from that folder. They read all pages of ready issues, so no limit hides an old issue. A pull request with the `cloving: ready` label is not a ticket. An issue in a dependency cycle is never printed. The script writes a line for each cycle that it finds to standard error, for example `Dependency cycle: #4 -> #5 -> #4`. Each issue in a cycle is in one or more of these lines. A blocker that does not exist counts as open, and the warning names it, for example `Missing blocker: #3 needs #99, which does not exist`. When a `gh` call fails, the script prints no ticket, writes the cause and ends with the code 1.

The queue starts a new run only when the machine has room:

- The 1-minute load average divided by the available cores (`os.availableParallelism()`) is below `queue.maxLoadPerCore` (`CLOVING_QUEUE_MAX_LOAD_PER_CORE`). The range is 0.1 to 4, and the default is 0.7.
- The memory pressure is at or below `queue.maxMemoryPressure` (`CLOVING_QUEUE_MAX_MEMORY_PRESSURE`), `normal` or `warn`. The default is `normal`. On macOS, the pressure comes from `sysctl kern.memorystatus_vm_pressure_level`. On Linux, it comes from `MemAvailable` of `/proc/meminfo`: below 20 percent of `MemTotal` is `warn`, and below 10 percent is `critical`. An unreadable value is `unknown` and holds the queue.
- Fewer queue runs are working than `queue.workingLanes` (`CLOVING_QUEUE_WORKING_LANES`, 1 to `queue.lanes`). A turn, a command or a local merge check runs in a working run. A run that waits for CI, a review or a person, and runs no turn, command or local check, holds a lane of `queue.lanes` but not a working lane. The default is the value of `queue.lanes`, so the queue behaves as before until you set it.

When the machine has no room, the queue holds the run. `cloving status`, the queue line of the watch page and the service check of `cloving doctor` show the reason, for example `Held: load 0.92 for each core, limit 0.70`. The service writes each change of the hold reason to its log. Each queue folder keeps the load and memory hold periods of the last 30 days in `queue-holds.json`, and `cloving report` combines all queue hold histories in `metrics.flow.loadHoldHours`, counting overlapping periods once. The service saves an open hold when it starts and again once each minute, so after a crash the hold period ends at the last saved check. `cloving reload` applies a change of these four queue settings with no restart.

Each turn gets `CLOVING_CPU_SHARE`: the available cores divided by the working runs, at least 1. A working run here is a run of any workflow with a turn, a command or a local merge check in work. Use the value to size the parallel work of a turn. For example, a test command of a project can read `CLOVING_CPU_SHARE` as its default worker count: `node --test --test-concurrency="${CLOVING_CPU_SHARE:-4}"`. The developer gate of this repository uses it as the default of `CLOVING_TEST_CONCURRENCY`.

Each protected effect, for example a turn, a command or a GitHub call, runs under an effect lease. The service grants at most its capacity of leases at the same time. The capacity is `queue.lanes` plus `effects.reserved` (`CLOVING_EFFECT_RESERVED`, 0 to 8, default 2). Queue runs together hold at most `queue.lanes` leases. This keeps the reserve free for scheduled runs, hand-offs and manual runs while all lanes work. A turn holds its lease until the turn ends. Other values of `effects.reserved` stop the start and refuse a reload with `invalid-effect-settings`.

`cloving reload` applies a change of `effects.reserved`. `cloving status` and the service check of `cloving doctor` show the capacity and the reserve, for example `Effect leases: capacity 6, 4 for queue runs, 2 reserved for other runs`. When no lease is free, the oldest waiting effect gets the next free lease. A run whose next effect waits for a lease shows the condition and the reason code `waiting-for-lease`, with the time of the request. `cloving status`, the read API of the watch page and the watch page show it.

`cloving status` and watch display the queue state, busy lanes and skipped tickets with their reasons. A pending self-update holds new admissions while active lanes drain. Three unsuccessful runs in a row, counted in the order they finish, stop only their queue; a successful handoff clears the streak. Ordinary restarts preserve it. After inspecting and reconciling the failures, run `cloving queue resume`, or start with `--reset-queue`, to clear the streak. A conflict caused by an earlier lane's merge returns its diagnostics to a fix round. The merge steps of one repository take turns: a step waits until the earlier step ends, and then it merges `main`, runs the merge check, pushes and waits for CI. Lanes do not add CI runners or parallelize turns within one run.

An empty selection gives `no-ready-ticket`; a failed command gives `next-ticket-not-available`. Missing configuration gives `next-source-not-configured`. Multiple IDs, an invalid ID, or `next` as the selected ID give `invalid-ticket-id`. Use only one of `--next`, `--ticket`, `--prompt` and `--input`.

A saved harness named `grok` runs `grok --output-format streaming-messages-json --always-approve -p <turn text>` in the work tree. `CLOVING_GROK_COMMAND` replaces its command; the turn text follows `-p` or `--single` as one argument, or is appended if neither flag is present. Grok runs without approval prompts and has the same GitHub credential isolation as the other workers. Completion requires exit status 0 and a terminal result with `subtype: "success"` and `is_error: false`. The terminal result supplies the report and ticket status. Grok capacity errors are not retried.

Grok token counts come only from the terminal result, including its subagents. Input includes uncached input and cache creation; cache reads and output remain separate. Missing, all-zero or stderr-warned incomplete usage shows `Token usage not known`. An estimate requires complete usage attributed to exactly one model with a configured price. Mixed models and missing prices show `Price not known`. Grok uses token-based estimates and ignores its projected cost field. No Grok model prices are built in.

### Use Cloving with a UseBeads board

UseBeads is an optional ticket source. Projects without UseBeads settings keep the GitHub Issues workflow and the command ticket source, and `cloving doctor` adds no UseBeads check for them.

Set the tracker, then save the token as a private setting or export it in the environment:

    cloving config set usebeads.tracker '<tracker>'
    cloving config set usebeads.token '<token>' --private

`USEBEADS_TOKEN` (or its fallback alias `USEBEADS_API_KEY`), `USEBEADS_TRACKER` and `USEBEADS_URL` override settings. The default endpoint is `https://usebeads.com`; set `usebeads.url` in private settings (`--private`) or `USEBEADS_URL` for another server (a project `usebeads.url` is rejected by `cloving doctor`, as noted below). Use `https` for a remote endpoint; `http` is accepted only for localhost. Settings precedence, highest first:

1. Environment: `USEBEADS_TOKEN`/`USEBEADS_API_KEY`, `USEBEADS_TRACKER`, `USEBEADS_URL`.
2. Private settings (`~/.config/cloving/projects/<name>-<id>.json`, or under `XDG_CONFIG_HOME`): `usebeads.token`, `usebeads.tracker`, `usebeads.url`, `usebeads.workerActor`, `usebeads.readyLabel`.
3. `.cloving/config.json`: `usebeads.tracker`, `usebeads.url`, `usebeads.workerActor`, `usebeads.readyLabel` only. Cloving refuses `usebeads.token` in this file (`usebeads-token-in-project`). Keep the token in the environment or private settings only.
4. `.beads/usebeads.json`: `tracker` when nothing else sets one.

When a token and tracker are configured, `--ticket <bead-id>`, `--next` and ready selection read the board through the UseBeads v0 API, and those settings take precedence over `tickets.command`, `tickets.nextCommand` and `tickets.readyCommand`: the commands are not run while UseBeads is configured. The daemon reads the UseBeads settings from the project repository, not its working directory. `usebeads.readyLabel` limits ready beads to that label, `usebeads.workerActor` sets the API agent name (default `cloving`), and `usebeads.url` selects another endpoint. `cloving doctor` then checks that the tracker is reachable, the token is present and `usebeads.token` is not in `.cloving/config.json`; a failure prints a fix line and never prints the token. The doctor check sends the token only to the default endpoint or to a URL from the environment or private settings: a `usebeads.url` in `.cloving/config.json` fails the check until it is moved, so a repository cannot redirect the check to another server.

The `develop` template opts into board writes with `developWithBeads` and `useBeadsFeed` (see `templates/develop/README.md`). A bead run claims the bead at start; a refused claim ends the run as `bead-claim-lost` with no writes. It renews its lease before opening the pull request and before merging; a lost lease stops before the merge as `bead-lease-lost`. After the pull request opens, it comments the pull request URL on the bead; after a merge, it closes the bead with the URL as the reason; an unmerged close comments the URL and sets the bead to `blocked`; partial work comments and releases the bead to ready. Claims carry a fencing token and writes use idempotency keys, so retries and stale claims do not double-write.

A human gate is a bead with label `human`, `issue_type: "decision"` and a `blocks` dependency on the waiting bead. The board's ready list honors `blocks`, so a gated bead is not picked until a person resolves the gate and the dependency is removed. Cloving does not create gates.

The `usebeads` workflow capability lets a workflow read and write beads directly. Its read-only methods `ready` and `get` are the only UseBeads methods a feed may use; protected effects may also call `create`, `add-dependency`, `claim`, `renew`, `release`, `comment`, `update` and `close`. See "Develop a workflow" for their payloads, fencing tokens and failure reasons.

### Human review with a local branch

Worker turns retry an exact Codex capacity refusal or a Claude overload after 60 seconds, then 180 seconds. Claude worker turns also retry a failed result whose text starts with `API Error: Can't reach the API server`: the first retry waits 10 minutes and the second waits 40 minutes. The retry number selects the wait for its kind, with at most three attempts across both kinds. Other failures are not retried. Each wait starts after the failed attempt ends. Stopping during a wait returns `stopped`; a daemon restart fails the recorded operation for existing recovery.

Each retry keeps the work tree, profile, budget and limits, and starts a new session with a continuation line before the full prompt. After any network failure, every later attempt gets the network continuation, which asks it to check earlier commits, pushes, review comments and messages, avoid repeating completed writes, and stop to report a write whose result is unknown. It also gets fresh git evidence for commits since this turn's first attempt. Cloving fetches the branch from `origin` and marks each commit `pushed`, `not pushed` or `unknown`; an absent origin branch means `not pushed`. Each git command has a 30-second limit and is cancelled by drop. Failed reads give explicit unknown evidence.

A turn that fails because its agent is not logged in ends with the reason `agent-login-required` and no retry. Cloving recognizes it only by what the logged-out agent prints: for `claude` an `authentication_failed` error or the text `Not logged in`, for `codex` the 401 text `Missing bearer or basic authentication`, for `cursor-agent` the error `Authentication required` or the line `Press any key to sign in...`, for `gemini` exit code 41, for `pi` the text `No API key found for the selected model`, for `omp` the text `No default model selected. Use /login`, and for `grok` the text `Not signed in.`. The report of the turn keeps `login` with the agent, its login command and, for `cursor-agent`, `gemini` and `omp`, which print the reason only on their error output, the lines they printed there (at most 600 characters), and `cloving status <run-id>` and `cloving status <run-id> --json` show them under the report of the turn, for example `Cause: Press any key to sign in...` and `Fix: log in to cursor-agent (cursor-agent login), then continue (cloving run continue <run-id>)`. For `gemini` the fix is to start `gemini` once and choose a sign-in method, or to set `GEMINI_API_KEY`; for `pi` it is `pi auth login <provider>`; for `omp` it is `/login` in `omp` or a provider API key variable. Any other failed turn ends with `agent-turn-failed`. A stored run that already recorded `claude-turn-failed` keeps that reason.

Before a retry, Cloving checks the work tree's git index lock, including linked work trees. Capacity and network retries never remove a lock: `worktree-index-locked` records its path and tells the operator to remove it when no git process uses the work tree. Before a Claude resume after a daemon restart or a dead turn process, Cloving stops same-user processes whose working directories are in the turn work tree, except the processes of the other active turns of the daemon, waits up to 15 seconds after SIGTERM, then sends SIGKILL. The processes of another active turn do not count as remaining processes, so they do not block the resume. Cloving does the same cleanup before it reports `claude-turn-interrupted` for a turn that it cannot resume, so a later turn does not share the work tree with an earlier process. A cleanup failure gives its own reason instead of `claude-turn-interrupted`. The daemon itself and processes outside that tree are excluded. Cloving removes a work tree index lock only when it identified the lock owners before cleanup, those owners have exited, and the lock has not changed. A lock with an unknown owner, including one whose owner closed its descriptor, stays in place and reports `worktree-index-locked`; inspect its owner before removing it manually. Stopped process IDs are recorded in `resume-processes.json` in the turn folder. An unreadable index path gives `worktree-index-unknown`. Neither failure starts another attempt. The step keeps one operation identity and sums usage across attempts. Private turn journals, status text and JSON, and watch retain each attempt's model, token counts, cost estimate and `retryKind` (`capacity`, `network`, or `null` for other results). Older attempts without the field show no kind. Attempt kinds appear after the turn ends. Resumed attempts also show `resumedAfter: daemon-restart` in status text, JSON and watch.

`CLOVING_FALLBACK_MODELS` accepts a JSON array of at most three nonempty model names, for example `'["gpt-6-astra"]'`. Without the setting or with `[]`, every attempt keeps the main model. The first attempt and first retry use the main model; each later attempt uses the next configured fallback within the existing attempt limit. With three attempts, only the first fallback can be used. The worker command must explicitly name a model with `-m NAME`, `--model NAME` or `--model=NAME`; otherwise it stays unchanged and the private journal records `fallback-model-unavailable`. Fallbacks apply only when the preceding attempt ended with a capacity refusal. A network retry keeps the model of the configured command. A fallback model can have a higher price. Each attempt's estimate uses its own model's price; an unknown price or missing token count leaves the total estimate unknown. Malformed settings refuse daemon start with `invalid-fallback-models`.

A develop template copy configured for human review and the local-branch merge option has up to four review rounds. Each round does one Claude Code turn in the work tree of the run, on its generated task branch, and then opens one approval. The first round makes the work tree. The approval identifies the immutable review subject, including its target and commit. Read that commit’s diff before you decide. The decision has these results:

- An approval completes the run. It does not merge the branch. Merge the branch yourself.
- A denial with a feedback text (`--text`) in rounds 1 to 3 starts the next round. The Claude worker gets the feedback text and adds commits to the same branch.
- A denial with no text, or a denial in round 4, ends the run.

The worker is not confined. It runs the `claude` command of the search path as the current user, with file edits and shell commands permitted in the work tree and a spend limit of 5 USD for each turn. `CLOVING_CLAUDE_COMMAND` (a JSON list of texts) replaces the command.

Single-run status (`cloving status RUN_ID`, also with `--json`) and watch show each worker command call and its run totals. Token counts retain the reported input, cache read and output categories separately. Codex input includes cached tokens; cache read tokens are not added to input tokens. These selected counts are not complete billing usage or a record of all subagent work. Missing or invalid fields show `Token usage not known`. Costs show the worker-reported USD price when available, otherwise `≈ 7.82 USD (estimate)` when an estimate is available, otherwise `Price not known`; a reported zero shows `0.00 USD`. Totals for an unfinished run are labeled `so far`. JSON uses `null` for unknown numeric values, retains the total reported price field `claudeCostUsd`, and adds `costDisplay` to the run and each worker turn.

The totals of a run stay in the service state after the retention rule moves its operation records. When a turn folder of the run is in the `journal` folder of the archive, single-run status shows `Turn details are archived in the journal folder of the archive: <folder>`, and JSON adds `run.turnDetails` as `{ "state": "archived", "folder": "<archive>/journal" }`. With the `delete` action, status shows `Turn details were deleted by the retention rule`, and JSON adds `{ "state": "deleted" }`. The daemon shows a deletion only for a finished run that ended before the retention period and has no turn folder in the state folder. Runs with kept records have no `turnDetails` field.

The built-in table uses standard short-context prices read on **2026-10-18** from the [OpenAI pricing page](https://openai.com/api/pricing/), in USD per million tokens:

| Model         | Input | Cached input | Output |
| ------------- | ----: | -----------: | -----: |
| `gpt-6.1-sol` |  2.00 |         0.10 |  10.00 |
| `gpt-6-astra` | 10.00 |         1.00 |  50.00 |

`CLOVING_TOKEN_PRICES` accepts a JSON object mapping model names to non-negative finite `input`, `cachedInput` and `output` prices per million tokens. Its entries override matching built-in entries and retain the others. Estimates use the reported model or the worker command's model argument, with `estimatedCostUsd` totals only when every ended turn has an estimate. There is no live price lookup; estimates do not change budgets or limits.

Each turn selects its harness in this order: profile `harness`, `CLOVING_WORKER`, private `harness.name`, then `claude`. `CLOVING_WORKER` changes the default for one start; a profile can still override it. Native workers are `claude`, `codex`, `cursor-agent`, `gemini`, `grok`, `opencode`, `pi` and `omp`. A matching private `pi` or `omp` harness with a declared `harness.turn` keeps generic text execution, including when a profile selects it. Other harnesses need a private `harness.turn` command form; without one, startup stops with `harness-no-worker` and its name. Private command, path and kind settings apply only to the matching harness. Status, its JSON and watch show each turn's harness.

A native agent is `claude`, `codex`, `cursor-agent`, `gemini`, `grok`, `opencode`, `pi`, `omp` or `amp`, found as the bare name on the search path or as the saved `harness.path` or `harness.command` of that agent. Cloving checks its version. Any other path is a custom command, whatever its basename. Any other agent is supported through a one-shot command in `harness.turn`. Cloving runs that command only inside a turn, in the work tree of a run. It never runs it during setup or checks, and it does not check its version.

For another harness, set its name and one-shot command in the private file:

```json
{
  "version": 1,
  "harness": {
    "name": "mytool",
    "kind": "file",
    "turn": ["mytool", "--print", "{prompt}"],
    "output": "text"
  }
}
```

`turn` must be a nonempty list of strings. Its program must be nonempty and cannot be `{prompt}`. One later argument can be exactly `{prompt}`; it receives the turn text as a literal argument. Without that argument, the text goes to standard input. `harness.command` takes precedence over `turn`; otherwise `harness.path`, when set, replaces the program in `turn`. These private values apply only to the selected private harness. The command runs in the worktree, using the login shell only for kind `shell`.

`output` accepts only `text` and defaults to it. The generic worker retains the end of standard output as the report within the normal turn result limits, preserving the ticket status parsed from the full output separately. A nonzero exit fails the turn and reports the end of standard error. Cost and token counts remain null; status shows “Price not known” and “Token usage not known”. `cloving init` and `cloving doctor` never run this command, a shell or interpreter wrapper such as `sh`, `node` or `env`, or a shell alias or function. They check only that the program resolves on the search path or as a path, that it is executable, and that a script argument exists and can be read. For a shell alias or function, doctor checks only that the login shell defines the name. `cloving doctor` reports `default-harness` as `ok` with `not run by doctor`, or as `fail` with `not-found`, `not-executable`, `missing-script` or `unsupported-command`. Its fix line names the setting to change, for example `cloving config set harness.turn '[...]'`.

Cursor Agent runs `cursor-agent -p --output-format stream-json --force` in the run's work tree. Turn text below 64 KiB in UTF-8 is its final argument; larger text goes through standard input to stay below operating-system argument limits. It uses the last assistant text as the report and requires exit status 0 and a terminal result with `subtype: "success"` and `is_error: false`. File and command tools appear in watch activity. Error events and incomplete streams fail the turn. Capacity errors do not retry. GitHub token variables are removed and each turn gets an empty temporary GitHub configuration directory.

The [Cursor output reference](https://cursor.com/docs/cli/reference/output-format) defines the older stream used by version 2026.01.28 without counts. These runs show `Token usage not known`. For newer terminal `usage` objects, Cloving accepts only four nonnegative safe integer fields: `inputTokens`, `outputTokens`, `cacheReadTokens` and `cacheWriteTokens`. Cursor's [published cache explanation](https://forum.cursor.com/t/discrepancies-between-cursor-cli-usage-and-billing/164471/7) defines uncached input separately from reads and writes, with counts covering the whole turn; Cloving retains each category separately, including optional `cache_creation_input_tokens` in JSON. Other shapes remain unknown. No Cursor prices are built in. A configured price produces an estimate when cache writes are zero; positive writes leave the estimate unknown because the price table has no cache-write rate. Cursor's [headless cost explanation](https://forum.cursor.com/t/cost-information-in-cursor-cli-headless-mode/164583/7) distinguishes CLI counts from billed charges.

With `codex`, `CLOVING_CODEX_COMMAND` replaces the native Codex command and must still emit native Codex events. A shared-format wrapper uses `CLOVING_CLAUDE_COMMAND` with the `claude` worker selection. Its last JSONL result supplies `total_cost_usd` and `usage.input_tokens`, `usage.cache_read_input_tokens` and `usage.output_tokens`, including on errors. Report only the usage and price of that command call; the wrapper must normalize resumed sessions or multi-input accounting. Cloving does not infer the output format from the executable or model name or reconstruct missing usage from old logs.

Native Pi is selected through `harness.name: "pi"` in private settings, a profile with `harness: "pi"`, or `CLOVING_WORKER=pi`, when no matching generic `harness.turn` is declared. An existing custom text harness named `pi` keeps its declared turn, command, file path, shell and profile behavior. `CLOVING_PI_COMMAND` applies only to native Pi; it does not replace a declared text turn. To select native Pi from a custom `pi` configuration, explicitly remove `harness.turn` with `cloving config unset harness.turn` and configure a native command or path before restarting. Cloving never infers the mode from the executable name or output text. The default configured command is `pi --mode json`. For owned turns with qualified options, Cloving selects `--mode rpc`, adds an explicit `--session` path in the private turn journal, and sends the prompt through the shared launcher. `CLOVING_PI_COMMAND` replaces that command with a JSON argument list. A saved `harness.command` or `harness.path` works as for the other native harnesses. Select `harness.kind: "shell"` for an alias or function. The operator supplies provider, model, thinking and credentials through the command, profile or allowed turn environment. Cloving adds no provider or credential and installs no Pi package.

The qualified release is Pi v1.5.2, source revision `b4afdddf44e059c67ccf5097e5317d913521b470`. See its [CLI](https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/docs/cli.md), [JSON events](https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/docs/json.md), [message types](https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/docs/message-types.md) and [cost types](https://github.com/earendil-works/pi/blob/v1.5.2/packages/ai/src/types.ts). Native Pi discovery accepts this exact executable version and every Pi 1.7 release; see [Pi 1.7 evidence](#pi-17-evidence). Other native Pi releases have no compatibility claim. A saved custom `pi` harness with `harness.turn` keeps generic version probing during init and harness selection; any configured kind and path must match the probed entry. Doctor and the setup facts use generic version probing for each `pi` executable when native Pi is not selected. The hermetic protocol fixtures derive from these sources; they do not prove live model compatibility.

Pi turns require an un-aborted `agent_settled`, a successful final assistant message, drained stdout and a zero process exit. `agent_end` alone cannot complete a turn. Assistant text, thinking, tool starts and partial tool output appear live in the transcript. Completed messages replace their partial content, including blocks that disappear, and final tool output replaces its partial result. RPC prompts preserve literal text, boundary whitespace and `@` prefixes without prompt arguments or an input extension. Native command overrides qualify for RPC with one separate `--mode json` or `--mode rpc` option and optional separate `--model` (or `-m`), `--provider` and `--thinking` values. Other native overrides retain their JSON invocation behavior and refuse immediate steering and native resume. JSON invocations pass small literal prompts after `--`; large prompts and `@` prefixes use stdin, with the bundled input decoder when boundary whitespace requires it.

Pi usage counts each completed primary assistant response once. The turn journal retains each response's provider, model, usage and cost provenance, with nested tool usage separate. The final report keeps a bounded `piAccounting` summary with the response count, primary-model scope, auxiliary-work flag and nested usage. Reasoning tokens are already part of output. Only Pi's explicit `totalFromProvider: true` cost is admitted as billed; catalog costs remain reported estimates. Auxiliary model work makes the complete billed cost unknown. Cloving's separate token-table estimate requires one known provider/model, complete counts, zero cache writes and no auxiliary model work. Use the `provider/model` key in `tokenPrices`. Missing counts and unknown prices remain unknown.

Before a native Pi process starts, Cloving creates a private session file and records its identity with the operation, attempt and worktree. A compatible restart connects to the same owned process without another prompt. Recovery checks the saved session path and header against the owned attempt. Missing, malformed, linked or foreign session state refuses recovery with a reason. The start and attempt records must agree on process identity, output position and operation ownership. Missing, malformed or conflicting attempt evidence leaves recovery uncertain without signaling the retained process. A settled attempt with a lost final result replays its owned output and usage without another prompt. A process that disappears without an exit record leaves its prior result uncertain. Command overrides cannot supply session selectors such as `--continue`, `--resume`, `--session` or `--no-session`. Enforcing runners expose only the private session folder. A retained native process cannot be reinterpreted as a custom text turn, and a legacy text invocation cannot supply native session ownership. Recovery identifies a native Pi turn by this recorded session, not by the harness name. A `pi` turn with no recorded session is a text turn. This includes a custom text `pi` turn and a `pi` turn that a release before native Pi recorded. Such a turn recovers like the turn of each other text harness, and the native Pi refusals, such as `pi-prior-result-uncertain`, do not apply. When the service ends without a result for the turn and its process is gone, the turn ends with `claude-turn-interrupted`. Control-C and `--at now` stop the turn with the result `stopped`, as for each other text harness. A stop or drop during recovery reconciles the turn. After a confirmed daemon shutdown, native Pi can continue from a validated private checkpoint, at most two times per logical turn. Cloving copies the recorded checkpoint into the next attempt, retains its session identity, and selects that file explicitly. Historical assistant responses do not add text or usage to the new invocation. Missing conversation history or an incomplete checkpoint refuses continuation. Interrupted accounting remains unknown, and continuation preserves the configured model selector. A drop recorded during recovery prevents a replacement prompt. Immediate steering uses the existing RPC input owner and waits for both the command acknowledgment and the observed user message. It keeps the same process, operation and attempt, retains previous work, and waits for real settlement. Durable requests reserve each note across restart and a lost daemon callback, with at most three immediate notes per logical turn. A missing reply leaves delivery uncertain and prevents a replacement invocation. A note sent before RPC readiness, or to an unsupported override, stays queued for the next eligible turn. Direct, shell, container and seatbelt runners have fake-process lifecycle contract tests; real runner limits appear in the qualification table below. The RPC control journal remains on the host. Drop stops the owned process group and starts no replacement. Uncertain process loss refuses recovery. The following table records the evidence and limits for #772.

### Pi capability qualification

Pi is an optional, separately installed harness for Cloving 1.10. Installing Cloving does not install Pi, sign in, or call a model. The default harness stays unchanged.

The tested CLI is `@earendil-works/pi-coding-agent` **1.5.2**, on **macOS 27.2 arm64**, with **Node 26.9.0**. Its pinned source revision is `b4afdddf44e059c67ccf5097e5317d913521b470`. Local inspection covers help, version, authentication readiness with an empty home and RPC `get_state` with an empty home, offline mode and no prompt. It does not establish provider compatibility. No provider call is authorized or claimed by this qualification.

| Capability                     | Fake-process contract evidence                                                                                                          | Real local CLI evidence                                    | Separately authorized provider evidence              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------- |
| Selection and JSON execution   | Packed service selects private settings and a Pi profile; JSON fixtures cover literal and large input                                   | Help advertises JSON and RPC modes; version is 1.5.2       | None; provider/model combinations are unqualified    |
| Settlement                     | Requires successful assistant output, un-aborted `agent_settled`, drained output and successful exit; `agent_end` alone is insufficient | Pinned JSON protocol inspected                             | None                                                 |
| Transcript                     | Packed service exposes prompt and assistant output; stream tests cover thinking, tools and partial replacement                          | JSON message and tool event surface inspected              | None                                                 |
| Usage                          | Counts each primary response once; nested and auxiliary work remain separate                                                            | Pinned usage types inspected                               | None; counts are not provider billing proof          |
| Cost                           | Packed fixture keeps catalog cost separate from billed cost; absent counts/prices remain unknown                                        | Cost provenance surface inspected                          | None; no measured provider charge                    |
| Provider/model attribution     | Packed status retains the reported `provider/model`; profile model selection is tested                                                  | Help describes provider, model and thinking arguments      | None; a selector is not compatibility evidence       |
| Process stop and drop          | Packed service stops the owned process and sends no replacement prompt                                                                  | No real model process-stop test                            | None                                                 |
| Service restart                | Packed service reconnects to the same process with one initial prompt                                                                   | RPC `get_state` responds without a prompt                  | None                                                 |
| Explicit session resume        | Native recovery fixtures validate owned checkpoints, select the session explicitly and bound continuation to two attempts               | Help advertises `--session`; no real conversation resumed  | None; arbitrary user session import is unsupported   |
| Immediate steering             | Packed service retains one process and waits for acknowledgment and observed note; at most three immediate notes per logical turn       | RPC command surface inspected; no real active turn steered | None; unqualified overrides queue the note           |
| Direct runner                  | Packed service lifecycle through the installed package                                                                                  | Help/version/state inspection runs directly                | None                                                 |
| Shell runner                   | Native worker fixtures retain file versus shell selection and lifecycle                                                                 | No real shell model turn                                   | None                                                 |
| Container and seatbelt runners | Fake engine/sandbox fixtures exercise ownership, session mounts, reconnect, steer and drop                                              | No real container engine or seatbelt Pi turn qualified     | None; these combinations have contract evidence only |
| Live questions and permissions | Unsupported; no extension dialog bridge or automatic answer                                                                             | Distinct RPC extension UI protocol inspected               | None; no permission capability claimed               |
| Pi Durable                     | Unsupported                                                                                                                             | Not inspected                                              | None                                                 |

A version string, exit code, terminal text or delivered input does not establish a runner or permission capability. Linux, x64, real container/seatbelt Pi execution and all provider/model combinations have no real CLI lifecycle qualification here. Do not infer those combinations from Cloving's general platform support.

Select an already installed Pi without a model call:

```sh
pi --version
pi --help
pi auth check --provider anthropic --no-refresh
cloving init --local --harness pi
cloving doctor --json
cloving config get harness.name --json
```

`pi auth check` reports readiness without printing credentials. Do not add `--credentials`, use `print-api-key` or `print-bearer-token`, or print the authentication file. A missing login reports `not_ready`; it does not authorize Cloving to sign in. Use Pi's own login separately when you choose to authorize it. The local init path saves settings and templates without a model turn. The factory init path starts the selected interactive agent and requires its normal login.

Private settings can select the native command and profiles:

```json
{
  "version": 1,
  "harness": {
    "name": "pi",
    "command": [
      "pi",
      "--mode",
      "json",
      "--provider",
      "anthropic",
      "--model",
      "claude-sonnet-4-5",
      "--thinking",
      "low"
    ]
  },
  "profiles": {
    "pi": { "harness": "pi", "model": "anthropic/claude-sonnet-4-5" }
  }
}
```

These selectors illustrate syntax only; they are not a qualified model recommendation. A workflow selects the profile with capability `claude`, method `run-turn:pi`. `harness.kind: "file"` preserves a file path; `"shell"` preserves an alias or function. An environment override has priority:

```sh
export CLOVING_PI_COMMAND='["pi","--mode","json","--provider","anthropic","--model","claude-sonnet-4-5","--thinking","low"]'
```

`CLOVING_WORKER=pi` selects the native worker independently of the saved default. A declared `harness.turn` keeps the existing generic text harness behavior. Profiles can select Pi even when the service default is another harness. Provider credentials belong to the operator's Pi setup or permitted turn environment. No login flow or credential is supplied by Cloving.

Native discovery accepts exactly **1.5.2** and any **1.7.x**. `not-found` means no executable; `no-version` means a shim or unusable version output; `unsupported-version` means a recognizable but unqualified Pi release. Native Pi is selected when the selected worker (`CLOVING_WORKER`, or else `harness.name`) or a profile names `pi` and no saved `pi` harness has a `harness.turn`. A profile can come from the private settings or from the `CLOVING_PROFILES` file. `init --local` uses the native rule for Pi, except for a saved custom `pi` harness with a matching `harness.turn`, and refuses with `harness-unusable` plus the reason. When the selected worker is native Pi, the doctor `default-harness` check reports the reason of the selected command. It reports `unsupported-version` for a semantic version such as 1.5.3 and `no-version` for other lines, such as `v1.5.3`. Factory setup only starts the interactive setup agent. It accepts a Pi executable when the first line of `pi --version` contains a version such as 1.5 and does not contain the whole word `error`, `unavailable` or `not found` in any letter case. For example, `pi version 1.5.3`, `v1.5.3`, `1.5` and `1.5.3` are accepted. Factory setup keeps the `not-found` and `no-version` refusals and refuses a failed version probe. This acceptance does not qualify the executable as a native worker. When native Pi is not selected, the doctor `harnesses` check and the harness list of `cloving init-prompt` use the same rule for each `pi` executable. The doctor `default-harness` check does not run a custom harness with another name, such as `mypi`, whose program is `pi`. It checks only that the program can start. When native Pi is selected, the `harnesses` check and the harness list use the native rule. The worker fact of `cloving init-prompt` says `native pi` only when the selected Pi passes the native version probe of doctor. Otherwise it says `no worker; ask for harness.turn`, and the setup agent asks for a one-shot command. For example, factory setup saves `pi` with no `harness.turn`. With Pi 1.5.3, the harness list then shows Pi as not working, and the worker fact asks for `harness.turn`. Cloving makes no claim of native RPC, resume, steering or accounting compatibility. Doctor and init run only the `--version` probe of a native agent, in a new empty temporary folder, without prompts. They never run a custom command. A supported version probe checks CLI availability, not login or protocol compatibility. Keep another installed harness available when Pi is absent. New Pi releases require fresh protocol and packed lifecycle evidence before this policy changes. The native JSON session header uses version `3`. An unsupported or malformed header records `Pi unsupported or malformed session record` and cannot settle successfully. Executable `unsupported-version` is a separate setup diagnostic; version checks do not negotiate a newer event protocol.

The service accepts at most 65,536 UTF-8 bytes for each worker text. The packed case exercises a roughly 60 kB literal prompt. A larger effect payload returns `input-too-large` before Pi starts; adapter-only large-input tests do not widen this service limit.

The one-shot JSON surface has no live question or permission callback. Live extension dialogs use `extension_ui_request` and a matching `extension_ui_response` on the distinct [RPC extension UI protocol](https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/docs/rpc-extension-ui.md). The native RPC prompt/steer channel does not implement that dialog bridge and sends no dialog answers. A dialog-dependent extension is unsupported and can leave a turn waiting. Stop or drop it; never treat the wait or an extension timeout as permission. There is no general required-dialog declaration to refuse at admission. This explicit limit applies in both JSON and RPC modes.

Use existing refusals for declared requirements: Claude-only profile permission/tool/budget fields give `profile-needs-claude`. Unqualified native resume gives `pi-native-resume-unsupported`; command-supplied session selectors give `pi-session-command-unsupported`. An unsupported immediate steer remains queued for the next eligible turn. Broader native questions, permission callbacks and runner qualification remain open under [#31](https://github.com/cloving-ai/cloving-ai/issues/31). This ticket does not complete that epic.

### Pi 1.7 evidence

Cloving accepts Pi 1.5.2 and every 1.7.x release; Pi 1.6.x and later minor releases are not accepted. Only 1.7.0 was tested; a later 1.7 patch release is accepted on the assumption that a patch release keeps the protocol, and a patch that changes it needs this evidence again. The 1.5.2 qualification above still holds, and Cloving keeps accepting 1.5.2 because the two releases behave the same on every surface Cloving uses.

What was compared, with `@earendil-works/pi-coding-agent` 1.5.2 and 1.7.0 installed from npm on Node 24 (Linux):

- The packaged documentation for the JSON event stream (`json.md`), RPC (`rpc.md`), the session file (`session-format.md`) and the extension dialogs (`rpc-extension-ui.md`) is identical in both releases. `rpc-commands.md`, `message-types.md` and `cli.md` differ only by new optional text and rewording: `fullOutputError` when a truncated tool output could not be saved, a note on `get_last_assistant_text`, and `--agent-dir`.
- The Pi changelog for the releases after 1.5.2 (1.6.0, 1.6.1 and 1.7.0) lists these breaking changes: the removal of install telemetry and its `PI_TELEMETRY` variable, the `showCacheMissNotices` setting split into `notices.*` settings, and a read-only render array for extension components. Cloving sets none of them.
- `--version` prints `1.7.0`, and the help text differs from 1.5.2 only by `--agent-dir` and some provider key names. Cloving uses `--mode json`, `--mode rpc`, `--session`, `--extension`, `--model`, `--provider` and `--thinking`, all unchanged.
- RPC `get_state` with an empty home returns the same fields and values for both releases, including `sessionFile`, `sessionId`, `isStreaming`, `isCompacting` and `pendingMessageCount`, which Cloving checks before it sends input. Cloving's session header, version 3, is accepted.
- Against a local stand-in for an OpenAI-compatible chat endpoint, with no provider, login or key, each of these produced the same event types in the same order on both releases, and the stand-in received the same user text: an argument prompt, a prompt on standard input, the input extension with a JSON string on standard input and leading and trailing whitespace, and an RPC `prompt` followed by a `steer`. Each JSON turn ended with `agent_end` and `agent_settled`. `test/fixtures/pi-omp` holds the captured 1.7.0 stream; a test settles it through Cloving's Pi stream reader.

What was not verified: any turn against a real provider, a login flow, tool calls with real tools, resume after a daemon restart, and the recovery checks against a live 1.7 process. The `pi-1.5.2` value that Cloving writes in its own RPC state files is the name of Cloving's record format, not a version check, and it stays so retained runs remain readable. Pi 1.7 behavior that needs a login has no compatibility claim.

### omp 19 evidence

Cloving accepts omp 18 and omp 19. It keeps accepting omp 18 because omp 18.22.2 and 19.4.0 print the same event types in the same order for a turn, with the same `agent_end` fields (`isTerminal`, `yielded`, `messages`).

What was compared, with `@oh-my-pi/pi-coding-agent` 18.22.2 and 19.4.0 installed from npm on Node 24 with bun 1.4.5 (Linux):

- `omp --version` prints `omp/19.4.0` for the npm package. The standalone binary from omp's own installer printed `omp/19.4.1`; both match the accepted line `omp/18.x.y` or `omp/19.x.y`.
- The help text differs only by new options and subcommands (`--preset`, `--prepaint`, `--mode acp`, `omp mv`, `omp debug`) and reworded text. Cloving uses `--mode json`, `--auto-approve` and `--session`, all unchanged.
- The omp 19 changelog lists breaking changes for system prompt templates, nested subagents, the `bash` tool's `cwd`, `--no-tools`, RPC `ask` handling, extension rendering and migrating other agents' settings on first launch. None of these touches the JSON turn stream that Cloving reads. Cloving does not use omp's RPC mode.
- Print mode now waits for background jobs and continues the session before exit (`async.printWake`). Cloving already treats an `agent_end` with `isTerminal: false` as a continuation and settles only on `isTerminal: true`.
- Against the same local stand-in endpoint, Cloving's own invocation shape (`--mode json --auto-approve --session <file>`, with the prompt on standard input and a session file that has Cloving's version 3 header) printed the same event types in the same order on both releases, and a second turn on the same session file did too. Each first turn ended with `agent_end` with `isTerminal: true`. `test/fixtures/pi-omp` holds the captured 19.4.0 stream; a test settles it through Cloving's omp stream reader.

What was not verified: any turn against a real provider or login, tool calls with real tools, a first launch with settings to migrate from another agent, and resume or recovery against a live omp 19 process. Cloving makes no claim for those.

#### omp needs bun

The npm package of omp starts with `#!/usr/bin/env bun`, and its package metadata declares `engines.bun` as `>=1.4.4`. omp's own README lists several installs: bun (`bun install -g @oh-my-pi/pi-coding-agent`, marked recommended), an installer script that fetches a prebuilt binary, Homebrew, Nix and `mise`. It states bun 1.4.4 or newer for the package. Without bun on the search path, `omp --version` exits with an error such as `/usr/bin/env: 'bun': No such file or directory`. `cloving init` then refuses with `harness-unusable: bun-not-found` and this fix line:

```text
Install bun: https://bun.com/docs/installation (omp needs bun 1.4.4 or newer), then rerun: npx cloving init --local --harness omp
```

`cloving doctor` reports `probe bun-not-found` and `install bun: https://bun.com/docs/installation, then rerun doctor`. Cloving does not check the bun version itself. The check applies to the standard error of the failed version probe; an omp that fails for another reason keeps the `probe-exit` reason. A standalone omp binary needs no bun.

### Pi release checklist

- Use Pi **1.5.2**, and Pi **1.7.x** if you accept it, and record the host, Node version and CLI digest outside the repository.
- Retain the integrated [native worker/steering evidence](https://github.com/cloving-ai/cloving-ai/blob/8ddd54e9a68bfe628e4fecabff590857911e667e/test/pi-native-rpc.test.ts), [session recovery evidence](https://github.com/cloving-ai/cloving-ai/blob/8ddd54e9a68bfe628e4fecabff590857911e667e/test/pi-native-resume.test.ts) and [runner contract evidence](https://github.com/cloving-ai/cloving-ai/blob/8ddd54e9a68bfe628e4fecabff590857911e667e/test/pi-session-runner.test.ts) at final revision `8ddd54e9a68bfe628e4fecabff590857911e667e`. The integrated baseline is `4d60486d66490dcfe85ebb28776135d38883c41b`.
- Run `test/packed-pi.test.ts` against the final candidate. It builds a fresh tarball, installs with `npm ci --ignore-scripts --omit=dev --offline`, and exercises the real service with a fake Pi. It imports no application source into the consumer and uses no global Cloving.
- Record the final candidate revision, manifest/lock digests, tarball digest, exact commands, results and independent review externally. Keep credentials, sessions and development evidence outside the tarball. The tarball contains no Pi executable.
- Pass all ten checks of `npm run check:quality`, build and the committed-tree `npm run check:clean`. Keep the separately inspected real CLI help/version/protocol evidence distinct from the fake lifecycle results.
- Record provider evidence only under a separate finite call and cost grant. With no such grant, mark provider compatibility unqualified and cost unknown. Missing credentials and interactive requirements do not authorize a provider call or dialog response.

Native [omp](https://github.com/can1357/oh-my-pi) is selected through `harness.name: "omp"` in private settings, a profile with `harness: "omp"`, or `CLOVING_WORKER=omp`, when no matching generic `harness.turn` is declared. To move a custom text `omp` configuration to native omp, remove `harness.turn` with `cloving config unset harness.turn`. The default command is `omp --mode json --auto-approve`. `CLOVING_OMP_COMMAND` replaces it with a JSON argument list. Discovery accepts omp 18 and omp 19 releases. The protocol was checked against omp v18.13.3, and omp 19.4.0 prints the same event types as omp 18.22.2 (see [omp 19 evidence](#omp-19-evidence)). Any other omp release gives `unsupported-version`. The operator supplies provider, model, thinking and credentials through the command, profile or omp's own settings.

omp is a fork of Pi and uses the Pi adapter for the JSON event stream, usage accounting, private session files and recovery. The rules above for Pi apply, with two differences. First, omp has no `agent_settled` event: a turn settles on an `agent_end` with `isTerminal: true`. An `agent_end` with `isTerminal: false` is a scheduled continuation and cannot complete a turn. Second, omp keeps standard input verbatim, so Cloving always sends the turn text through standard input and does not use the input extension. Cloving adds `--session` with the private session path; omp resumes that file and keeps its header. Command overrides cannot supply session selectors, including `--restore`.

With `gemini`, the default command is `gemini --output-format stream-json --approval-mode yolo -p <turn text>`, with no approval prompts. `CLOVING_GEMINI_COMMAND` replaces the command and fixed arguments; Cloving appends `-p` and the turn text. Turn text of 64 KiB or more in UTF-8 goes through standard input without `-p`, to stay below operating-system argument limits; Gemini runs headless because its input is not a terminal. The [Gemini headless stream](https://geminicli.com/docs/cli/headless/) supplies the last assistant message as the report. Completion requires exit status 0, a successful result event and no event with error severity. Gemini capacity errors are not retried. Status retains each model's token counts. Input includes cached tokens; estimates price uncached input and cache reads separately at each model's configured price, then sum them. Missing counts show `Token usage not known`; a missing price for any model makes the estimate unknown. There are no built-in Gemini prices; add them through `tokenPrices` or `CLOVING_TOKEN_PRICES`. Gemini turns use an empty GitHub configuration directory and receive no GitHub token variables.

With `opencode`, the default is `opencode run --format json "<turn text>"` in the work tree. `CLOVING_OPENCODE_COMMAND` replaces the command prefix; Cloving appends the turn text as one argument. Model options use `provider/model`. Cloving sets `OPENCODE_PERMISSION='{"*":"allow"}'` for unattended edits and shell commands under default OpenCode permissions. Explicit project or agent permission rules may still take precedence; `opencode run` auto-rejects any remaining approval requests. Cloving uses the same empty GitHub configuration folder and stripped GitHub token variables as the other workers. See [CLI configuration](https://opencode.ai/docs/cli/#environment-variables) and [permissions](https://opencode.ai/docs/permissions/).

The opencode worker requires exit status 0, no `error` event and a last `step_finish` with `part.reason: "stop"`. Its last assistant `text` is the report, including the ticket status line. Counts on `step_finish` describe individual steps, so Cloving sums them; output includes both output and reasoning tokens. Input and cache read counts remain separate. The two-step fixture in `test/opencode-fixture.ts` follows the [v1.3.17 JSON event emitter](https://github.com/anomalyco/opencode/blob/v1.3.17/packages/opencode/src/cli/cmd/run.ts), [step processing](https://github.com/anomalyco/opencode/blob/v1.3.17/packages/opencode/src/session/processor.ts) and [usage normalization](https://github.com/anomalyco/opencode/blob/v1.3.17/packages/opencode/src/session/index.ts). This version's normal events omit the model; the command's model option supplies the fallback. A reported model takes priority when present. Missing counts show `Token usage not known`; without a matching price entry the cost is `Price not known`. No opencode prices are added, and opencode capacity errors are not retried.

Set `CLOVING_PROFILES` to a file such as:

```json
{
  "profiles": {
    "checker": {
      "harness": "claude",
      "env": { "REVIEW_ONLY": "1", "TURN_NAME": "{turn}" },
      "allowedTools": ["Read", "Grep", "Skill", "Agent"],
      "maxBudgetUsd": 15,
      "workflows": ["review-loop"]
    },
    "fixer": { "env": { "TURN_NAME": "{turn}" } }
  }
}
```

A workflow selects a profile with a `protectedEffect` request for capability `claude` and method `run-turn:checker` or `run-turn:fixer`. Profile names contain 1–119 ASCII letters, digits, hyphens or underscores. All fields are optional. `harness`, `env`, `workflows` and `runner` work with each harness. See [Turn runners](#turn-runners). Native workers also accept `model`; a generic worker refuses it with `profile-model-not-supported`. `model` replaces existing `-m`, `--model` or `--model=` options, or adds one model option. Only `allowedTools`, `permissionMode` and `maxBudgetUsd` require Claude; using them with another harness gives `profile-needs-claude`. Unspecified fields keep the selected worker's defaults. Flags after `--` remain unchanged.

`workflows` restricts a profile to the service's registered workflow IDs; omitting it allows every workflow. Each turn receives its run ID and journal operation key joined with a hyphen in `CLOVING_TURN_ID`. That value replaces each `{turn}` in profile environment values. Variables added by one profile do not carry into the next turn. The four GitHub token variables and `GH_CONFIG_DIR` are forbidden in profiles; turns retain an empty GitHub configuration directory. Invalid files stop startup with `invalid-profiles`. Turns refuse unknown profiles with `unknown-profile` and disallowed workflows with `profile-not-allowed`.

To run a Claude, Codex or opencode turn on an existing branch, a custom workflow sets
the effect target to `branch:feature-search`. The service finds that branch's
linked work tree in its own repository. The main checkout is excluded. Before
each turn, the work tree must be clean, including untracked files, submodule
changes and executable bits. Index entries marked assume-unchanged or
skip-worktree are refused even when unchanged. Missing or mismatched work trees
fail with `branch-worktree-not-found`; dirty work trees fail with
`branch-worktree-not-clean`. Branches beginning with `cloving/` and work trees
inside the managed work-tree directory fail with `branch-reserved`.

Cloving only inspects an existing branch work tree; the turn itself can edit
and commit there. Cloving does not create, stash, reset, clean, remove or delete
it or its branch. Results count commits and changed files from the first turn
of that run and target, including after a worker restart. Sequential runs have
separate starting commits; concurrent runs on one branch do not isolate their
commits. Index flags inside submodules and other settings that hide changes
are outside these checks. Every GitHub worker method refuses `branch:` targets
with `branch-target-not-supported`, so this target adds no Cloving push or merge
step. Each project or user workflow declares its own targets.

### Pull requests of `develop`

The default `develop` template uses automatic review without an approval. The GitHub worker makes the work tree from the newest commit of the default branch of `origin`. After the Claude turn, the worker pushes the branch and opens a pull request. The title and the referenced issue come from the ticket text (see "The ticket command"). The pull request body uses `Refs owner/repository#N`, so the merge itself does not close the issue. Then the worker waits for the Greptile review of the pushed commit, and asks for a review with a comment after 5 minutes.

The `open-pr` payload takes the optional boolean `draft`. With `draft: true`, the worker opens a new pull request as a GitHub draft with `gh pr create --draft`. With `draft: false`, or with no `draft` field, it opens a ready pull request, and the bundled `develop` payload omits the field. A value that is not a boolean, including the string `"true"`, fails with `invalid-payload` before the worker pushes the branch or opens a pull request. The field applies only when the pull request is created: when the branch already has an open pull request, a later `open-pr` pushes the new commits and leaves that pull request ready or draft, whatever `draft` says, and `replaceBody: true` still changes only the body. A factory that wants draft pull requests copies the `develop` template into its workflow folder and adds `draft: true` to the `open-pr` payload in its copy of `develop/pull.ts` (see the [develop template README](templates/develop/README.md)).

When the ticket names a GitHub issue, the workflow adds `cloving: in progress` after preparing the work tree and removes `cloving: ready` and `cloving: blocked`. A blocked run adds `cloving: blocked` and removes `cloving: in progress`. A failed label operation throws and can fail the template run. Cloving creates the labels it adds or removes with the fixed color `ededed`; existing labels have their color and description reset by `gh label create --force`.

The last worker report must end with exactly one line: `Ticket status: complete` or `Ticket status: partial`. A partial report must put `Remaining:` immediately before a list with one `- ` item per line, followed by the status line. The worker records the parsed status and remaining items before shortening the summary, so summary limits cannot remove those fields. If the preserved fields exceed the result byte limit, the turn fails with `claude-result-too-large` and retains bounded cost metadata; the full report stays in the private turn log. Older recorded turns still use summary parsing. Missing, repeated, unknown or malformed status reports count as partial with the remaining item "The worker report has no ticket status line." When the last line of a report is `Demo status: recorded` or `Demo status: failed`, the worker also keeps that status in the field `demoStatus` before it shortens the summary. The demo option of the `develop` template reads this field.

After a merge, a protected GitHub operation updates the issue body and labels. Complete work closes the issue with reason `completed` and adds "Completed in pull request #M." to `## Cloving status`. Partial work keeps the issue open and appends `- Pull request #M: partial. Remaining: ...` to that section at the end of the body, preserving earlier partial lines and other body text. Items are separated by semicolons. The issue privacy check runs before new remaining text is written; a refusal uses "Remaining work is in the private run report." instead. No issue comment is posted. Status writes add and remove only workflow labels, preserving unrelated label edits. Before a body write, Cloving rereads the issue and refuses a changed body with `github-issue-conflict`; the merged outcome records `issueUpdate: failed`. GitHub does not support conditional PATCH requests for this endpoint, so this check cannot make the read and write atomic.

Partial work removes `cloving: in progress` and adds `cloving: ready`, so the next queue cycle can select the same issue and read its remaining work from the issue body. The third partial run adds `cloving: blocked` instead of `cloving: ready`. Completion removes these workflow labels. Status operations reconcile the pull request number in the stored history after a restart to avoid duplicate writes. The unmodified develop template declares an effect limit of 87 units.

When a worker turn ends with `claude-turn-interrupted`, the develop template runs the turn again once in the same work tree. This occurs when the daemon cannot resume an open turn after a restart, for example when the turn has no recorded session. The prompt of the new turn tells the worker that the earlier turn stopped before its report, and that the work tree holds its work. A second interruption of the same turn ends the run as blocked with the reason `turn-interrupted` and adds `cloving: blocked`. Other turn failures fail the run.

The default `develop` template reads the lessons file `.cloving/lessons.md` of the repository into each worker turn, up to 16 KB. The GitHub `prepare` method with `{"lessons": true}` returns the first 16384 bytes of the file in the new work tree as `lessons.text`, and the file size as `lessons.bytes`. A missing file gives an empty text and the size 0. Before its last commit, a turn can add up to three new lessons to the file, one line each with the date and the ticket. The turn does not add a lesson that the file already has, and it shortens a file over 16 KB. The lesson changes are part of the pull request, so the review sees them. Select `none` at the point `lessons` to stop this. The template README gives the rules.

Partial history comes only from a hidden HTML comment at the end of the issue body, beginning with `cloving-status`. Its JSON object has `version: 1`, a `partialRuns` array of pull request numbers and remaining-item lists, and an optional `completedPullRequest`. Double hyphens and greater-than signs in JSON strings are escaped so they cannot end the comment. Each write regenerates the readable section from this data and replaces the exact previously generated section. Other Markdown stays unchanged, including status examples, lists, tables, HTML and unclosed fences. Missing, broken or unknown metadata counts as zero earlier partial runs and is replaced on the next write; readable text is never used to reconstruct history. A block followed by other issue text is left unchanged and counts as missing terminal metadata.

Partial history, including its JSON block, is bounded by the 48,000-byte ticket-read limit, reserving 2,048 bytes for the title, issue reference and worker notes. If the new remaining items do not fit, Cloving uses the private-report notice above. If even the notice cannot fit alongside the existing body and history, the issue update fails without requeueing it. Retries check the same size limit before restoring queue labels. Review and merge-fix turns receive the previous report's remaining items, including preserved items from shortened summaries, and must reassess each item before reporting completion.

Merged runs retain `handoff_requested` with `ticketStatus: complete` or `partial`, visible in `cloving status` and watch. If the issue update fails, `issueUpdate: failed` is also shown. The queue reports each terminal run without a successful handoff and continues, stopping after three such runs in a row. A successful handoff resets the count; the queue journal preserves the count and run IDs across daemon restarts. Inspect failed GitHub operations and reconcile their issues before requeueing them. A later partial run does not mark an earlier blocked ticket as done.

To resume a queue stopped at this limit, stop the service with Control-C, inspect the failures and reconcile the affected issues, then run `cloving start --reset-queue` with the same repository, runtime and queue settings. This clears the failure streak once and preserves tracked commands. Ordinary restarts, including automatic self-updates, preserve the count. Resetting the queue does not change issue labels or retry blocked issues.

### Trusted-label loop to a handoff

This guide takes a repository from `npx cloving init` to a run that ends at a handoff label. A trusted person adds a label to a GitHub issue. An operator script submits a `develop` run. The coding agent works in a separate work tree and runs targeted local checks. Cloving opens a pull request, waits for the review and the CI of the exact commit, and ends the run with `handoff_requested`. Cloving does not merge the pull request, and it does not close the issue. A verifier decides the next step.

Stock `develop` cannot do this loop by option choice alone. The guide names each gap and gives the edit of your copy. It does not change the template under `templates/develop/`.

#### Stock develop and the handoff loop

| Point                       | Stock `develop`                                                                                                                                                            | Handoff loop                                                                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| When the pull request opens | After the worker report. `open-pr` omits `draft`, so `gh pr create` runs with no `--draft` and opens a ready pull request. No `template.json` option opens a GitHub draft. | At the same step, with the same `open-pr`. In the copy of `develop/pull.ts`, add `"draft": true` to the `open-pr` payload.                            |
| When full CI runs           | GitHub runs CI on each push. `waitForCi` waits for it only inside the merge method, after acceptance. No GitHub method waits for CI without a merge.                       | GitHub runs CI on each push. After acceptance, the copy waits on the declared command wait `pull-ci`, which reads the check runs of the exact commit. |
| Who decides readiness       | Cloving. `green` merges after acceptance and CI. `person` waits for an approval and then merges. `local` pushes nothing and opens no pull request.                         | A verifier, after the handoff label. Cloving checks only the review and the CI of the exact commit.                                                   |
| What counts as finished     | A merge. Then `finishPull` ends the run `handoff_requested` and closes the issue of complete work.                                                                         | `handoff_requested` with the pull request and the issue open. The lane is free, and no person must merge first.                                       |

#### Labels of the loop

Cloving adds and removes the `cloving:` labels (see [Pull requests of `develop`](#pull-requests-of-develop)). Your watcher owns the loop labels. This guide changes no label on an existing issue.

| Label                  | Owner   | Meaning                                                                                                                                 |
| ---------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `cloving: ready`       | Cloving | The `developFeed` of the queue can select the issue. Do not add it to a loop issue, because then the queue also starts a run.           |
| `cloving: in progress` | Cloving | `develop` adds it after it prepares the work tree. The copy does not call `finishPull`, so the label stays on the issue at the handoff. |
| `cloving: blocked`     | Cloving | The run ended `blocked`, for example with `ci-failed`. `cloving status <run-id>` shows the reason.                                      |
| `ready-to-implement`   | Watcher | A trusted person adds it. The watcher submits a run for the issue.                                                                      |
| `cloving-working`      | Watcher | The watcher adds it after Cloving admits the run. The issue can have it together with `cloving: in progress`.                           |
| `ready-to-verify`      | Watcher | The watcher adds it after the run ends `handoff_requested`. The verifier starts from this label.                                        |

#### 1. Set up the repository

```sh
npx cloving init
```

Select the factory path. When the setup agent asks for a template, select `develop` and keep the first option at each decision point: the Greptile review and the merge after the checks. Step 2 removes that merge. Do not use the choices of [A first useful run](#a-first-useful-run), because `local` opens no pull request.

Save the ticket command of [The ticket command](#the-ticket-command) as `github-ticket` on the search path. Then put the three lanes and the ticket command in `.cloving/config.json`:

```json
{
  "queues": { "develop": { "lanes": 3, "workingLanes": 3 } },
  "tickets": { "command": ["github-ticket"] }
}
```

Three lanes let three issues run at the same time. Each run has its own branch and work tree, so two runs in one repository do not share files. Runs that the watcher submits share these lanes. When all lanes are busy, `cloving run` refuses with `workflow-active`, and the watcher tries the issue again on its next pass.

#### 2. Edit the copy

Replace `.cloving/workflows/develop/round.ts` with this file:

```ts
import type { CycleOutcome, PullRequest } from "cloving/workflows";
import { waitForCommand } from "cloving/workflows/steps/wait-for-command";
import { acceptWork } from "./accept.ts";
import { developReport } from "./report.ts";
import {
  type DevelopState,
  type DevelopFeedback,
  type RoundResult,
} from "./report.ts";
import { openPull } from "./pull.ts";
import { recover } from "./recovery.ts";

export async function developRound(
  state: DevelopState,
): Promise<CycleOutcome | DevelopFeedback> {
  const { input, round } = state;
  const report = await developReport(state);
  if ("kind" in report) return report;
  const pull = await openPull({ input, round });
  if ("kind" in pull) return pull;
  const result = await deliverPull({ pull });
  if ("kind" in result) return result;
  if (!result.merged) return await recover({ state, report, pull, result });
  return {
    kind: "handoff_requested",
    cycleId: input.cycleId,
    promotionId: `pull-request-${String(pull.number)}`,
    ticketStatus: report.status.kind,
  };
}

export async function deliverPull(request: {
  readonly pull: PullRequest;
}): Promise<RoundResult | CycleOutcome> {
  const { pull } = request;
  const review = await acceptWork({
    target: pull.target,
    number: pull.number,
    commit: pull.commit,
  });
  if (!review.accepted)
    return {
      merged: false,
      reason: "review-changes",
      output: review.feedback,
      findings: review.findings,
    };
  const ci = await waitForCommand({
    name: "pull-ci",
    input: { commit: pull.commit },
  });
  if (ci.kind === "ready" && ci.value === "passed")
    return { merged: true, reason: null, output: "" };
  return {
    kind: "blocked",
    cycleId: pull.target,
    reason: ci.kind === "ready" ? "ci-failed" : ci.reason,
    evidenceId: "pull-ci",
  };
}
```

The file keeps the review of stock `develop`. A review that asks for changes still starts a fix turn. In this copy, `merged: true` means only that the review and CI passed. The copy does not call `mergeWhenGreen`, `mergeByPerson` or `finishPull`. Thus Cloving does not merge the pull request and does not close the issue. A failed CI, or a wait that ends with no result, ends the run `blocked` with the evidence `pull-ci`. A command wait accepts one input in each run, so the copy starts no fix turn after a failed CI.

In `.cloving/workflows/develop.declaration.json`, add `"command"` to `workflow.capabilities` and `"command": ["run:pull-ci"]` to `methods`. Add these two fields to `workflow`:

```json
{
  "workflow": {
    "commands": ["pull-ci"],
    "commandWaits": {
      "pull-ci": {
        "command": "pull-ci",
        "maximumWaitSeconds": 7200,
        "pollEverySeconds": 60
      }
    }
  }
}
```

The copied test of the workflow checks the stock merge. Change its merge cases to the handoff before you run it. Read the diff of `.cloving/` before you commit it.

#### 3. Wait for CI on the exact commit

The command wait `pull-ci` runs an operator command each minute, for at most two hours (see `waitForCommand` in [Develop a workflow](#develop-a-workflow)). Cloving does not ship this command. This read-only script reads every page of the check runs of the commit that the copy gives on standard input. It stops with the error of `gh` when the read fails, for example when the login has expired. It ends the wait only when each check that you name has finished. A check that does not exist yet counts as not finished, so a fast check cannot end the wait before a later workflow adds its checks:

```sh
#!/bin/sh
# EXAMPLE ONLY: not part of Cloving. A read-only check of the CI of one commit.
# Usage: pull-ci <gh-config-folder> <required-check-name>...
set -eu
GH_CONFIG_DIR=${1:?name the GitHub CLI configuration folder}
shift
[ "$#" -gt 0 ] || { echo "name at least one required check" >&2; exit 2; }
export GH_CONFIG_DIR
commit=$(sed -n 's/.*"commit":"\([0-9a-f]*\)".*/\1/p')
runs=$(gh api --paginate "repos/{owner}/{repo}/commits/$commit/check-runs?per_page=100" \
  --jq '.check_runs[] | {name, conclusion}')
printf '%s\n' "$runs" |
  jq -sc --args '
    . as $runs
    | [$ARGS.positional[] as $name
        | ($runs | map(select(.name == $name)) | .[0].conclusion // "pending")] as $done
    | if any($done[]; . != "pending" and . != "success" and . != "neutral" and . != "skipped")
      then {ready: true, value: "failed"}
      elif all($done[]; . == "success" or . == "neutral" or . == "skipped")
      then {ready: true, value: "passed"}
      else {ready: false} end' \
    "$@"
```

A command gets no GitHub login from the service. Thus the script takes the GitHub CLI configuration folder of a login with read access as its first argument, and the names of the required checks after it. Use the names that GitHub shows for the checks of your pull requests. Save the script as an executable file. Then name it in the `commands` field of your private settings file (see [Repository settings](#repository-settings)):

```json
{
  "commands": {
    "pull-ci": [
      "/opt/cloving/pull-ci",
      "/opt/cloving/gh-config",
      "quality",
      "coverage"
    ]
  }
}
```

Start the service with `cloving start`. A required check that never appears, or never finishes, ends the wait after two hours with `command-wait-timeout`.

#### 4. Watch the trusted label

Cloving has no label loop. This sketch submits a run for each issue with `ready-to-implement` and adds `ready-to-verify` after the handoff. It needs `gh` with a login and `jq`. Run it from `cron` or `launchd` every few minutes:

```sh
#!/bin/sh
# EXAMPLE ONLY: not part of Cloving. Adapt the label names to your loop.
set -eu
repository=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
runs=${XDG_STATE_HOME:-$HOME/.local/state}/label-watcher/$repository
mkdir -p "$runs"
for n in $(gh issue list --label ready-to-implement --json number --jq '.[].number'); do
  receipt=$(cloving run develop --ticket "$n" --json) || continue
  printf '%s\n' "$receipt" | jq -r .runId > "$runs/$n"
  gh issue edit "$n" --remove-label ready-to-implement --add-label cloving-working
done
for file in "$runs"/*; do
  [ -f "$file" ] || continue
  n=$(basename "$file")
  kind=$(cloving status "$(cat "$file")" --json | jq -r '.run.outcome.kind // empty')
  [ "$kind" = handoff_requested ] || continue
  gh issue edit "$n" --remove-label cloving-working --add-label ready-to-verify
  rm "$file"
done
```

A blocked run keeps `cloving-working`, and Cloving adds `cloving: blocked`. A person reads `cloving status <run-id>` and decides the next step.

To open the pull request as a GitHub draft, add `"draft": true` to the `open-pr` payload in the copy of `develop/pull.ts`. Stock `develop` omits the field and opens a ready pull request. Before you use a draft, read [the draft pull request docs of Greptile](https://www.greptile.com/docs/code-review/developer-essentials#draft-prs). The copy waits for a Greptile review of the exact commit, so the run gets no review when Greptile skips the draft.

#### 5. A docs-only first run

For the first run, use an issue that asks for one small README change, for example one sentence. Add `ready-to-implement` to it. After the watcher adds `ready-to-verify`, the verifier checks the pull request:

```sh
gh pr diff <number>
gh pr view <number> --json headRefOid,headRefName
git fetch origin "pull/<number>/head"
git show FETCH_HEAD:package.json
```

1. The diff changes only the lines that the issue names.
2. Each README anchor that the change adds or links to opens the correct heading on the rendered README of the branch.
3. Each `package.json` fact that the change names, for example the version or the Node range in `engines`, agrees with the file on the branch.

A docs-only change needs no test suite. The verifier then removes `ready-to-verify` and decides about the merge. Cloving does nothing more for this issue.

#### What status shows at each stage

| Stage                             | Where to look                                | What is normal                                                                                                                      |
| --------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Admission                         | `cloving run`                                | `Run <run-id> is admitted.` The watcher adds `cloving-working`.                                                                     |
| Turn in work                      | `cloving status <run-id>` and the watch page | The worker turn is in work in its own work tree. The issue has `cloving: in progress`.                                              |
| Targeted local checks             | The turn transcript on the watch page        | The checks run inside the turn. Status shows the same turn in work until its report.                                                |
| Pull request opened               | `cloving status <run-id>`                    | The run is past the step `pull-request/github-open-pr`. The pull request body has `Refs owner/repository#N`.                        |
| Review and CI on the exact commit | `cloving status <run-id>`                    | The run waits for the Greptile review. Then the command wait `pull-ci` shows its state, next check, check count and remaining time. |
| Handoff                           | `cloving status <run-id>`                    | `Outcome: handoff_requested`, `Promotion: pull-request-<number>` and `Ticket status: complete`. The run holds no lane.              |

#### Pinning and recovery

A reload does not move a run in work to a new workflow. The run stays on the bundle of its pin (see [Daily development](#daily-development)). To restart a stopped run, see [Continue a stopped run](#continue-a-stopped-run). [Pinning, reload and run recovery](#pinning-reload-and-run-recovery) puts the pin, the reload and both continue modes side by side. Issue [#891](https://github.com/cloving-ai/cloving-ai/issues/891) tracks that section.

### Pinning, reload and run recovery

Each compile of the workflow files is a bundle, and a run is pinned to the bundle that started it. `cloving reload` compiles the workflow files again and makes the new bundle current; it does not move a run that is already in work. A stopped run can continue with its kept bundle or with the current workflow.

| Case                                                                        | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cloving reload`                                                            | New runs use the new bundle. A run that started before the reload keeps the bundle of its pin, and its agent turn continues. `cloving status --json` shows the current `bundleDigest`.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| A pinned run                                                                | The run keeps its bundle, branch and work tree. A stopped run also keeps its completed effects and its cycle, so a continuation uses the same branch, work tree and pull request.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `cloving run continue <run-id> --from <phase>/<operation>`                  | The new run uses the kept bundle of the old run. An effect whose scope (phase, operation, round and key) is the same as a completed effect of the old run gets the old result with disposition `existing`; the worker does not do it again. Without `--from`, the new run starts at the first effect that did not complete, and that effect and all effects after it run again. With `--from <phase>/<operation>[/<round>]`, the first visit of the step that you name and all steps after it run again. GitHub label effects always run again. If the bundle is not kept, the command refuses with `pinned-workflow-unavailable`. |
| `cloving run continue <run-id> --from <phase>/<operation> --bundle current` | The new run uses the current workflow. Completed effects whose scope is unchanged are reused with disposition `existing`, and a step whose scope changed runs again. Without `--from`, the new run starts at the first effect that did not complete; with `--from <phase>/<operation>[/<round>]`, the first visit of the step that you name and all steps after it run again. GitHub label effects always run again.                                                                                                                                                                                                               |

A run with no incomplete effect has nothing to resume from and needs `--from`; without it, the service refuses with `continuation-step-required`. The old run keeps its state; `cloving status` shows `Continued by: <new run>` on the old run and `Continues: <old run>` on the new run.

#### Worked example: recover a stopped run on the current workflow

A run is pinned to bundle A. Its worker turn commits the tested change, and its `open-pr` effect pushes the branch and opens pull request #12. The next step runs a protected effect; a workflow rule that you added refuses it, and the run stops.

1. You fix the rule in the workflow file, then run `cloving reload`. The service compiles bundle B, and new runs use it. The stopped run stays on bundle A.
2. You run `cloving run continue <run-id> --from <phase>/<operation> --bundle current`, where `<phase>/<operation>` names the step that holds the stopped effect. The new run uses bundle B with the same input. It keeps the cycle of the old run, so it keeps the branch, the work tree, the commit and pull request #12.
3. The completed effects of the old run whose scope is the same in bundle B, for example the worker turn and `open-pr`, are reused with disposition `existing`, so the worker does not repeat them. The pushed branch and pull request #12 stay. The step named by `--from` and all steps after it run again. A step whose scope changed in bundle B also runs again. GitHub label effects always run again.
4. The new run finishes on bundle B. The old run still shows `Continued by: <new run>`.

### Continue a stopped run

A run can stop on a problem that a person can fix, for example a rejected push. After the fix, continue the run:

```sh
cloving run continue <run-id>
cloving run continue <run-id> --from pull-request/github-open-pr
cloving run continue <run-id> --from implement/claude-turn/2 --bundle current
cloving run continue <run-id> --from implement/claude-turn --note "Merge the branch of the first run first."
```

The command admits a new run of the same workflow with the same input. The new run keeps the cycle of the old run, so it uses the same branch, work tree and pull request. An effect of the new run whose scope (phase, operation, round and key) is the same as a completed effect of the old run gets the old result with the disposition `existing`. The worker does not do that effect again. The failed effect and all effects after it run again. GitHub label effects always run again, so the ticket labels follow the new run. With `--from <phase>/<operation>[/<round>]`, the first visit of that step and all steps after it run again.

The new run uses the kept workflow bundle of the old run. If that bundle is not kept, the command refuses with `pinned-workflow-unavailable`. With `--bundle current`, the new run uses the current workflow, and a step whose scope changed runs again. The reused effects count against the effect limit of the new run. See [Pinning, reload and run recovery](#pinning-reload-and-run-recovery) for a table of both continue modes and a worked example.

The old run keeps its state. `cloving status` and the watch page show `Continued by: <new run>` on the old run and `Continues: <old run>` on the new run. Only a run that is `failed`, or `completed` with the outcome `blocked`, can continue. The service refuses an active run with `run-active`, a dropped run with `run-cancelled`, a completed run that is not blocked with `run-not-blocked`, and a run that already has a continuation with `run-already-continued`. A run with no incomplete effect has nothing to resume from and needs `--from`; without it, the service refuses with `continuation-step-required`.

A reused effect keeps the recorded cost of its turn in the old run. The new run counts only the cost of its own turns. `cloving status` and the run detail of the watch page show the cost of the own turns, and on a separate line the cost of the continued turns, for example `Cost of the continued turns: 19.17 USD (counted in the earlier run)`. In the status JSON, the field `continuedCostUsd` has that cost, and each reused turn in `workerTurns` has `reused: true`. `cloving report` and the Today panel count only the own turns of a run.

The service also refuses these continuations:

- A run that ended more than `retention.days` days ago gets `run-retention-expired`. With `retention.days` set to `null`, no run is too old.
- A run of a queue workflow gets `queue-spend-limit` while the queue holds for its daily spend limit. The spend of the old run counts in that daily total.
- A run whose ticket issue is closed gets `continuation-ticket-closed`, and a run whose pull request is merged gets `continuation-pull-request-merged`. The service reads the issue of the `GitHub issue:` line of the ticket and the pull request that the run opened with the GitHub command of the service. When a read fails, the service does not refuse. The watch page shows no **Continue** button for such a run, because **Needs you** leaves it out.
- A run of a queue workflow gets `continuation-lanes-full` when all lanes of the queue are busy, because the new run takes a lane. The reply has `busy` and `lanes`, for example `4 of 4 lanes are busy`.
- A request with a known command ID and a different run, `--from`, `--bundle` or `--note` gets `conflicting-command`. The same request gets the stored receipt again.
- A blank note, or a note of more than 4000 characters, gets `invalid-note`.

A workflow can continue a run of its own handoff chain with the step `continueRun`. The authority admits only one continuation of a run, also when two requests come at the same time. The service checks the lanes and admits a continuation of a queue run one request at a time, together with the queue admissions of the same workflow. So two requests at the same time cannot both take the last free lane. When a continuation of a run in the queue failure streak completes with `handoff_requested`, the queue clears the failure streak, as it does for each queue run that hands off.

On the watch page, **Needs you** also lists each failed or blocked run that no run continues yet. With watch actions on, the item has a **Continue** button. The button opens a small form with a note field, which can stay empty. **Continue** in the form or Enter sends the same request as `cloving run continue <run-id> --note <text>`, from the failed step with the kept bundle. Esc closes the form. The reply of the service shows under the run. The run detail shows each note with its time and the turn that got it, or `waiting`. A blocked run with no incomplete effect needs `cloving run continue <run-id> --from <phase>/<operation>`.

To remove a stopped run from **Needs you** with no continuation, dismiss it:

```sh
cloving dismiss <run-id>
```

The **Dismiss** button of the item sends the same command. The MCP tool `cloving_dismiss` does the same. `cloving events <run-id>` shows the dismissal as `run.dismissed`.

#### Give the next turn a note

When you know the cause of the stop, tell the next turn what to do differently with `--note <text>`. The MCP tool `cloving_continue` takes the same text in `note`. The service removes the spaces at the start and end of the note. Then the note must have 1 to 4000 characters.

The service records the note on the new run as the event `run.noted`, in the same commit as the new run. The event has the note ID, the text, the time and the source `continue`. The note is part of the continuation request.

The first agent turn that the new run starts gets the note before its turn text, in a section `Notes from the operator:`. A reused effect does not start a turn, so it does not get the note. The worker adds the section, so a workflow needs no change. The worker records the note IDs of a turn in the turn journal. A turn gets the note only when its agent process starts. When the turn stops before that, for example because the daemon stopped, the next turn of the run gets the note. When the daemon restarts during that turn, the resumed turn keeps the same notes, and no other turn gets them.

`cloving status <run-id>` shows each note with its time and the step of the turn that got it, for example `Note at 2026-11-08T10:00:00.000Z from continue, got by implement/claude-turn/1: Merge the branch of the first run first.`. Before a turn gets the note, the line shows `waiting`. In the status JSON, each item of `notes` has `noteId`, `text`, `source`, `recordedAt` and `receivedBy`, which is the operation ID of the turn or `null`.

The status reads the turn that got a note from the turn journal. When the retention rule moves the turn records to the archive, the status reads them in the `journal` folder of the archive. When the retention rule deletes the turn records, the status cannot find the turn that got the note. Then the line shows `receipt deleted by the retention rule`, and the JSON item adds `"receipt": "deleted"`.

### Steer a run in work

A person reaches a run in work at a decision gate. Between gates, a turn can work for an hour or more. When the watch page or the turn log shows that the turn goes the wrong way, send the run a note:

```sh
cloving steer <run-id> --text "Change only src/cli.ts."
cloving steer <run-id> --text "Change only src/cli.ts." --now
cloving steer <run-id> --text "Change only src/cli.ts." --from planner
```

The service removes the spaces at the start and end of the note. Then the note must have 1 to 4000 characters. The service records the note on the run as the event `run.noted` with the source `steer`. The MCP tool `cloving_steer` takes `runId`, `text` and an optional `now` and `from`, and sends the same request. With `--command-id <id>`, a lost reply can be sent again. A note is not an answer to a decision.

With `--from <name>`, the note records who sends it, for example the name of an agent. The service removes the spaces at the start and end of the name. Then the name must have 1 to 64 characters of plain text on one line. The event `run.noted` and the note in the status JSON have the name in `from`. The name is for people: the agent does not get it, and the prompt is the same with and without it. The service does not check that the name is true.

The note reaches the run in one of two forms:

- **Next turn.** Without `--now`, the next agent turn that the run starts gets the note in its section `Notes from the operator:`, as a note of `cloving run continue --note` does. The turn in work goes on with no change. The reply says `queued`.
- **Now.** With `--now`, the worker looks for the open Claude Code turn, or the open Codex turn whose command contains `exec`, of the run. When that turn recorded a session, the worker stops the turn as a daemon restart does. Then it resumes the same session with the next message `A person sent this note while you worked:` and the note. The resumed turn is the same turn: it keeps its round, its work tree and its budget. Its attempt record has `resumedAfter: steer`. The reply says `now` and has the operation ID of the turn.

For an open native Pi RPC turn, the worker sends the note through the existing RPC process of that turn. The turn keeps its process, its operation and its attempt. The reply says `now` when Pi acknowledges the command and the note is observed. When the note arrives before RPC is ready, or the command of the turn is an unsupported override, the note waits for the next turn.

A Claude Code session can have no conversation message yet, for example while its start hooks run. A resume of such a session stops at once, so the worker does not resume it. The worker stops the turn and starts it again with a new session. The prompt has the prompt of the stopped attempt and, after it, the note. The new attempt is the same turn. Its attempt record has `resumedAfter: steer` and `newSession: true`.

The worker makes this choice when the stopped attempt ends. If the attempt printed a conversation message before its stop, the worker resumes the session. This rule also applies to a turn that a restarted daemon connects to.

The turn gets a note sent now when the resumed or new agent starts. If the daemon stops before that start, the restarted daemon resumes the session as before the note, and the note waits for the next turn. When the resumed agent stops because the model is at capacity or the network is not available, the next attempt starts a new session. Its prompt has the task and, after the task, the notes that the turn got.

A turn takes at most three notes with `--now`. A daemon restart does not reset this count. In these cases the note waits for the next turn, and the reply says `queued` with the reason:

- `no-open-turn`: the run has no open agent turn, for example because it runs a command or waits for CI or a review.
- `no-session`: the open turn recorded no session.
- `harness-cannot-resume`: the harness of the open turn cannot resume a session.
- `note-limit`: the open turn took three notes with `--now`.

The service refuses these notes:

- A blank note, or a note of more than 4000 characters, gets `invalid-note`.
- A note for a run that completed or failed gets `run-not-active`.
- A note for a dropped run gets `run-cancelled`.
- A note for an unknown run gets `unknown-run`.
- A note with a `from` that is not a valid name gets `invalid-request`.
- A request with a known command ID and a different run, note or `from` gets `conflicting-command`. The same request gets the stored receipt again and does not stop the turn again.

`cloving status <run-id>`, the status JSON and the run detail of the watch page show each note with its time, its source and the turn that got it, for example `Note at 2026-11-08T10:00:00.000Z from steer, got by implement/claude-turn/1: Change only src/cli.ts.`. A note with a name shows the name before its source, for example `from planner (steer)`.

On the watch page, with watch actions on, the run detail shows the box **Send a note to this run** beside the transcripts. The full-screen view of a turn shows the same box beside its transcript. In a narrow window, the box is under the transcript. The box has a note field, the check box **Send to the turn in work now** and the **Send** button. **Send** sends the same request as `cloving steer`, with no name: the note has the source `steer`. The reply shows in the box. The field keeps the text until the page gets the reply that the note is recorded. While the page sends a note, you cannot change the note or the check box. When you change neither the note nor the check box, **Send** after a lost reply sends the same command again, so the service records the note one time. **Steer** in the action bar opens the **Transcript** tab and puts the cursor in the box.

When the run ended or a person dropped it, the box is off and shows the reason that the service gives, `run-not-active` or `run-cancelled`. For an ended run of a loop that has a next run time, the box also shows that time. When the shown run is not the last run of the loop, the box also shows a link to the last run. The watch page of a workspace with more than one repository has no watch actions, so it does not show the box.

The card of a run in work on the board has a **Steer** button. The button opens a form with the same note field and check box. The form and the box in the run detail share one unsent note. Esc or **Cancel** closes the form and keeps that note. The reply shows under the button. Until a turn gets the note, the card shows `1 note waiting`.

### Name a run

Each run card has a name with no setup. A ticket command is optional. The service picks the title of a run from the first of these sources that exists:

1. A manual name from **Rename**, `cloving rename` or `cloving_rename`.
2. The ticket title: the first line of the ticket text when it starts with `# `.
3. The title of the pull request that the run opened.
4. A field `title` in the run input.
5. The first line of the prompt or the ticket text that is not empty, without a leading `# `, cut at 80 characters at a word end.
6. The workflow ID and the task ID, for example `develop task-0123456789ab`.

The `open-pr` payload takes `title` and `body`, and the optional booleans `replaceBody` and `draft` (see "Pull requests of `develop`"). The result of the `open-pr` effect keeps the title of the pull request. Each later `open-pr` call of the run reads the current title on GitHub, so the run shows a new title after its next push.

The service picks the label in this order:

1. A manual label.
2. The issue number, for example `#699`, or the ticket ID.
3. A ticket key at the start of the title, for example `SID-4820` in `SID-4820: Filter and page Notion database files`. A key has two or more capital letters or digits with at least one letter, a hyphen and a number.
4. No label.

When the run has a pull request, the card also shows its number, for example `PR #686`. The station token, the card, the run detail, **Needs you**, the shelf, `cloving status <run-id>`, the status JSON and the read API show the same title and label. The status JSON and the read API also have `titleSource` (`manual`, `ticket`, `pull-request`, `input`, `prompt` or `fallback`) and `labelSource` (`manual`, `ticket`, `title` or `null`).

To give a run a new name, use one of these:

```sh
cloving rename <run-id> --title "Fix the flaky retention test" --label SID-4820
cloving rename <run-id> --clear
```

- **Watch page:** with watch actions on, the run detail and each card have a **Rename** action. It opens a form with the current title and a label field. Enter saves, and Esc cancels. When the run has a manual name, **Use the automatic name** removes it.
- **MCP:** the tool `cloving_rename` takes `runId`, `commandId`, `title`, an optional `label` and an optional `clear`.

A title has 1 to 200 characters after the spaces at its start and end are removed. It is on one line and has no control characters. A label has 1 to 32 characters from letters, digits and `# ! . _ / -`. `--clear` takes no title and no label. A rename works for an active run and for a run that ended. It is the event `run.renamed` of the run, so the name stays after `cloving restart`, and the newest rename wins. A rename does not change the pull request or the ticket.

The service refuses these renames:

- A blank or invalid title gets `invalid-title`.
- An invalid label gets `invalid-label`.
- A rename of an unknown run gets `unknown-run`.
- A request with a known command ID and other values gets `conflicting-command`. The same request gets the stored receipt again.

The watch page sends a rename with the page token, the same Origin and a loopback Host, in at most 16 KiB of JSON, like its other actions. Each save gets a random command ID, and a save again after a lost reply sends the same command ID. `CLOVING_WATCH_ACTIONS=off` removes the Rename action and its endpoint.

### Rescue stuck pull requests

A run can end `blocked` or `failed` while its pull request stays open. The templates `patrol` and `rescue-pr` find such pull requests and repair them. Copy both into your private workflow folder with `cloving templates copy patrol` and `cloving templates copy rescue-pr`.

`patrol` runs every 30 minutes. It reads the operator command `patrol-status` from `CLOVING_COMMANDS`. The command prints a JSON array with one item for each open pull request of Cloving:

```json
[
  {
    "number": 641,
    "branch": "cloving/task-0123456789ab",
    "state": "blocked",
    "active": false,
    "reason": "merge-conflict",
    "head": "0123456789abcdef0123456789abcdef01234567",
    "score": 4,
    "issue": "acme/demo#627",
    "ticketStatus": "complete"
  }
]
```

`state` is the state of the last run on the branch. `active` is `true` while a run of Cloving is active on the pull request. `score` is the last review score or `null`. `issue` and `ticketStatus` (`complete` or `partial`, from the last worker report) can be `null`. A candidate has `state` `blocked` or `failed`, `active` `false` and a `cloving/` branch. The point `act` selects **Ask a person first** (the default) or **Hand off at once**. One pass hands off at most four `rescue-pr` runs.

`rescue-pr` takes the pull request number. The GitHub `prepare` method with `{"pullRequest": N}` puts the work tree on the branch of that pull request. A turn merges the default branch, resolves the conflicts and fixes the failed CI or the review findings. Then the run pushes, and the points `accept` and `merge` work as in `develop`. After the merge, the run closes the ticket only when the original worker reported `Ticket status: complete`. The README files of the two templates give the details.

### Answer review threads

The template `answer-review` answers the open review threads of one pull request of Cloving that no run owns. Copy it into your private workflow folder with `cloving templates copy answer-review`. The input is `{"pullRequest": N}`.

The GitHub method `review-threads` reads all pages of threads and returns the threads that are not resolved and whose last comment is not by the GitHub account of the operator, and the top-level comments of people since the last commit. The author of the first comment of a thread decides if it is a thread of a bot. Only the comments of bots, of the operator and of people with the association `OWNER`, `MEMBER` or `COLLABORATOR` count. When other comments fill the last 10 comments of a thread, the method reads earlier pages of the thread until it finds a comment that counts. One turn fixes the code with a failing test first, or explains why no change is needed, and ends with one line for each thread: `Thread T1: fixed <short SHA>`, `Thread T1: no change <reason>` or `Thread T1: question <text>`. The run pushes the new commits, and the GitHub method `reply-thread` posts one reply to each thread through the same privacy check as an issue body. A hidden marker in each reply stops a second reply after a restart. A question opens a decision, and the reply has the answer of the person. The point `resolve` selects **Resolve bot threads after a fix** (the default) or **Never resolve**. The run never resolves a thread of a person. After a push, `wait-review` asks for a new Greptile review. The run does not merge.

`patrol` also reads the open pull requests with no active run whose last run did not end `blocked` or `failed`. A pull request with an open thread and no new comment for 5 minutes gets an `answer-review` run. The GitHub method `record-answered` keeps the last comment of each open thread that a run took, so the patrol does not start a second run on the same comments. A thread that a run did not take gets the next run.

### Release a version

The template `release` releases a version of an npm package as a durable workflow. Copy it into your private workflow folder with `cloving templates copy release`. The input is `{"version": "1.7.0", "pullRequests": "641, 643"}`, and `pullRequests` is optional.

The command wait `release-pulls` checks the listed pull requests until all are merged, for at most 7 days. A pull request that closed with no merge, or a pull request that is not merged in time, ends the run `blocked`. Then a turn sets the version in `package.json` and in the lock file, and writes the release notes from the pull requests merged since the last tag. The version pull request goes through `open-pr`, the point `accept` (as in `develop`) and `mergeWhenGreen`. The point `publish` selects **A person approves** (the default), with the decision `Publish v1.7.0?`, or **Publish after the merge**. A denied decision pushes no tag. The operator command `push-tag` pushes the tag `v1.7.0` on the merge commit. The command wait `release-status` checks the tag CI and the package registry until the version is published. A failed tag CI ends the run `blocked` with the CI output. A published version ends the run `handoff_requested` with the promotion `v1.7.0`.

The workflow holds no secret and no publish credential. The CI publish job publishes the package. The README file of the template gives the input and the output of the operator commands `push-tag` and `release-status`.

### Triage new issues

The template `triage-issue` gives each new issue from another person a first verdict. Copy it into your private workflow folder with `cloving templates copy triage-issue`. Its default schedule runs every 30 minutes. A pass reads the operator command `triage-candidates` from `CLOVING_COMMANDS`. The command prints a JSON array such as `[{"number": 639}]`. A candidate is an open issue without the label `cloving: triaged`, opened by an account that is not in the operator list, with no new post for 10 minutes. The template includes the reference script `triage-issue/triage-candidates.mts`, which takes the operator logins as arguments and prints at most four candidates.

The pass hands off one `triage-issue` run with `{"issue": N}` for each candidate, and waits for each run. One turn reads the issue, searches the open and closed issues and the code on the default branch, and ends with one verdict line: `Triage: duplicate #<number>`, `Triage: bug <size>`, `Triage: feature <size>` or `Triage: needs-information`. The size is `small`, `medium` or `large`. The point `post` selects **A person approves** (the default) or **Post at once**. The GitHub method `comment-issue` takes `{"number": N, "body": "<text>"}` and posts the body as one comment with the privacy check of an issue body, so it requires `privateTexts`. The comment ends with a marker of the operation, so a replay finds the comment and does not post again. Then the run adds `cloving: triaged` and the label of the verdict. A denied approval adds only `cloving: triaged`. The workflow never closes an issue and never adds `cloving: ready`. The README file of the template gives the details.

### A standing agent loop

The template `agent-loop` is an example of a standing agent loop. Copy it into your private workflow folder with `cloving templates copy agent-loop`, and copy `develop` into the same folder, because the loop hands tickets off to `develop`. Its default schedule runs every 30 minutes. Each tick reads the operator command `agent-loop-inbox` from `CLOVING_COMMANDS`, and an empty inbox ends the tick with no agent turn. When there are new items, one agent turn reads them with the saved state, which the commands `agent-loop-state-read` and `agent-loop-state-write` keep for the next tick. When the turn asks a question, the tick opens a decision for a person. When the turn names a ticket, the point `act` selects **Ask a person first** (the default) or **Hand off at once**. With the default, one approval shows the ticket, and only an approval starts the `develop` run. The template includes three reference scripts, `agent-loop/agent-loop-inbox.mts`, `agent-loop/agent-loop-state-read.mts` and `agent-loop/agent-loop-state-write.mts`, which keep the inbox and the state in two local JSON files. An inbox item is `{"id": "m1", "text": "..."}`, and the state is `{"handled": ["m1"], "notes": "..."}`. `cloving init` and `cloving templates apply-local` do not copy this template. The README file of the template gives the `CLOVING_COMMANDS` entries and the details.

To go from the first command to a running loop:

1. Run `npx cloving init` in your repository, and finish the setup.
2. Run `cloving templates list`. The list includes `agent-loop`. Run `cloving templates copy agent-loop`, and run `cloving templates copy develop` when `develop` is not in the same folder. The loop hands off `{ "ticket": "627" }`, so `develop` must take a ticket. The local-task path of `npx cloving init` copies a `develop` that takes only a task text (`prompt`). When your copy is that one, move it out of the workflow folder and run `cloving templates copy develop`, which takes a ticket by default. Check that `develop.declaration.json` names `ticket` in `workflow.input.fields`.
3. Choose an inbox file and a state file outside the repository, for example in the state folder of the service. Set `CLOVING_COMMANDS` to the three reference scripts of the copy, with the absolute path of `node`, as the README file of the template shows. Give all three commands the same state file. You can save the value with `cloving config set commands '<json>'`.
4. Run `cloving workflows test agent-loop`.
5. Start the service with `cloving start`. When the service already runs, run `cloving restart`, because a new schedule needs a restart. `cloving status` then shows the line `Schedule agent-loop: every 1800 s, active`.
6. Add an item with a new `id` to the inbox file, a JSON array. To see the tick before the next slot of the schedule, run `cloving schedule run agent-loop`.
7. Run `cloving status`. The tick shows as a run of `agent-loop`, and the watch page shows it too. When the tick opens a question or the approval of a handoff, `cloving questions` prints the command that answers it.

### Audit dependencies

The templates `dependency-audit` and `dependency-ticket` watch the published advisories of the installed npm packages. Copy both into your private workflow folder with `cloving templates copy dependency-audit` and `cloving templates copy dependency-ticket`.

`dependency-audit` runs each day. It reads the operator command `audit-candidates` from `CLOVING_COMMANDS`. The reference script `dependency-audit/audit-candidates.mts` of the copy gets the GitHub CLI configuration folder of a login as its argument, because an operator command gets no GitHub login from the service. It adds a clean detached work tree of the newest default branch, runs `npm ci --ignore-scripts`, `npm audit --json` and `npm ls --all --json` in it, and removes it. It prints a JSON array with at most 10 packages that have a critical or high advisory. Each package has each advisory ID, severity, title, vulnerable range and patched range, and each install path. The script leaves out each advisory that an open issue with the label `cloving: security` names.

A day with no new critical or high advisory ends `completed` with no turn. Else one turn puts the packages into at most 5 groups, reads the release notes from the installed version to the fixed version, lists each breaking change with the code that uses it (`path:line`), and names the exact change: a new pinned version or an `overrides` entry. For each group, the workflow writes a ticket in the form of the repository, with the advisory table, the install paths, the change, the breaking changes, the rule for the pin and its justification, and the acceptance criteria. The critical groups come first. `create-issue` makes one issue for each run, so the audit hands off one `dependency-ticket` run for each ticket. That run creates the issue and adds the label `cloving: security`. The audit changes no dependency. The README files of the two templates give the details.

### Audit the docs

The template `docs-drift` finds the statements of the docs that no longer match the code on the default branch. Copy it into your private workflow folder with `cloving templates copy docs-drift`.

`docs-drift` runs on Mondays at 07:00. Check `timeZone` in the copied declaration, and change it, or set `CLOVING_SCHEDULES`, when it is not your time zone. It reads the operator command `docs-candidates` from `CLOVING_COMMANDS`. The reference script `docs-drift/docs-candidates.mts` of the copy gets the GitHub CLI configuration folder of a login, the record file and the operator list of docs as its arguments, for example `README.md`, `AGENTS.md` and `templates/*/README.md`. It fetches the newest default branch and prints at most 15 docs. Each candidate names the code files that it mentions by path or by a code span, and that changed after the recorded commit of the doc. A doc that the title of an open issue with the label `cloving: docs` names is not a candidate.

One turn works in a clean work tree of the default branch and changes no file. For each candidate, it compares each statement that names code with the code. For each doc that drifted, it writes rows with the doc line, what the doc says, what the code does, the evidence as `path:line` with the commit that changed it, and the steps to fix the row. The workflow drops a row with no `path:line`. It keeps at most 5 docs, the docs with the most rows first, and hands off one `docs-drift` run with `{"text": "<ticket>"}` for each doc, because `create-issue` makes one issue for each run. That run creates the issue in the PRD form and adds the label `cloving: docs`. Then the operator command `docs-drift-record` stores the commit of the audit for each doc with no drift, so the next run lists only the code that changed after it. A run with no drift ends `completed` with no issue. The README file of the template gives the details.

### Plan a goal into tickets

The template `goal-to-tickets` splits a large goal into tickets with dependencies before the queue works on them. Copy it with `cloving templates copy goal-to-tickets`. The input is `{"goal": "<text>"}`, with at most 32768 bytes of input JSON.

A research turn reads the code and writes `cloving-goal-plan.md` with 1 to 12 drafts in the ticket format of [Write a ticket for Cloving](#write-a-ticket-for-cloving). Each draft starts with `# Draft N: <title>`. Its `## Dependencies` section names the drafts that must close first with one line `Needs draft N` each. The workflow checks the plan for a dependency cycle. A cycle sends the plan back to the research turn one time, with the cycle in the prompt. A second cycle ends the run `blocked` with `plan-cycle`. A plan that is not 1 to 12 numbered drafts, or that names a draft that does not exist, ends the run with `invalid-plan`.

The point `review` selects **A review turn corrects the plan** (the default) or **I read the plan**. With the review turn, the workflow checks the corrected plan for a cycle again. With **I read the plan**, one approval decision shows the title and the dependencies of each draft, and then the full plan. A denial posts nothing.

The workflow posts the tickets in dependency order with the GitHub method `create-issue`, so each blocker has its number before the tickets that need it. Each `Needs draft N` becomes `Needs #<number>`, the dependency format of [The ticket command](#the-ticket-command). The privacy check of `create-issue` applies to each ticket, so the post requires `privateTexts`. Each post has its own target, so each issue has its own hidden marker, and a replay does not post an issue again.

The point `next` selects **Put the ready tickets in the queue** (the default), **Hand the first ready ticket to develop** or **Do nothing**. The queue option adds `cloving: ready` to each posted ticket. The queue starts a ticket only when each issue in its `Needs #<number>` lines is closed, so the tickets start in dependency order. The report names the tickets that wait for a blocker. The develop option hands the first ready ticket to `develop`. A ready ticket has no blocker. The workflow does not read the state of an existing issue that a draft names with `Needs #<number>`, so such a ticket is not ready. The declaration has `effectLimit` 32, which is enough for a plan of 12 tickets after one cycle. The README file of the template gives the details.

### Find new checks in reviews

The template `review-checks` turns review findings that come back again and again into tickets for new automatic checks. Copy it into your private workflow folder with `cloving templates copy review-checks`. Its default schedule runs on Mondays at 07:00 in the time zone of your computer.

The pass reads the operator command `review-comments` from `CLOVING_COMMANDS`. The reference script `review-checks/review-comments.mts` of the copy prints JSON with the top-level review comments of the pull requests that merged in the last 7 days, of bots and of people, with the pull request, the path, the line, the text and the link. It also prints the ESLint rules of the commented files with their severity, the check names of the `quality` folder, the open issues with the label `cloving: check`, and the earlier decisions. A week with fewer than 3 comments on 2 pull requests ends `completed` with no turn.

Else one turn reads the facts in a clean work tree of the default branch. It keeps only the comments that a deterministic check can find, groups them by code shape and returns at most 5 suggestions. Each suggestion has a name, the shape, the thread links, the kind (`enable-rule`, `new-rule` or `quality-check`), the rule name, the count of hits on the default branch with the command that counted them, and the scope (`all` or `changed`). The workflow keeps a suggestion only when it has at least 3 known threads on at least 2 pull requests, its rule is not an enabled lint rule or a quality check, no open ticket names it, no earlier decision rejected it, and an earlier `accept` or `defer` decision did not have all its threads. With no suggestion, the run ends `completed` with no question.

One question lists the suggestions. Answer `accept`, `reject` or `defer` for each suggestion, in order. For each accepted suggestion, the pass hands off one `review-checks` run with `{"text": "<ticket>"}`, because `create-issue` makes one issue for each run. That run creates the issue in the ticket form of the repository and adds the label `cloving: check`. The pass waits for each of these runs, and an accept counts only when its run ends with an issue. Then the operator command `review-checks-record` appends each decision as one line to a JSONL file in the runtime directory, and the next pass reads it. The workflow changes no lint or quality setting. The README file of the template gives the details.

### Queue control

The operator selects a queue with `--workflow <id>`. With one queue, the option is optional. With several queues, its absence gives `queue-workflow-required`. Each command uses the service protocol, and `--json` prints one JSON object.

- `cloving queue [--workflow <id>] [--json]` shows the state of the queue: `running`, `stopped`, `draining` or `drained`. It also shows the busy lanes, the failed runs in a row and, for a stopped queue, the reason. `cloving status` and the watch page show the same state.
- `cloving queue resume [--workflow <id>] [--command-id <id>] [--json]` sets the failure count to 0 and ends a stop or a drain. The next queue check can start a ready ticket. No restart is necessary.
- `cloving queue lanes <n> --workflow <id> [--command-id <id>] [--json]` sets `queues.<workflow>.lanes` in the private settings file and applies it through live reload with no restart. The count is a whole number from 1 to 16. The request uses the current lane count as `expectedLanes`; a stale count gets `queue-lanes-changed`. Private queue fields override the same project fields; other project queue fields and workflows stay in effect. The private queues field takes precedence over `CLOVING_QUEUE_LANES` after a restart. `CLOVING_QUEUES` from the environment or a retained start override refuses the edit before saving. Fewer lanes stop new starts and keep the runs in work. A reduction lowers an explicit working cap when necessary in the same atomic settings write; a lower working cap is preserved on increase, and an implicit cap keeps following the total. A refused reload reports the setting as saved but unapplied and keeps the running limits. Success requires reading back the effective running limit.
- `cloving queue drain [--workflow <id>] [--command-id <id>] [--json]` makes the queue start no new run. The runs in work continue to their end. Without `--workflow`, the drain waits for a repository gap: all workflows have ended, no turn is open and no queue submission is pending. With `--workflow`, the drain waits only for the runs of that queue. At that boundary, its journal records the drain time, the service log shows `Queue drained` one time, and the state changes to `drained`.

A workflow-local drain lets other queues continue. A repository restart still requires a gap across all workflows. On the watch page, the header control of a repository with one queue sends an unqualified drain, and the **Drain** of a queue card sends a workflow-local drain. The drain and its scope stay in place after a restart. Existing drains without a scope keep the repository gap contract. An unqualified drain also widens an existing workflow-local drain and waits for a repository gap again. A workflow-local request cannot narrow an existing repository drain. `cloving queue resume`, `cloving restart --resume-queue` or `cloving start --reset-queue` ends the drain. A drain does not stop manual runs. A manual run in that queue after the drain time shows `draining` until the run ends.

For compatibility, `status --json` omits `queue` for a legacy declaration with no queue admission. An admitted queue without a polling loop keeps its lane fields without a synthetic `off` state. An explicit `queues.<workflow>.state: "off"` remains visible as `off`. The additive `queues` list includes inactive declarations and their reasons. `queue --workflow <id>` selects that detailed view; unqualified `queue` keeps the legacy view. An explicit workflow-local drain adds `drain.scope: "workflow"`.

With no `--command-id`, the command makes an ID. The text output prints it on standard error, and the JSON result includes it as `commandId`. The queue journal keeps the newest 32 command IDs across restarts. A repeated command with a kept ID does not apply the command again, and the reply shows the current queue state with `replayed: true`. A different command or drain scope with a kept ID gets `conflicting-command`. The queue applies a command with an older ID as a new command.

A queue that stopped on an error shows the error as the reason and refuses commands until a restart. An invalid queue journal and a queue command that the journal cannot save are two examples of these errors.

At the confidence score 5/5, the worker runs the local merge check and waits for CI of the exact head it will merge, including an updated head pushed after merging the default branch. When CI passes, it merges the pull request with a merge commit, with no human approval. Then it removes the remote branch, the work tree and the local branch. With a lower score, the Claude worker gets the summary and the findings of the review for one more round. After three such rounds, or after 60 minutes with no review, the run stops and the pull request stays open.

Set `CLOVING_REQUIRED_CHECKS` to a JSON list of check run names, such as `["quality", "quality_linux"]`, to require those checks. Without the setting, all GitHub Actions checks on the head commit are required. The newest run of each name decides; `success`, `neutral` and `skipped` pass. With no setting and no Actions checks after a 60-second grace period, a repository without CI can merge. A configured missing check keeps waiting. CI is polled every 30 seconds with a separate 90-minute limit. A timeout returns `ci-pending` and blocks without a fix round.

When a GitHub Actions check fails in its first workflow attempt, Cloving requests one rerun of the failed jobs and keeps waiting within the same 90-minute CI limit. The operation journal retains the request before sending it, the first failure output and the original deadline, so a daemon restart cannot request another rerun. Status and watch show “CI rerun after a failed check”. A failed rerun request reports a transient GitHub error.

A second failure returns `ci-failed` with the outputs of both attempts, including failed check names, failed steps and failed log tails, with private texts hidden and at most 6,000 characters in total. Checks outside GitHub Actions or without an Actions run link retain the immediate failure behavior. The failure starts a worker fix round that must repair CI, including failures the pull request did not cause, and commit the fix. The new commit receives a new Greptile review and CI gate. Review, local check, conflict and CI repairs share the existing limit of three fix rounds.

#### The GitHub merge queue

Set `merge.mode` to `"queue"`, or `CLOVING_MERGE_MODE=queue`, to merge through the GitHub merge queue. The default `"direct"` keeps the flow above. In queue mode, the merge step does these steps in the merge turn of the repository:

1. It merges the newest default branch into a local copy of the head and runs `checks.beforeMerge` on that copy. It does not push the merged head, because a push starts a new CI run of the pull request.
2. It waits for the required checks of the pull request head. After a conflict repair, this is the new head.
3. It adds the pull request to the queue with the GraphQL mutation `enqueuePullRequest`, with `expectedHeadOid` set to the reviewed head.

Then the step leaves the merge turn, so the next merge step of the repository can start. The step reads the pull request every 30 seconds. `cloving status` shows the reason `github-merge-queued` with a text such as `In the merge queue, position 2. Queue state: AWAITING_CHECKS.` The step gives one of these results:

- GitHub merges the pull request. The result is a merge with the merge commit of GitHub.
- The pull request leaves the queue with no merge, and it now conflicts with the newest default branch. The result is `merge-conflict` with the conflict output, for the usual conflict repair.
- The pull request leaves the queue with no merge and no conflict. The result is `ci-failed` with the failed checks of its latest merge group run. Cloving uses only the merge group runs that GitHub started after it added the pull request to the queue. GitHub gives that time in the `enqueuedAt` field of the queue entry. If Cloving finds no failed check of such a run, the result is `merge-queue-removed`.
- The pull request stays in the queue for 3 hours. The step removes it with `dequeuePullRequest`, and the result is `merge-queue-timeout`. The 3 hours start at the `enqueuedAt` time of the queue entry. Thus a restart of the daemon does not start the 3 hours again. A step that finds the pull request already in the queue uses the same time.

The develop workflow blocks on `merge-queue-removed` and on `merge-queue-timeout` without a fix round.

Queue mode needs the merge queue rule in the ruleset of the default branch. Use the merge method `merge`. The CI workflow must also run for the `merge_group` event and report the required checks there, because GitHub merges a pull request only after its required checks pass on its merge group. The CI of this repository runs the jobs of `quality` and `quality_linux` for merge groups. The coverage job runs only for pull requests. The planned rule of this repository has a build concurrency of 3, a group size of 1, all checks green and a check timeout of 60 minutes.

The watch board preserves the displays of historical pull-request runs, including blocked runs in `Stopped`. A validated local merge report shows `PR merged · #N`. A later completed run for the same established GitHub issue must have its own validated merge report to show `Ticket completed by later run`. The original and later run have separate links. Either local proof prevents a GitHub read. These marks preserve the recorded run outcome.

Otherwise, the board reads the recorded pull request with `CLOVING_GH_COMMAND` (default `gh`). It validates the PR and issue identities against the configured repository's local origin. The first queued or active read shows `Checking PR`. A confirmed merge shows `PR merged · #N`; a failed read shows `PR status unavailable`. An unmerged PR shows `Needs attention`. A separate `Stale` mark appears when the last successful unmerged observation is older than 120 seconds, including after a failed refresh. A successful refresh resets its age. Confirmed merges never become stale.

Reads run in the background, one at a time, with a five-second limit. Board loads can refresh unresolved PRs at least 60 seconds after the previous attempt started. Confirmed merges remain cached until the watch process stops. A later normal page load shows each result.

Before a push, the GitHub worker reads the lines that the change adds, the names of added and renamed files, and the commit messages of the branch. The worker does not push the change when this text has the path of the home folder. The check does not read context lines and removed lines, so a private text that the default branch already has does not stop a change near it. `CLOVING_PRIVATE_TEXTS` (a JSON list of texts) adds more texts to refuse, with no difference between capital and small letters. `CLOVING_CHECK_COMMAND` (a JSON list of texts) names a check that must pass in the work tree before a merge. `CLOVING_GH_COMMAND` replaces the `gh` command. The worker uses the `gh` login and the git credentials of the current user.

The GitHub worker tries a git call to the remote (`fetch`, `push` or `ls-remote`) again after a short failure. A short failure has one of these texts in the git output: `Could not read from remote repository`, `Permission denied (publickey)`, `Connection reset`, `Connection timed out`, `Could not resolve host`, `The remote end hung up unexpectedly`, `early EOF`, or an HTTP 5xx status. Output with `does not appear to be a git repository` fails at once. The waits before the three retries are 5, 15 and 45 seconds.

During a wait, `cloving status` shows the reason `git-network-retry` with a text such as `git fetch failed, retry 2 of 3.` and the time of the next attempt. If the fourth attempt also fails, the operation fails with `git-network-failed`, and its private journal keeps the last git output. Local git calls, for example `merge`, `status` and `rev-parse`, do not try again.

### Restart

`cloving restart` restarts the service that `cloving start` runs. The new start reads the settings files and the product files again. The start program of `cloving start` replaces itself in the same terminal, so one service runs at a time. Use one command for each case:

```sh
cloving restart
cloving restart --update
cloving restart --at gap
cloving restart --at now
```

- `cloving restart` restarts the service at once when each open turn and each open command effect can keep running through the restart. This is `--at keep`, the default. The restart waits while a turn or a command effect that cannot keep running, or a queue submission, is open. Other runs do not hold the restart, for example a run that waits for a decision, a sleep or a check. The self-update uses the same rule.
- `cloving restart --update` waits in the same way, stops the service, updates the product checkout and starts the service on the new commit. Each turn that keeps running goes on with the workflow bundle that its run pinned.
- `cloving restart --at gap` waits for the next gap, as before. A gap has no run of any workflow that has not ended, no open turn and no pending queue submission. An unqualified queue drain waits for this gap. A drain with `--workflow <id>` waits only for the runs of that queue.
- `cloving restart --at now` stops the service at once. Each turn that can keep running keeps running, and the new service connects to it again (see below). A Claude or Codex turn that does not keep running resumes its session after the start, as after Control-C. A turn that waits for a retry keeps its wait (see below). The reply lists the runs with a turn that cannot go on: a turn of a text harness, or a turn that does not keep running and has no recorded session. `--json` shows them in `restart.unresumableRuns`.

These kinds of turns keep running through a restart:

- A Claude turn.
- A turn of the Codex, Gemini, Cursor, OpenCode, Grok and Pi harnesses.
- A turn of a shell harness (`kind: "shell"`).
- A turn of the `host`, `seatbelt` and `container` runners.

A small start program starts the turn in its own process group and session. The turn writes its output to a file and its errors to `turn.stderr.log` in the journal folder, with no pipe to the service. When the turn ends, the start program writes the exit code and the end time to `turn.exit.json`. `started.json` records the process ID of the start program, the start time of the process and a turn marker. The restart and the self-update stop the service with the signal `SIGUSR2`, and the service then does not stop these turns and their tool processes. A stop with Control-C or `SIGTERM` stops each turn, as before.

- A Claude or Grok turn writes its output directly to `turn.jsonl`.
- A Codex, Gemini, Cursor, OpenCode or Pi turn writes its output to `turn.harness.jsonl`. The service reads this file, translates each line to the transcript format, and writes the lines to `turn.jsonl`. At the end, it reads `turn.stderr.log` and writes the result line. After a restart, the new service reads `turn.harness.jsonl` again from the start of the attempt and writes only the lines that `turn.jsonl` does not have yet.
- A shell turn starts its login shell under the start program, so the shell and the harness are in the process group of the turn.
- A `seatbelt` turn starts the sandbox runtime under the start program, so the sandbox runtime is the root of the turn processes in the process group. The deny and read-only rules of the runner do not change.
- A `container` turn starts the container engine command under the start program, so the container keeps running while no service runs. `started.json` records the runner folder and the container name. The service that sees the end of the turn removes the runner folder and the container, also when it is the new service. The service finds a runner refusal (`runner-git-readonly`) in `turn.stderr.log`.

After the start, the new service finds each turn that has a start record and no result:

- When the same process still runs, with the same process ID, start time and turn marker, the service reads `turn.jsonl` from the start of the attempt, follows the new lines and waits for the exit file.
- When the process ended during the restart, the service reads the rest of the output and the exit file, and ends the turn normally.
- When the process is gone and left no exit file, for example after a crash or a reboot, the service resumes the session, as before.
- When the service cannot use the turn, for example because its profile is gone or its harness changed, it stops the process group of the turn, waits for its end, and then records the failure.

The service never connects to a process with a different start time or turn marker, and never sends it a signal, also when the system gives its process ID to a new process. When the service cannot read the identity of a process that still runs, for example because `ps` fails, it does not end the turn and sends no signal. It keeps a stop request, reads the identity again at each check, and sends the signal when the identity matches. The cost, the budget and the steer notes of the turn go on through the restart, and the transcript shows each line one time. A turn of a text harness (a harness with `turn` and no stream output) still stops at a restart. A restart with `--at keep` waits until it ends.

A turn that waits for a retry keeps its wait through a restart. A Claude turn waits after a capacity refusal or a network failure. A Codex turn waits only after a capacity refusal. No process of the turn runs during the wait. `started.json` records the number of the attempt that ended, the start of the wait in `waitingAt` and the length of the wait in `waitMilliseconds`. The restart does not wait for such a turn. After the start, the new service reads this record and waits for the time that remains: `waitingAt` plus `waitMilliseconds` minus the current time. When the wait ended while no service ran, the next attempt starts at once after the start.

The next attempt gets the next attempt number, and the attempt records, the wait lengths and the retry limit do not change. After a stop with no result record, for example a crash, the new service does not continue the wait, and the turn ends with `claude-turn-interrupted`, as before. Before the new service continues the wait, it removes the result record of the old service. Thus a crash during the continued wait also ends the turn with `claude-turn-interrupted`. A drop during the wait stops the turn with no next attempt. `cloving status <run-id>` shows each such turn in a line, for example `Worker turn <operation> waits for a retry: attempt 2 starts at <time>, 135 s left`, and `--json` shows the turns in `turnWaits` with `remainingMilliseconds`. The watch page shows the wait and the time that remains in the banner and in the agent turn of the run page, also after the restart.

A command effect keeps running through a restart in the same way. The same start program starts the command in its own process group and session. The command reads its input from a file and writes its output to `command.stdout` and its errors to `command.stderr.log` in the folder of the command, with no pipe to the service. The start program also applies the time limit and the output limits of the command, also while no service runs. It writes the exit code, the end time and, after a limit stop, the reason to `command.exit.json`. Then it stops each process that the command left in its process group, so that no background process writes without a limit. `launch.json` in the same folder records the process ID, the start time of the process and the marker. After the start, the new service connects again to each command that still runs and reports its result one time. A command that ended during the restart ends with its result. The service compares the end time of the command, not the time of the new start, with the deadline of the command. A command whose process is gone with no exit file ends with `command-interrupted`, as before. The time limit of the command counts from its first start. A stop of a command that the new service connected to ends only when the process of the command is gone. Until `launch.json` exists, a restart with `--at keep` waits for the command.

The service writes the marker to `launch-marker.json` in the journal folder of the turn or the command before it starts the start program. The service records the process identity only after the start, when `ps` reads it. When the service stops between the start and that record, for example after a crash, the new service searches for the marker. It reads the command lines of the processes of the same user. It accepts only a process that started after the recorded start of the turn or the command.

- Exactly one match: the service records the identity of the process and connects to it, as above. A turn does not resume.
- No match: a turn with a completed launch reads its saved output and exit result. The exit record must have the same marker, a valid process identity and start and end times for this launch. Its process ID must no longer exist. A missing or invalid record uses session recovery, as before. A command ends with `command-interrupted`.
- More than one match: the service stops each matched process and records the turn or the command as interrupted.
- A failed search: the service does not end the turn or the command and sends no signal. The effect stays in recovery, and the service searches again at the next recovery check.

The service calculates the start time of a process from the elapsed time that `ps` shows. The start time that `ps` shows is a local time with no UTC offset, and at the end of daylight saving time the same local time occurs two times. `ps` gives the elapsed time in whole seconds. Thus the calculated start time can be up to one second before the real start, and the service accepts a start time up to one second before the recorded start.

Before the new service connects to or resumes a turn, it holds each match of each turn with a marker and no launch record as an active turn. Thus the cleanup of another turn in the same work tree does not stop the match.

`--within <duration>` limits the wait, for example `--within 30m` or `--within 6h`. A duration is a whole number with `s`, `m` or `h`, up to `720h`. The default is `12h`. At the deadline, the service cancels the restart, the queue hold ends, and the command prints `restart-deadline` with the work that held the restart, for example the runs that were active. `--cancel` cancels a pending restart. When the restart already started, the cancel prints `Restart: started, cannot cancel`, and the restart continues.

The restart does these steps in this order:

1. After each passed build, the restart writes the record `dist/.restart-build`. When this record is missing or older than the sources of the commit, the restart runs `npm run build` while the old service runs. When the build fails, the command prints `restart-build-failed` with the output. Nothing starts, and the old service keeps running. A failed build writes no record, so the next restart builds again, also when the failed build wrote new files into `dist`.
2. The restart stops the watch server and the phone relay, and waits up to 60 seconds for them to end. When a child process still runs after 60 seconds, the command prints `restart-children-alive` with the process ID and the name of each child. The old service keeps running, and the watch server starts again.
3. The restart checks the work again. Work can start while the build runs or while the watch server stops, for example a turn of a text harness after the end of a Claude turn. When a turn or a command effect that cannot keep running, or a queue submission, is open now, the restart does not stop the service. The request goes back to pending, the watch server and the phone relay start again, and the restart waits as before. The output of `cloving start` shows `Restart waits: work started before the stop.` and the open work.
4. The restart stops the service. The service stops each turn and each command effect that cannot keep running. A turn and a command effect with a launch record keep running. A command effect whose start is in progress at the stop also starts and keeps running.
5. With `--update`, the update starts after the stop:
   - When the checkout has local changes, the update does not run. The command prints `Update skipped: the checkout has local changes.` and the changed files, and the restart goes on with the current commit.
   - The update fetches the default branch and needs a fast-forward. It runs `npm ci --ignore-scripts` when `package-lock.json` changed, and then `npm run build`.
   - When a step fails, the update runs `git reset --keep` to the old commit, runs `npm ci --ignore-scripts` again when the lock file changed, and builds again. The service starts on the old commit. The command prints `restart-update-failed` with the step and the end of its output, and exits with status 1. The restart removes the build record, so the next restart builds again.
6. The start program replaces itself with `process.execve`: the same entry, the same process ID, the same terminal and the chosen settings. It starts the service again.

After the start, the command waits up to 180 seconds for a status answer. The wait does not count the time of the stop and the update while the `cloving start` program that claimed the restart still runs. When that program ends during the restart, the wait counts again. Then it prints the old commit, the new commit, the start time, the lanes of the queue, and each workflow with its admission result, for example `Workflow develop: admitted` or `Workflow draft.ts: refused: compile-failed`. Before the report, the command waits until the new service has connected again to each turn that kept running, up to the same 180 seconds. The report then lists the runs of these turns in `Turns connected again: <runs>`, the runs of the turns that resumed their session instead in `Turns resumed: <runs>`, the runs of the turns that continue their retry wait in `Turns that wait for a retry: <runs>`, and the runs of the command effects that the new service connected to in `Commands connected again: <runs>`. `--json` shows them in `turns`, and `cloving status --json` shows them in `turnRecovery` with its `state` (`recovering` or `done`), `connected`, `resumed`, `waiting` and `commands`. When the new service refuses the queue workflow or a scheduled workflow of the old service, the command prints `restart-workflow-refused` with the refusal codes and exits with status 1. When no status answer comes, the command prints `restart-start-unanswered` and exits with status 1. `--json` shows the report in `lanes`, `workflows`, `workflowRefusals` and `update`, and each failure in `code`, `step` and `output`. `cloving status --json` shows the newest restart failure in `restartFailure` until the next restart request. The service refuses `--update` with `update-unavailable` when the product is not the top folder of a git checkout.

While a workspace runs, `cloving restart` with no `--repository` restarts all repositories of the workspace at once, and each repository keeps its turns running, as a restart of one repository does. With `--at gap`, it restarts them at a common gap. The command sends the request to the workspace supervisor. With `--at gap`, the supervisor holds the queue runs of all repositories, and it checks every 2 seconds until no queue keeps a workspace permit and no repository has a run that has not ended, an open turn or a pending queue submission. A repository that does not answer is not at a gap. Then it sends the restart, with the command ID of the request, to each repository at once and waits for the new start of each service. The command prints the new start time of each repository. When a repository does not restart, the command gives `workspace-restart-failed` with the name and a code for each such repository: the refusal code of the request, the code of a failed build or stop (for example `restart-build-failed`), `restart-cancelled` when another command cancels the restart of that repository, `outcome-unknown` when the repository gives no answer to the restart request in 180 seconds, `restart-start-unanswered` when the new service gives no status answer in 180 seconds, or `restart-workflow-refused` with the refused workflows when the new service refuses a queue or scheduled workflow that ran before the restart. The hold of the queue runs ends when the workspace restart ends. `--at now` does not wait for the gap. `--resume-queue` and `--settings files` apply to each repository. A workspace restart has no `--update`, `--cancel`, `--within` or `--set`; it gives `workspace-restart-option`. Use `--repository <name>` to restart one repository. A second workspace restart with another command ID gives `workspace-restart-pending` while the first one waits.

The update and the self-update do not run at the same time. When `cloving start` stops during the update, the update stops its command and puts the checkout back on the old commit. It does not install or build again. The output of `cloving start` shows the failed step and the commands to run before the next start. When `cloving start` stops while the restart stops the service, the service stays stopped and does not start again.

While a restart waits, the queue admits no new run. `cloving status` and the watch page show `Restart pending: 2 runs active`. The reply to the request holds the commit and the start time of the service that accepted it. The command waits for a service with a different start time. Control-C stops the wait, and the restart stays pending. When another command cancels the restart, the wait ends with `restart-cancelled` and exit status 1. When the connection ends before the reply, the command prints `outcome-unknown`. Then check `cloving status` before you send the request again. `cloving status --json` shows `serviceCommit`, `serviceStartedAt` and `restart`. The commit is `null` when the product is not the top folder of a git checkout.

The restart keeps the drain and failure count of each queue. `cloving restart --resume-queue` clears every queue drain at the new start and keeps each failure count. `cloving start --reset-queue` clears every queue drain and failure count. By default, the new start keeps the environment of `cloving start`, so an environment value still hides a file value. `cloving restart --settings files` starts the new service without each `CLOVING_*` variable that a settings file can set, so the files and the defaults decide. Later restarts of the same `cloving start`, for example a self-update, keep this smaller environment. Variables that only the environment can set, such as `CLOVING_RUNTIME_DIR`, stay.

`cloving restart --set <key>=<value>` changes one start setting at the restart. The key is a settings file key that has a `CLOVING_*` variable, for example `queue.lanes` for `CLOVING_QUEUE_LANES`. The command checks each value as `cloving config set` does. The new start gets the variable with the value in the form that a settings file gives, and the other variables of the start environment stay. `--set harness.command=<list>` sets the command variable of the worker that the service runs, for example `CLOVING_CODEX_COMMAND` for `codex`, or of the worker of `--set harness.name`. Give `--set` one time for each key:

```sh
cloving restart --set queue.lanes=8
cloving restart --settings files --set queue.lanes=8 --set merge.mode=queue
```

With `--settings files`, the restart first removes the file variables and then adds the `--set` values. Later restarts of the same `cloving start` keep the new values. An unknown key, a key with no variable or an invalid value refuses the restart with `invalid-restart-setting` and the key, before any stop, and the service keeps running. `cloving status --json` shows the names of these variables for a pending restart in `restart.variables`, and no value. A key that occurs two times gives `repeated-option`. The restart does not change the settings files, so a new `cloving start` does not keep the value.

To move the start variables into the private settings file, write each value with `cloving config set`, and then restart from the files:

```sh
cloving config set commands "$CLOVING_COMMANDS"
cloving config set commandSeconds "$CLOVING_COMMAND_SECONDS"
cloving config set schedules "$CLOVING_SCHEDULES"
cloving config set queue.lanes "$CLOVING_QUEUE_LANES"
cloving restart --settings files
```

`commands`, `commandSeconds` and `schedules` belong only in the private file. They get the same checks as `CLOVING_COMMANDS`, `CLOVING_COMMAND_SECONDS` and `CLOVING_SCHEDULES`. The environment still wins, and `cloving status --json` shows the source of each field in `settingSources`. After the move, remove the variables from the start file of `cloving start`.

## Continuous process

In a continuous process, Cloving develops one ticket after the next with `develop`. Keep the workflow outside this public repository. In a private repository, run `cloving templates copy develop`. From the Cloving repository, set `cloving config set workflows.folder "$WORKFLOW_FOLDER"`, where `WORKFLOW_FOLDER` is the absolute folder containing that copy, and restart the service. The queue selects tickets through `developFeed`, which checks ticket dependencies. The setting stays in the operator’s private settings file. Do not commit a workflow copy here.

The unmodified template takes a ticket, selects from the feed queue (`"queue": { "everySeconds": 120, "lanes": 1, "feed": "developFeed" }`), accepts Greptile at 5/5, lets Cloving merge after the checks, and returns partial tickets to the queue. Configure `tickets.command` in the operator’s settings for manual `--ticket` runs. The feed queue needs no next or ready command. The queue then starts with the service; set `queues.develop` to change its interval or its lanes. The queue starts only the declared queue workflow, `develop`. The other options of the `accept` point are a person, one review turn, or a panel of two or three review turns and one synthesizer turn. Each turn of the panel uses its own profile and harness. The template README tells how to set up these profiles.

Use one terminal session for the service that stays open, for example a `tmux` session. Do these steps for each issue:

1. Write a small issue: one behavior, clear criteria that a test can check, and the first tests. The prompt "Write a ticket for Cloving" helps.
2. Run it: `cloving run develop --ticket ISSUE_NUMBER`.
3. Follow the run on the watch page, or with `cloving status RUN_ID` and `cloving events RUN_ID --follow`.
4. Check the merge. The run completes when the GitHub worker merges the pull request. The watch page shows the number of the pull request of the run (`PR_NUMBER`). It is also `pullRequest.number` of the run in `http://127.0.0.1:3663/data.json`. The pull request number and the issue number are different.
   - Make sure that the pull request is merged: `gh pr view PR_NUMBER --json state,mergedAt`.
   - Check the ticket status and issue: `gh issue view ISSUE_NUMBER --json state,body,labels`. Complete work closes the issue; partial work stays open and requeues until the third partial run blocks it.
5. Update the local `main`: `git switch main`, then `git pull --ff-only`.
6. When the repository is the Cloving checkout itself, also restart the service, so that it runs the new code. Run `cloving restart --update`. The restart waits for the next gap, updates and builds the checkout, and then restarts.
7. Go to the next issue.

When a run stops and the pull request stays open, read the review. Fix the work yourself, or write a smaller issue.

Know these limits before you start:

- The cost limit of each Claude turn is 5 USD. A run of `develop` can have up to six rounds, and each round has one Claude turn. An interrupted turn runs again once. `CLOVING_CLAUDE_COMMAND` changes the command and its limit.
- The text of a pull request is public in a public repository. The worker gets an instruction to write no local file path in a file or in a commit message.
- `CLOVING_PRIVATE_TEXTS` adds texts that the GitHub worker refuses to push, for example the names of private projects. The path of the home folder is always refused.
- The default develop workflow runs `checks.beforeMerge` before merging. With no configured command, it stops with `check-not-configured` and leaves the pull request open. This repository commits `["npm", "run", "check:quality"]` as that command and requires the CI checks `quality` and `quality_linux` in `.cloving/config.json`. An environment or private-file override takes precedence.

## Prompts for a coding agent

Copy a prompt, replace the words in capital letters, and give it to a coding agent.

### Set up a repository

Run `cloving init` in the repository and select your agent harness. The agent runs `cloving init-prompt` to get repository facts and the setup instructions, then guides you through the remaining steps.

### Run a continuous process

```text
Run a continuous process with Cloving and develop in my repository REPOSITORY_PATH. The Cloving service runs in the terminal session SESSION_NAME. Do the issues ISSUE_LIST one at a time, in this order.

For each issue:
1. Read the issue. Do not change it.
2. Run: cloving run develop --ticket ISSUE_NUMBER
   ISSUE_NUMBER is the number of the issue. Record the run ID.
3. Follow the run with "cloving status RUN_ID" and "cloving events RUN_ID --follow".
4. When the run completes, get the number of its pull request (PR_NUMBER). It is pullRequest.number of the run in http://127.0.0.1:3663/data.json, and the watch page shows it too. Then:
   - Make sure that the pull request is merged: gh pr view PR_NUMBER --json state,mergedAt
   - Check the issue state, remaining work and queue labels: gh issue view ISSUE_NUMBER --json state,body,labels
5. Update the local main branch: git switch main, then git pull --ff-only
6. If the repository is the Cloving checkout itself, restart the service in its terminal session, so that it runs the new code. Stop it with Control-C, then start it again with the same settings.
7. Run the checks of the repository on the new main branch.
8. Add a record of the run to RECORD_FILE, outside the repository: the issue, the run ID, the pull request, the merge commit, the number of rounds and the result of the checks.
9. Go to the next issue.

Stop and ask me when:
- an issue is not small, or has no criteria that a test can check;
- a run stops, or its pull request stays open;
- the checks fail on the main branch after a merge;
- a step needs a change of the settings or of the credentials, or work in a different repository;
- a step needs a force push, a change of the history, or a publication.

Do not merge a pull request yourself. Do not approve or deny for me.
```

### Write a ticket for Cloving

```text
Help me write a ticket for Cloving. A Claude Code worker gets the full text of the ticket and no other context. Ask me questions until each part is clear. Then write the ticket in Markdown with these parts:

# TITLE
  One line. For develop, it becomes the title of the pull request.
GitHub issue: OWNER/REPOSITORY#NUMBER
  Only for develop. The pull request references this issue; complete work closes it after the merge.
## Problem
  What is wrong now, with facts.
## Desired outcome
  What is true when the work is done.
## Concrete scenario
  One example from the start to the end, with real values.
## Scope
  The changes, with the names of the files, commands and functions that you know.
## Non-goals
  What the work must not change.
## Acceptance criteria
  A numbered list. A test can check each criterion.
## First tests
  The first tests to write. Each test fails before the change.
## Dependencies
  Only when other tickets must close first. One line "Needs #NUMBER" for each of these tickets.

Rules:
- One ticket has one behavior. If the work needs more than one pull request, split the ticket.
- Write no secret, no private data and no local file path. For develop, the ticket text and the branch become public.
- Use one term for one thing.
```

## Develop a workflow

`cloving start` loads workflows from two folders:

- The repository `.cloving/workflows/` folder.
- The user `cloving/workflows/` folder under an absolute `XDG_CONFIG_HOME`, otherwise under `~/.config`. An unset or relative `XDG_CONFIG_HOME` uses that default.

The private setting `workflows.folder` replaces the user folder with an absolute folder path, for example a private git repository of your own workflows. Set it with `cloving config set workflows.folder <path>`. Cloving reads the folder where it is. The folder itself must not be a symbolic link; a link in the path above it is allowed. `cloving workflows list` shows its workflows with the scope `user`.

A workflow is a TypeScript file in the form of `templates/develop/develop.ts`:

- An exported async function with the directive `"use workflow"` as its first statement. The directive needs the compiler of the Workflow SDK, not only TypeScript.
- The only argument is the input of the run. The declared resolver provides `cycleId`, `repository` and the submitted fields under `input`; a ticket field becomes `{ id, text }`. With `waitForDecision`, the decision returns to the same call.
- The step helpers come from the subpaths of `cloving/workflows`: `protectedEffect` from `cloving/workflows/steps/protected-effect`, `waitForDecision` from `cloving/workflows/steps/wait-for-decision`, `loadCycle` from `cloving/workflows/steps/load-cycle`, `handoff` from `cloving/workflows/steps/handoff`, `continueRun` from `cloving/workflows/steps/continue-run`, `waitForRun` from `cloving/workflows/steps/wait-for-run` and `runCommand` from `cloving/workflows/steps/run-command`. The type `CycleOutcome` comes from `cloving/workflows`. An import of `cloving/workflows` starts no service.
- `protectedEffect` asks the daemon for one effect of a capability, for example a Claude turn. `waitForDecision` opens a decision for a person and waits for the result.
- The function returns a `CycleOutcome`: `waiting_for_decision`, `handoff_requested` or `blocked`.

For `handoff_requested`, the daemon retains the workflow's `promotionId` in the completion event. An optional bounded `reason` records a handoff refusal while preserving the promotion. `cloving status <runId>` shows the promotion as `Promotion:` and the reason beside the outcome; JSON status includes `run.outcome.promotionId` and `run.outcome.reason`. Watch retains the promotion in the run model and completed-run details. This identifier is an opaque reference and grants no authority.

```ts
import type { CycleOutcome } from "cloving/workflows";
import { waitForDecision } from "cloving/workflows/steps/wait-for-decision";
import { protectedEffect } from "cloving/workflows/steps/protected-effect";

export async function developTicket(input: {
  readonly cycleId: string;
  readonly input: {
    readonly ticket: { readonly id: string; readonly text: string };
  };
}): Promise<CycleOutcome> {
  "use workflow";
  const turn = await protectedEffect({
    scope: { phase: "implement", operation: "claude-turn", round: 1 },
    capability: "claude",
    method: "run-turn",
    target: input.cycleId,
    payload: input.input.ticket.text,
    units: 1,
  });
  if (turn.kind !== "completed")
    return {
      kind: "blocked",
      cycleId: input.cycleId,
      reason: "The Claude turn did not complete.",
      evidenceId: "claude-turn",
    };
  const decision = await waitForDecision({
    gateId: "review-1",
    kind: "approval",
    prompt: "Review the work of the Claude worker.",
  });
  if (decision.decision !== "approved")
    return {
      kind: "blocked",
      cycleId: input.cycleId,
      reason: "The operator did not approve the work.",
      evidenceId: "review-1",
    };
  return {
    kind: "handoff_requested",
    cycleId: input.cycleId,
    promotionId: `cloving-${input.cycleId}`,
  };
}
```

In this example, an approval completes the run and a denial ends it. A copy of `templates/develop/develop.ts` configured for person review and local-branch delivery also supports repair rounds after a denial with feedback.

A workflow can also wait for a decision without requesting an effect:

```ts
import { waitForDecision } from "cloving/workflows/steps/wait-for-decision";

export async function review(input: { cycleId: string }) {
  "use workflow";
  const decision = await waitForDecision({
    gateId: "review-1",
    kind: "approval",
    prompt: "Approve this change?",
  });
  return {
    kind: "handoff_requested",
    cycleId: input.cycleId,
    promotionId: decision.decision,
  };
}
```

`waitForDecision` accepts `{ gateId, kind, prompt, expiresAt? }` and returns `{ decision, answer }`. The decision is `approved`, `denied`, `answered` or `expired`. An optional `expiresAt` resumes the wait with `expired` and `answer: null`. The SDK hook survives daemon restarts and replay. Gate IDs belong to a run, so different runs can use the same gate ID. The existing questions, decision commands and binding values apply; dropping the run cancels the wait. `waitForDecision` is also exported by `cloving/workflows`.

Use `sleep({ seconds })` inside a workflow to pause between short outside-state checks. Whole seconds from 1 through 86400 are accepted; other requests reject with `invalid-sleep-seconds` before any wait. Import it from `cloving/workflows` or `cloving/workflows/steps/sleep`. It uses the SDK workflow timer and consumes no protected effect units or slots.

For example, configure an operator-supplied `approval-status` command to make one read, print `{"ready":false}` or `{"ready":true}`, and exit. Cloving does not ship this command. Set `CLOVING_COMMAND_SECONDS=10` to bound each command; this setting applies to all configured commands. The following candidate declaration permits at most 30 command units:

```json
{
  "workflow": {
    "workflowId": "approval",
    "effectLimit": 30,
    "capabilities": ["command"],
    "commands": ["approval-status"],
    "input": {
      "maximumBytes": 1024,
      "fields": {
        "request": {
          "type": "string"
        }
      }
    }
  },
  "methods": {
    "command": ["run:approval-status"]
  }
}
```

The workflow checks immediately, then sleeps 60 seconds only between pending checks, with at most 30 checks and 29 sleeps:

```ts
import { runCommand, sleep } from "cloving/workflows";

export async function approval(input: {
  cycleId: string;
  input: { request: string };
}) {
  "use workflow";
  for (let round = 1; round <= 30; round += 1) {
    const result = await runCommand({
      scope: { phase: "approval", operation: "check", round },
      name: "approval-status",
      input: { request: input.input.request },
    });
    if (result.kind !== "completed")
      return blocked(input.cycleId, result.reason ?? result.kind);
    let response: unknown = null;
    try {
      if (result.result !== null) response = JSON.parse(result.result);
    } catch {
      response = null;
    }
    if (
      response === null ||
      typeof response !== "object" ||
      Array.isArray(response) ||
      !("ready" in response) ||
      typeof response.ready !== "boolean"
    )
      return blocked(input.cycleId, "external-condition-invalid-result");
    if (response.ready)
      return {
        kind: "handoff_requested",
        cycleId: input.cycleId,
        promotionId: "external-condition-ready",
      };
    if (round < 30) await sleep({ seconds: 60 });
  }
  return blocked(input.cycleId, "external-condition-timeout");
}

function blocked(cycleId: string, reason: string) {
  return { kind: "blocked", cycleId, reason, evidenceId: "approval-status" };
}
```

Each completed command releases its effect slot before sleeping. Only boolean `false` means pending; every non-completed command stops with its reason or kind, and missing, malformed or wrongly shaped output stops with `external-condition-invalid-result`. Thirty pending checks return `external-condition-timeout`. The bound limits attempts; command durations and capacity waits add elapsed time. An overdue SDK timer resumes the next check without scheduling catch-up checks.

A recorded SDK timer retains its wake time through replay. Combined command recovery, four-waiter capacity release, cancellation and installed polling restart qualification remain acceptance prerequisites. The source analyzer estimates one command call for this early-exit loop; the runtime enforces the full budget. Observed approval is data: subsequent effects still need their own authorization and enough budget. Adding a sleep cannot shorten a command that already polls internally.

Use `reviewByPerson` to request approval of an immutable commit or draft:

```ts
import { reviewByPerson } from "cloving/workflows/steps/review-by-person";

const review = await reviewByPerson({
  subject: { draft: "The proposed issue text." },
});
```

Call it inside a workflow. The result is `{ accepted, feedback, findings, commit, subjectDigest }`; only an approval sets `accepted` to `true`. Feedback contains the decision's answer, or an empty string. `findings` is 1 when the decision does not approve and its answer is not empty. Otherwise it is 0. A commit subject is `{ commit, target }`, where `commit` is the full 40 or 64 character lowercase commit ID and `target` identifies the run's work tree. To review an existing pull, supply its `commit` together with the run target. A draft subject is `{ draft, commit? }`, where the optional commit identifies its base; the result's `commit` is always `null` for a draft. Drafts must contain text, and commit subjects need a nonempty target.

The SHA-256 `subjectDigest` identifies the exact subject, including a draft's text and optional base commit. A changed subject opens a different approval. Repeating the same subject within a run reuses its recorded decision. The helper returns that decision in the original call through `waitForDecision`, and is also exported by `cloving/workflows`. Workflow tests supply its decisions through the fake bridge's `decisions` queue; person reviews consume no protected effect budget.

For a Greptile review of a pull request, use the same result contract:

```ts
import { reviewByAgent } from "cloving/workflows/steps/review-by-agent";

const subject = { number: pull.number, commit: pull.commit, target: runTarget };
const review = await reviewByAgent({
  subject: subject,
  reviewer: { kind: "greptile" },
});
```

Replacing that call with `reviewByPerson({ subject })` preserves the result type and subject digest. Greptile needs the pull number and immutable commit; drafts can use person or turn review. Only a score of 5/5 sets `accepted: true`. Feedback includes the summary and findings with their file locations. `findings` is the number of Greptile findings, and does not count the summary. Responses must name the requested pull and commit; malformed or unrelated results reject with `invalid-review-result`. Failed effects reject with the effect's reason.

`reviewByAgent` uses the existing GitHub `wait-review` worker method and one protected effect unit per distinct subject. Its candidate declaration must include the `github` capability and `methods: { "github": ["wait-review"] }` with a sufficient effect limit. The broker still controls authority and budgets. Both the subpath above and `cloving/workflows` export the helper. Fake scenarios provide worker results in `effects["github wait-review"]`. A turn reviewer uses the same subject and result:

```ts
const review = await reviewByAgent({
  subject: subject,
  reviewer: { kind: "turn", profile: "checker" },
});
```

The named profile runs through the existing `claude` capability and `run-turn:checker` method, using that profile's configured harness and restrictions. The declaration must name that exact method and capability; the helper consumes one protected effect unit. The workflow call must contain a literal profile name. Commit reviews use the subject's run target and ask the reviewer to inspect that exact commit. Draft reviews use a separate work tree identified by the draft's subject digest. Repeating a subject with the same profile reuses its operation; changing the subject or profile starts a new review operation.

The report must end with `Review verdict: accept` or `Review verdict: change`. The worker records this verdict separately before truncating the report. Only `accept` sets `accepted: true`; feedback is the report text before the verdict, within the worker's report limits. `findings` is 1 for a `change` verdict with a report that is not empty. Otherwise it is 0. A missing final verdict returns `accepted: false`, `findings: 0` and `The review turn has no verdict line.` A failed turn rejects with its effect reason. Fake scenarios provide `{ summary, reviewVerdict }` worker results through `effects["claude run-turn:checker"]`, with `reviewVerdict` set to `"accept"`, `"change"` or `null`.

Use `mergeWhenGreen` to merge a pull request when its checks pass:

```ts
import { mergeWhenGreen } from "cloving/workflows/steps/merge-when-green";

const pull = {
  number: opened.number,
  url: opened.url,
  commit: opened.commit,
  target: runTarget,
};
const merge = await mergeWhenGreen({ pull: pull, check: "beforeMerge" });
```

`check: "beforeMerge"` runs the `checks.beforeMerge` command of the settings before the merge. When that setting is missing, the result is `{ merged: false, reason: "check-not-configured", output: "" }`, and the pull request stays open. `check: null` merges with no local check, also after an update from the default branch. A missing setting never turns the check off. In both cases, CI must pass on the updated head. The review of the pull commit stays valid when the step updates the branch from the default branch.

The result is `{ merged, reason, output }`. After a merge, `merged` is `true` and `reason` is `null`. For `check-failed`, `merge-conflict` and `ci-failed`, `output` holds the check, conflict or CI output for a fix turn. `ci-pending` means that CI did not finish within the wait limit. In queue mode, `merge-queue-removed` and `merge-queue-timeout` tell that the pull request left the merge queue with no merge (see "The GitHub merge queue"). To try the merge again, call the step with a higher `round`, for example `{ pull: pull, check: "beforeMerge", round: 2 }`. `round` is a positive integer and defaults to 1. A call with the same pull, commit and round uses the same operation, so a resumed workflow does not merge twice. To try a merge that failed with a short git or network failure again in the same round, add a positive integer `retry`, for example `{ pull: pull, check: "beforeMerge", round: 1, retry: 1 }`. Each `retry` value starts a new merge operation for the same commit. When an earlier attempt pushed a merge of the default branch, the new operation uses that head. If that attempt ran no local check and the new call asks for one, the step runs the check on that head before the merge. Other failures reject with the effect reason, and a malformed result rejects with `invalid-merge-result`. An invalid `pull` or `check` rejects with `invalid-merge-request` before any request.

Replace that call with `mergeByPerson({ pull: pull, check: "beforeMerge" })` to let a person decide when the merge starts. The step opens an approval for the pull number and commit. After an approval, it merges with the same check rules and `round`. After a denial, the result is `{ merged: false, reason: "not-approved", output }`, where `output` is the answer of the person, and no merge starts. The approval belongs to the pull commit, so a retry with a higher `round` does not ask again.

Both steps use the existing GitHub `merge` worker method and one protected effect unit. The candidate declaration must include the `github` capability and `methods: { "github": ["merge"] }`. The step subpaths and `cloving/workflows` export the step functions. Import the types `PullRequest`, `MergeRequest` and `MergeResult` from `cloving/workflows`. Fake scenarios give worker results in `effects["github merge"]` and person decisions in `decisions`.

To show a file on a pull request, for example a demo video, a worker turn writes the file into the folder in `CLOVING_ATTACHMENTS_DIRECTORY`. Each turn of a run gets the same folder, outside the work tree. Then the workflow asks for the GitHub method `attach-asset`:

```ts
const attached = await protectedEffect({
  scope: { phase: "pull-request", operation: "github-attach-demo", round: 1 },
  capability: "github",
  method: "attach-asset",
  target: runTarget,
  payload: JSON.stringify({
    number: pull.number,
    name: "demo.mp4",
    release: "pr-demos",
    comment: "Demo of the change.",
  }),
  units: 1,
});
```

The method uploads the file as an asset of the release `release`, with the asset name `pr-<number>-<name>`. Then it creates or updates one comment on the pull request with a link to the asset, so a second call adds no second comment. GitHub does not play a release video in the page. An optional `place` is `comment` (the default) or `description`. With `description`, the method writes the text and the file into the pull request body between the markers `<!-- cloving-attachment:<number>:<name> -->` and `<!-- /cloving-attachment:<number>:<name> -->`, with `gh pr edit --body-file <file> --attach <file>`. `gh` uploads the file to GitHub, and GitHub shows a video as a player. This place makes no release asset and no comment, a second call replaces the block, and it needs a `gh` version with `gh pr edit --attach`. When the release does not exist, the method creates it as a pre-release that is not the latest release. `name` is a file name with the extension `.mp4`, `.webm` or `.png`. The file must be a regular file of at most 100 MB, and a symbolic link is refused. `release` has lowercase letters, digits and hyphens, and it cannot start with `v` and a digit, so it never matches a version tag. The comment text must pass the same privacy check as issue texts. The failure reasons are `invalid-payload`, `attachment-not-available`, `attachment-too-large` and the usual GitHub reasons. The candidate declaration must include `methods: { "github": ["attach-asset"] }`.

The template tests use `fakeStepBridge` from `cloving/workflows/testing` to record effect and gate requests and supply fake results. `templates/develop/develop.test.ts` exercises the develop template through that public testing API.

Use `cloving workflows list` to inspect project and user workflows without a service. `--json` prints an array with `scope`, `workflowId`, `file`, `admitted`, `codes` and each valid parsed declaration. Invalid declarations have a null ID. Inspection uses the same folder admission and compiler as startup in a disposable project directory.

Put tests beside each folder workflow as `<name>.test.ts`, then run `cloving workflows test <workflow-id>`. Omit the ID to run all available project and user workflow tests. Both commands accept `--repository <directory>`. The Node test runner prints its results and supplies the exit status. Unknown IDs report `unknown-workflow`; known workflows without tests report `workflow-test-missing`. Neither needs a running service.

Run `cloving workflows validate <manifest-path> [--input <json-file>] [--json]` to check a compiled workflow manifest. The command checks the manifest, its compiled SDK artifacts, its declared resources and toolchain, and an optional runtime input file. `--input <json-file>` validates that runtime input file. `--json` prints one versioned JSON result on stdout. Relative paths resolve against the current directory. Validation does not admit a run, dispatch effects, import workflow code or call a model.

The package contains workflow templates. `cloving templates list` shows each template with its summary and its number of decision points, and `cloving templates show <name>` shows its decision points and its workflow files. With `--json`, `list` prints an array of `{ name, summary, points }`, and `show` prints `{ template, files }`, where `template` is the content of `template.json`.

`cloving templates copy <name>` writes the workflow file, its helper folder, its declaration and its test into `.cloving/workflows/` of the current repository (or of `--repository <directory>`), and prints the decision points and the next command `cloving workflows test <workflow-id>`. The declaration of the copy names its template in the field `template`. When the declaration has a calendar schedule, the copy gets the time zone of the computer, for example `America/Los_Angeles`, in place of the `timeZone` of the template. `--id <workflow-id>` gives the copy another workflow ID: the command renames the files, the helper folder, the workflow ID and the exported work function, and changes the imports and the test references. A declared feed gets a distinct name in the source, tests and queue declaration. A handoff of the template to its own ID, in the `handoffs` list of the declaration and in each `workflowId` property of the sources, goes to the ID of the copy. A handoff to another workflow does not change. The ID uses lowercase letters, digits and single hyphens and starts with a letter; another ID fails with `invalid-workflow-id`. A copy writes no file when a workflow file or folder of that ID is already present, and fails with `workflow-exists`. The command writes the files into a temporary folder first, and then puts each file in place; after a failure, it removes the files that it put in place.

The optional `scripts` list of `template.json` names script files of the template. Each item has the `file` and the `setting` that uses it. After a copy, the command prints one `cloving config set <setting> '["node","<path>"]' --private` command for each script, with the absolute path of the copied file. Run these commands in the repository of the service. With `--json`, the output has `settings`, a list of `{ setting, command }`. The `develop` template uses its feed and has no `scripts` list.

Tests can import `runScenario` from `cloving/workflows/testing`:

```typescript
import assert from "node:assert/strict";
import { test } from "node:test";
import { runScenario } from "cloving/workflows/testing";

await test("develop uses the fake worker result", async () => {
  const turn = {
    kind: "completed" as const,
    operationId: "turn-1",
    receipt: null,
    result: "fake result",
  };
  const result = await runScenario({
    workflow: new URL("./develop.ts", import.meta.url).href,
    exportName: "develop",
    input: {},
    turn,
  });
  assert.deepEqual(result.outcome, turn);
  assert.equal(result.requests.length, 1);
});
```

Each scenario runs in an isolated Node process. `effects` maps `"<capability> <method>"` to result queues; `effects.handoff` supplies handoff results, `effects.continueRun` supplies `continueRun` results, `waits` supplies one run-wait answer for each check, and `decisions` supplies `{ decision, answer }` results for `waitForDecision` in call order. A `waits` entry `{ kind: "waiting" }` answers one check with waiting; each other entry is the outcome of the awaited run. A missing run-wait answer gives the outcome `unavailable` with reason `no-scenario-result`. A waiting answer records a sleep until the next check of the normal check schedule, on a clock that starts at 0. Each wait has its own clock. The clock of a wait starts at the lowest whole number of milliseconds, from 0, that no other active wait for the same run uses. A waiting answer at or after the deadline on the clock of the wait ends the wait with `run-wait-timeout`. A missing `waitForDecision` result throws `no-scenario-result`. Sleep requests are recorded in order and complete immediately in both testing APIs, without consuming the simulated effect budget. An optional `effectLimit` simulates a budget and adds `spent` to the result. Missing effect results return `unavailable`. For tests that import the workflow directly, `using bridge = fakeStepBridge(scenario)` installs the same fake bridge until disposal and exposes `requests` and `spent`. It refuses to replace an active host bridge. The test command resolves public Cloving imports from its own package, including a global installation, without adding a package to the consumer repository.

There are no built-in registrations. Workflow IDs are available to project and user declarations.

For a repository or user folder workflow, use one `<name>.ts` file with one exported workflow function. Put one `<name>.declaration.json` file beside it. Function names and workflow IDs must be unique across the project and user folders.

Discovery considers files in the folder root and ignores `.d.ts` and `.test.ts` files. Put local TypeScript helpers in subfolders: for example, `develop.ts` can import `./develop/prompts.ts`. Helpers can import further `.ts` files through `./` paths within those subfolders and need no workflow function or declaration. Imports with parent traversal, absolute paths or a `node_modules` component are refused, as are package imports outside the public `cloving/workflows` modules.

Every imported helper must be a regular file, with no links in its path. Its imports and effects receive the same checks as the workflow, and their combined effects count against the workflow's declared limit. Startup captures and retains all imported helper bytes in the workflow generation. Editing a helper changes the digest for new runs; existing runs keep their earlier helpers after restart.

The declaration has two fields: `workflow` contains the workflow declaration, and `methods` maps each declared capability to its permitted methods. Each list must contain at least one nonblank method name and no duplicates. Do not add method keys for undeclared capabilities. The `isCandidateDeclaration` check in `src/workflow-candidate.ts` validates this form:

```json
{
  "workflow": {
    "workflowId": "review-run",
    "effectLimit": 14,
    "capabilities": ["claude"],
    "input": {
      "maximumBytes": 65536,
      "fields": {
        "prompt": { "type": "string" },
        "rounds": {
          "type": "integer",
          "minimum": 1,
          "maximum": 10,
          "optional": true
        }
      }
    }
  },
  "methods": {
    "claude": ["run-turn"]
  }
}
```

The ID accepts 1–64 letters, digits or hyphens. The effect limit is 1–1000, and registration refuses a limit above the operator maximum `limits.effects` with `effect-limit-above-maximum`. The optional `chainLimit` is 2–50, and registration refuses a limit above `limits.chain` with `chain-limit-above-maximum`. The optional `spendLimitUsd` is a number above 0 (see the spend limits under "The ticket command"). Capabilities contain one or more of `claude`, `github`, `command` and `usebeads`. The input byte limit is 1–1048576, subject to the service's own limit. Fields accept nonempty strings, integers with optional inclusive bounds, booleans, or tickets. Fields are required unless `optional` is `true`; unknown fields are rejected. Bounds apply only to integers.

A declaration can have one `"ticket": { "type": "ticket" }` field, named `ticket`. Submit its ID as a string. When it is the only required field, use `cloving run <workflow-id> --ticket 312` or `--next`. You can also use `--input ticket.json` with `{"ticket":"312"}`; include every other required field in that file. At admission, the daemon reads the configured ticket command and replaces the ID with `{ "id": "312", "text": "# ..." }` inside the workflow's `input`. `--next` selects the ID through the configured next command. Missing sources keep the `ticket-source-not-configured` and `next-source-not-configured` refusals. The `Needs #N` dependency rule and `ticket-active` refusal apply as for `develop`. Active tickets are checked within each workflow, so different workflows can work on the same ticket. Doctor requires `ticket-command` for these declarations, and the watch form labels the field **Ticket ID**.

Optional `commands` lists distinct names from `CLOVING_COMMANDS`; executable paths and arguments belong only in the operator setting. The `command` capability requires at least one name. Registration refuses an unknown name with `command-unknown`. The execution pin retains these names with each run, and authority refuses `command` effects whose `run:<name>` method is absent from that run's pinned list with `command-not-declared`. Reordering names preserves the pin; changing names changes it. Omitted and empty lists preserve legacy pins.

Optional `commandWaits` declares named command checks outside the ordinary effect budget. Internal `HostPorts.commandWait` methods open a wait with serialized input, request its next check and read its durable state. Authority admits checks from the pinned declaration and recorded schedule, permits one in-flight check, and schedules the next check from settlement time. Checks use the command worker and operation journal, with each process bounded by the shorter of its command time limit and the remaining wait duration. Pending output is a JSON object with `ready: false`; `ready: true` completes with the optional `value` or `null`. Command failure, interruption or malformed output fails the wait without retry. Restart preserves the deadline, schedule and results. Expiry continues while paused or stopped and requests that an in-flight check stop; dropping the run also requests a stop. Status JSON includes `commandWaits` in both run details and list summaries. Each entry shows its name, command, state, declared `maximumWaitSeconds`, `startedAt`, `deadline`, `nextCheckAt`, `checkCount`, `remainingSeconds` and terminal `reason`. Before opening, its state is `not-started`, its times are null and the full allowance remains. Active countdowns round up to whole seconds and stop at zero; early settlement freezes the remaining time. Plain status, watch cards and run details show these times beside the ordinary effect budget. Watch refreshes quiet waits between polls and retains active runs beyond one week. Wait data excludes command input and output.

The map accepts names of 1–64 ASCII letters, digits or hyphens, with entries containing exactly `command`, `maximumWaitSeconds` and `pollEverySeconds`. The command must be declared in `commands`, configured in `CLOVING_COMMANDS` and permitted by the `command` capability. Maximum wait is an integer from 60 through 2,592,000 seconds; polling interval is an integer from 60 through 86,400 seconds and cannot exceed that maximum. For example, `"commandWaits": { "team-review": { "command": "review-state", "maximumWaitSeconds": 2592000, "pollEverySeconds": 3600 } }` pins that named permission. Reordering entries preserves the execution pin; changing a name, command, duration or interval changes it and refuses incompatible resumption. Legacy runs retain their original pin without wait permission. Ordinary `runCommand` calls still spend effect units, including calls to a command named in this map. Operators must choose read-only, repeat-safe checks; command execution does not enforce read-only access.

Internal command delivery accepts the wait's absolute deadline. An attempt uses the shorter of `CLOVING_COMMAND_SECONDS` and the remaining milliseconds, refuses to spawn at or after expiry, and reports `command-wait-timeout` if it settles too late. A recorded result still replays after expiry; authority accepts readiness only when it records the result before the wait's deadline. An unfinished journaled command retains `command-interrupted` recovery. This internal cap is not exposed through ordinary workflow command requests.

Use `waitForCommand({ name, input })` for a declared command wait, imported from `cloving/workflows` or `cloving/workflows/steps/wait-for-command`:

```ts
import { waitForCommand } from "cloving/workflows/steps/wait-for-command";

const outcome = await waitForCommand({
  name: "team-review",
  input: { change: 42 },
});
if (outcome.kind === "ready") return outcome.value;
```

The request accepts only a declared literal `name` and JSON-serializable `input`. Extra fields, including callbacks, executables, arguments, deadlines and exemptions, are refused before dispatch. The step returns a terminal result: `{ kind: "ready", value }`, `{ kind: "timed-out", reason: "command-wait-timeout" }` or `{ kind: "failed", reason }`. Missing hosts return `kind: "unavailable"`; unknown waits and invalid requests return `kind: "refused"` with an explicit reason. Pending checks stay inside the workflow loop and never reach its caller.

The first check is immediate. Each later check is due at the previous settlement time plus the declared interval. The workflow uses durable SDK suspension between checks and wakes at the earlier of the next check and the original deadline. The deadline continues through host downtime and pauses; restart preserves it and never catches up missed checks. No check starts at or after the deadline, no automatic SDK retry repeats a failed check, and wait checks spend no ordinary effect units. Each name identifies one wait per run: identical input joins it and changed input is refused. The operator must configure a read-only check command that is safe to run again; Cloving does not enforce read-only filesystem or network access.

Use `runCommand` inside a workflow to request a named command:

```typescript
import { runCommand } from "cloving/workflows/steps/run-command";

const result = await runCommand({
  scope: { phase: "scan", operation: "reviews", round: 1 },
  name: "review-requests",
  input: {},
});
```

The helper is also exported from `cloving/workflows`. It accepts serializable JSON input, sends its JSON text through `protectedEffect`'s host bridge with capability `command`, method `run:<name>`, target `<name>` and one effect unit, and returns the same `ProtectedResult` union. A completed result's `result` field contains the stored output text. Refusals retain their fixed reason, including `command-not-declared`; without a host it returns `unavailable` with `cloving-host-unavailable`. The scope identifies the logical operation using the same rules as `protectedEffect`; it grants no authority. Candidate admission requires a literal command name and counts each call against the effect limit.

The daemon starts the operator command without a shell in the repository folder and writes the JSON input to stdin. It uses the Claude turn environment, including its GitHub credential isolation, plus `CLOVING_RUN_ID` and `CLOVING_OPERATION_ID`. A command gets no GitHub login: the daemon removes `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and `GITHUB_ENTERPRISE_TOKEN`, and sets `GH_CONFIG_DIR` to an empty folder. Thus `gh` in a command fails. Use the methods of the `github` capability in the workflow instead. They run the GitHub command of the daemon, for example `issues`, `review-threads`, `comment-issue` and `label`. `cloving doctor` warns with `command-gh-no-login` for each entry of `CLOVING_COMMANDS` whose executable has the file name `gh`. Stdout is limited to 1 MiB of bytes and decoded as UTF-8 text; invalid byte sequences become replacement characters. Stderr is limited to 64 KiB and retained only in the effect journal as `command.stderr.log`. Exceeding either output limit fails with `command-output-limit`; a nonzero exit fails with `command-exit`, with its exit status retained in the journal and status display. An unavailable command name fails with `command-unknown`.

The GitHub method `issues` reads the issues of the repository of the run. The payload is `{"labels": ["cloving: review"], "state": "all", "limit": 7}`. `labels` has at most 5 label names, and an issue must have all of them. `state` is `open`, `closed` or `all`. `limit` is a whole number from 1 to 100. The result is a list of `{ number, url, title, body, createdAt, labels }`, newest first, with no pull requests. An issue with no body gives an empty `body`. Another payload fails with `invalid-github-input`. The method reads at most 10 pages of 100 items; when pull requests fill all of them before the limit, it fails with `issues-limit`. The result of a GitHub effect has at most 256 KiB, so a long list of long issues can end with `result-too-large`. The method changes nothing on GitHub and takes no claim on the target. Declare it as `methods: { "github": ["issues"] }`.

For bounded issue reads, add `"cursor": 0` to the `issues` payload. This form returns `{ issues, cursor }` within 256 KiB. Pass the returned cursor to the next call with the same filters. A `null` cursor means the list ends. Each call returns at most `limit` issues and reads GitHub pages of 10 entries. The cursor counts GitHub entries, including pull requests, and must be a whole number from 0 to 999. Consumers must stop or report `issues-limit` at 1,000 entries. Concurrent GitHub changes can repeat an issue between pages; consumers must remove duplicates by number.

Bounded pages use `bodyEncoding: "base64"` when UTF-8 base64 makes an issue smaller in JSON. Decode the body before use. The optional `maximumBodyBytes` is a positive whole number up to 262,144, and requires a cursor. A body above this byte limit is empty with `bodyOmitted: "body-limit"`. An issue that cannot fit alone has an empty body with `bodyOmitted: "result-too-large"`. Consumers must skip an issue with either omission marker. The `develop` feed requests `maximumBodyBytes: 65536`, decodes encoded bodies, and reports `ticket too large` or `issue result too large` for omitted bodies.

The read-only GitHub method `issue-states` reads one to 50 issue numbers in the run's repository. Its payload is `{"numbers": [734, 702]}`. The result is a list of `{ number, state }` in the same order. The state is `open`, `closed` or `missing`; a pull request number or HTTP 404 or 410 gives `missing`. Each number must be a positive safe integer. An empty list, more than 50 numbers or another payload fails with `invalid-github-input`. The method changes nothing on GitHub and takes no claim. Declare it as `methods: { "github": ["issue-states"] }`.

The journal records a claim before starting the process. Completed effects replay their stored result after restart. A claimed effect without a result fails with `command-interrupted` after restart and never starts again, including when the earlier process may have written data. Each logical operation starts at most one command; use a new operation scope for a new invocation. The watch run page and `cloving status <run>` show each command name, state, exit status and duration.

The `usebeads` capability reads and writes beads on the board configured with `usebeads.tracker` and `usebeads.token` (see "Use Cloving with a UseBeads board"). Its endpoints are under `/t/<tracker>/v0/beads`. The read-only methods are `ready` and `get`. `ready` sends the payload's scalar fields as query parameters to `GET /t/<tracker>/v0/beads/ready`, for example `{"label": "cloving-ai", "limit": 100}`. `get` reads the bead whose ID is the effect target at `GET /t/<tracker>/v0/beads/issues/<target>`, with the payload's scalar fields as query parameters, for example `{"include_comments": true}`. A field that is not a string, number or boolean is left out of the query. A `revision` or `if_match` field that is not a string fails with `invalid-payload` on any method. A feed may use only these two methods; another UseBeads method in a feed is refused with `feed-method-not-read-only`. An effect for an unknown method, an empty payload, or an empty target on a method other than `ready` fails with `unsupported-effect`.

Every effect needs a target string and a JSON object payload; `ready` accepts an empty target. `get` and the write methods whose path carries `<target>` use the effect target as the bead ID; `ready`, `create` and `add-dependency` do not put it in the request. `create` posts the payload unchanged to `/t/<tracker>/v0/beads/issues` after a privacy preflight: without a nonblank `privateTexts` setting it fails with `private-texts-not-set`, text in any payload key or value (strings, numbers and booleans) that matches a private string or path, email, mention, unsafe link or secret form fails with `private-path-in-change` without echoing it, and a `title` over 500 UTF-8 bytes fails with `usebeads-invalid-input`; a refused create sends no request. Only `create` runs this privacy preflight; `update`, `comment` and `close` still send their payloads as given. The UseBeads preflight has no GitHub repository identity, so it skips the GitHub-only check that refuses references to another repository's issues. `add-dependency` posts the payload to `/t/<tracker>/v0/beads/dependencies:add` with `actor` from the payload or `usebeads.workerActor` when the payload does not name one, for example `{"edges": [{"issue_id": "b-1", "depends_on_id": "b-2", "type": "blocks"}]}`. `claim` posts `{ actor, x_lease_seconds }` to `/t/<tracker>/v0/beads/issues/<target>:claim`; `renew` posts `{ actor, x_fencing_token }` to `/t/<tracker>/v0/beads/issues/<target>:heartbeat`; `release` posts `{ actor, force?, expected_assignee?, x_fencing_token }` to `/t/<tracker>/v0/beads/issues/<target>:release`; `comment` posts `{ author, text }` to `/t/<tracker>/v0/beads/issues/<target>/comments`; `update` patches `/t/<tracker>/v0/beads/issues/<target>` with `{ actor, patch, expected_version?, x_fencing_token }`; and `close` posts `{ actor, reason?, force?, expected_version?, x_fencing_token }` to `/t/<tracker>/v0/beads/issues/<target>:close`. `claim` takes `x_lease_seconds` from `x_lease_seconds`, `lease_seconds` or `leaseSeconds`, a whole number from 1 to 86400 with a default of 7200; a whole number outside that range fails with `usebeads-invalid-input`. `claim`, `renew`, `release`, `update`, `close` and `add-dependency` use `usebeads.workerActor` (default `cloving`) as `actor` when the payload does not name one; `comment` uses the payload's `actor` or else `usebeads.workerActor` as `author`. `release` accepts `expectedAssignee` for `expected_assignee`, and `update` and `close` accept `expectedVersion` for `expected_version`; `comment` requires `text`. `expected_version` must be a string revision token. For `update`, the fields of the payload's `changes` object become the body's `patch` object, and other payload fields are added to `patch`; in both, a field whose name contains `fencing` is dropped, and other payload fields also omit `actor`, `changes`, `revision`, `if_match`, `expected_version` and `expectedVersion`; `revision` or `if_match` becomes the quoted `If-Match` header. A missing or non-JSON payload, a payload that is not a JSON object, or a parsed field of the wrong type fails with `invalid-payload`. `create` adds no fields, so its payload is sent as written once the privacy preflight and title check pass.

Every call sends `Authorization: Bearer <token>`, `X-Beads-Agent: <usebeads.workerActor>` and `Accept: application/json`; a call with a body also sends `Content-Type: application/json`. Each write sends the journal key of its operation as `Idempotency-Key`, so a retry or replay reuses it. HTTP 429 retries up to 3 attempts in total, waiting for `Retry-After` or `x_retry_after_seconds` and otherwise about 1 second; each request times out after 10 seconds. `claim` saves the integer `x_fencing_token` of the claim response for that run and target, falling back to `fencing_token` from the `x_claim` object in the response's issue body, and `renew`, `release`, `update` and `close` send the saved token as an `x_fencing_token` body member; without a saved token those four methods fail with `usebeads-claim-token-missing`. A `claim` response without a parseable token leaves the effect `unknown` with `usebeads-completion-pending`.

The `result` of a completed UseBeads effect is the response JSON as `{ data, claim?, replayed }`: `data` is the parsed response body and is undefined for an empty body; `claim` is present when the response body has an `x_claim` object, directly or in its `issue`, whose `state` is `live`, `none`, `unleased` or `expired`, and holds `state` and whichever of `verifiedPrincipal`, `assignee`, `leaseExpiresAt`, `heartbeatAt`, `fencingToken` and `reclaimable` the object carries; `replayed` is true when the `Idempotency-Replayed` header is true. An unconfigured board fails with `usebeads-unconfigured`. HTTP 401, 403, 404 and 429 fail with `usebeads-unauthorized`, `usebeads-forbidden`, `usebeads-not-found` and `usebeads-rate-limited`. An `invalid_*` problem fails with `usebeads-invalid-input`, except `invalid_response`, which leaves the effect `unknown` with `usebeads-invalid-response`; `invalid_configuration` fails with `usebeads-configuration-failed`, and another problem fails with `usebeads-failed`. HTTP 409 fails with `bead-claim-lost` when its code or reason is `already_claimed` or `stale_claim`, and with `usebeads-conflict` otherwise. A timeout, network error or HTTP 408 or 5xx leaves the effect `unknown`, with evidence `usebeads-timeout`, `usebeads-network` or `usebeads-response-uncertain`; a non-empty 2xx body that is not valid JSON leaves it `unknown` with `usebeads-invalid-response`. Once a write has started, an outcome that is not known stays `unknown`, with evidence `usebeads-write-pending`, `usebeads-write-aborted`, `usebeads-completion-pending` or `usebeads-delivery-active` while the effect still runs, so the broker reconciles or retries the same operation with the same key and does not write twice.

`cloving red-green` checks the changed tests of a commit. It reads `{"head":"<full commit ID>"}` on standard input in the repository folder. The base is the merge base of that commit and `refs/remotes/origin/HEAD`. Configure `checks.redGreen` in `.cloving/config.json`:

```json
{
  "version": 1,
  "checks": {
    "redGreen": {
      "test": ["node", "--test"],
      "testFiles": ["test/"],
      "prepare": ["npm", "ci", "--ignore-scripts"]
    }
  }
}
```

The daemon maps this object to `CLOVING_RED_GREEN`. An environment value takes priority. For direct use, set `CLOVING_RED_GREEN` to the same JSON object. `test` is an argument array. The tool appends the added or changed file paths under the `testFiles` prefixes. It excludes deleted files. `prepare` is optional and runs before each test command. Optional `assertionPattern` and `skipPattern` are regular expression strings. The defaults are `ERR_ASSERTION` and `# SKIP\b`, which match non-terminal `node --test` output.

Register the tool in `CLOVING_COMMANDS` with the absolute path of the installed executable, for example `{"red-green":["/opt/cloving/bin/cloving","red-green"]}`. Declare `red-green` in the workflow's `commands` list. A workflow can then call `runCommand` with `name: "red-green"` and `input: { head: commitId }`. Increase `CLOVING_COMMAND_SECONDS`, for example to `600`, to allow both preparation and test runs. This setting also bounds each preparation or test command inside the tool.

The red run uses a detached temporary worktree at the base with only the selected tests restored from the head. The green run uses another detached worktree at the head. Both runs use the same test paths. The tool removes each tree after the run, a command failure, a timeout, SIGINT or SIGTERM. Cleanup also runs after the operator stops the command or its process group. It preserves the repository folder's branch, index and files. The commands run as the current user.

The tool prints one JSON object with `verdict`, `base`, `head`, `files` and `output`. The output contains the last 16,000 characters from the command that decides the verdict. Successful preparation logs do not supply assertion or skip evidence. With no selected tests, the verdict is `no-test-change` and no command runs. Otherwise, both runs occur. The first applicable rule decides:

1. Preparation fails in either run: `prepare-failed`.
2. Either run matches the skip pattern: `skipped-test`.
3. The red run succeeds: `false-red`.
4. The red run is interrupted, times out, or fails without the assertion pattern: `red-not-assertion`.
5. The green run fails: `green-failed`.
6. Otherwise: `accepted`.

Every verdict exits with status 0 so a workflow can send the result to a fix turn. Invalid input, invalid settings and git errors exit with status 1. This tool does not change the develop template or the full-suite checks on the head.

Optional `handoffs` lists distinct registered workflow IDs. Registration refuses unknown targets. The execution pin retains these permissions with each run: target order does not affect the pin, while adding or removing a target changes it. Omitted and empty lists keep existing pins. Stored permissions survive restart and retained workflow versions. The `idea-to-issue` template declares `develop` as its only handoff target and calls it after creating an issue. Both workflows must be copied and admitted. A refused PRD handoff adds `cloving: ready` for the queue and records the refusal in the PRD run's outcome.

Use `handoff` inside a workflow to submit input to a declared target:

```typescript
import { handoff } from "cloving/workflows/steps/handoff";

const runId = await handoff({
  workflowId: "develop",
  input: { ticket: "CLV-123" },
});
```

The step returns the target run ID after admission through the operator submission path. It spends one protected-effect unit. The caller’s pinned `handoffs` list must include the target; otherwise the step fails with `handoff-not-declared`. The target validates and resolves the input through its normal submission contract. Refusal fails with `handoff-input-refused` and admits no target run. If the target returns `workflow-active`, the worker makes at most ten attempts, one second apart, then fails with `handoff-start-timeout`. The worker retains the active-target refusal count across restarts. Replays reuse command ID `handoff:<operation ID>` and return the same run ID; separate step calls have distinct operation IDs. After a lost submission reply, recovery replays that same command ID only while the source run, lease, budget and workflow pin still permit dispatch. Status checks and stop never start a target run.

Hand-offs record `parentRunId` and `chainId` (the first run's ID) in the new run's admission. The first run of a chain decides the chain limit for the whole chain: its declared `chainLimit`, or five runs when it declares none. When `limits.chain` is below five, a workflow without `chainLimit` gets `limits.chain`. The limit includes the first run. A continuation of a run keeps the chain limit of that run, also with `--bundle current`. A hand-off past the limit fails with `chain-limit` and starts no run. The admission of the first run records the limit, so a reload does not change it. The limit follows ancestry, so separate children of the same parent do not consume each other's chain length. The records and limit survive service restarts. `cloving status` shows the parent, chain and child run IDs in text and JSON; watch cards link to parent and child runs across workflows. The status of one run also shows its position in the chain and the chain limit, as `Chain position: run 2 of 8` in text and `chain: { position, limit }` in JSON. The watch run detail shows the same position beside the effect budget.

Use `waitForRun` to await the outcome of a run that the current run started with `handoff`:

```typescript
import { handoff, waitForRun } from "cloving/workflows";

const runId = await handoff({ workflowId: "size-ticket", input: {} });
const outcome = await waitForRun({ runId, maximumWaitSeconds: 60 });
if (
  outcome.kind === "handoff_requested" &&
  outcome.promotionId === "size-small"
)
  await handoff({ workflowId: "take-ticket", input: {} });
```

`maximumWaitSeconds` must be an integer from 1 to 86400. The result contains `kind`, `reason` and `promotionId`; absent reason or promotion values are `null`. A wait for an unknown run, a run started by another run, or an invalid bound fails with `run-wait-refused`. Expiry fails with `run-wait-timeout`. Waiting spends no effect units. Several handoffs to a workflow without `when-idle` admission create distinct child runs that can each be awaited.

The wait is a loop of short check steps with a durable sleep between them. The first check sets the start time and the deadline. The interval between checks is the time that the wait has used, but not less than 2 seconds and not more than 1 minute. The next check never comes after the deadline. While the awaited run is active, a check makes no step retry, so a wait of many hours does not reach the queue delivery limit of the Workflow SDK. A daemon restart keeps the deadline, includes the downtime in the wait, continues the checks and replays the same terminal outcome. `cloving status` shows condition `waiting-run` and the awaited run ID (`awaitedRunId` in JSON); watch cards show a link labeled “Waiting for run”.

Use `continueRun` to continue a failed or blocked run of the same handoff chain, as `cloving run continue` does:

```typescript
import { continueRun, handoff, waitForRun } from "cloving/workflows";

const runId = await handoff({ workflowId: "develop", input: {} });
const outcome = await waitForRun({ runId, maximumWaitSeconds: 3600 });
if (outcome.kind === "failed") {
  const next = await continueRun({ runId });
  await waitForRun({ runId: next, maximumWaitSeconds: 3600 });
}
```

The step returns the run ID of the continuation. The optional `from` names a step, as `--from` does. The optional `bundle` is `retained`, the default, or `current`. The step spends one protected-effect unit of the `handoff` capability, so the declaration must list `handoffs`. The service admits the continuation only when the two runs have the same `chainId`. Otherwise the step fails with `continuation-outside-chain`. The continuation keeps the `parentRunId` and `chainId` of the old run, so a parent can wait for it with `waitForRun`. Each refusal of `cloving run continue`, for example `run-active`, fails the step with the same code. Replays use the command ID `continue:<operation ID>` and return the same run ID.

A run that a workflow bundle of an earlier Cloving version started keeps the single wait step of that version. The daemon still answers that step. It uses the same check schedule and deadline, and it tells the step to try again at the next check time. Each try is one queue delivery, so such a wait can still reach the delivery limit.

Optional `stages` contains 1–12 entries in board order. Each entry has a unique `name` (1–64 ASCII letters, digits or hyphens), a unique `label` (1–40 printable characters on one line, without outer spaces), and any combination of `operations`, `gateKinds` and `gateIds`. At least one selector array must be nonempty; the others may be omitted or empty. Operations match the `scope.operation` passed to `protectedEffect`; gate IDs match the `gateId` recorded when a gate opens. Both use 1–128 ASCII letters, digits or `._:/-`. Gate kinds are `approval` and `question`. Selectors cannot repeat within an array or belong to two stages of the same selector type within one workflow. Different selector types may share text, and different workflows may reuse IDs. Unknown fields and labels `Other`, `Done` and `Stopped` are rejected.

For declared stages, the board and its `data.json` response use the latest committed `effect.requested` or `gate.opened` sequence, preserving that event's start time. Effect requests select by operation. Gate openings first search every stage for an exact, case-sensitive gate ID match, regardless of declaration order; without one, they fall back to the gate kind. Unmatched events and runs without a relevant event use Other. Unused valid IDs are allowed. Decisions and worker output do not advance a card; later requests or gate openings can move it back. Declared labels are followed by Other, Done and Stopped. Existing terminal retention rules take precedence. Declared stages apply regardless of the workflow ID. Unstaged workflows keep their existing columns and placement. Declarations load at service startup; stages provide display metadata and grant no capabilities.

For example, a `review-flow` declaration can distinguish successive approval gates without another workflow or handoff step:

```json
{
  "stages": [
    {
      "name": "your-review",
      "label": "Your review",
      "gateIds": ["your-review"]
    },
    {
      "name": "team-review",
      "label": "Team review",
      "gateIds": ["team-review"]
    },
    {
      "name": "ready-to-merge",
      "label": "Ready to merge",
      "gateIds": ["merge-review"]
    }
  ]
}
```

Each committed opening moves the run's single card to the matching column. Completion with outcome kind `handoff_requested` places it in Done; failure, cancellation or completed outcome `blocked` places it in Stopped. Those terminal columns retain the twenty newest cards within the inclusive past seven days. Other completed outcomes have no terminal card. Done is reserved and cannot be declared as a stage.

After startup, `cloving status` lists the declared ID. Submit JSON with `cloving run review-run --input input.json`. The function receives `{ cycleId, repository, input }`, where `cycleId` is `task-` followed by 12 characters derived from the command ID, `repository` is the service repository, and `input` retains the checked JSON values. Invalid input is rejected before a run starts. Invalid declarations or duplicate workflow IDs or function names stop startup.

A declared workflow can include a schedule. A schedule has one of two shapes. An interval schedule repeats after a fixed number of seconds:

```json
"schedule": { "everySeconds": 300, "input": {} }
```

`everySeconds` must be a whole number from 60 through 2592000 (30 days).

A calendar schedule runs at a time of day in a named time zone:

```json
"schedule": {
  "at": "07:00",
  "timeZone": "America/Los_Angeles",
  "weekdays": ["monday"],
  "input": {}
}
```

- `at` is a local time `HH:MM` from `00:00` through `23:59`.
- `timeZone` is an IANA name, for example `America/Los_Angeles` or `UTC`. A calendar schedule must have it.
- `weekdays` is an optional list of day names from `monday` through `sunday`, with no duplicates. With no list, the schedule runs each day.

A calendar schedule gets `invalid-schedule-shape` in these conditions:

- It also has `everySeconds`.
- The `at` text is not `HH:MM` from `00:00` through `23:59`, for example `24:00`.
- It has no `timeZone`, or it has a `timeZone` or `weekdays` but no `at`.
- The `weekdays` list is empty, has a duplicate or has a name that is not a day.

The pure check cannot read the time zone data. The daemon checks the time zone when it registers the schedule. It refuses an unknown name, or an offset such as `+05:00`, with `invalid-schedule-time-zone`.

In both shapes, `input` must satisfy the workflow's submission contract, including its byte limit. The resolved input, including the daemon's cycle and repository fields, must also fit the service's 262144-byte document limit. Set `CLOVING_SCHEDULES` to a JSON object to replace a declaration's schedule or schedule an otherwise unscheduled declared workflow. Each value has one of the two shapes, for example `{"review-queue":{"everySeconds":600,"input":{}}}` or `{"review-queue":{"at":"07:00","timeZone":"UTC","weekdays":["monday","thursday"],"input":{}}}`. Only registered declared workflow IDs are accepted. Invalid settings fail startup with `invalid-schedules`, `unknown-schedule-workflow`, `invalid-schedule-interval`, `invalid-schedule-shape`, `invalid-schedule-time-zone` or `invalid-schedule-input`. Invalid declaration files retain the `invalid-workflow-declaration` refusal.

The first run of an interval schedule starts after one interval. Slots retain increasing numbers in private Cloving state (`state/schedules.json`); each submission uses the operator command ID `schedule:<workflowId>:<slot>`. Restart preserves the next boundary and retries an unacknowledged submission with its saved input and command ID. Missed intervals coalesce into the latest due slot rather than a burst of catch-up runs. Changing the interval starts a fresh interval while retaining slot numbers and any active run.

The daemon computes the slots of a calendar schedule from the local calendar of its time zone. The first run starts at the next slot after the daemon registers the schedule. Each run or skip of a calendar schedule adds one to the slot number. When the daemon was stopped during one or more slots, it submits one run when it starts again. The next slot is then the first slot after that start. A change of `at`, `timeZone` or `weekdays`, or a change between the two shapes, computes a new next slot. The change keeps the slot numbers and any active run.

Daylight saving time changes the local clock two times each year. The daemon applies these rules:

- When the clock moves forward, a local time in the skipped hour does not occur on that day. The schedule runs at the first minute after the gap. For example, a schedule at `02:30` in `America/Los_Angeles` runs at 03:00 on 2027-03-14.
- When the clock moves back, a local time in the repeated hour occurs two times. The schedule runs one time, at the first occurrence. For example, a schedule at `01:30` in `America/Los_Angeles` runs at 01:30 PDT on 2026-11-01, and not again at 01:30 PST.

An earlier scheduled run blocks later scheduled slots while queued, running, waiting for a decision or paused. Each overlap records a `schedule.skipped` event on that earlier run, with `workflowId` and `slot`, without changing its status or observation. Manual runs remain independent. The ticket queue uses its own interval (see "The ticket queue").

Use `cloving schedule [--json]` to list workflow IDs, intervals or calendar times, state, failure counts, slots, next run times and active runs. `cloving schedule pause <workflowId> [--json]` stops new scheduled runs without interrupting an active run or recording skips. `cloving schedule resume <workflowId> [--json]` clears the failure count and starts the next run one interval later, or at the next calendar slot, retaining increasing slot numbers. Repeating pause or resume leaves the current state and timing unchanged. Paused and stopped schedules survive restarts and interval changes.

`cloving schedule run <workflowId> [--command-id <id>] [--json]` admits one manual run of the workflow with the input of the schedule. The admission command ID is `loop:<workflowId>:<id>`. With no `--command-id`, the CLI makes a random command ID and shows it. Send the command again with the same `--command-id` after a lost reply; the service then gives the same run. While a run of the workflow is active, the service refuses the command with `run-active`. The service admits the run requests of one workflow one at a time. So a run now that comes during another admission of the workflow waits for it and then refuses with `run-active`. A run now does not change the next run, the slot or the failures in a row of the schedule. The **Run now** button of a loop on the floor of the watch page sends the same command.

`cloving status` shows each schedule after the queue lines, for example `Schedule review-queue: every 300 s, active, next run at 2026-10-14T12:05:00.000Z, 0 failures in a row`. Paused schedules show `paused` without a next run time; stopped schedules show `stopped`, the stop time and the failure count. The watch board shows the same information on the workflow's board and refreshes it on the next poll. Status times use ISO timestamps; watch times use the browser's local date and time.

A calendar schedule shows its days, its time and its time zone. The next run shows the local time of that time zone with its offset, in status, in `cloving schedule` and on the watch board. For example, `cloving status` shows `Schedule review: Mondays at 07:00 America/Los_Angeles, active, next run at 2026-11-16T07:00:00-08:00, 0 failures in a row`. A schedule with no `weekdays` shows `each day`, for example `each day at 07:00 UTC`.

Status JSON includes `schedules` entries with `workflowId`, `everySeconds`, `state`, `failuresInRow`, `nextAt` and `stoppedAt`. Times are epoch milliseconds or `null`; paused and stopped schedules have `nextAt: null`. A calendar entry has `at`, `timeZone` and, when set, `weekdays` in place of `everySeconds`. It also has `nextLocal`, the next run as a local ISO time with its offset, or `null` when `nextAt` is `null`. The field is absent when no schedules are configured. A scheduler that is not running yet is shown as `schedules: { "status": "unavailable" }` and `Schedules: unavailable` in status and watch.

Runs admitted by a schedule show `scheduled 12` for slot 12 on the status run line, in run status, on the watch card and in the watch run detail. Their JSON summary and detail include `scheduled: { "slot": 12 }`. A run of `cloving schedule run` shows `manual from loop` in the same places, and its JSON has `manualFromLoop: true`. Other manual runs have no mark.

Three consecutive failed scheduled runs stop a schedule. A completed run with outcome `blocked` counts as a failure; cancellation leaves the count unchanged, and any other completion clears it. With `CLOVING_NOTIFY_COMMAND` configured, each stop sends a `schedule-stopped` notification with the three failed run IDs and the resume command; its `runId` names the third failed run.

Schedule settings load at startup. A scheduler transport or journal failure stops scheduling and writes a diagnostic; reconcile the state and restart to retry a pending slot. Full product admission remains subject to the external verification policy.

Startup retains each complete compiled project under `workflow-bundles` in private daemon state, beside the generated `project` directory. Each content-addressed snapshot includes workflow sources, declarations, registration manifests, all compiler artifacts, and the installed dependency graph and Node identity. Snapshots bind to the canonical repository and survive later source edits or removal. Storage lookup validates every captured file and returns `pinned-workflow-unavailable` for missing or changed bytes, and for a bundle whose dependency record has a Local World release before 5.4.0 (the JSON Local World). `cloving run continue <run-id> --bundle current` continues such a run with the current workflow; startup refuses reuse of a matching damaged snapshot without repairing it. Before Local World starts, the daemon loads the retained generations needed by unfinished runs. Their starts, replays and continuations use the recorded bundle, including after workflow removal; new submissions use current registrations. A workflow message of a dropped run gets a done answer. No workflow code runs, the daemon records no observation, and the Local World queue stops its retries. Duplicate answers and replay preserve effect receipts and spending.

The retention rule removes old workflow bundles. The daemon examines the bundles at startup and at each retention pass, after it loads the generations of the unfinished runs. It removes a bundle only when all of these conditions are true:

- No unfinished run is pinned to the bundle.
- The bundle is not the current generation of the daemon.
- The bundle was not current during the last `retention.days` days.

The age of a bundle starts at the last time when the daemon used it as the current generation. The daemon records this time at startup, at each retention pass and at each workflow reload. A bundle that was never current gets the time when the daemon wrote it.

Earlier Cloving versions did not record this time. Thus the first pass after an upgrade records the current time for all stored bundles. Then it writes the empty file `workflow-bundles/.current-times`. Each old bundle stays for at least `retention.days` days after the upgrade.

With `retention.action` set to `archive`, the bundle moves to `workflow-bundles/<digest>` in the archive folder. With `delete`, the daemon deletes the bundle. With `retention.days` set to `null`, the daemon keeps all bundles.

The daemon removes a bundle as one unit. It first renames the bundle folder to `.removing-<digest>`, which lookup ignores, and then removes that folder. When a removal stops before its end, the next pass completes it. A removal also deletes the record of the bundle in `.history`, so that a later start can build the bundle again from equal sources. Each removal writes one log line with the digest and the action, for example `retention: archived workflow bundle <digest>`.

Each pass removes no more than five bundles. The next pass continues after the last bundle of the pass before it. Thus a bundle that the daemon cannot remove does not stop the other bundles.

The archive folder can already have a bundle with the same digest. Then the daemon compares all files of the two copies. When the copies are equal, it deletes the `.removing-<digest>` folder. Otherwise it keeps that folder and writes the log line `retention: workflow bundle <digest> not removed (archive-copy-differs)`.

The retention rule also removes old work trees. At each pass, before it moves records, the daemon finds the runs of each work tree from the `started.json` files in `journal/` and `github/`. It adds these runs to the run list of the work tree in `journal/trees/`. The retention rule does not move this folder, so a run stays on the list after its records move to the archive. The daemon removes the work tree, its `cloving/<name>` branch and its attachments folder only when all of these conditions are true:

- All runs of the work tree ended `failed` or `cancelled`.
- Each of these runs ended more than `retention.days` days ago.
- GitHub has no open pull request for the branch.

A run counts for a work tree only when the run did not end before the daemon made the work tree. The daemon reads that time from the modification time (`mtime`) of the `.git` file in the work tree. Thus a new work tree of a target does not count the runs of an earlier work tree of the same target, also when the earlier work tree went away between two passes.

The daemon keeps the work tree when a run is not known, when a run is active or completed, or when the pull request check fails. It also keeps the work tree when it cannot read the `.git` file or the run list of the work tree. The daemon does not change a run list that it cannot read, and the log line names the work tree with `tree-runs-unreadable`. When the daemon cannot read the `journal/trees/` folder, the pass removes no work tree. It never removes the work tree of a `branch:` target. When a work tree is gone, the daemon deletes its run list. With `retention.days` set to `null`, the daemon keeps all work trees. A run whose records moved to the archive before the first pass that wrote the run list is not on the list.

A pass checks at most three work trees with GitHub, and the next pass continues with the others. Each GitHub read stops after 10 seconds, and a stop of the daemon cancels it. Each pass writes one log line, `retention: removed <count> work trees, kept <count> with an open pull request`, with the failures at the end.

### Project and user workflows

At daemon startup, Cloving also checks these folders on both macOS and Linux:

- Project: `.cloving/workflows` under the repository selected by `cloving start --repository REPOSITORY` (the current repository by default).
- User: `$XDG_CONFIG_HOME/cloving/workflows` when `XDG_CONFIG_HOME` is absolute; otherwise `$HOME/.config/cloving/workflows`. macOS uses these same XDG rules.

Missing folders are left absent. Discovery reads top-level `.ts` files, excluding `.d.ts`, and requires a matching `<name>.declaration.json`. A project or user declaration wraps the workflow metadata and lists the effect methods it may request:

```json
{
  "workflow": {
    "workflowId": "project-review",
    "effectLimit": 1,
    "capabilities": ["claude"],
    "input": {
      "maximumBytes": 1024,
      "fields": { "task": { "type": "string" } }
    }
  },
  "methods": { "claude": ["run-turn"] }
}
```

Use one exported async workflow function with `"use workflow"` and the public `cloving/workflows` helpers. Each capability requires a nonempty list of distinct method names. Declaration, source and actual SDK compilation must pass admission before registration. Declaring a method grants no execution authority; the broker still enforces each run's capabilities and budget. Submit inputs with `cloving run project-review --input input.json`.

Only admitted project and user workflows are registered. A refused neighbor does not stop valid workflows from loading. `cloving status --json` exposes `workflowRefusals`; status and watch show each refusal's scope, safe file label and codes without its source text. These codes identify the failed check:

| Codes                                                                     | Meaning                                                                                                 |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `invalid-declaration`                                                     | Missing, malformed or invalid declaration.                                                              |
| `forbidden-import`, `missing-export`                                      | Import outside the public helper surface, or an unavailable named export.                               |
| `unsupported-source`, `dynamic-effect`, `direct-effect`                   | Unsupported source form, a nonliteral effect request, or a direct effect outside helpers.               |
| `undeclared-effect`, `effect-limit`                                       | Requested method absent from the declaration, or statically known work exceeding the limit.             |
| `effect-limit-above-maximum`, `chain-limit-above-maximum`                 | A declared `effectLimit` or `chainLimit` above the operator maximum `limits.effects` or `limits.chain`. |
| `workflow-conflict`                                                       | Conflicting basename, workflow ID or function name across project and user files.                       |
| `unsafe-workflow-path`, `workflow-read-failed`, `workflow-source-changed` | Unsafe file or folder path, unreadable input, or input changed during capture.                          |
| `compile-failed`                                                          | Candidate analysis or SDK compilation could not complete.                                               |

Project and user files form one conflict set; neither scope overrides the other. Sources and declarations are captured at startup. Edits take effect on the next start, when new runs use the newly admitted version. A restored question retains its original prompt and decision identity. After a source edit and a restart, unfinished runs continue on the retained generation that they started with, as the paragraph on `workflow-bundles` above describes, and new runs use the newly admitted version.

Every operator run binds to the daemon's canonical repository, including workflows loaded from the user folder. Its top-level `repository` input comes from the daemon; an input field also named `repository` remains ordinary submitted data under `input.repository`. A repository alias resolves to the same canonical binding. Retained snapshots are repository-bound and cannot be reused for another repository.

Candidate policy checking is available internally through `checkWorkflowCandidate` in `src/workflow-candidate.ts`. It takes serializable analysis facts, an export snapshot and a candidate declaration containing `workflow` and `methods`. Each declared capability requires a nonempty list of distinct method names. The existing workflow sidecar format is unchanged. Results are sorted, unique refusal codes; an empty list grants no admission or execution authority.

The caller supplies imported symbol names, literal effect pairs (`null` represents a dynamic value), direct-effect and unsupported-form findings, and known call and unit totals. Unknown portions of a total still require runtime budget enforcement. This pure checker does not analyze source or verify these facts. The installed admission adapter in `tools/admit-workflow.ts` derives those facts from source and performs SDK compilation; the pure checker alone cannot admit or authorize a run.

## Development of Cloving

The terminal integration test uses `/usr/bin/python3` (Python 3.9 or newer) and its standard `pty` module to exercise a real terminal. No Python packages are needed.

The shell tests require both zsh at `/bin/zsh` and Bash at `/bin/bash`. macOS includes them. Linux contributors and CI runners must install both before setup; on Ubuntu, install the `zsh` and `bash` system packages. The fixtures exercise zsh 5.9 and Bash 3.2 or 5.2, including their real startup files; neither shell's tests are optional. `npm run check:setup` checks that both executables run and reports a missing prerequisite before compilation.

```sh
npm ci --ignore-scripts
npm run check:setup
npm run build
node dist/src/cli.js --help
npm pack --ignore-scripts
```

After a merge or branch update changes `package.json` or `package-lock.json`, rerun `npm ci --ignore-scripts` in the worktree before running checks. Copied `node_modules` can still contain the previous versions; the developer gate rejects a mismatch with the lockfile.

`npm pack` prints the file name of the tarball. Install it into a separate project with `npm install --ignore-scripts --omit=dev /absolute/path/to/TARBALL`, then run `./node_modules/.bin/cloving --version` or `./node_modules/.bin/cloving start`. The package includes the emitted CLI, start program, compiler and workflow templates; startup uses the installed runtime dependencies. The package has no installation hooks. An import of `cloving/workflows` gives the step helpers `loadCycle`, `protectedEffect`, `waitForDecision`, `handoff`, `continueRun`, `waitForRun`, `runCommand`, `sleep` and `waitForCommand`, and starts no service.

`npm run check` and `npm run test:concurrency` currently reject admission because the complete quality policy is not implemented. Setup checks are not product acceptance. State and retained releases will live outside the package installation; installing or updating the package does not activate a daemon or migrate state.

Run `npm run test:scale` on an otherwise idle machine to measure authority opening at 1,000, 10,000 and 50,000 events. This command runs the benchmark alone, without coverage; the regular test suite excludes it. The fixture uses completed runs with budgets, gates and released continuations. It requires each opening to take less than two seconds and the largest opening to take less than eight times the 10,000-event opening. Replay uses the pure reducer with run-scoped projections and preserves shared effect and lease state. Large effect histories, growing gate or pending-intent state within one run, and cancelled-run recovery still require separate scaling work; this benchmark does not establish their bounds. The generated-history parity and tamper tests compare replay with the full reducer and cover every event type. The same command also measures the first status page of a service with 700 runs and 7,000 events, and requires an answer in less than 200 ms. The service keeps the projected authority state in memory, so a status request reads no projected table in full after the start. The expiry check of leases, decisions and command waits also uses this state. It reads the end of the next lease once after each change of the authority state, and it runs no other query until that lease ends. The Solid Objects runtime runs as the only owner of the authority database. It wakes for a change in the service or at the next due time of its work, and it does not poll. It releases the authority actor 500 ms after the last turn, so an idle service renews no lease. With no request and no active turn, the service runs no query.

`npm run check:quality` checks the npm manifest, lock and installed versions, builds the package with `npm run build`, regenerates TypeScript output in memory, inventories first-party files, and runs strict compilation, the proposed module catalog, workflow/effect boundaries, suppression and test-integrity checks, formatting, typed lint, structural checks, clone detection and the regular local test suite. Production modules require at least 90% line, statement and function coverage and 85% branch coverage per file. Coverage uses native V8 ranges mapped to the syntax tree of the exact Node-stripped source; unimported production files fail. Class and named object types allow at most 24 callable members; interfaces allow 10. Clone checks support ordinary TypeScript and JavaScript; JSX is rejected until separately qualified. `npm run check:lint`, `npm run check:format` and `npm run test:quality` run individual development checks.

The gate uses the committed `quality/test-durations.json` record to start files with unknown durations first in path order, then recorded files from longest to shortest, breaking ties by path. Stale entries have no effect. The launcher passes the ordered list directly to Node’s programmatic test runner because CLI discovery sorts positional paths. The test inventory and sorted report stay the same. `npm run record:test-durations` records local times instead, then you commit the JSON. This runs the regular suite with the gate's worker count, timeout settings, isolated environment and V8 coverage, sums each file's top-level test and suite durations in seconds, and writes entries in path order after a successful complete run. Nested tests are not counted twice. Temporary coverage stays outside the repository and is removed afterward. The command accepts the same concurrency and time-factor settings as the gate.

CI shards use times from CI itself, because local times are about three times shorter overall, and the ratio varies from about one to five times per file, which skews the shards. Save the logs of recent green CI jobs with `gh run view <run> --log --job <job> > <file>`, then run `npm run record:ci-test-durations -- <file>...`. The command reads each `end <file> <seconds> s` line of the logs, keeps only files in the test inventory, so nested fixture files with the same name are ignored, and writes the median seconds of each test file, rounded to a tenth. A test file with no time in the logs keeps its previous entry, or has none, and the command names these files. One record serves the Linux and macOS shards, because macOS times follow Linux times closely enough to rank files. Pass only logs of runs that tested the current test files, because a split or changed file keeps its name while its time changes. Include a manual run or a push to `main`, so files that run only on `main` also get a time.

A pull request runs eight duration-balanced Linux shards on Node 26.9.0. A push to `main` runs four shards on each supported Node version. A pull request runs only the platform tests on macOS, in one job with `CLOVING_TEST_SET=platform` and `CLOVING_TEST_SHARD=1/1`. A push to `main`, a merge group and a manual run start six full macOS shards, so each shard stays well under the 30-minute job limit of macOS. A release needs the passed CI of `main` for the tagged commit, so each release has a full macOS run. Linux shard 1 runs the static checks. The macOS jobs set `CLOVING_STATIC_CHECKS=off`, so they skip those checks, which a Linux shard already runs. Each shard builds the package before testing, the same as the local gate, so runtime declarations are available independently of other test files. On a pull request, each shard exports raw production coverage, and a final job checks their joined coverage. That job is not on the critical path of the required checks. A push to `main` runs the same shards with `CLOVING_TEST_COVERAGE=off`, so its test processes collect no coverage, and it skips the coverage job. The required checks remain `quality` and `quality_linux`, and they pass when every shard of their platform passes. Without a shard setting, the local gate runs all checks and coverage as before and ignores `CLOVING_TEST_COVERAGE` and `CLOVING_STATIC_CHECKS`. In CI, each gate step sets `CLOVING_TEST_PROGRESS_FILE` to a file in the temporary folder of the runner. The test reporter appends `start <file>` when a test file starts and `end <file> <seconds> s` when it ends, and the step shows these lines in the job log while the gate runs. A test file that hangs until the job time limit then shows a start line with no end line.

When a test fails, the gate prints a `Failed tests:` list. For each failure, the list shows up to 20 lines of the message: the lines that name an error, the first `at` line of a test or scenario file, and the actual and expected values. A message with none of these lines shows its last 10 lines. The list has at most 200 lines, and each line has at most 500 characters. The gate writes the full test report to a private file in the temporary folder. When a shard fails, CI uploads that report as the `test-report-<system>-<Node version>-<shard>` artifact and keeps it for 7 days.

A pull request runs a slow test file of `quality/main-only-tests.json` only when it changes a trigger path of that file. The list has groups of `files` and `triggers`. A trigger is a path prefix. A listed file runs when a changed path starts with a trigger of its group.

- `test/packed-install.test.ts` runs for a change to `assets/watch-fonts/`, `bin/`, `package-lock.json`, `package.json`, `templates/`, `test/packed-`, `themes/`, `tools/`, `tsconfig.build.json` or `tsconfig.json`.
- The gate tests `test/quality/coverage-volume.test.ts`, `test/quality/project.test.ts`, `test/quality/quality-output.test.ts`, `test/quality/static-checks-setting.test.ts` and `test/quality/worker-hooks.test.ts` run for a change to `.github/workflows/`, `eslint.config.mjs`, `quality/`, `test/quality/`, `test/test-timing.ts`, `tools/` or `tsconfig.json`.

On a pull request, each shard job checks out the merge commit with `fetch-depth: 2`. A step writes the output of `git diff --name-only --no-renames -z HEAD^1 HEAD` to a file and sets `CLOVING_CHANGED_PATHS` to that file. The gate leaves out each listed file that no changed path matches. For each file that it leaves out, the gate prints a `Left out` line with the reason and adds an entry to `leftOut` in its JSON report. A push to `main`, a merge group and a manual run set no `CLOVING_CHANGED_PATHS`, so they run every test file. The coverage job of a pull request joins the coverage of the tests that ran.

A version tag runs no tests, because the `main` CI already tested its commit. The `release_check` job requires that the tagged commit is on `main`, and it waits up to 80 minutes for the `main` CI run of the same commit to pass. Then the publish job builds the package, publishes it and creates the GitHub release.

The quality report includes elapsed time and the effective limit in milliseconds for each bounded command: npm inventory, clone detection, tests and coverage conversion. Commands using more than 80 percent of their limit produce a warning in the JSON report and on stderr after the report. Failed checks print the collected timings and warnings with the original error and a failing exit status. Warnings preserve a passing result. If your change made the check slower, address the warning in the same ticket.

The watch scrolling tests launch an isolated headless Chrome process at desktop and phone widths. They require Chrome on the test machine. Run them with `node --test test/watch-scrolling.test.ts`. The fixture serves bundled Preact and board data over loopback and blocks external page resources.

To check the 390 px expansion race, run both phone scrolling scenarios twenty times with the CI timing factor:

```sh
for run in $(seq 1 20); do
  CLOVING_CHECK_TIME_FACTOR=3 node --test --test-name-pattern='CLV-(134|196).*390px$' test/watch-scrolling.test.ts || exit 1
done
```

The expansion helper waits for two animation frames before horizontal input. Resolving in the first callback can send the gesture before the widened Done column renders, leaving the board at its old horizontal scroll limit even after scrolling settles. The regression delays that rendering pass with `testMilliseconds(250)` and keeps the full card visibility assertion. A failure reports the card, column and board rectangles, both scroll positions and the viewport; compare the card's right edge with the board's right edge to distinguish horizontal clipping from an incomplete vertical scroll.

Before a ticket report, commit your work and run `npm run check:clean`. It refuses uncommitted changes, archives the committed tree of `HEAD` into a temporary directory, copies the worktree's `node_modules`, and runs `node tools/check-quality.ts` there with the same environment and exit code. Ignored files are absent, so tests that rely on stale local files fail. The gate builds `dist/` again from the committed sources. The temporary copy is removed after success, failure or SIGINT/SIGTERM interruption.

After merging dependency changes, run `npm ci --ignore-scripts` in the worktree before checking it. Copied dependencies can belong to an earlier lockfile; `check:clean` copies them unchanged. An `installed-lock-mismatch` requires refreshing that installation and rerunning the checks.

Set `CLOVING_CHECK_TIME_FACTOR` to a whole number from 1 to 9 (default 1) to multiply the developer gate test and coverage command time limits, the clone detection time limit (30 seconds by default), the inner hook check limit (15 seconds by default), and the installed hook limit (30 seconds by default). With factor 3, the clone detection limit is 90 seconds and the hook limits are 45 and 90 seconds, respectively.

Set `CLOVING_CHANGED_PATHS` to a file of NUL-separated relative paths, for example the output of `git diff --name-only --no-renames -z main`. The gate then leaves out each file of `quality/main-only-tests.json` that no changed path matches, with or without a shard setting. Without the setting, the gate runs every test file and does not read the list. Keep the files and the triggers of each group sorted, with no duplicates. Each listed file must be in the test inventory and in one group only, and a trigger of its group must match the file itself. The gate fails when the file is not readable, when a path is empty or absolute, or when the list is not valid.

Set `CLOVING_TEST_SET` to `all` (the default) or `platform`. With `platform`, the gate runs only the test files in `quality/platform-tests.json` and splits them by `CLOVING_TEST_SHARD`, which the setting needs. The list names the tests of code that is different on macOS, for example the `lsof` process reads, the macOS reads of a workflow folder, the stop of a probe process group, the `sysctl` memory pressure and the real browser tests. When a test is the only test of a macOS branch, add it to the list, else the joined coverage of a pull request can fail. Keep the list sorted, with no duplicates. The gate fails when a listed file is not in the test inventory. Invalid values fail with an error.

Set `CLOVING_STATIC_CHECKS` to `on` (the default) or `off`. With `off`, a shard does not run the static source checks. CI sets it to `off` on the macOS jobs, because Linux shard 1 already runs those checks. Without a shard setting, the local gate runs the static checks and ignores the setting. Invalid values fail with an error.

Set `CLOVING_TEST_CONCURRENCY` to a whole number from 1 to 16 to override the developer gate's test worker count. Without the setting, the gate uses `CLOVING_CPU_SHARE` (at most 16) when a Cloving turn gives it. Else it uses one fewer worker than the available cores, with a minimum of 2 and a maximum of 4. macOS CI sets it to 3 and Ubuntu CI sets it to 4. CI also sets `NODE_OPTIONS` to `--max-old-space-size=4096`, because the gate process needs about 2 GB of heap, and the hosted macOS runner gives only about 2 GB by default. Fork pull requests and other events use GitHub-hosted runners. Pushes start CI only for `main` and `v*` tags. A new push to a pull request cancels the older CI runs of that pull request, and a new manual run cancels the older manual runs of its branch; runs of `main` and of tags are never cancelled. Invalid values fail with an error.

Tests that stop a child process should await `stopChild` from `test/stop-child.ts`. Use `stopChildGroup` for a detached process group, including descendants whose leader has exited. Both helpers send `SIGTERM`, wait up to five seconds times `CLOVING_CHECK_TIME_FACTOR` for exit, then escalate to `SIGKILL`. When a test requires a hard crash or an unresponsive child, start that child with `NODE_V8_COVERAGE` omitted so a kill cannot interrupt its coverage recording. Keep coverage enabled for ordinary child runs and recovery runs.

The catalog and checker configuration are local proposals. The bounded SDK artifact, dependency-surface, production-coverage and mandatory-test inventory components have local qualification fixtures. Protected activation of their records, verifier execution and hooks remain pending. Dependency snapshots and supplied review records cannot activate a candidate. The local quality command cannot accept a product candidate. Static workflow checks are not isolation or replay proof. Deterministic sequencing fixtures qualify the test mechanism; they do not prove ownership or storage concurrency in the service.

The coverage profile supports strip-only TypeScript and JavaScript (`ts`, `mts`, `cts`, `js`, `mjs`, `cjs`). It rejects source-map and coverage-ignore patterns interpreted by the provider, including patterns inside strings. Native V8 limitations around throwing calls and default arguments remain; coverage does not replace behavioral assertions. Production roles come from the complete module catalog, independently of which files tests import. Nested npm workspaces and unsupported dependency directory links fail explicitly until qualified.

For trusted development fixtures, `npm run build:workflows -- SOURCE_DIRECTORY OUTPUT_DIRECTORY` runs the selected directive compiler with deterministic manifest ordering. Run the compiler in an isolated fixture project; its output directory must resolve that project's installed `workflow` dependency. Compiler caches and generated handlers stay outside the application source tree. Generated handlers are development artifacts and do not grant authority to execute effects.

SDK qualification uses a fixed logical output path and an empty root TypeScript configuration. Its separate input preflight rejects ancestor/nested compiler configuration, outside first-party inputs, dynamic/CommonJS loading and ambiguous local declaration/runtime resolution. Record the full installed tool/helper closure and every generated handler, manifest and debug artifact, then regenerate at the same logical path and compare preserved bytes. The direct build command does not authenticate these records. Real packed-helper execution is qualified with a disposable prototype.
