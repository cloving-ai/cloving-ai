# Idea to issue

Copy this template with `cloving templates copy idea-to-issue`. Answer its four
questions using `cloving templates show idea-to-issue --json`, apply the indicated
imports and declaration edits, and run `cloving workflows test idea-to-issue`.
The copied workflow accepts an `idea` string.

The default workflow researches the idea, runs a turn to correct its draft, posts
after the existing privacy check, and hands the issue to the repository workflow
named `develop`. Copy the develop template or set `targetWorkflow` in
`idea-to-issue/next.ts` and `workflow.handoffs` in the declaration to your declared
development workflow. Its input must accept a `ticket` string.

To read the draft yourself, select `review.person`. To approve publication, select
`post.person`. Each choice captures the draft through `github capture-draft`
before opening its approval gate. The gates show the captured text. The issue post
checks every captured digest against the text it posts. A changed draft, denial,
or expired gate stops the run and leaves the work tree and draft available.

To queue the issue, select `next.queue`; this adds `cloving: ready`. To leave it
alone, select `next.nothing`. Both declarations have `handoffs: []`, and neither
needs a develop workflow. A failed handoff returns the issue to the queue.

To file the draft as a UseBeads bead instead of a GitHub issue, select
`file.usebeads`. The post captures the draft with `github capture-draft` and then
creates one bead with `usebeads create`, using the draft heading as the title and
the rest of the draft as the description. A bead title stops at 500 UTF-8
bytes; when the heading is shortened, the full heading starts the description.
That selection requires `post.privacy`
and either `next.develop` or `next.nothing`, because a bead has no GitHub issue to
label. Add `usebeads` to `workflow.capabilities` and `methods.usebeads: ["create"]`.
In `methods.github`, add `capture-draft` and remove `create-issue`; keep `label`
with `next.develop`, where `next.ts` still reaches the queue step, and remove it
with `next.nothing`. A failed handoff leaves the bead in place and adds no label.
The daemon scans GitHub issue text and each UseBeads create payload against
`privateTexts` before posting. A UseBeads create without a nonblank
`privateTexts` setting fails with `private-texts-not-set`, and text that
contains a private string, private path, email, mention, unsafe link or secret
fails with `private-path-in-change` without echoing it. A bead title over 500
UTF-8 bytes fails with `usebeads-invalid-input`. The UseBeads preflight has no GitHub repository identity,
so it skips the GitHub-only check for another repository's issues. `private-texts` stays in the
`needs` of the selected options. A replay of the same post reuses the effect's
idempotency key so no duplicate bead is created. The handoff passes the bead ID
as `ticket`.

Every GitHub issue post and UseBeads bead create requires `privateTexts`
containing at least one nonblank item. Human approval does not bypass the
privacy check. Run `cloving doctor` for the `needs` codes in the selected
options. Update `selection` in `idea-to-issue/scenarios.ts` to match the choices
so the copied tests verify their expected behavior.
