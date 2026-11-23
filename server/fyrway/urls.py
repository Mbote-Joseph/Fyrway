from django.contrib import admin
from django.urls import include, path
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView

from core.views import healthz, readyz

api = [
    path("auth/", include("accounts.urls")),
    path("", include("workspaces.urls")),
    path("sync/", include("sync.urls")),
    path("", include("billing.urls")),
    path("", include("attachments.urls")),
    path("jobs/", include("jobs.urls")),
    path("reports/", include("reporting.urls")),
    path("ai/", include("ai.urls")),
    path("", include("automation.urls")),
    path("schema/", SpectacularAPIView.as_view(), name="schema"),
    path("docs/", SpectacularSwaggerView.as_view(url_name="schema"), name="swagger-ui"),
]

urlpatterns = [
    path("healthz", healthz, name="healthz"),
    path("readyz", readyz, name="readyz"),
    path("api/", include(api)),
    path("admin/", admin.site.urls),
]
