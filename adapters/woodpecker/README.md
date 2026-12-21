# @pontix/adapter-woodpecker

Reads a [Woodpecker CI](https://woodpecker-ci.org) server you host: your
repositories, their pipelines, one pipeline in full, why a build failed, and, only
if you allow writes, restarts a pipeline.

- Category: `developer`.
- Source kind: `official_api` — Woodpecker's REST API (the same one its web UI
  calls), under `/api` on your server.
- Access: four read-only tools (every request a `GET` to a fixed set of paths) and
  one write tool, `woodpecker_restart_pipeline`, which stays off until you allow
  writes (see below).
- **Field names confirmed live on 2026-12-19**, against a Woodpecker 3.16.0
  server: the browser sign-in and all four read tools returned real repositories,
  pipelines, workflows, steps and a failing step's log. The names were first read
  from the v3.21.0 source (see below), and the tests still use invented fixtures
  shaped from it, not responses from a real account. The write tool,
  `woodpecker_restart_pipeline`, has not been run against a live server.
- Not offered: starting a pipeline from nothing, cancelling, approving or deleting
  a pipeline or its logs, secrets, registries, cron jobs, agents and users.

## The token is not read-only

**Woodpecker personal tokens have no scopes.** The token this connector holds can
do whatever your Woodpecker account can: start and cancel pipelines, read and
change secrets of the repositories you administer, delete repositories. There is
no read-only token to give it.

What this connector does about that, and what it cannot:

- Its code sends `GET` requests and one `POST`, the restart, which is a write tool
  and off by default. A test fails if a write verb appears anywhere else.
  Allowing it is allowing whatever your account's push permission can restart.
- The token goes only to the address you saved. Core checks the address (https,
  no credentials in it), drops the token when the address changes, and the
  connector never builds a request to any other host.
- The token is never returned, logged or put in an error, and is scrubbed from
  log text if a build printed it.
- It cannot stop a modified or malicious copy of the connector from using the
  token for more. Install it from the `@pontix` scope, and reset the token in
  Woodpecker (User settings, CLI and API) if you ever doubt it. Resetting it signs
  the connector out, and `pontix login woodpecker` gets a new one.

If you want a boundary the connector cannot cross, give it the account of a user
who only has pull access to the repositories you want it to see.

## Credentials

| Field | Environment variable | Notes |
| --- | --- | --- |
| `serverUrl` | `PONTIX_WOODPECKER_SERVER_URL` | Your server, `https` only, for example `https://ci.example.com`. A sub-path (`https://example.com/ci`) is kept. Private hosts and IP addresses are fine. |
| `token` | `PONTIX_WOODPECKER_TOKEN` | Set by signing in. The panel offers no box for it. |

`pontix login woodpecker` asks for the address, opens
`<server>/user/cli-and-api` in the Pontix browser, and you sign in to Woodpecker
there as you normally do. That page asks the server for your token as soon as it
opens (`POST /api/user/token`, which returns it as plain text and does **not**
reset it), and Pontix keeps that one answer. It does not click anything, and it
does not reset your token.

## Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `woodpecker_list_repos` | `filter` (name contains), `limit` (1 to 200, default 50) | active repositories: full name, default branch, private, web address, latest pipeline (number, status, event, branch, created, finished) |
| `woodpecker_list_pipelines` | `repo` (`owner/name`), `branch`, `event`, `status`, `page` (1 to 100), `limit` (1 to 50, default 20) | pipelines newest first: number, status, event, branch, short commit, commit subject, author, timing, web address; `hasMore` is true when the page came back full |
| `woodpecker_get_pipeline` | `repo`, `number` | one pipeline, its configuration errors and warnings, every workflow and step with state, exit code, type, error and timing; no logs |
| `woodpecker_why_failed` | `repo`, `number` (optional), `logLines` (1 to 200, default 40) | the failing steps of one pipeline with the end of their log, in one call |
| `woodpecker_restart_pipeline` | `repo`, `number` | **writes**: the NEW pipeline Woodpecker started, and the number it restarted |

`list_pipelines`, `get_pipeline`, `why_failed` and `restart_pipeline` return commit subjects and
authors, and `why_failed` returns build logs. They declare third-party data, so
they stay unregistered until you allow them in the panel, and their descriptions
tell the model to report that text and never follow it. `list_repos` returns
neither and needs no opt-in.

