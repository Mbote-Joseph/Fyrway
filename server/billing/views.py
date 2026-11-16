from __future__ import annotations

from django.db.models import Count, Sum
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import generics
from rest_framework.response import Response
from rest_framework.views import APIView

from core.errors import ApiError
from workspaces.access import require_role
from workspaces.models import Role

from . import services
from .models import Invoice, InvoiceAudit, InvoiceStatus
from .money import fmt
from .serializers import (
    BillingSummarySerializer,
    InvoiceAuditSerializer,
    InvoiceSummarySerializer,
    InvoiceViewSerializer,
    IssueRequestSerializer,
    PaymentRequestSerializer,
    VoidRequestSerializer,
)

IDEMPOTENCY_HEADER = OpenApiParameter(
    "Idempotency-Key", str, OpenApiParameter.HEADER, required=True,
    description="Client-generated unique key (8-128 chars). Repeating it returns the original result.",
)


def _readable_invoice(request, invoice_id) -> Invoice:
    invoice = Invoice.objects.filter(pk=invoice_id).first()
    if invoice is None:
        raise ApiError("Invoice not found.", code="not_found", status_code=404)
    require_role(request.user, invoice.workspace_id, Role.VIEWER)
    return invoice


def _respond(result):
    body, status_code, replayed = result
    response = Response(body, status=status_code)
    if replayed:
        response["Idempotency-Replayed"] = "true"
    return response


class InvoiceListView(generics.ListAPIView):
    serializer_class = InvoiceSummarySerializer

    @extend_schema(tags=["billing"], parameters=[
        OpenApiParameter("workspaceId", str, required=True),
        OpenApiParameter("status", str, required=False, enum=InvoiceStatus.values),
    ])
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)

    def get_queryset(self):
        ws_id = self.request.query_params.get("workspaceId")
        require_role(self.request.user, ws_id, Role.VIEWER)
        qs = Invoice.objects.filter(workspace_id=ws_id, deleted=False).order_by("-created_at")
        status_filter = self.request.query_params.get("status")
        if status_filter:
            qs = qs.filter(status=status_filter)
        return qs


class InvoiceDetailView(APIView):
    @extend_schema(tags=["billing"], responses=InvoiceViewSerializer,
                   description="Readable by any member, also after the project is archived or re-typed.")
    def get(self, request, invoice_id):
        return Response(services.invoice_view(_readable_invoice(request, invoice_id)))


class InvoiceAuditView(generics.ListAPIView):
    serializer_class = InvoiceAuditSerializer

    @extend_schema(tags=["billing"])
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)

    def get_queryset(self):
        invoice = _readable_invoice(self.request, self.kwargs["invoice_id"])
        return InvoiceAudit.objects.filter(invoice=invoice).order_by("at", "id")


class IssueInvoiceView(APIView):
    @extend_schema(tags=["billing"], request=IssueRequestSerializer, responses=InvoiceViewSerializer,
                   parameters=[IDEMPOTENCY_HEADER], summary="Issue a draft (assign number, lock snapshots)")
    def post(self, request, invoice_id):
        ser = IssueRequestSerializer(data=request.data or {})
        ser.is_valid(raise_exception=True)
        return _respond(services.issue_invoice(
            request.user, invoice_id, request.headers.get("Idempotency-Key"),
            ser.validated_data.get("issueDate"), ser.validated_data.get("dueDate")))


class InvoicePaymentView(APIView):
    @extend_schema(tags=["billing"], request=PaymentRequestSerializer, responses={201: InvoiceViewSerializer},
                   parameters=[IDEMPOTENCY_HEADER], summary="Record a payment (0 < amount <= balance)")
    def post(self, request, invoice_id):
        ser = PaymentRequestSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        v = ser.validated_data
        return _respond(services.record_payment(
            request.user, invoice_id, request.headers.get("Idempotency-Key"), amount=v["amount"],
            pay_date=v.get("date"), reference=v.get("reference", ""), payment_id=v.get("id")))


class VoidInvoiceView(APIView):
    @extend_schema(tags=["billing"], request=VoidRequestSerializer, responses=InvoiceViewSerializer,
                   parameters=[IDEMPOTENCY_HEADER], summary="Void an issued invoice without payments")
    def post(self, request, invoice_id):
        ser = VoidRequestSerializer(data=request.data or {})
        ser.is_valid(raise_exception=True)
        return _respond(services.void_invoice(request.user, invoice_id, request.headers.get("Idempotency-Key"),
                                              ser.validated_data.get("reason", "")))


class BillingSummaryView(APIView):
    @extend_schema(tags=["billing"], responses=BillingSummarySerializer,
                   parameters=[OpenApiParameter("workspaceId", str, required=True)],
                   summary="Open/issued totals subtotalled per currency (no FX conversion)")
    def get(self, request):
        ws_id = request.query_params.get("workspaceId")
        require_role(request.user, ws_id, Role.VIEWER)
        rows = (Invoice.objects.filter(workspace_id=ws_id, deleted=False)
                .exclude(status__in=[InvoiceStatus.DRAFT, InvoiceStatus.VOID])
                .values("currency").annotate(count=Count("id"), total=Sum("total"), paid=Sum("paid"),
                                             balance=Sum("balance")).order_by("currency"))
        return Response({"workspaceId": ws_id, "byCurrency": [
            {"currency": r["currency"], "count": r["count"], "total": fmt(r["total"]), "paid": fmt(r["paid"]),
             "balance": fmt(r["balance"])} for r in rows]})
