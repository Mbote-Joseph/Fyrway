from django.urls import path

from . import views

urlpatterns = [
    path("attachments", views.UploadView.as_view(), name="attachment-upload"),
    path("attachments/<uuid:file_id>", views.AttachmentDetailView.as_view(), name="attachment-detail"),
    path("attachments/<uuid:file_id>/link", views.AttachmentLinkView.as_view(), name="attachment-link"),
    path("attachments/<uuid:file_id>/download", views.AttachmentDownloadView.as_view(), name="attachment-download"),
]