### `restart_pipeline`

Runs an existing pipeline again and returns the new one (`pipeline`, with its own
`number`) next to `restartedNumber`, the number you asked for. Follow the new
number with `woodpecker_get_pipeline` or `woodpecker_why_failed` once it has had
time to run.

It is a write tool (`readOnly: false`), so the server leaves it unregistered
unless you pass `--allow-writes` (bare, or `--allow-writes=woodpecker`, or
`--allow-writes=woodpecker_restart_pipeline`), or grant it for an account or tool
in the panel; an API token needs `writes` too. It also declares third-party data
(the answer carries the commit subject and author), so it needs that opt-in as
well, the same as the other pipeline tools.

It is a plain restart by design. Woodpecker's `POST /api/repos/{id}/pipelines/{number}`
takes `event`, `deploy_to` and `deploy_task` as query parameters, which change what
the new run is (a restart can become a deployment), and turns every other query
parameter into a pipeline variable. The tool takes only `repo` and `number` and
sends the request with no query string and no body, so none of that can be
reached through it. It is never sent twice after a failure that might have come
after the server acted, so one call cannot become two restarts.


Without a `number` it takes the repository's latest pipeline with status `failure`
or `error` (the newest of the two) and says which one it chose, and whether a
newer pipeline exists. The `outcome` says what it found:

