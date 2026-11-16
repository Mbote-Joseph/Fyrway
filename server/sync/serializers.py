from django.conf import settings
from rest_framework import serializers

from .models import ENTITY_TYPES


class PushOpSerializer(serializers.Serializer):
    """Documented shape of one op. Ops are validated individually by the sync engine so
    one bad op yields a per-op ``rejected`` result instead of failing the whole batch."""

    opId = serializers.UUIDField()
    entity = serializers.ChoiceField(choices=ENTITY_TYPES)
    id = serializers.UUIDField()
    baseVersion = serializers.IntegerField(min_value=0)
    data = serializers.JSONField(allow_null=True, help_text="Full camelCase record (types.ts); null if deleted.")
    deleted = serializers.BooleanField(default=False)


class PushRequestSerializer(serializers.Serializer):
    deviceId = serializers.UUIDField(required=False, allow_null=True)
    workspaceId = serializers.UUIDField()
    ops = serializers.ListField(child=serializers.JSONField(), allow_empty=True,
                                max_length=settings.SYNC_MAX_OPS_PER_PUSH)


class ServerRecordSerializer(serializers.Serializer):
    data = serializers.JSONField()
    version = serializers.IntegerField()
    deleted = serializers.BooleanField()


class PushResultSerializer(serializers.Serializer):
    opId = serializers.CharField(allow_null=True)
    status = serializers.ChoiceField(choices=["applied", "duplicate", "conflict", "rejected"])
    version = serializers.IntegerField(required=False)
    server = ServerRecordSerializer(required=False, allow_null=True)
    error = serializers.CharField(required=False, allow_null=True)


class PushResponseSerializer(serializers.Serializer):
    results = PushResultSerializer(many=True)
    cursor = serializers.IntegerField()


class PullQuerySerializer(serializers.Serializer):
    workspaceId = serializers.UUIDField()
    cursor = serializers.IntegerField(min_value=0, default=0)
    limit = serializers.IntegerField(min_value=1, max_value=settings.SYNC_PULL_MAX_LIMIT,
                                     default=settings.SYNC_PULL_DEFAULT_LIMIT)


class PullRecordSerializer(serializers.Serializer):
    entity = serializers.ChoiceField(choices=ENTITY_TYPES)
    id = serializers.UUIDField()
    workspaceId = serializers.UUIDField()
    version = serializers.IntegerField()
    deleted = serializers.BooleanField()
    data = serializers.JSONField()
    seq = serializers.IntegerField()


class PullResponseSerializer(serializers.Serializer):
    records = PullRecordSerializer(many=True)
    cursor = serializers.IntegerField()
    more = serializers.BooleanField()
    resetRequired = serializers.BooleanField(
        help_text="True when the cursor is ahead of the server (restore) or older than purged tombstones: "
                  "re-pull from cursor 0 and reconcile.")
