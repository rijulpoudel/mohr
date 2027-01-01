from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("plaid_integration", "0007_auto_sync"),
    ]

    operations = [
        migrations.AddField(
            model_name="plaidconnection",
            name="institution_id",
            field=models.CharField(blank=True, max_length=100, null=True),
        ),
        migrations.AddConstraint(
            model_name="plaidconnection",
            constraint=models.UniqueConstraint(
                condition=models.Q(
                    environment="production", institution_id__isnull=False
                ),
                fields=("user", "institution_id"),
                name="plaid_pilot_bank_unique",
            ),
        ),
    ]