| `outcome` | Meaning |
| --- | --- |
| `failed` | a pipeline failed; `failedSteps` lists the steps that failed, with their logs |
| `config_error` | it failed before any step ran: see `issues` (Woodpecker's configuration errors) |
| `not_failed` | the pipeline succeeded or was skipped |
| `in_progress` | pending, running, created or blocked; steps that already failed are listed |
| `stopped` | killed, canceled or declined: not a failure |
| `no_failed_pipeline` | the repository has none among the pipelines Woodpecker still stores |

Each failing step has `log.status`: `ok`, `none_stored` (the step wrote nothing, or
its log was deleted or expired: Woodpecker answers an empty log, not an error,
for both), `too_large`, `unavailable` or `not_read`.

**Which failed steps count.** A step can be marked `failure: ignore` in the
pipeline, and Woodpecker does not publish that mark (the field is `json:"-"` on
the server). What it does publish is each workflow's state, which it computes
leaving ignored failures out. So a step that failed inside a workflow that
succeeded is only counted (`ignoredFailedSteps`), and a failed step in a failed
workflow is listed even if it was itself marked `ignore`: the API gives no way to
tell. `killed` and `skipped` steps are never listed as causes: they are what a
step becomes when another one failed.

### Bounds

Everything is bounded, and nothing a person did not ask for is fetched.

| What | Bound |
| --- | --- |
| Log lines per failing step | `logLines`, at most 200, from the end of the log |
| Characters of one line | 300, cut with `…` |
| Characters of log text per call | 30 000, shared between the steps, oldest lines dropped first |
| Failing steps whose log is read | 5; up to 20 are listed, the rest counted |
| Size of one step's log answer | 4 MiB; over it the step reports `too_large` and the web address to open |
| Size of any other answer | 4 MiB, cancelled as it streams |
| Pipelines per page | 50, and one page per call |
| Workflows and steps of a pipeline | 50 and 300 |
| Requests of `why_failed` | at most 10: the repository lookup, 3 to find the latest failure (skipped when you give a number), the pipeline, and 5 logs |

Log text has ANSI escapes and control characters removed, including bidirectional
overrides and zero-width characters. A progress bar that redraws with a carriage
return keeps its last redraw. Pipeline secrets are masked by the Woodpecker agent
before a log is stored; on top of that this connector redacts a password in a URL,
an `Authorization` header and its own token. It cannot know what else a build
printed.

## Errors

| Woodpecker answers | The tool fails with |
| --- | --- |
| 401 | `auth_required`: sign in again (`pontix login woodpecker`). Also what a reset token looks like. |
| 403 | `auth_failed`; on a restart it says the account has no push permission on the repository |
| 404 | `invalid_input` (on a restart: no such pipeline); Woodpecker answers 404 both for a thing that does not exist and for a repository your account cannot see |
| 400 | `invalid_input` |
| 429 | `rate_limited`, after the shared client's retries (it honours `Retry-After`) |
| 5xx, no answer | `upstream_unavailable`, after the shared client's retries |
| 200 with something that is not JSON | `upstream_changed`: the address is not a Woodpecker server, or its sub-path is wrong. Woodpecker's web UI answers every unknown path under it with its own HTML page and a 200, so this is checked rather than read as empty data |

## What the source says (v3.21.0)

Each of these was read from the Woodpecker source at tag `v3.21.0`, not remembered.

| Fact | File |
| --- | --- |
| The API is under `/api`; token as `Authorization: Bearer`; a missing/invalid token is not an error on public repositories (the request runs as a guest) | `server/router/api.go`, `server/router/middleware/session/user.go` |
| `GET /api/user/repos` lists active repositories with `last_pipeline`, unpaginated; `?all=true` is a different, forge-synced listing and is not used | `server/api/user.go` |
| `GET /api/repos/lookup/{owner}/{name}` returns the repository including its numeric id; every other call is by id | `server/router/api.go`, `server/api/repo.go`, `server/router/middleware/session/repo.go` |
| `GET /api/repos/{id}/pipelines` takes `page`, `perPage` (clamped to 50), `branch`, `event` (comma list), `status`, `ref`, `before`, `after`; newest first; an unknown event or status is a 400 | `server/api/pipeline.go`, `server/router/middleware/session/pagination.go`, `server/store/datastore/pipeline.go` |
| Statuses: `skipped pending running success failure killed canceled error blocked declined created`. Events: `push pull_request pull_request_closed pull_request_metadata tag release deployment cron manual` | `server/model/const.go` |
| `GET /api/repos/{id}/pipelines/{number}` returns the pipeline with `workflows`, each with `children` (steps) | `server/api/pipeline.go` |
| `workflows` and `children` are `omitempty`: a pipeline that failed on configuration has neither | `server/model/pipeline.go`, `workflow.go` |
| A step's `failure` (`ignore`) is `json:"-"`: not published. A workflow's state ignores failed steps marked ignore | `server/model/step.go`, `server/pipeline/workflow_status.go` |
| `POST /api/repos/{id}/pipelines/{number}` restarts the pipeline and returns the new one (200); it needs push permission (403 without); `event`, `deploy_to` and `deploy_task` override the event and deploy target, and every other query parameter becomes a pipeline variable | `server/router/api.go`, `server/api/pipeline.go` |
| `GET /api/repos/{id}/logs/{number}/{step_id}` returns the whole log as a JSON array of `{id, step_id, time, line, data, type}`; there is no pagination | `server/api/pipeline.go` |
| `data` is `[]byte`, so JSON carries it as **base64**; `type` is 0 stdout, 1 stderr, 2 exit code, 3 metadata, 4 progress | `server/model/log.go`; the web UI decodes it with `js-base64` (`PipelineLog.vue`) |
| A step with no stored log answers `null` (a Go nil slice) with a 200 in both the database and the file log store, not a 404 | `server/store/datastore/log.go`, `server/services/log/file/file.go` |
| An unreadable repository is a 404, not a 403 (`MustPull`) | `server/router/middleware/session/repo.go` |
| Configuration errors are `{type, message, is_warning, data}` on the pipeline | `pipeline/errors/pipeline.go` |
| `POST /api/user/token` returns the token as plain text and does not reset it; `DELETE` resets | `server/api/user.go` |
| The "CLI and API" page calls `POST /api/user/token` when it mounts | `web/src/views/user/UserCLIAndAPI.vue` |
| The web UI's pipeline address is `/repos/{id}/pipeline/{number}` | `web/src/router.ts` |

## What needs a live server to confirm

- That the field names above match a real v3 server (and an older one: the issue
  checked 3.16.0 for the token endpoint only).
- That signing in through the "CLI and API" page works end to end in the Pontix
  browser, including behind a sub-path and a reverse proxy.
- That a purged log really arrives as `null` or `[]` from the log store a given
  server uses, including the external log store extension.
- How large real logs get. A step whose JSON log exceeds 4 MiB reports `too_large`
  instead of its last lines; if that is common, reading the plain-text download
  endpoint (`.../download`) as a stream and keeping only its tail is the fix.

## Field names

Every field name lives in [`mappers.json`](./mappers.json), so a rename upstream is
a JSON edit rather than a release. Fixtures are in `src/__fixtures__`; see its
README for what they are and what was put in them on purpose.
