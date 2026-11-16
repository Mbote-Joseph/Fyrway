from rest_framework import serializers

from .models import InvoiceAudit, InvoiceStatus


class IssueRequestSerializer(serializers.Serializer):
    issueDate = serializers.DateField(required=False, allow_null=True,
                                      help_text="Defaults to today in the workspace timezone.")
    dueDate = serializers.DateField(required=False, allow_null=True,
                                    help_text="Defaults to the draft dueDate, else issueDate + payment terms.")


class PaymentRequestSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=None, coerce_to_string=True,
                                      help_text='Exact decimal string, e.g. "250.00". Must be > 0 and <= balance.')
    date = serializers.DateField(required=False, allow_null=True)
    reference = serializers.CharField(max_length=200, required=False, allow_blank=True)
    id = serializers.UUIDField(required=False, allow_null=True, help_text="Client-generated payment UUID.")

    def validate_amount(self, value):
        if value <= 0:
            raise serializers.ValidationError("Amount must be greater than 0.")
        return value


class VoidRequestSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=2000, required=False, allow_blank=True)


class InvoiceViewSerializer(serializers.Serializer):
    invoice = serializers.JSONField(help_text="Authoritative `Invoice` document (types.ts).")
    version = serializers.IntegerField()
    overdue = serializers.BooleanField(help_text="Derived: dueDate < today and balance > 0.")
    payments = serializers.ListField(child=serializers.JSONField(), help_text="`Payment` documents.")
    payment = serializers.JSONField(required=False, help_text="The payment just recorded (payments endpoint).")


class InvoiceSummarySerializer(serializers.Serializer):
    id = serializers.UUIDField()
    workspaceId = serializers.UUIDField(source="workspace_id")
    clientId = serializers.UUIDField(source="client_id")
    projectId = serializers.UUIDField(source="project_id", allow_null=True)
    number = serializers.CharField(allow_null=True)
    status = serializers.ChoiceField(choices=InvoiceStatus.choices)
    overdue = serializers.BooleanField(source="is_overdue")
    currency = serializers.CharField()
    issueDate = serializers.DateField(source="issue_date", allow_null=True)
    dueDate = serializers.DateField(source="due_date", allow_null=True)
    total = serializers.DecimalField(max_digits=16, decimal_places=2)
    paid = serializers.DecimalField(max_digits=16, decimal_places=2)
    balance = serializers.DecimalField(max_digits=16, decimal_places=2)
    source = serializers.CharField()


class InvoiceAuditSerializer(serializers.ModelSerializer):
    actorId = serializers.UUIDField(source="actor_id", allow_null=True)

    class Meta:
        model = InvoiceAudit
        fields = ["id", "action", "actorId", "at", "details"]


class CurrencyTotalSerializer(serializers.Serializer):
    currency = serializers.CharField()
    count = serializers.IntegerField()
    total = serializers.CharField()
    paid = serializers.CharField()
    balance = serializers.CharField()


class BillingSummarySerializer(serializers.Serializer):
    workspaceId = serializers.UUIDField()
    byCurrency = CurrencyTotalSerializer(many=True, help_text="Never summed across currencies.")
