from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("plaid_integration", "0006_exchange_recovery"),
    ]

    operations = [
        migrations.AddField(
            model_name="plaidconnection",
            name="auto_sync_after",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="plaidconnection",
            name="auto_sync_failures",
            field=models.PositiveSmallIntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="plaidconnection",
            name="sync_signal_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="plaidconnection",
            name="sync_started_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
    ]
