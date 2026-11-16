from django.contrib import admin

from .models import AuthToken, User


@admin.register(User)
class UserAdmin(admin.ModelAdmin):
    list_display = ["id", "email", "is_active", "is_staff", "is_demo", "date_joined"]
    search_fields = ["email"]
    exclude = ["password"]


@admin.register(AuthToken)
class AuthTokenAdmin(admin.ModelAdmin):
    list_display = ["id", "user", "prefix", "label", "created_at", "expires_at", "revoked_at"]
    readonly_fields = ["prefix", "key_hash"]
