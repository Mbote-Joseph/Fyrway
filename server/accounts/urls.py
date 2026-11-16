from django.urls import path

from . import views

urlpatterns = [
    path("register", views.RegisterView.as_view(), name="auth-register"),
    path("login", views.LoginView.as_view(), name="auth-login"),
    path("logout", views.LogoutView.as_view(), name="auth-logout"),
    path("me", views.MeView.as_view(), name="auth-me"),
    path("password", views.ChangePasswordView.as_view(), name="auth-password"),
    path("tokens", views.TokenListView.as_view(), name="auth-tokens"),
    path("config", views.AuthConfigView.as_view(), name="auth-config"),
    path("username-available", views.UsernameAvailableView.as_view(), name="auth-username-available"),
    path("google/start", views.GoogleStartView.as_view(), name="auth-google-start"),
    path("google/callback", views.GoogleCallbackView.as_view(), name="auth-google-callback"),
    path("google/exchange", views.GoogleExchangeView.as_view(), name="auth-google-exchange"),
    path("tokens/<uuid:token_id>", views.TokenRevokeView.as_view(), name="auth-token-revoke"),
]
