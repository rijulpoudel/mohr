import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("plaid_integration", "0004_environment"),
    ]

    operations = [
        migrations.CreateModel(
            name="PlaidLinkContinuation",
            fields=[
                (
                    "id",
                    models.BigAutoField(
                        auto_created=True,
                        primary_key=True,
                        serialize=False,
                        verbose_name="ID",
                    ),
                ),
                ("digest", models.CharField(max_length=64, unique=True)),
                ("link_token_encrypted", models.TextField(null=True)),
                ("encryption_key_id", models.CharField(max_length=64, null=True)),
                ("provider_expiration", models.DateTimeField()),
                ("expires_at", models.DateTimeField(db_index=True)),
                (
                    "connection",
                    models.ForeignKey(
                        null=True,
                        on_delete=django.db.models.deletion.CASCADE,
                        to="plaid_integration.plaidconnection",
                    ),
                ),
                (
                    "handle",
                    models.OneToOneField(
                        null=True,
                        on_delete=django.db.models.deletion.CASCADE,
                        to="plaid_integration.plaidexchangehandle",
                    ),
                ),
            ],
            options={
                "constraints": [
                    models.CheckConstraint(
                        condition=models.Q(
                            models.Q(
                                ("connection__isnull", True), ("handle__isnull", False)
                            ),
                            models.Q(
                                ("connection__isnull", False), ("handle__isnull", True)
                            ),
                            _connector="OR",
                        ),
                        name="plaid_link_one_target",
                    )
                ],
            },
        ),
    ]
