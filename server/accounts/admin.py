from django.contrib import admin

from .models import AuthToken, LoginCode, User


@admin.register(User)
class UserAdmin(admin.ModelAdmin):
    list_display = ["id", "email", "username", "name", "phone", "is_active", "is_staff", "is_demo", "date_joined"]
    search_fields = ["email", "username", "name", "phone"]
    exclude = ["password"]
    readonly_fields = ["google_sub"]


@admin.register(AuthToken)
class AuthTokenAdmin(admin.ModelAdmin):
    list_display = ["id", "user", "prefix", "label", "created_at", "expires_at", "revoked_at"]
    readonly_fields = ["prefix", "key_hash"]


@admin.register(LoginCode)
class LoginCodeAdmin(admin.ModelAdmin):
    list_display = ["id", "user", "device_label", "created_at", "expires_at", "used_at"]
    readonly_fields = ["code_hash", "challenge"]
