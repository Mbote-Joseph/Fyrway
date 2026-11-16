from django.contrib import admin

from .models import Job


@admin.register(Job)
class JobAdmin(admin.ModelAdmin):
    list_display = ["id", "kind", "status", "attempts", "max_attempts", "run_after", "finished_at"]
    list_filter = ["status", "kind"]
