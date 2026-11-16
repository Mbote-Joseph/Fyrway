from django.urls import path

from . import views

urlpatterns = [
    path("invoices", views.InvoiceListView.as_view(), name="invoice-list"),
    path("invoices/<uuid:invoice_id>", views.InvoiceDetailView.as_view(), name="invoice-detail"),
    path("invoices/<uuid:invoice_id>/audit", views.InvoiceAuditView.as_view(), name="invoice-audit"),
    path("invoices/<uuid:invoice_id>/issue", views.IssueInvoiceView.as_view(), name="invoice-issue"),
    path("invoices/<uuid:invoice_id>/payments", views.InvoicePaymentView.as_view(), name="invoice-payments"),
    path("invoices/<uuid:invoice_id>/void", views.VoidInvoiceView.as_view(), name="invoice-void"),
    path("billing/summary", views.BillingSummaryView.as_view(), name="billing-summary"),
]
