# Flow metrics

Fyrway's flow report (Reports → Flow, and the project Activity tab) is computed by
`computeFlowMetrics` in `client/src/app/core/domain/flow.ts`. It uses **actual event history**:
`ActivityEvent` records with `entityType: 'task'`. Status changes come from `status_changed` events (`from` → `to`),
and blocked time comes from `blocked` / `unblocked` events. When history is missing (imported or legacy data),
it falls back to the task's own timestamps (`startedAt`, `completedAt`, `blockedSince`).

Every metric returns `taskIds`, so each number in the report links to the filtered list of work items behind it.
The report is about the process, not about people. Fyrway never ranks individuals.

## Time window

| Input | Meaning |
| --- | --- |
| `from` as `YYYY-MM-DD` | Start of that local day in `timezone` (default UTC; the workspace timezone in the app) |
| `to` as `YYYY-MM-DD` | **Inclusive.** The window runs through the end of that local day |
| `from` / `to` as an ISO instant | Exact instant. `to` is exclusive |
| `now` | The current instant. Open intervals (still blocked, still in progress) are measured up to `now` |

The window is `[from, to)`. "In the window" means an event's instant falls inside it.

## Definitions

| Metric | Definition |
| --- | --- |
| **Current WIP** | Tasks whose status is `in_progress` or `in_review` right now (not deleted, not archived). Also split by status. It does not depend on the window. |
| **Throughput** | Tasks that are `done` now and whose **last** transition to `done` falls in the window. `perWeek` = count ÷ (window days ÷ 7). |
| **Lead time** | For each throughput task: `createdAt` → last `done`, in days (1 decimal). The report shows count, average, median and 85th percentile (nearest-rank). |
| **Cycle time** | For each throughput task: **first** entry to `in_progress` → **last** `done`, in days. Tasks that never entered `in_progress` (for example, moved straight from backlog to done) are left out and listed in `excludedTaskIds`. |
| **Blocked time** | The sum of blocked intervals per task, in hours. Each interval runs from a `blocked` event to the next `unblocked` event. It is clipped to `[from, min(to, now)]`. An interval that is still open ends at `now`. If a task is blocked now but has no open `blocked` event, `blockedSince` starts the interval. A second `blocked` event while the task is already blocked is ignored. |
| **Aging WIP** | For each current WIP task: the age since its **first** entry to `in_progress`, in days, up to `now`. It is flagged `aging` when the age is greater than `agingThresholdDays` (the workspace setting; default 7). Sorted oldest first. |
| **Planned vs unplanned** | Tasks **worked in the window**, grouped by `workType`. A task counts as worked if it had a status change in the window, was completed in the window, had time logged in the window, or is in WIP now. For each group: count, the sum of `estimateMinutes`, and actual minutes from time entries that started in the window. `unplannedShare` = the unplanned share of the count, in %. |
| **Reopened** | Tasks with at least one `done → (not done)` transition in the window. Each task counts **once**, however many times it was reopened. |

## Paused and reopened work

- **Paused work** (for example `in_progress → ready → in_progress`) stays in cycle time. Cycle time runs from the
  *first* start to the *last* finish, so pauses count as elapsed time. This shows the wait time that flow work
  should reduce.
- **Reopened work** (`done → in_progress/in_review/…`) stays one item. When it is finished again, its *last* `done`
  sets throughput, lead time and cycle time. That makes the reopen visible as a longer cycle, not as a second
  delivery. The task also shows up once under **Reopened**.
- A task that is reopened and still open at the end of the window does not count toward throughput.

## Related signals (same module)

- `checkWip` enforces WIP policies in this order. The status limit applies first (`statusWipLimits[status]`). The
  project limit applies next (`project.wipLimit`, `in_progress` only). The workspace limit applies last
  (`wipLimit`, which counts `in_progress + in_review`). A move is blocked when the current count, not including the
  task being moved, is **≥ limit**. An override needs a reason (`wipOverridePatch`) and is logged as a
  `wip_override` event.
- `detectConstraints` reports:
  - `wip_exceeded` (confirmed): a status or workspace count is above its limit.
  - `review_queue` (likely): 3 or more items are in review, or 2 or more items are in review and that is more than
    the number in progress.
  - `blocked_chain`: a blocked task holds up downstream dependencies (confirmed), or 2 or more blocked items are
    waiting on the same person (likely).
  - `aging` (likely): WIP is older than the threshold.
- `rankNextWork` explains why an item is next. The reasons are overdue, due soon, on the critical path, unblocks N
  tasks, priority, ready, small work package, aging, and already in progress (finish it first). It leaves out
  blocked items, closed items and items waiting on an unfinished FS predecessor. When the WIP limit or the week's
  capacity is full, it marks not-started work as `heldBack`.

## Capacity (`capacity.ts`)

- **Capacity** for a week is `weeklyCapacityHours`, spread evenly over the calendar's working weekdays. A holiday
  removes that day's share.
- **Planned minutes** come from each non-cancelled task's estimate. The estimate is spread evenly over the working
  days between the start date and the due date (inclusive). A task with only a due date (or only a start date)
  puts all of its estimate on that day. An open task with no dates is reported as `unscheduledMinutes`.
- **Actual minutes** come from time entries, placed on the local date (workspace timezone) of `startedAt`.
- A week is **overloaded** when planned minutes are greater than capacity. A day is overloaded when its planned
  minutes are greater than that day's capacity, including any work planned on a non-working day.
