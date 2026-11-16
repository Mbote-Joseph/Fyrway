"""Skills and learning objectives sync like other records, with their nested shapes validated."""
import pytest

from sync.models import SyncRecord
from tests import docs

pytestmark = pytest.mark.django_db


def skill_doc(ws_id, **extra):
    return docs._merge(extra, docs.base(
        ws_id, name="Statistics", category="Research", description="", level=1, targetLevel=3,
        targetDate="2027-03-01", status="active",
        log=[{"id": "e1", "date": "2026-11-10", "minutes": 45, "note": "Regression exercises"},
             {"id": "e2", "date": "2026-11-12", "minutes": 0, "note": "Level up", "levelFrom": 1, "levelTo": 2}]))


def objective_doc(ws_id, skill_id, **extra):
    return docs._merge(extra, docs.base(
        ws_id, title="Run a multiple regression on my survey data", outcome="Analyse chapter 4 myself",
        status="in_progress", skillIds=[skill_id], projectId=None, targetDate="2027-01-15",
        criteria=[{"id": "c1", "text": "Interpret coefficients", "done": False}],
        resources=[{"id": "r1", "title": "Course", "url": "https://example.com/stats", "done": False},
                   {"id": "r2", "title": "Library book", "url": None, "done": True}],
        reflection="", achievedAt=None, taskIds=[]))


def test_skill_and_objective_round_trip(owner, workspace):
    skill = skill_doc(workspace.pk)
    obj = objective_doc(workspace.pk, skill["id"])
    owner.push_ok(workspace.pk, docs.op("skill", skill), docs.op("learning_objective", obj))
    assert SyncRecord.objects.get(record_id=skill["id"]).data["log"][1]["levelTo"] == 2
    assert SyncRecord.objects.get(record_id=obj["id"]).data["resources"][0]["url"] == "https://example.com/stats"


@pytest.mark.parametrize("entity,mutate,needle", [
    ("skill", lambda d: d.update(level=7), "level"),
    ("skill", lambda d: d.update(status="done"), "status must be one of"),
    ("skill", lambda d: d.update(log=["x"]), "log[0] must be an object"),
    ("skill", lambda d: d["log"][0].update(minutes=5000), "log[0].minutes"),
    ("skill", lambda d: d["log"][0].update(date="soon"), "log[0].date"),
    ("learning_objective", lambda d: d.update(skillIds=["nope"]), "skillIds"),
    ("learning_objective", lambda d: d["criteria"][0].update(done="yes"), "criteria[0].done"),
    ("learning_objective", lambda d: d["resources"][0].update(url="javascript:alert(1)"), "http(s)"),
    ("learning_objective", lambda d: d["resources"][0].update(url="file:///etc/passwd"), "http(s)"),
    ("learning_objective", lambda d: d.update(status="maybe"), "status must be one of"),
])
def test_invalid_learning_documents_rejected(owner, workspace, entity, mutate, needle):
    skill = skill_doc(workspace.pk)
    doc = skill if entity == "skill" else objective_doc(workspace.pk, skill["id"])
    mutate(doc)
    [res] = owner.push(workspace.pk, [docs.op(entity, doc)])
    assert res["status"] == "rejected"
    assert needle in res["error"]


def test_learning_task_origin_accepted(owner, workspace):
    project = docs.project_doc(workspace.pk, type_="personal", billing=False)
    task = docs.task_doc(workspace.pk, project["id"], origin="learning")
    owner.push_ok(workspace.pk, docs.op("project", project), docs.op("task", task))
