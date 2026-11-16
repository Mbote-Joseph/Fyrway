from __future__ import annotations

import logging

from django.db import IntegrityError, transaction
from django.http import HttpResponse, HttpResponseRedirect
from django.urls import reverse
from django.utils import timezone
from django.utils.html import escape
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import generics, status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from core.errors import ApiError

from . import google
from .models import USERNAME_RE, AuthToken, LoginCode, User
from .serializers import (
    AuthConfigSerializer,
    AuthTokenSerializer,
    ChangePasswordSerializer,
    DeleteAccountSerializer,
    GoogleExchangeSerializer,
    LoginSerializer,
    RegisterSerializer,
    TokenResponseSerializer,
    UpdateMeSerializer,
    UsernameCheckSerializer,
    UserSerializer,
)

logger = logging.getLogger("fyrway.accounts")


def _token_payload(token: AuthToken, raw: str, user: User, created: bool = False) -> dict:
    return {"token": raw, "tokenId": token.pk, "expiresAt": token.expires_at,
            "user": UserSerializer(user).data, "created": created}


def _find_login_user(identifier: str) -> User | None:
    identifier = identifier.lstrip("@")  # "@ada" is a username
    if "@" in identifier:
        return User.objects.filter(email=identifier).first()
    return User.objects.filter(username=identifier).first()


