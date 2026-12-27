# Weekly maintenance dry runs

These checks run the `docs-drift` and `dependency-audit` templates against a
fresh clone of this repository without changing tracked files in the clone,
opening issues, or opening pull requests. Run them from a checkout with its
dependencies installed (`npm ci --ignore-scripts`).

```sh
SOURCE="$(git rev-parse --show-toplevel)"
ROOT="$(mktemp -d)"
git clone --quiet --branch main https://github.com/cloving-ai/cloving-ai.git "$ROOT/repo"
cd "$SOURCE"
cloving() { node "$SOURCE/src/cli.ts" "$@"; }
cloving templates copy docs-drift --repository "$ROOT/repo"
cloving templates copy dependency-audit --repository "$ROOT/repo"
cloving templates copy dependency-ticket --repository "$ROOT/repo"
cloving workflows test docs-drift --repository "$ROOT/repo"
cloving workflows test dependency-audit --repository "$ROOT/repo"
cloving workflows test dependency-ticket --repository "$ROOT/repo"
```

`dependency-audit` hands findings to `dependency-ticket`, so copy both templates
into the same clone. `workflows test` admits each workflow and runs its template
tests.

For the read-only invocations, authenticate a throwaway GitHub CLI configuration
folder, then run each template's scan script from the clone. Neither script
writes its output file, changes tracked files in the clone, or posts a GitHub
issue.

```sh
mkdir -p "$ROOT/gh" "$ROOT/state"
GH_CONFIG_DIR="$ROOT/gh" gh auth login

cd "$ROOT/repo"
node "$ROOT/repo/.cloving/workflows/docs-drift/docs-candidates.mts" \
  "$ROOT/gh" "$ROOT/state/docs-record.json" \
  README.md AGENTS.md SECURITY.md 'templates/*/README.md'
node "$ROOT/repo/.cloving/workflows/dependency-audit/audit-candidates.mts" \
  "$ROOT/gh"
```

`docs-candidates.mts` prints a JSON object with the commit, branch, and a list
of documentation candidates with the count of changed code names mentioned by
each document. `audit-candidates.mts` prints a JSON array of vulnerable package
candidates from `npm audit`, the installed dependency tree, and open
`cloving: security` issues; it installs and audits inside a temporary git
worktree, then removes it.

To run that behavior as a test (using fake GitHub and npm commands):

```sh
cd "$SOURCE"
node --test test/dogfood-maintenance.test.ts
```
