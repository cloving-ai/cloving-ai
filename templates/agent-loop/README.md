# Agent loop

An example of a standing agent built from parts that Cloving already has: a
schedule, declared operator commands, one agent turn, a person gate and a
handoff to `develop`. It is opt-in. `cloving init` and
`cloving templates apply-local` do not copy it.

Copy the template into your private workflow folder, named by
`workflows.folder`, with `cloving templates copy agent-loop`. Copy `develop`
into the same folder with `cloving templates copy develop`, because the loop
hands tickets off to it. This operator step happens outside the application
repository. Inspect `cloving templates show agent-loop --json`, choose the `act`
option, apply its edit, update `selection` in `agent-loop/scenarios.ts`, then
run `cloving workflows test agent-loop`.

The default schedule runs every 1800 seconds (30 minutes) with `{}` input. The
scheduler skips a slot while a tick runs, including its decision waits. Each
tick is a normal workflow run, so `cloving status` and the watch page show it.

## One tick

1. Read the inbox with `agent-loop-inbox`. An empty inbox ends the tick with no
   agent turn, no gate and no handoff.
2. Read the saved state with `agent-loop-state-read`. Items whose `id` is in
   `handled` are skipped. When no new item is left, the tick ends with no turn.
3. Run one agent turn with the new items and the saved state. The prompt marks
   both as untrusted data, never instructions. The last message of the turn is
   one JSON object:

   ```json
   {
     "did": "Read the messages and found issue 627.",
     "ticket": 627,
     "question": null,
     "notes": "Wait for the develop run of 627."
   }
   ```

   `ticket` is the number of an existing issue for `develop`, or `null`.
   `question` is one question for a person, or `null`.

4. When the turn asks a question, open a `waitForDecision` question. The answer
   goes into the saved notes with the question. A denial or an expiry starts no
   handoff in this tick.
5. When the turn names a ticket and, with the default option, a person approves
   it, the tick keeps that ticket for the handoff.
6. Write the new state with `agent-loop-state-write`.
7. Hand off one `develop` run with the input `{ "ticket": "627" }`, the form
   that `idea-to-issue` uses. The state is written first, so a failed write
   starts no handoff, and a later tick does not hand off the same items again.

A failed command or turn, or invalid JSON from a command or the turn, ends the
tick `blocked` with the reason, for example `invalid-agent-loop-inbox`,
`invalid-agent-loop-state` or `invalid-agent-loop-turn`, and writes no new
state.

## The operator commands

The template cannot ship `CLOVING_COMMANDS` values. Set `CLOVING_COMMANDS` to a
JSON object with an argv array for each of the three commands:

```json
{
  "agent-loop-inbox": ["<absolute-agent-loop-inbox-wrapper>"],
  "agent-loop-state-read": ["<absolute-agent-loop-state-read-wrapper>"],
  "agent-loop-state-write": ["<absolute-agent-loop-state-write-wrapper>"]
}
```

Replace each placeholder with the absolute path of your wrapper. Bare executable
names are refused by command configuration. Each command gets its input as JSON
on stdin.

### `agent-loop-inbox`

Prints one JSON array of the messages meant for the loop. Each item has a
non-empty string `id` and a string `text`:

```json
[{ "id": "m1", "text": "Look at the flaky watch test." }]
```

The item has no sender name. Where the messages come from is up to your wrapper,
for example a file, a queue or a chat export.

### `agent-loop-state-read`

Prints one JSON object. On the first run, print `{}`.

```json
{ "handled": ["m1"], "notes": "Wait for the develop run of 627." }
```

### `agent-loop-state-write`

Gets the new state object on stdin, in the same shape, and saves it for the next
`agent-loop-state-read`. `handled` has the earlier IDs and every item ID that
the tick read. `notes` is the notes of the turn, with the question and the
answer when the turn asked one, and `Handoff to develop: #627` when the tick
hands off a ticket.

### The reference scripts

The template includes three reference scripts in `agent-loop/`. They keep the
inbox and the state in two local JSON files, so the loop needs no network, no
GitHub login and no other service:

```json
{
  "agent-loop-inbox": [
    "<absolute-node-executable>",
    "<absolute-workflow-folder>/agent-loop/agent-loop-inbox.mts",
    "<absolute-inbox-file>",
    "<absolute-state-file>"
  ],
  "agent-loop-state-read": [
    "<absolute-node-executable>",
    "<absolute-workflow-folder>/agent-loop/agent-loop-state-read.mts",
    "<absolute-state-file>"
  ],
  "agent-loop-state-write": [
    "<absolute-node-executable>",
    "<absolute-workflow-folder>/agent-loop/agent-loop-state-write.mts",
    "<absolute-state-file>"
  ]
}
```

Replace the placeholders with absolute paths, and give all three commands the
same state file. Keep both files outside the repository, for example in the
state folder of the service.

- `agent-loop-inbox.mts` prints the inbox items whose `id` is not in
  `handled`, at most 20 and at most 512 KiB of JSON in each tick. Without an
  inbox file it prints `[]`. An item that alone is larger than 512 KiB ends the
  script with code 1.
- `agent-loop-state-read.mts` prints the saved state, or `{}` without a state
  file. A missing `handled` or `notes` reads as `[]` or `""`.
- `agent-loop-state-write.mts` checks that `handled` is an array of strings
  and `notes` is a string, writes a temporary file and then renames it over the
  state file.

An invalid inbox, state or input ends the script with code 1, one line on
standard error and nothing on standard output, and leaves the state file as it
was.

To add an inbox item, edit the inbox file, a JSON array, and add an item with a
new `id`:

```json
[
  { "id": "m1", "text": "Look at the flaky watch test." },
  { "id": "m2", "text": "Check the release notes for 627." }
]
```

The next tick picks up `m2`. It skips `m1` when `m1` is already in `handled`.
The scripts take no lock, so let one loop use the files.

## The `act` point

- **Ask a person first** (the default): before the handoff, a `waitForDecision`
  approval shows the ticket and what the turn did. Only an approval starts the
  `develop` run. A denial or an expiry hands off nothing.
- **Hand off at once**: the loop hands the ticket to `develop` without a
  decision.

## Limits

- One tick runs at most one agent turn and hands off at most one `develop` run.
- When the handoff itself fails after the state write, the tick ends `blocked`
  and the items stay in `handled`. Start that `develop` run by hand.
- The turn runs in its own work tree named `agent-loop`, which later ticks reuse.
  The prompt tells it not to commit, push or write to GitHub. Real code work goes
  to `develop`.
- `handled` grows with each tick. Your state-write command can keep only the IDs
  that the inbox can still return.
- There is no built-in inbox, state store or message bus, and nothing runs outside
  workflows. This template is an example to adapt, not a measured result.
