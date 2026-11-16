from rest_framework import serializers

from .models import Membership, Role, Workspace


class WorkspaceSerializer(serializers.ModelSerializer):
    role = serializers.SerializerMethodField()
    cursor = serializers.IntegerField(source="sync_seq", read_only=True)

    class Meta:
        model = Workspace
        fields = ["id", "name", "owner", "role", "cursor", "is_demo", "created_at", "updated_at"]
        read_only_fields = ["owner", "role", "cursor", "is_demo", "created_at", "updated_at"]

    def get_role(self, obj) -> str | None:
        roles = self.context.get("roles", {})
        return roles.get(obj.pk)


class WorkspaceCreateSerializer(serializers.Serializer):
    id = serializers.UUIDField(help_text="Client-generated workspace UUID (keeps local identity).")
    name = serializers.CharField(max_length=200)


class WorkspaceUpdateSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200)


class MembershipSerializer(serializers.ModelSerializer):
    userId = serializers.UUIDField(source="user_id", read_only=True)
    email = serializers.EmailField(source="user.email", read_only=True)
    name = serializers.CharField(source="user.name", read_only=True)

    class Meta:
        model = Membership
        fields = ["userId", "email", "name", "role", "created_at"]
        read_only_fields = fields


class InviteSerializer(serializers.Serializer):
    email = serializers.EmailField()
    role = serializers.ChoiceField(choices=[Role.EDITOR, Role.VIEWER])


class MemberRoleSerializer(serializers.Serializer):
    role = serializers.ChoiceField(choices=[Role.EDITOR, Role.VIEWER])
