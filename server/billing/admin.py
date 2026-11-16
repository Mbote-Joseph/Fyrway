from django.contrib import admin

from .models import Client, Invoice, InvoiceAudit, InvoiceLine, InvoiceSeries, Payment


@admin.register(Invoice)
class InvoiceAdmin(admin.ModelAdmin):
    list_display = ["id", "workspace", "number", "status", "currency", "total", "balance", "due_date"]
    list_filter = ["status", "currency"]


admin.site.register([Client, InvoiceLine, InvoiceSeries, Payment, InvoiceAudit])
