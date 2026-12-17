from django.urls import path

from .views import DraftView, StatusView, SuggestView

urlpatterns = [
    path("suggest", SuggestView.as_view(), name="ai-suggest"),
    path("draft", DraftView.as_view(), name="ai-draft"),
    path("status", StatusView.as_view(), name="ai-status"),
]
