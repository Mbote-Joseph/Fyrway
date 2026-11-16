from django.conf import settings
from django.db import models
from django.db.models import Q


class StoredFile(models.Model):
    """Uploaded bytes for an ``attachment`` record. Stored under MEDIA_ROOT by id, never by
    user-supplied filename; downloadable only through short-lived signed links."""

    id = models.UUIDField(primary_key=True, help_text="Same UUID as the client's attachment record.")
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="files")
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    filename = models.CharField(max_length=255)
    mime = models.CharField(max_length=100)
    size = models.PositiveBigIntegerField()
    sha256 = models.CharField(max_length=64)
    storage_key = models.CharField(max_length=300, unique=True)
    deleted = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(size__gt=0), name="storedfile_size_positive"),
            models.CheckConstraint(condition=Q(size__lte=25 * 1024 * 1024), name="storedfile_size_limit"),
        ]
