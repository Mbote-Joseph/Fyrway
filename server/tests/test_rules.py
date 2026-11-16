import uuid

import pytest

from tests import docs

pytestmark = pytest.mark.django_db


@pytest.fixture
def project_with_tasks(owner, workspace):
    ws = workspace.pk
    project = docs.project_doc(ws)
    tasks = [docs.task_doc(ws, project["id"]) for _ in range(3)]
    owner.push_ok(ws, docs.op("project", project), *[docs.op("task", t) for t in tasks])
    return project, tasks


def test_dependency_cycle_rejected(owner, workspace, project_with_tasks):
    project, (t1, t2, t3) = project_with_tasks
    ws, pid = workspace.pk, project["id"]
    owner.push_ok(ws, docs.op("dependency", docs.dependency_doc(ws, pid, t1["id"], t2["id"])),
                  docs.op("dependency", docs.dependency_doc(ws, pid, t2["id"], t3["id"])))
    [res] = owner.push(ws, [docs.op("dependency", docs.dependency_doc(ws, pid, t3["id"], t1["id"]))])
    assert res["status"] == "rejected" and "cycle" in res["error"]
    [self_loop] = owner.push(ws, [docs.op("dependency", docs.dependency_doc(ws, pid, t1["id"], t1["id"]))])
    assert self_loop["status"] == "rejected"


def test_dependency_cycle_ignores_deleted_edges(owner, workspace, project_with_tasks):
    project, (t1, t2, _t3) = project_with_tasks
    ws, pid = workspace.pk, project["id"]
    dep = docs.dependency_doc(ws, pid, t1["id"], t2["id"])
    owner.push_ok(ws, docs.op("dependency", dep))
    owner.push_ok(ws, docs.op("dependency", None, base_version=1, deleted=True, rec_id=dep["id"]))
    owner.push_ok(ws, docs.op("dependency", docs.dependency_doc(ws, pid, t2["id"], t1["id"])))


def test_updating_existing_edge_is_not_a_self_cycle(owner, workspace, project_with_tasks):
    project, (t1, t2, _t3) = project_with_tasks
    ws, pid = workspace.pk, project["id"]
    dep = docs.dependency_doc(ws, pid, t1["id"], t2["id"])
    owner.push_ok(ws, docs.op("dependency", dep))
    owner.push_ok(ws, docs.op("dependency", {**dep, "lagDays": 2}, base_version=1))


def test_dependency_cross_project_and_cross_workspace_rejected(owner, workspace, project_with_tasks, make_user,
                                                               api_for):
    project, (t1, _t2, _t3) = project_with_tasks
    ws = workspace.pk
    other_project = docs.project_doc(ws)
    foreign_task = docs.task_doc(ws, other_project["id"])
    owner.push_ok(ws, docs.op("project", other_project), docs.op("task", foreign_task))
    [res] = owner.push(ws, [docs.op("dependency", docs.dependency_doc(ws, project["id"], t1["id"],
                                                                       foreign_task["id"]))])
    assert res["status"] == "rejected" and "different project" in res["error"]

    b = api_for(make_user())
    ws_b = str(uuid.uuid4())
    b.post("/api/workspaces", {"id": ws_b, "name": "B"})
    pb = docs.project_doc(ws_b)
    tb = docs.task_doc(ws_b, pb["id"])
    b.push_ok(ws_b, docs.op("project", pb), docs.op("task", tb))
    # Workspace B references A's task.
    [res2] = b.push(ws_b, [docs.op("dependency", docs.dependency_doc(ws_b, pb["id"], tb["id"], t1["id"]))])
    assert res2["status"] == "rejected" and "does not exist in this workspace" in res2["error"]
    [res3] = owner.push(ws, [docs.op("dependency", docs.dependency_doc(ws, project["id"], t1["id"],
                                                                        str(uuid.uuid4())))])
    assert res3["status"] == "rejected"


def test_personal_project_cannot_enable_billing(owner, workspace):
    bad = docs.project_doc(workspace.pk, type_="personal", billing=True)
    [res] = owner.push(workspace.pk, [docs.op("project", bad)])
    assert res["status"] == "rejected" and "personal" in res["error"]
    good = docs.project_doc(workspace.pk, type_="personal", billing=False)
    owner.push_ok(workspace.pk, docs.op("project", good))
    [res2] = owner.push(workspace.pk, [docs.op("project", {**good, "billingEnabled": True}, base_version=1)])
    assert res2["status"] == "rejected"
