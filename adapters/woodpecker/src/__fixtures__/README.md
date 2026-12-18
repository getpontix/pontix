# Fixtures

Every `*.json` file here is **invented**, shaped from the Woodpecker v3.21.0
source, and not from a live account. Nobody has run this connector against a
running Woodpecker server yet (issue #59 asks for that check), so the field names
are confirmed against the code and not against a capture, and the manifest has no
`verifiedAt`.

| File | Endpoint | Source of its shape |
| --- | --- | --- |
| `repos.json` | `GET /api/user/repos` | `server/api/user.go` `GetRepos` answering `RepoLastPipeline`; `server/model/repo.go` |
| `repo-lookup.json` | `GET /api/repos/lookup/{owner}/{name}` | `server/api/repo.go` `LookupRepo` answering `Repo` |
| `pipelines.json` | `GET /api/repos/{id}/pipelines` | `server/api/pipeline.go` `GetPipelines`; `server/model/pipeline.go` |
| `pipeline-failed.json` | `GET /api/repos/{id}/pipelines/{number}` | `GetPipeline` with `Workflows` and their `Children`; `workflow.go`, `step.go` |
| `pipeline-config-error.json` | the same, status `error` | `UpdateToStatusError` in `server/pipeline/pipeline_status.go`; `pipeline/errors/pipeline.go` |
| `pipeline-success.json`, `pipeline-running.json` | the same | the same models |
| `step-log.json` | `GET /api/repos/{id}/logs/{number}/{step}` | `GetStepLogs`; `server/model/log.go` (`data` is base64, `type` 0 stdout, 1 stderr, 2 exit code, 3 metadata) |

## What is deliberately in them

Each object carries every field the real model has, including the ones the
connector must never return. Four of them are fake credentials marked `LEAK-`:
the repository's `hash` and `clone_secret` (the real API hides both, with
`json:"-"`), a pipeline's `variables`, a workflow's `environ`, and a password in a
URL printed by a log line. The tests fail when the text `LEAK` appears anywhere
in a tool's result, which proves the result is built from chosen fields and not
passed through, and that the log scrubber works.

Other things the tests depend on:

- `pipeline-failed.json`: two failing steps in a failing workflow, a `killed` and a
  `skipped` step beside them (neither is a cause), and a failed step in a workflow
  that succeeded, which is what `failure: ignore` looks like from outside.
- `pipeline-config-error.json`: no `workflows` key at all (the field is `omitempty`
  on the server) and one error plus one warning.
- `step-log.json`: ANSI colour codes, a stderr line, and an exit-code and a
  metadata entry that are not output.
- `pipelines.json`: the second commit message has a body after the subject line.

## Refreshing them

When a live server is available, capture each endpoint with a token from the web
UI's "CLI and API" page, trim and scrub it the same way, check the result with
`rg` for real names and addresses, and set `verifiedAt` in `src/index.ts` to the
date of that run. Never commit a response as it came.
