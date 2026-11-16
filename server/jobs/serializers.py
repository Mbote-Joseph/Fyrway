from rest_framework import serializers

from .models import Job, JobStatus


class JobSerializer(serializers.ModelSerializer):
    status = serializers.ChoiceField(choices=JobStatus.choices)
    downloadUrl = serializers.SerializerMethodField()

    class Meta:
        model = Job
        fields = ["id", "kind", "status", "attempts", "max_attempts", "run_after", "created_at", "finished_at",
                  "last_error", "downloadUrl"]

    def get_downloadUrl(self, obj) -> str | None:
        return self.context.get("download_url")
