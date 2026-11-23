from django.urls import path

from . import views

urlpatterns = [
    path("workspaces/<uuid:workspace_id>/automation", views.AutomationStatusView.as_view(), name="automation-status"),
    path("workspaces/<uuid:workspace_id>/automation/send", views.AutomationSendView.as_view(), name="automation-send"),
]