class RegisterView(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "login"

    @extend_schema(request=RegisterSerializer, responses={201: TokenResponseSerializer}, tags=["auth"],
                   auth=[])
    def post(self, request):
        ser = RegisterSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        with transaction.atomic():
            d = ser.validated_data
            first, last = d.get("firstName", "").strip(), d.get("lastName", "").strip()
            try:
                with transaction.atomic():
                    user = User.objects.create_user(d["email"], d["password"], username=d.get("username") or None,
                                                    first_name=first, last_name=last,
                                                    name=f"{first} {last}".strip(), phone=d.get("phone", ""))
            except IntegrityError as exc:  # lost a race for the same email/username
                raise ApiError("An account with this email or username already exists.", code="validation_error",
                               status_code=400) from exc
            token, raw = AuthToken.issue(user, d.get("deviceLabel", ""))
        logger.info("user registered id=%s", user.pk)
        return Response(_token_payload(token, raw, user, created=True), status=status.HTTP_201_CREATED)


class LoginView(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "login"

    @extend_schema(request=LoginSerializer, responses={200: TokenResponseSerializer}, tags=["auth"], auth=[])
    def post(self, request):
        ser = LoginSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        password = ser.validated_data["password"]
        user = _find_login_user(ser.validated_data["identifier"])
        if user is None:
            User().set_password(password)  # same hashing cost as a real check (no user enumeration by timing)
        elif not user.has_usable_password() and user.google_sub and user.is_active:
            raise ApiError("This account signs in with Google. Use “Continue with Google”.",
                           code="use_google", status_code=401)
        if user is None or not user.is_active or not user.check_password(password):
            logger.info("login failed")
            raise ApiError("Invalid email, username or password.", code="invalid_credentials", status_code=401)
        token, raw = AuthToken.issue(user, ser.validated_data.get("deviceLabel", ""))
        logger.info("login ok user=%s token=%s", user.pk, token.pk)
        return Response(_token_payload(token, raw, user))


class LogoutView(APIView):
    @extend_schema(request=None, responses={204: None}, tags=["auth"])
    def post(self, request):
        if isinstance(request.auth, AuthToken):
            request.auth.revoke()
        return Response(status=status.HTTP_204_NO_CONTENT)


class MeView(APIView):
    @extend_schema(responses=UserSerializer, tags=["auth"])
    def get(self, request):
        return Response(UserSerializer(request.user).data)

    @extend_schema(request=UpdateMeSerializer, responses=UserSerializer, tags=["auth"])
    def patch(self, request):
        ser = UpdateMeSerializer(data=request.data, context={"request": request})
        ser.is_valid(raise_exception=True)
        d, u = ser.validated_data, request.user
        if "firstName" in d or "lastName" in d:
            u.set_names(d.get("firstName", u.first_name), d.get("lastName", u.last_name))
        elif "name" in d:
            first, _, last = d["name"].strip().partition(" ")
            u.set_names(first, last)
        if "username" in d:
            u.username = d["username"]
        if "phone" in d:
            u.phone = d["phone"]
        try:
            with transaction.atomic():
                u.save(update_fields=["first_name", "last_name", "name", "username", "phone"])
        except IntegrityError as exc:
            raise ApiError("This username is taken.", code="validation_error", status_code=400,
                           fields={"username": ["This username is taken."]}) from exc
        return Response(UserSerializer(u).data)

    @extend_schema(request=DeleteAccountSerializer, responses={204: None}, tags=["auth"],
                   description="Permanently deletes the account, every workspace it owns (records, "
                               "billing, attachments) and its memberships in other workspaces.")
    def delete(self, request):
        ser = DeleteAccountSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        if request.user.has_usable_password():
            if not request.user.check_password(ser.validated_data.get("password") or ""):
                raise ApiError("Incorrect password.", code="invalid_credentials", status_code=403)
        elif ser.validated_data.get("confirm") != "DELETE":
            raise ApiError("Type DELETE to confirm.", code="confirmation_required", status_code=403)
        from workspaces.services import delete_user_and_data

        delete_user_and_data(request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)


class ChangePasswordView(APIView):
    @extend_schema(request=ChangePasswordSerializer, responses={204: None}, tags=["auth"],
                   description="Changes the password and revokes every other token of this user.")
    def post(self, request):
        ser = ChangePasswordSerializer(data=request.data, context={"request": request})
        ser.is_valid(raise_exception=True)
        with transaction.atomic():
            request.user.set_password(ser.validated_data["newPassword"])
            request.user.save(update_fields=["password"])
            others = AuthToken.objects.active().filter(user=request.user)
            if isinstance(request.auth, AuthToken):
                others = others.exclude(pk=request.auth.pk)
            others.update(revoked_at=timezone.now())
        return Response(status=status.HTTP_204_NO_CONTENT)


class TokenListView(generics.ListAPIView):
    serializer_class = AuthTokenSerializer
    permission_classes = [IsAuthenticated]

    @extend_schema(tags=["auth"])
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)

    def get_queryset(self):
        return AuthToken.objects.active().filter(user=self.request.user)


class TokenRevokeView(APIView):
    @extend_schema(request=None, responses={204: None}, tags=["auth"])
    def delete(self, request, token_id):
        token = AuthToken.objects.filter(user=request.user, pk=token_id).first()
        if token is None:
            raise ApiError("Token not found.", code="not_found", status_code=404)
        token.revoke()
        return Response(status=status.HTTP_204_NO_CONTENT)


class AuthConfigView(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list = []

    @extend_schema(responses=AuthConfigSerializer, tags=["auth"], auth=[],
                   description="Sign-in options this server offers.")
    def get(self, request):
        return Response({"google": google.is_configured()})


class UsernameAvailableView(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "login"

    @extend_schema(parameters=[OpenApiParameter("username", OpenApiTypes.STR, required=True)],
                   responses=UsernameCheckSerializer, tags=["auth"], auth=[])
    def get(self, request):
        name = (request.query_params.get("username") or "").strip().lower().lstrip("@")
        if not USERNAME_RE.match(name):
            return Response({"available": False,
                             "message": "Use 3–30 lowercase letters, numbers, dots or underscores."})
        taken = User.objects.filter(username=name).exists()
        return Response({"available": not taken, "message": "This username is taken." if taken else ""})


class _AppRedirect(HttpResponseRedirect):
    allowed_schemes = ["http", "https", "fyrway"]


def _callback_uri(request) -> str:
    from django.conf import settings

    return settings.GOOGLE_OAUTH_REDIRECT_URI or request.build_absolute_uri(reverse("auth-google-callback"))


def _error_page(message: str, status_code: int = 400) -> HttpResponse:
    html = ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
            "<title>Fyrway sign-in</title><body style='font-family:system-ui;max-width:420px;margin:64px auto;"
            f"padding:0 16px;color:#211725'><h1 style='font-size:20px'>Sign-in failed</h1><p>{escape(message)}</p>"
            "<p>Return to Fyrway and try again.</p></body>")
    return HttpResponse(html, status=status_code, content_type="text/html; charset=utf-8")


class GoogleStartView(APIView):
    """Browser navigation: redirect to Google's consent screen."""

    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "login"

    @extend_schema(
        parameters=[
            OpenApiParameter("returnTo", OpenApiTypes.STR, required=True,
                             description="`fyrway://auth/callback` or `<allowed web origin>/…#/auth/callback`"),
            OpenApiParameter("challenge", OpenApiTypes.STR, required=True,
                             description="PKCE S256 challenge: base64url(sha256(verifier))"),
            OpenApiParameter("state", OpenApiTypes.STR, required=False, description="Echoed back to returnTo"),
            OpenApiParameter("deviceLabel", OpenApiTypes.STR, required=False),
        ],
        responses={302: None}, tags=["auth"], auth=[],
    )
    def get(self, request):
        q = request.query_params
        return_to = q.get("returnTo", "")
        if not google.valid_return_to(return_to):
            return _error_page("This app is not allowed to use Google sign-in on this server.")
        app_state = q.get("state", "")[:128]
        if not google.is_configured():
            return _AppRedirect(google.with_params(return_to, {"error": "not_configured", "state": app_state}))
        challenge = q.get("challenge", "")
        if not google.CHALLENGE_RE.match(challenge):
            return _AppRedirect(google.with_params(return_to, {"error": "bad_request", "state": app_state}))
        state = google.sign_state(return_to, challenge, app_state, q.get("deviceLabel", ""))
        return HttpResponseRedirect(google.authorize_url(_callback_uri(request), state))


class GoogleCallbackView(APIView):
    """Google redirects here; we finish the OAuth exchange and hand the app a one-time code."""

    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "login"

    @extend_schema(responses={302: None}, tags=["auth"], auth=[])
    def get(self, request):
        q = request.query_params
        try:
            data = google.read_state(q.get("state", ""))
        except google.GoogleError as exc:
            return _error_page(str(exc))
        return_to, app_state = data["r"], data.get("s", "")
        fail = lambda code: _AppRedirect(google.with_params(return_to, {"error": code, "state": app_state}))  # noqa: E731
        if q.get("error"):
            return fail("cancelled" if q.get("error") == "access_denied" else "google_failed")
        code = q.get("code", "")
        if not code or not google.is_configured():
            return fail("google_failed")
        try:
            profile = google.fetch_profile(code, _callback_uri(request))
            with transaction.atomic():
                user, created = google.find_or_create_user(profile)
        except google.GoogleError as exc:
            return fail(exc.code)
        except IntegrityError:
            return fail("google_failed")
        if not user.is_active:
            return fail("inactive")
        one_time = LoginCode.issue(user, data["c"], data.get("d", ""), created=created)
        return _AppRedirect(google.with_params(return_to, {"code": one_time, "state": app_state}))


class GoogleExchangeView(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "login"

    @extend_schema(request=GoogleExchangeSerializer, responses={200: TokenResponseSerializer}, tags=["auth"],
                   auth=[], description="Swap the one-time code from the Google callback (plus the PKCE "
                                        "verifier) for an API token. Each code works once, within 5 minutes.")
    def post(self, request):
        ser = GoogleExchangeSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        d = ser.validated_data
        invalid = ApiError("This sign-in link is invalid or expired. Please try again.", code="invalid_code",
                           status_code=400)
        with transaction.atomic():
            lc = (LoginCode.objects.select_for_update().select_related("user")
                  .filter(code_hash=AuthToken.hash_raw(d["code"])).first())
            if lc is None or lc.used_at is not None or lc.expires_at <= timezone.now():
                raise invalid
            # Burn the code on any attempt (committed even when the verifier is wrong) so it can't be retried.
            lc.used_at = timezone.now()
            lc.save(update_fields=["used_at"])
            ok = google.challenge_matches(d["verifier"], lc.challenge) and lc.user.is_active
            if ok:
                token, raw = AuthToken.issue(lc.user, d.get("deviceLabel") or lc.device_label)
        if not ok:
            logger.warning("google exchange rejected code=%s", lc.pk)
            raise invalid
        logger.info("google login ok user=%s token=%s", lc.user.pk, token.pk)
        return Response(_token_payload(token, raw, lc.user, created=lc.created))
