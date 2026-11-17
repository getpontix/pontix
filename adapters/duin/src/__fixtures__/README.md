# Fixtures

Files named `*.hypothesis.json` are **not recordings**. The capture notes
(`docs/research/duin-egym.md`) record the workouts endpoint and its query
parameters but not the field names of a workout entry, so
`workouts.hypothesis.json` describes the shape the mappers currently expect,
not what the service sent. Its keys are the first candidate of each list in
`../../mappers.json`; its values are invented.

Workout history is health data, so a real capture must never be committed as
it came: replace each file with a scrubbed one once `conduit capture duin`
has run against a real account, drop the `.hypothesis` suffix, and collapse the
candidate lists to the names that hit (`conduit capture duin --write`).
