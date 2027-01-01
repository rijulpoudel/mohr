from concurrent.futures import ThreadPoolExecutor
from datetime import date
from decimal import Decimal
from threading import Barrier

from django.contrib.auth import get_user_model
from django.db import connections
from django.urls import reverse
from rest_framework.test import APIClient, APITestCase, APITransactionTestCase

from accounts.models import Account, AccountType
from categories.models import Category, CategoryType
from plaid_integration.models import PlaidAccountLink, PlaidConnection
from transactions.models import (
    MerchantRule,
    Transaction,
    TransactionSource,
    TransactionType,
)
from transactions.rules import merchant_key

RULES = "/api/transactions/rules/"


class RuleFixtures:
    def setUp(self):
        super().setUp()
        self.user = get_user_model().objects.create_user(email="owner@example.com")
        self.other = get_user_model().objects.create_user(email="other@example.com")
        self.account = Account.objects.create(
            user=self.user,
            name="Checking",
            account_type=AccountType.CHECKING,
            opening_balance=Decimal("400.00"),
        )
        self.general = self.category("Uncategorized")
        self.food = self.category("Food")
        self.fun = self.category("Entertainment")
        self.wages = self.category("Wages", direction="income")
        self.connection = PlaidConnection.objects.create(
            user=self.user, item_id="test-item", institution_name="Test Bank"
        )
        self.row = self.entry("bank-post")
        self.client.force_login(self.user)
        self.review_url = f"/api/transactions/{self.row.pk}/review/"
        self.body = {
            "updated_at": self.revision(self.row),
            "changes": {"category": self.food.pk},
            "remember": True,
        }

    def category(self, name, direction=CategoryType.EXPENSE, **overrides):
        return Category.objects.create(
            **{"user": self.user, "category_type": direction, "name": name, **overrides}
        )

    def revision(self, row):
        return self.client.get(reverse("transaction-detail", args=[row.pk])).data[
            "updated_at"
        ]

    def entry(self, bank_id, **overrides):
        return Transaction.objects.create(
            **{
                "user": self.user,
                "account": self.account,
                "category": self.general,
                "transaction_type": TransactionType.EXPENSE,
                "date": date(2026, 1, 4),
                "amount": Decimal("8.28"),
                "source": TransactionSource.PLAID,
                "provider_name": "Maple   Market #428",
                "plaid_transaction_id": bank_id,
                "connection": self.connection,
                **overrides,
            }
        )

    def review(self, **changes):
        return self.client.patch(
            self.review_url, {**self.body, **changes}, format="json"
        )


