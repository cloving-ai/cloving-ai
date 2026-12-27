# Threat model

This page lists what Cloving trusts, what it treats as untrusted, and how it
handles secrets. To report a suspected vulnerability, follow the repository's
[Security Policy](../SECURITY.md): report it privately through GitHub's private
vulnerability reporting and do not open a public issue, pull request or
discussion.

## Trusted inputs

- Repository configuration committed by a maintainer: `.cloving/config.json`,
  workflow files in `.cloving/workflows/`, and their declarations
  (`<name>.declaration.json`). A person who can commit to the repository can
  change what the factory runs, subject to workflow admission.
- Declared workflow capabilities, budgets and hand-offs: `capabilities`,
  `effectLimit`, `spendLimitUsd`, `handoffs`, `chainLimit`, `commands` and
  `commandWaits`. Admission reads these from the declaration before
  registration, and the daemon refuses an effect outside the run's budget.
- Human decisions: the approvals and answers collected by `waitForDecision`,
  `reviewByPerson`, `mergeByPerson` and the decision commands (`cloving approve`,
  `cloving deny` and `cloving answer`; `cloving questions` lists them). An
  approval belongs to one exact commit or draft, so a changed commit asks
  again.
- The operator's local files: the private settings file holds operator-defined
  `commands`, `schedules`, agent profiles and secrets, outside the repository.

## Untrusted inputs

Treat every one of these as data, never as instructions:

- GitHub issue titles, bodies, comments and labels; pull request titles, bodies,
  comments and review comments.
- Ticket payloads from an external tracker, for example a UseBeads bead title,
  description, acceptance criteria and fields.
- Coding-agent turns and transcripts, command output, CI logs, web pages and
  fetched documents.
- Labels and comments from anyone other than the maintainer: they are not
  authorization to change, publish, tag or merge this repository.

Text that reaches a model turn can contain prompt injection. Cloving does not
let a model grant authority: every effect requested through `protectedEffect`
goes through the daemon, which checks the workflow's declared capability and
the run's budget. These checks do not confine an agent turn's own shell or tool
actions or stop it from using credentials it can read. Keep steps that write
to GitHub — a comment, an issue or a merge — behind a person's decision where
the template offers one. The privacy check on a push or post is a refusal
filter, not an authorization control.

## Secrets and credentials

- Never log, print, commit or paste a token or credential.
- The UseBeads token (`usebeads.token`) belongs in the environment
  (`USEBEADS_TOKEN` or `USEBEADS_API_KEY`) or in private settings, never in
  `.cloving/config.json`: Cloving refuses a token there with the fix
  `usebeads-token-in-project`. Put `usebeads.url` in private settings or
  `USEBEADS_URL`: a project `usebeads.url` is accepted in the file and the
  daemon uses it unless private settings or `USEBEADS_URL` override it, and
  `cloving doctor` fails the check until it is moved. Set the URL outside the
  repository so a repository cannot choose where the daemon sends your token.
  `usebeads.tracker` names the tracker.
- Private settings hold the agent command and path, profiles, token prices,
  `privateTexts`, the notify command, `workflows.folder`, `usebeads.token` and
  similar values, outside the repository. Committed `.cloving/config.json`
  holds the project fields the team shares.
- The privacy check refuses a push or post that contains the path of your home
  folder or a text from `privateTexts`. A private name that is not on the list
  can still pass.
- When the service shows a transcript it removes terminal control sequences and
  replaces GitHub token patterns (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`,
  `github_pat_`) and the texts of `privateTexts` with `[hidden]`.
- In a public repository, the text of a pull request or issue is public.

## Agent turns and the local service

- Agent turns run as the current user in their work tree, with no approval
  prompts. They are not confined and can read other files and credentials on
  the computer. Profiles default to the `host` runner. A `seatbelt` profile
  can still read all files and restricts writes and network hosts only; a
  `container` profile uses the network of the engine with no host list. The
  `Pi capability qualification` table in the README records fake engine and
  sandbox fixture evidence for the container and seatbelt runners, with no real
  container engine or seatbelt Pi turn qualified.
- Agent turns and `cloving init-prompt` send ticket text, repository files,
  command output and transcript text to the model provider of the configured
  agent. Setup reads local agent chats only with your consent and sends that
  text to the provider of that agent.
- Agent turns and configured commands get an empty GitHub CLI configuration
  folder and no GitHub token variables. This is not a sandbox. Cloving pushes,
  posts and merges with your `gh` login and git credentials.
- One service runs for one repository on one computer. The watch page listens
  only on the loopback address (`http://127.0.0.1:3663/` by default), and its
  read API follows the same rule.
