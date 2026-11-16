from __future__ import annotations

import logging

from django.contrib.auth import authenticate
from django.db import transaction
from drf_spectacular.utils import extend_schema
from rest_framework import generics, status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from core.errors import ApiError

from .models import AuthToken, User
from .serializers import (
    AuthTokenSerializer,
    ChangePasswordSerializer,
    DeleteAccountSerializer,
    LoginSerializer,
    RegisterSerializer,
    TokenResponseSerializer,
    UpdateMeSerializer,
    UserSerializer,
)

logger = logging.getLogger("fyrway.accounts")


def _token_payload(token: AuthToken, raw: str, user: User) -> dict:
    return {"token": raw, "tokenId": token.pk, "expiresAt": token.expires_at,
            "user": UserSerializer(user).data}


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
            user = User.objects.create_user(ser.validated_data["email"], ser.validated_data["password"],
                                            name=ser.validated_data.get("name", ""))
            token, raw = AuthToken.issue(user, ser.validated_data.get("deviceLabel", ""))
        logger.info("user registered id=%s", user.pk)
        return Response(_token_payload(token, raw, user), status=status.HTTP_201_CREATED)


class LoginView(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "login"

    @extend_schema(request=LoginSerializer, responses={200: TokenResponseSerializer}, tags=["auth"], auth=[])
    def post(self, request):
        ser = LoginSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        user = authenticate(request, email=ser.validated_data["email"].strip().lower(),
                            password=ser.validated_data["password"])
        if user is None or not user.is_active:
            logger.info("login failed")
            raise ApiError("Invalid email or password.", code="invalid_credentials", status_code=401)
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
        ser = UpdateMeSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        request.user.name = ser.validated_data["name"]
        request.user.save(update_fields=["name"])
        return Response(UserSerializer(request.user).data)

    @extend_schema(request=DeleteAccountSerializer, responses={204: None}, tags=["auth"],
                   description="Permanently deletes the account, every workspace it owns (records, "
                               "billing, attachments) and its memberships in other workspaces.")
    def delete(self, request):
        ser = DeleteAccountSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        if not request.user.check_password(ser.validated_data["password"]):
            raise ApiError("Incorrect password.", code="invalid_credentials", status_code=403)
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
            from django.utils import timezone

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