class MerchantRuleTests(RuleFixtures, APITestCase):
    def test_review_saves_category_and_creates_one_rule_without_backfill(self):
        older = self.entry("older")
        response = self.review()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["id"], self.row.pk)
        self.assertEqual(response.data["category"], self.food.pk)
        self.assertNotEqual(response.data["updated_at"], self.body["updated_at"])
        self.row.refresh_from_db()
        self.assertTrue(self.row.category_customized)
        older.refresh_from_db()
        self.assertEqual(older.category, self.general)
        rule = MerchantRule.objects.get()
        self.assertEqual(rule.user, self.user)
        self.assertEqual(rule.merchant_key, "maple market #428")
        rules = self.client.get(RULES).json()
        self.assertEqual(
            rules,
            [
                {
                    "id": rule.pk,
                    "transaction_type": "expense",
                    "category": self.food.pk,
                    "merchant": self.row.provider_name,
                    "enabled": True,
                    "updated_at": rules[0]["updated_at"],
                }
            ],
        )

    def test_merchant_normalization_preserves_suffixes_and_rejects_generic_text(self):
        self.assertEqual(merchant_key("  MApLe\t#120  "), "maple #120")
        self.assertNotEqual(merchant_key("Maple #12"), merchant_key("Maple #120"))
        for value in (
            "",
            "   ",
            "CC #265",
            "ACH PAYMENT",
            "Unknown",
            "Online Card Purchase 123",
        ):
            with self.subTest(value=value):
                self.assertEqual(merchant_key(value), "")

    def test_explicit_opt_in_and_strict_payload_only(self):
        for payload in (
            {},
            [self.body],
            {k: v for k, v in self.body.items() if k != "remember"},
            {k: v for k, v in self.body.items() if k != "updated_at"},
            {**self.body, "remember": "true"},
            {**self.body, "remember": 1},
            {**self.body, "merchant": "Forged description"},
            {**self.body, "changes": {}, "remember": False},
            {**self.body, "changes": {"category": 1.2}},
            {**self.body, "changes": {"category": True}},
            {**self.body, "changes": {"category": 2**70}},
            {**self.body, "changes": {"is_transfer": "true"}},
            {**self.body, "changes": {"note": "a" * 1001}},
        ):
            with self.subTest(payload=payload):
                response = self.client.patch(self.review_url, payload, format="json")
                self.assertEqual(response.status_code, 400)
        self.row.refresh_from_db()
        self.assertEqual(self.row.category, self.general)
        self.assertFalse(MerchantRule.objects.exists())

    def test_only_bank_annotations_are_editable(self):
        for field, value in {
            "id": 43,
            "user": self.other.pk,
            "amount": "25.00",
            "source": "manual",
            "transaction_type": "income",
            "date": "2025-09-15",
            "is_planned": True,
            "provider_name": "Replacement merchant",
            "account": self.account.pk,
            "updated_at": self.body["updated_at"],
            "is_pending": False,
        }.items():
            with self.subTest(field=field):
                response = self.review(
                    changes={field: value, "note": "don't persist"}, remember=False
                )
                self.assertEqual(response.status_code, 400)
        self.row.refresh_from_db()
        self.assertEqual(self.row.note, "")
        result = self.review(
            changes={"note": "Lunch", "is_transfer": True}, remember=False
        )
        self.assertEqual(result.status_code, 200)
        self.assertTrue(result.data["is_transfer"])
        self.row.refresh_from_db()
        self.assertTrue(self.row.note_customized)
        self.assertFalse(self.row.category_customized)
        self.assertFalse(MerchantRule.objects.exists())

    def test_creating_rule_only_does_not_touch_original(self):
        result = self.review(remember=False)
        self.assertEqual(result.status_code, 200)
        self.assertFalse(MerchantRule.objects.exists())
        self.assertEqual(
            self.review(changes={}, updated_at=result.data["updated_at"]).data,
            result.data,
        )
        self.assertEqual(MerchantRule.objects.get().category_id, self.food.pk)

    def test_duplicate_rule_is_a_conflict_and_rolls_back_edits(self):
        self.assertEqual(self.review().status_code, 200)
        another = self.entry("second", provider_name="maple market #428")
        result = self.client.patch(
            f"/api/transactions/{another.pk}/review/",
            {
                "changes": {"category": self.fun.pk, "note": "mistake"},
                "updated_at": self.revision(another),
                "remember": True,
            },
            format="json",
        )
        self.assertEqual(result.status_code, 409)
        self.assertEqual(MerchantRule.objects.get().category_id, self.food.pk)
        another.refresh_from_db()
        self.assertEqual(another.category_id, self.general.pk)
        self.assertFalse(another.category_customized)
        self.assertEqual(another.note, "")

    def test_stale_review_does_not_override_an_edit_or_create_a_rule(self):
        self.client.patch(
            reverse("transaction-detail", args=[self.row.pk]), {"note": "Newer"}
        )
        result = self.review()
        self.assertEqual(result.status_code, 409)
        self.row.refresh_from_db()
        self.assertEqual(self.row.note, "Newer")
        self.assertEqual(self.row.category, self.general)
        self.assertFalse(MerchantRule.objects.exists())

    def test_no_rules_for_generic_unsettled_or_excluded_entries(self):
        for overrides in (
            {"provider_name": "ACH PAYMENT"},
            {"provider_name": ""},
            {"is_pending": True},
            {"is_transfer": True},
            {
                "transaction_type": "income",
                "category": self.wages,
                "refund_category": self.food,
            },
        ):
            with self.subTest(overrides=overrides):
                row = self.entry(
                    str(Transaction.objects.count()),
                    category_customized=True,
                    **{"category": self.food, **overrides},
                )
                response = self.client.patch(
                    f"/api/transactions/{row.pk}/review/",
                    {
                        "changes": {"note": "don't keep"},
                        "updated_at": self.revision(row),
                        "remember": True,
                    },
                    format="json",
                )
                self.assertEqual(response.status_code, 400)
                row.refresh_from_db()
                self.assertFalse(row.note_customized)
        self.assertEqual(
            self.review(changes={"note": "uncategorized"}).status_code, 400
        )
        self.assertFalse(MerchantRule.objects.exists())

    def test_read_only_while_account_importing_or_archived(self):
        self.account.is_archived = True
        self.account.save()
        self.assertEqual(self.review().status_code, 400)
        self.account.is_archived = False
        self.account.save()
        PlaidAccountLink.objects.create(
            user=self.user,
            connection=self.connection,
            account=self.account,
            plaid_account_id="bank",
            plaid_type="depository",
            plaid_subtype="checking",
        )
        self.assertEqual(self.review().status_code, 400)
        self.row.refresh_from_db()
        self.assertEqual(self.row.category, self.general)
        self.assertFalse(MerchantRule.objects.exists())

    def test_foreign_inactive_missing_and_wrong_direction_categories(self):
        invalid = [
            self.category("Archived", is_archived=True).pk,
            self.category("Private", user=self.other).pk,
            9999999,
            self.wages.pk,
            self.general.pk,
        ]
        for category in invalid:
            with self.subTest(category=category):
                self.assertEqual(
                    self.review(changes={"category": category}).status_code, 400
                )
        self.assertEqual(self.review().status_code, 200)
        item = self.client.get(RULES).data[0]
        for category in invalid:
            with self.subTest(category=category):
                response = self.client.patch(
                    f"{RULES}{item['id']}/",
                    {"category": category, "updated_at": item["updated_at"]},
                    format="json",
                )
                self.assertEqual(response.status_code, 400)
        self.assertEqual(MerchantRule.objects.get().category, self.food)

    def test_manual_amount_and_date_no_implicit_plan_or_auto_rule(self):
        row = Transaction.objects.create(
            user=self.user,
            account=self.account,
            category=self.food,
            transaction_type="expense",
            amount="4.20",
            date=date(2023, 5, 9),
        )
        self.body["updated_at"] = self.revision(row)
        self.review_url = f"/api/transactions/{row.pk}/review/"
        self.assertEqual(
            self.review(changes={"note": "don't persist"}).status_code, 400
        )
        for changes in (
            {"date": "9999-01-01"},
            {"is_planned": True},
            {"transaction_type": "income"},
            {"source": "plaid"},
        ):
            self.assertEqual(
                self.review(changes=changes, remember=False).status_code, 400
            )
        result = self.review(
            changes={"amount": "7.99", "date": "2023-05-06"}, remember=False
        )
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data["amount"], "7.99")
        self.assertEqual(result.data["date"], "2023-05-06")
        self.assertFalse(result.data["is_planned"])
        row.is_planned = True
        row.save()
        self.body["updated_at"] = self.revision(row)
        result = self.review(changes={"date": "2023-05-01"}, remember=False)
        self.assertEqual(result.status_code, 200)
        self.assertTrue(result.data["is_planned"])
        self.assertFalse(MerchantRule.objects.exists())

    def test_pending_edits_allowed_but_no_posted_classification(self):
        Transaction.objects.filter(pk=self.row.pk).update(is_pending=True)
        self.assertEqual(
            self.review(changes={"is_transfer": True}, remember=False).status_code, 400
        )
        result = self.review(
            changes={"category": self.food.pk, "note": "Coffee"}, remember=False
        )
        self.assertEqual(result.status_code, 200)
        self.assertTrue(result.data["is_pending"])
        self.assertFalse(MerchantRule.objects.exists())

    def test_rule_edits_and_delete_require_current_revision(self):
        self.review()
        item = self.client.get(RULES).data[0]
        url = f"{RULES}{item['id']}/"
        revision = {"updated_at": item["updated_at"]}
        for fields in (
            {},
            {"enabled": False},
            revision,
            {**revision, "enabled": 1},
            {**revision, "enabled": True, "merchant": "Edited"},
            {**revision, "category": True},
        ):
            response = self.client.patch(url, fields, format="json")
            self.assertEqual(response.status_code, 400)
        result = self.client.patch(
            url, {**revision, "enabled": False, "category": self.fun.pk}, format="json"
        )
        self.assertEqual(result.status_code, 200)
        self.assertFalse(result.data["enabled"])
        self.assertEqual(result.data["category"], self.fun.pk)
        self.assertNotEqual(result.data["updated_at"], item["updated_at"])
        self.assertEqual(
            self.client.patch(
                url, {**revision, "enabled": True}, format="json"
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.delete(url, revision, format="json").status_code, 409
        )
        self.assertEqual(self.client.delete(url).status_code, 400)
        result = self.client.delete(
            url, {"updated_at": result.data["updated_at"]}, format="json"
        )
        self.assertEqual(result.status_code, 204)
        self.assertEqual(result.content, b"")
        self.assertFalse(MerchantRule.objects.exists())
        self.row.refresh_from_db()
        self.assertEqual(self.row.category, self.food)

    def test_archived_target_can_pause_but_not_reactivate_until_reassigned(self):
        self.review()
        self.food.is_archived = True
        self.food.save()
        item = self.client.get(RULES).data[0]
        url = f"{RULES}{item['id']}/"
        result = self.client.patch(
            url, {"updated_at": item["updated_at"], "enabled": False}, format="json"
        )
        self.assertEqual(result.status_code, 200)
        fields = {"updated_at": result.data["updated_at"], "enabled": True}
        self.assertEqual(self.client.patch(url, fields, format="json").status_code, 400)
        self.assertEqual(
            self.client.patch(
                url, {**fields, "category": self.fun.pk}, format="json"
            ).status_code,
            200,
        )

    def test_foreign_deleted_malformed_and_removed_rows_are_hidden(self):
        self.review()
        item = self.client.get(RULES).data[0]
        self.client.force_login(self.other)
        self.assertEqual(self.client.get(RULES).data, [])
        self.assertEqual(self.review().status_code, 404)
        self.assertEqual(
            self.client.patch(
                "/api/transactions/987654/review/", self.body, format="json"
            ).status_code,
            404,
        )
        for pk in (item["id"], 123456):
            url = f"{RULES}{pk}/"
            body = {"updated_at": item["updated_at"]}
            self.assertEqual(
                self.client.patch(
                    url, {**body, "enabled": False}, format="json"
                ).status_code,
                404,
            )
            self.assertEqual(
                self.client.delete(url, body, format="json").status_code, 404
            )
        self.client.force_login(self.user)
        self.assertTrue(MerchantRule.objects.get().enabled)
        foreign = self.category("Other", user=self.other)
        MerchantRule.objects.update(category=foreign)
        self.assertEqual(self.client.get(RULES).data, [])
        Transaction.objects.filter(pk=self.row.pk).update(is_provider_removed=True)
        self.assertEqual(self.review().status_code, 404)
        Transaction.objects.filter(pk=self.row.pk).update(
            is_provider_removed=False, category=foreign
        )
        self.assertEqual(self.review().status_code, 404)

    def test_missing_authentication_csrf_and_unsupported_methods(self):
        self.assertEqual(self.client.post(RULES).status_code, 405)
        self.assertEqual(self.client.delete(self.review_url).status_code, 405)
        self.assertEqual(self.client.get(self.review_url).status_code, 405)
        csrf = APIClient(enforce_csrf_checks=True)
        csrf.force_login(self.user)
        self.assertEqual(
            csrf.patch(self.review_url, self.body, format="json").status_code, 403
        )
        self.client.logout()
        self.assertEqual(self.client.get(RULES).status_code, 401)
        self.assertEqual(self.review().status_code, 401)
        self.assertEqual(self.client.patch(f"{RULES}1/").status_code, 401)
        self.assertEqual(self.client.delete(f"{RULES}1/").status_code, 401)


class ConcurrentMerchantRuleTests(RuleFixtures, APITransactionTestCase):
    def submit_pair(self, ids, bodies):
        ready = Barrier(2)

        def submit(pk, body):
            try:
                client = APIClient()
                client.force_authenticate(self.user)
                ready.wait(timeout=10)
                return client.patch(
                    f"/api/transactions/{pk}/review/", body, format="json"
                ).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(submit, ids, bodies)), [200, 409])

    def test_racing_edits_to_the_same_row_only_save_once(self):
        bodies = [
            {**self.body, "remember": False, "changes": {"note": note}}
            for note in ("Lunch", "Dinner")
        ]
        self.submit_pair([self.row.pk] * 2, bodies)
        self.row.refresh_from_db()
        self.assertIn(self.row.note, ("Lunch", "Dinner"))

    def test_two_charges_for_one_merchant_never_replace_each_others_rule(self):
        other = self.entry("other")
        second = {
            **self.body,
            "updated_at": self.revision(other),
            "changes": {"category": self.fun.pk},
        }
        self.submit_pair([self.row.pk, other.pk], [self.body, second])
        saved = Transaction.objects.get(category_customized=True)
        self.assertEqual(MerchantRule.objects.get().category, saved.category)
        self.assertEqual(
            Transaction.objects.get(category_customized=False).category, self.general
        )
