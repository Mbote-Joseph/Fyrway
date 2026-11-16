# Scheduling rules

Fyrway schedules from the same task and dependency records shown in the WBS, Gantt, calendar
and Today views. The engine is `client/src/app/core/domain/schedule.ts` (pure TypeScript,
unit-tested in `schedule.spec.ts`). This page is the contract for how it behaves.

## Dates and working days

- Task dates are **calendar dates** (`YYYY-MM-DD`), not instants. All date math converts them
  to UTC day numbers, so results never depend on the device timezone or daylight-saving changes.
- A **work calendar** comes from workspace settings: `workingDays` (0 = Sunday … 6 = Saturday,
  default Monday–Friday) and `holidays` (a list of dates). Non-Western weeks such as Sunday–Thursday
  are supported. An empty `workingDays` list means every day is a working day.
- Durations, lag and float are measured in **working days**. Weekends and holidays are skipped.
- `addWorkingDays(d, n)`: `n > 0` returns the n-th working day after `d` (Friday + 1 = Monday);
  `n < 0` counts backwards; `n = 0` moves `d` forward to a working day if it isn't one.
- `workingDaysBetween(a, b)` counts working days in the inclusive range `[a, b]`.

## Duration

The first rule that applies:

1. `milestone: true` → 0 (a milestone).
2. `durationDays` (≥ 0).
3. Working days from `startDate` to `dueDate` inclusive (when both are set and in order).
4. `ceil(estimateMinutes / 480)` (8-hour working days).
5. Otherwise 1 working day. These are reported as **assumptions**.

A task with duration *D* occupies *D* working days. A milestone is an **end-of-day event**: a
milestone after a task that finishes Friday is on Friday, and its finish-to-start successors start
Monday.

## Dependency types

| Type | Meaning | Rule (lag *L* in working days) |
| --- | --- | --- |
| **FS** Finish → Start | Successor starts after the predecessor finishes | successor start ≥ predecessor finish + 1 + *L* |
| **SS** Start → Start | Successor starts when the predecessor starts | successor start ≥ predecessor start + *L* |
| **FF** Finish → Finish | Successor finishes when the predecessor finishes | successor finish ≥ predecessor finish + *L* |
| **SF** Start → Finish | Successor finishes when the predecessor starts | successor finish ≥ predecessor start − 1 + *L* |

- **Lag** is a whole number of working days between −999 and 999. A positive lag adds a gap
  (FS+2 = two clear working days between them). A negative lag is a **lead**, an overlap
  (FS−1 = the successor starts on the predecessor's last day).
- Links are validated before they are saved (`validateDependency`). Each rejection has a code:
  - `self`: a task can't depend on itself.
  - `missing`: one of the tasks doesn't exist or is deleted.
  - `cross-workspace`: the two tasks are in different workspaces. The server rejects this too.
  - `cross-project`: the two tasks are in different projects.
  - `duplicate`: the same predecessor/successor pair is already linked. Use a different type or
    lag on the existing link instead.
  - `cycle`: the link would create a loop. The message names the loop, e.g.
    `"Gamma" → "Alpha" → "Beta" → "Gamma"`.
- Cancelled, archived and deleted tasks are left out of scheduling, and so are links that touch them.

## Constraints and commitment

| Setting | Effect on the computed schedule |
| --- | --- |
| `asap` (default) | As early as dependencies, the project start and today allow |
| `start_no_earlier_than` | Never starts before `constraintDate` (or `startDate`) |
| `finish_no_later_than` | Late finish is capped at `constraintDate` (or `dueDate`). Missing the date shows up as **negative float** |
| `fixed` | Pinned to `constraintDate` (or `startDate` / `dueDate`). Never moved, even when a link is broken |

**Tentative vs committed dates.** Every task's dates are `tentative` (a working plan) or
`committed` (a promise to someone):

- The computed schedule may place a tentative task earlier than its current dates. A committed
  task is never placed earlier than its committed start.
- Bulk rescheduling never moves committed or fixed tasks. They are listed as *blocked* changes
  with a reason, so you decide by hand.
- The Gantt shows the two kinds differently (solid for committed, hatched for tentative).

**Pinned work.** Done tasks keep their recorded dates (or their completion day). Started tasks
(`in_progress`, `in_review`) keep their start date. New work (`backlog`, `ready`) is never
scheduled before today or before the project start.

## Critical path

1. **Forward pass** in dependency order gives each task its early start and early finish.
2. **Backward pass** from the project end gives late start and late finish. The project end is
   the latest early finish, or the project's planned end when one is passed in as a deadline.
3. **Total float** = late start − early start, in working days. Negative float means the task
   can't meet a constraint or deadline.
4. A task is **critical** when it is open and its float is ≤ 0, or equal to the lowest float in
   the project (the longest path). `criticalPath` lists critical tasks in early-start order.

A critical path is only reported when the inputs are **sufficient**. Otherwise
`sufficient: false` and `insufficientReasons` says why:

- there are no active tasks;
- the dependencies contain a cycle;
- there are two or more tasks but no links between them;
- more than half the durations are assumed (no duration, dates or estimate).

Early and late dates are still returned when inputs are insufficient. Only the critical flags
are left off.

## Conflicts

Conflicts are checked against each task's **current planned dates**, the ones on the Gantt and
calendar. They are not checked against the computed early dates. Done tasks only report history,
not conflicts.

| Kind | When |
| --- | --- |
| `dependency_violation` | Current dates break a link, e.g. "Starts before "Design" finishes (FS). Move it 2 working days later." |
| `constraint_violation` | Fixed date differs from the plan, starts before its start-no-earlier-than date, is due after its finish-no-later-than date, or is a fixed task with no date |
| `overdue` | Open and the due date is before today |
| `non_working_day` | Start or due date falls on a weekend or holiday |
| `missing_dates` | Open task without a start or due date (milestones need one date) |
| `negative_float` | The computed schedule can't meet the task's constraints or the deadline |

## Bulk rescheduling (preview → confirm)

`proposeReschedule` returns a **preview**. Nothing is saved until the user confirms, and then
`rescheduleToPatches` turns the accepted changes into date updates.

- Only tasks that currently break a dependency move. That includes tasks that start to break one
  because a predecessor is being pushed (shown as "Follows "Build", which moves later").
- A task moves forward to the earliest working day that satisfies all its incoming links. It keeps
  its span in working days.
- Tasks are only pushed later, never pulled earlier.
- `fixed` and `committed` tasks are never moved. They come back with `blocked: true` and the
  number of working days they would need.
- Done and cancelled tasks are untouched. Tasks with no dates are skipped.
- Warnings are added when a move would land after a finish-no-later-than date.

## Performance

Scheduling 2,000 tasks with 3,000 dependencies takes a few tens of milliseconds. The test suite
enforces a 500 ms limit.
