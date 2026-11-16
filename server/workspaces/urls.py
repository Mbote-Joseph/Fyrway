from django.urls import path

from core.views import WorkspaceExportView

from . import views

urlpatterns = [
    path("workspaces", views.WorkspaceListCreateView.as_view(), name="workspace-list"),
    path("workspaces/<uuid:workspace_id>", views.WorkspaceDetailView.as_view(), name="workspace-detail"),
    path("workspaces/<uuid:workspace_id>/members", views.MemberListView.as_view(), name="workspace-members"),
    path("workspaces/<uuid:workspace_id>/members/<uuid:user_id>", views.MemberDetailView.as_view(),
         name="workspace-member"),
    path("workspaces/<uuid:workspace_id>/export", WorkspaceExportView.as_view(), name="workspace-export"),
]
