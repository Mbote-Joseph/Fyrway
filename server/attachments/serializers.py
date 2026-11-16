from rest_framework import serializers


class UploadSerializer(serializers.Serializer):
    file = serializers.FileField()
    id = serializers.UUIDField(help_text="The client's attachment record id.")
    workspaceId = serializers.UUIDField()
    sha256 = serializers.RegexField(r"^[0-9a-fA-F]{64}$", help_text="Hex SHA-256 computed on the device.")
    mime = serializers.CharField(max_length=100, required=False,
                                 help_text="Declared MIME; defaults to the multipart part's Content-Type.")
    filename = serializers.CharField(max_length=255, required=False)


class StoredFileSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    workspaceId = serializers.UUIDField(source="workspace_id")
    filename = serializers.CharField()
    mime = serializers.CharField()
    size = serializers.IntegerField()
    sha256 = serializers.CharField()
    remoteKey = serializers.CharField(source="storage_key")
    created_at = serializers.DateTimeField()


class LinkSerializer(serializers.Serializer):
    url = serializers.CharField()
    expiresAt = serializers.DateTimeField()
