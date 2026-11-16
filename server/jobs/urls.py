from django.urls import path

from . import views

urlpatterns = [
    path("<int:job_id>", views.JobDetailView.as_view(), name="job-detail"),
    path("<int:job_id>/download", views.JobDownloadView.as_view(), name="job-download"),
]
