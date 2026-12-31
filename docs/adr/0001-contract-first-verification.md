# ADR 0001: Contract-first verification

## Status

Accepted, 2026-12-28

## Context

Coding agents can write code quickly, so checking that the code is correct is
now the slow part of review. Reading every line of generated code does not
scale, and example tests written by the same agent that wrote the code tend to
repeat that agent's assumptions. What a change must do is better stated once,
as an executable contract that a machine can check on every run.

## Decision

Review contracts rather than agent code line by line.

- **Executable contracts at boundaries.** Where data crosses a boundary, such
  as configuration files, external API responses, workflow options, and parsed
  identifiers, state the expected shape and invariants as a schema (for
  example, JSON Schema, Zod, or Effect Schema). A boundary that already has a
  JSON Schema contract, such as configuration, keeps it; no migration is
  required. Validate input at the boundary and reject malformed data with a
  clear error instead of letting it fail later.
- **Property tests, not only examples.** Pair each contract with property-based
  tests (fast-check) that feed randomized and adversarial inputs. Do not rely
  only on example tests written alongside the implementation.
- **High-leverage seams only.** Put contracts where malformed data or a broken
  invariant causes real failures: parsers, external API seams, configuration,
  state machines, and budgets. Skip routine glue.
- **Resource budgets.** Where it matters, set ceilings such as query counts,
  allocation, or time in CI, so a performance regression fails as loudly as a
  logic bug.
- **Lock the oracle.** The contracts, their property tests, the resource
  budgets, and this ADR form the oracle. A required CI guard fails any pull
  request that weakens or removes part of it. Any weakening needs an explicit
  decision by a maintainer.
- **Three-question pull request review.** Did a contract, schema, or trust
  boundary change? Do the contracts match the requirement? Did the harness
  (contracts, property tests, and budgets) pass?

Runtime checks and property tests are not proofs. Passing them shows that the
checked cases behaved as specified; it does not formally verify the code. Do
not describe code as "formally verified" unless a proof tool actually checked
it.

## Consequences

- Review focuses on whether the contract says the right thing and whether the
  checks passed, instead of on every line of implementation.
- Contracts and property tests add some code and some test time, so they are
  added at the seams where they pay off, not everywhere.
- Changing a contract on purpose is still possible, but it is a visible,
  deliberate maintainer decision rather than a side effect of an
  implementation change.
- The CI guard and the list of guarded paths are added in later changes; until
  then, reviewers apply the weakening rules below by hand.

## What counts as weakening a contract

Any of the following weakens the oracle and needs an explicit maintainer
decision:

- Removing a schema or contract, or loosening one so that it accepts input it
  previously rejected or stops checking an invariant.
- Deleting, skipping, or narrowing a property test, or reducing the number of
  runs it performs.
- Raising or removing a resource budget.
- Removing paths from the list the CI guard protects, or narrowing that list.
  Adding paths to the list strengthens the guard and is not a weakening.
- Editing this ADR.
