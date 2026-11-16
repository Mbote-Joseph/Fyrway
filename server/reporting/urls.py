from django.urls import path

from .views import FlowReportView

urlpatterns = [path("flow", FlowReportView.as_view(), name="report-flow")]
