from django.urls import path

from .views import StatusView, SuggestView

urlpatterns = [
    path("suggest", SuggestView.as_view(), name="ai-suggest"),
    path("status", StatusView.as_view(), name="ai-status"),
]
