from django.contrib import admin

from .models import AppliedOp, SyncRecord


@admin.register(SyncRecord)
class SyncRecordAdmin(admin.ModelAdmin):
    list_display = ["entity", "record_id", "workspace", "version", "seq", "deleted", "updated_at"]
    list_filter = ["entity", "deleted"]
    exclude = ["data"]  # record contents (notes, billing) are private


@admin.register(AppliedOp)
class AppliedOpAdmin(admin.ModelAdmin):
    list_display = ["op_id", "workspace", "entity", "record_id", "created_at"]
