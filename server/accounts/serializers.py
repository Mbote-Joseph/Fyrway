from django.contrib.auth import password_validation
from rest_framework import serializers

from .models import AuthToken, User


class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["id", "email", "name", "date_joined"]
        read_only_fields = fields


class RegisterSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=254)
    password = serializers.CharField(write_only=True, max_length=256, style={"input_type": "password"})
    name = serializers.CharField(max_length=150, required=False, allow_blank=True)
    deviceLabel = serializers.CharField(max_length=100, required=False, allow_blank=True)

    def validate_email(self, value: str) -> str:
        value = value.strip().lower()
        if User.objects.filter(email=value).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return value

    def validate(self, attrs):
        password_validation.validate_password(attrs["password"], User(email=attrs["email"]))
        return attrs


class LoginSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=254)
    password = serializers.CharField(write_only=True, max_length=256, style={"input_type": "password"})
    deviceLabel = serializers.CharField(max_length=100, required=False, allow_blank=True)


class TokenResponseSerializer(serializers.Serializer):
    token = serializers.CharField(help_text="Shown once. Store in Keychain/Keystore/safeStorage.")
    tokenId = serializers.UUIDField()
    expiresAt = serializers.DateTimeField()
    user = UserSerializer()


class AuthTokenSerializer(serializers.ModelSerializer):
    current = serializers.SerializerMethodField()

    class Meta:
        model = AuthToken
        fields = ["id", "prefix", "label", "created_at", "last_used_at", "expires_at", "revoked_at", "current"]
        read_only_fields = fields

    def get_current(self, obj) -> bool:
        request = self.context.get("request")
        return bool(request and getattr(request, "auth", None) and request.auth.pk == obj.pk)


class ChangePasswordSerializer(serializers.Serializer):
    currentPassword = serializers.CharField(write_only=True, max_length=256)
    newPassword = serializers.CharField(write_only=True, max_length=256)

    def validate(self, attrs):
        user = self.context["request"].user
        if not user.check_password(attrs["currentPassword"]):
            raise serializers.ValidationError({"currentPassword": ["Incorrect password."]})
        password_validation.validate_password(attrs["newPassword"], user)
        return attrs


class UpdateMeSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=150, allow_blank=True)


class DeleteAccountSerializer(serializers.Serializer):
    password = serializers.CharField(write_only=True, max_length=256)
