import os

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.db import IntegrityError, transaction

from config.pilot import OWNER_EMAIL, OWNER_GROUP, is_pilot_owner, pilot_configured


class Command(BaseCommand):
    help = "Provision or rotate the sole owner on a dedicated private Mohr site."

    def handle(self, *args, **options):
        if not pilot_configured():
            raise CommandError("A private production site with one owner is required.")
        password = os.environ.get("MOHR_PILOT_PASSWORD", "")
        if password and password in (
            settings.SECRET_KEY,
            settings.PLAID_SECRET,
            os.environ.get("MOHR_PILOT_TOKEN_SEED"),
        ):
            raise CommandError("The private owner requires an independent password.")
        owner = get_user_model()(pk=settings.PLAID_PILOT_USER_ID, email=OWNER_EMAIL)
        try:
            if (
                len(password) < 24
                or len(set(password)) < 8
                or any(c.isspace() for c in password)
            ):
                raise ValidationError("Invalid password.")
            validate_password(password, user=owner)
        except ValidationError:
            raise CommandError(
                "Set MOHR_PILOT_PASSWORD to a generated secret of at least 24 characters."
            ) from None

        try:
            with transaction.atomic():
                users = list(get_user_model().objects.select_for_update()[:2])
                if not users:
                    marker = Group.objects.create(name=OWNER_GROUP)
                    owner.set_password(password)
                    owner.save(force_insert=True)
                    owner.groups.add(marker)
                elif len(users) == 1 and is_pilot_owner(users[0]):
                    owner = users[0]
                    if not owner.check_password(password):
                        owner.set_password(password)
                        owner.save(update_fields=["password"])
                else:
                    raise CommandError("Refusing to modify an unrelated account.")
        except IntegrityError:
            raise CommandError(
                "Private owner setup conflicted with existing data."
            ) from None
