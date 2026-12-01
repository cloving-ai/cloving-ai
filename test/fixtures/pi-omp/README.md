# Pi and omp JSON turn captures

`pi-1.7.0-json-turn.json` is the standard output of `pi --mode json` from `@earendil-works/pi-coding-agent` 1.7.0. `omp-19.4.0-json-turn.json` is the standard output of `omp --mode json --auto-approve` from `@oh-my-pi/pi-coding-agent` 19.4.0. Each file holds the output lines of one turn as a JSON array of events. The prompt was `say hi`.

Both turns ran in a throwaway container with Node 24 against a local stand-in for an OpenAI-compatible chat endpoint that returns a fixed streamed reply. No provider, login or key took part, so these captures show the event shapes of the CLI and say nothing about real model behavior.

Two edits keep the files short and path-free: the session `cwd` is `/work`, and the text of the `system` message (its sections and tool descriptions) is replaced with `<trimmed>`. Every event type and field name is as the CLI printed it. The same turn on Pi 1.5.2 and omp 18.22.2 printed the same event types in the same order.
