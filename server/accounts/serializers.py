import re

from django.contrib.auth import password_validation
from rest_framework import serializers

from .models import USERNAME_RE, AuthToken, User

PHONE_STRIP = re.compile(r"[\s\-().]")
PHONE_RE = re.compile(r"^\+?[0-9]{7,15}$")


def normalize_phone(value: str) -> str:
    """``+254 712-345 678`` → ``+254712345678``. Empty stays empty."""
    value = PHONE_STRIP.sub("", value or "")
    if value.startswith("00"):
        value = "+" + value[2:]
    if value and not PHONE_RE.match(value):
        raise serializers.ValidationError("Enter a phone number with 7 to 15 digits, e.g. +254712345678.")
    return value


def clean_username(value: str, *, exclude_pk=None) -> str:
    value = (value or "").strip().lower().lstrip("@")
    if not USERNAME_RE.match(value):
        raise serializers.ValidationError(
            "Use 3–30 lowercase letters, numbers, dots or underscores, starting with a letter or number."
        )
    qs = User.objects.filter(username=value)
    if exclude_pk is not None:
        qs = qs.exclude(pk=exclude_pk)
    if qs.exists():
        raise serializers.ValidationError("This username is taken.")
    return value


class UserSerializer(serializers.ModelSerializer):
    firstName = serializers.CharField(source="first_name")
    lastName = serializers.CharField(source="last_name")
    avatarUrl = serializers.CharField(source="avatar_url")
    hasPassword = serializers.SerializerMethodField()
    googleLinked = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ["id", "email", "username", "name", "firstName", "lastName", "phone", "avatarUrl", "hasPassword",
                  "googleLinked", "date_joined"]
        read_only_fields = fields

    def get_hasPassword(self, obj) -> bool:
        return obj.has_usable_password()

    def get_googleLinked(self, obj) -> bool:
        return bool(obj.google_sub)


class RegisterSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=254)
    password = serializers.CharField(write_only=True, max_length=256, style={"input_type": "password"})
    username = serializers.CharField(max_length=30, required=False, allow_blank=True)
    firstName = serializers.CharField(max_length=75, required=False, allow_blank=True)
    lastName = serializers.CharField(max_length=75, required=False, allow_blank=True)
    phone = serializers.CharField(max_length=32, required=False, allow_blank=True)
    #: Legacy single-field name; split into first/last when those are not given.
    name = serializers.CharField(max_length=150, required=False, allow_blank=True)
    deviceLabel = serializers.CharField(max_length=100, required=False, allow_blank=True)

    def validate_email(self, value: str) -> str:
        value = value.strip().lower()
        if User.objects.filter(email=value).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return value

    def validate_username(self, value: str) -> str:
        return clean_username(value) if value.strip() else ""

    def validate_phone(self, value: str) -> str:
        return normalize_phone(value)

    def validate(self, attrs):
        if not (attrs.get("firstName") or attrs.get("lastName")) and attrs.get("name"):
            first, _, last = attrs["name"].strip().partition(" ")
            attrs["firstName"], attrs["lastName"] = first, last.strip()
        password_validation.validate_password(
            attrs["password"],
            User(email=attrs["email"], username=attrs.get("username") or None,
                 first_name=attrs.get("firstName", ""), last_name=attrs.get("lastName", "")),
        )
        return attrs


class LoginSerializer(serializers.Serializer):
    #: Email address or username. ``email`` is accepted as an alias for older clients.
    identifier = serializers.CharField(max_length=254, required=False)
    email = serializers.CharField(max_length=254, required=False)
    password = serializers.CharField(write_only=True, max_length=256, style={"input_type": "password"})
    deviceLabel = serializers.CharField(max_length=100, required=False, allow_blank=True)

    def validate(self, attrs):
        ident = (attrs.get("identifier") or attrs.get("email") or "").strip().lower()
        if not ident:
            raise serializers.ValidationError({"identifier": ["Enter your email or username."]})
        attrs["identifier"] = ident
        return attrs


class TokenResponseSerializer(serializers.Serializer):
    token = serializers.CharField(help_text="Shown once. Store in Keychain/Keystore/safeStorage.")
    tokenId = serializers.UUIDField()
    expiresAt = serializers.DateTimeField()
    user = UserSerializer()
    created = serializers.BooleanField(required=False, help_text="True when this sign-in created the account.")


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
    #: Not required when the account has no password yet (created with Google).
    currentPassword = serializers.CharField(write_only=True, max_length=256, required=False, allow_blank=True)
    newPassword = serializers.CharField(write_only=True, max_length=256)

    def validate(self, attrs):
        user = self.context["request"].user
        if user.has_usable_password() and not user.check_password(attrs.get("currentPassword") or ""):
            raise serializers.ValidationError({"currentPassword": ["Incorrect password."]})
        password_validation.validate_password(attrs["newPassword"], user)
        return attrs


class UpdateMeSerializer(serializers.Serializer):
    """Partial profile update. Omitted fields are left unchanged."""

    firstName = serializers.CharField(max_length=75, required=False, allow_blank=True)
    lastName = serializers.CharField(max_length=75, required=False, allow_blank=True)
    username = serializers.CharField(max_length=30, required=False)
    phone = serializers.CharField(max_length=32, required=False, allow_blank=True)
    name = serializers.CharField(max_length=150, required=False, allow_blank=True)

    def validate_username(self, value: str) -> str:
        return clean_username(value, exclude_pk=self.context["request"].user.pk)

    def validate_phone(self, value: str) -> str:
        return normalize_phone(value)


class DeleteAccountSerializer(serializers.Serializer):
    #: Required for accounts with a password; Google-only accounts send ``confirm: "DELETE"``.
    password = serializers.CharField(write_only=True, max_length=256, required=False, allow_blank=True)
    confirm = serializers.CharField(max_length=10, required=False, allow_blank=True)


class UsernameCheckSerializer(serializers.Serializer):
    available = serializers.BooleanField()
    message = serializers.CharField(allow_blank=True)


class GoogleExchangeSerializer(serializers.Serializer):
    code = serializers.CharField(max_length=128)
    verifier = serializers.CharField(min_length=43, max_length=128)
    deviceLabel = serializers.CharField(max_length=100, required=False, allow_blank=True)


class AuthConfigSerializer(serializers.Serializer):
    google = serializers.BooleanField(help_text="Google sign-in is configured on this server.")
