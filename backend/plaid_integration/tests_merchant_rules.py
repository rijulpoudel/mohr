"""Exercise merchant rules through the same sync entry point as the scheduler."""

from django.contrib.auth import get_user_model
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext

from categories.models import Category
from plaid_integration.models import PlaidConnection
from plaid_integration.services import perform_sync
from plaid_integration.tests_sync_page import added_tx, removed_tx
from plaid_integration.tests_sync_run import (
    CHECKING_ACCOUNT_ID,
    PLAID_API_SETTINGS,
    SYNTHETIC_ACCESS_TOKEN,
    FakeSyncGateway,
    _encrypt,
    checking_outcome,
    make_page,
)
from plaid_integration.transaction_sync import PlaidSyncMutationError
from transactions.models import MerchantRule, Transaction
from transactions.rules import merchant_key


def purchase(identifier, **fields):
    return added_tx(transaction_id=identifier, account_id=CHECKING_ACCOUNT_ID, **fields)


def entry(identifier):
    return Transaction.objects.get(plaid_transaction_id=identifier)


@override_settings(**PLAID_API_SETTINGS)
class MerchantRuleSyncTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user(email="rules@example.com")
        cls.bank = PlaidConnection.objects.create(
            user=cls.user,
            item_id="item-sandbox-merchant-rules",
            institution_name="Test Bank",
            access_token_encrypted=_encrypt(SYNTHETIC_ACCESS_TOKEN),
            encryption_key_id="key-a",
        )
        cls.food = Category.objects.create(
            user=cls.user, name="Food", category_type="expense"
        )

    def add_rule(self, name="Synthetic Store", **fields):
        return MerchantRule.objects.create(
            user=fields.pop("user", self.user),
            merchant=name,
            merchant_key=merchant_key(name),
            transaction_type=fields.pop("transaction_type", "expense"),
            category=fields.pop("category", self.food),
            **fields,
        )

    def sync(self, **changes):
        self.page += 1
        page = make_page(
            status="HISTORICAL_UPDATE_COMPLETE",
            next_cursor=f"page-{self.page}",
            **changes,
        )
        result = perform_sync(self.bank, gateway=FakeSyncGateway([page]))
        self.assertFalse(result.blocked)
        return result

    def setUp(self):
        self.page = 0
        self.rule = self.add_rule()
        self.sync(added=[purchase("history")], account_outcomes=[checking_outcome()])

    def test_matches_new_postings_by_exact_name_and_direction_only(self):
        # Even a rule saved before another bank is linked must skip its backfill.
        self.assertEqual(entry("history").category.name, "Uncategorized")
        name = "  SYNTHETIC   store "
        with CaptureQueriesContext(connection) as queries:
            self.sync(
                added=[
                    purchase("posted", name=name),
                    purchase("second"),
                    purchase("other", name="Synthetic Store 02"),
                    purchase("credit", transaction_type="income"),
                    purchase("removed"),
                ],
                removed=[removed_tx("removed")],
            )
        rule_queries = [q for q in queries if MerchantRule._meta.db_table in q["sql"]]
        self.assertEqual(len(rule_queries), 1)
        posted = entry("posted")
        self.assertEqual(posted.category, self.food)
        self.assertEqual(entry("second").category, self.food)
        self.assertTrue(posted.category_customized)
        self.assertEqual(posted.provider_name, name)
        self.assertEqual(posted.amount, purchase("posted").amount)
        self.assertEqual(posted.account, entry("history").account)
        for identifier in ("other", "credit", "removed"):
            self.assertEqual(entry(identifier).category.name, "Uncategorized")

    def test_applies_after_pending_edits_and_only_when_posted(self):
        self.sync(added=[purchase(i, is_pending=True) for i in ("a", "b", "c", "d")])
        self.assertFalse(Transaction.objects.filter(category_customized=True).exists())
        Transaction.objects.filter(plaid_transaction_id__in=["a", "b"]).update(
            # Explicitly returning a pending row to Uncategorized is an override.
            category_customized=True,
        )
        Transaction.objects.filter(plaid_transaction_id__in=["c", "d"]).update(
            note="Keep me", note_customized=True
        )
        self.sync(
            added=[
                purchase("posted-b", pending_transaction_id="b"),
                purchase("posted-d", pending_transaction_id="d"),
            ],
            modified=[purchase("a"), purchase("c")],
        )
        for identifier in ("a", "posted-b"):
            self.assertEqual(entry(identifier).category.name, "Uncategorized")
            self.assertTrue(entry(identifier).category_customized)
        for identifier in ("c", "posted-d"):
            self.assertEqual(entry(identifier).category, self.food)
            self.assertEqual(entry(identifier).note, "Keep me")

    def test_skips_ambiguous_pending_replacements(self):
        self.sync(added=[purchase("hold", is_pending=True)])
        self.sync(
            added=[purchase(i, pending_transaction_id="hold") for i in ("a", "b")]
        )
        self.assertFalse(Transaction.objects.filter(category_customized=True).exists())

    def test_reposting_a_transfer_or_refund_preserves_its_classification(self):
        MerchantRule.objects.update(enabled=False)
        income = Category.objects.create(
            user=self.user, category_type="income", name="Pay"
        )
        self.add_rule(transaction_type="income", category=income, enabled=False)

        def postings(pending=False):
            return [
                purchase("move", is_pending=pending),
                purchase("credit", transaction_type="income", is_pending=pending),
            ]

        self.sync(added=postings())
        Transaction.objects.filter(plaid_transaction_id="move").update(is_transfer=True)
        Transaction.objects.filter(plaid_transaction_id="credit").update(
            refund_category=self.food
        )
        MerchantRule.objects.update(enabled=True)
        self.sync(modified=postings(pending=True))
        self.sync(modified=postings())
        self.assertTrue(entry("move").is_transfer)
        self.assertEqual(entry("credit").refund_category, self.food)
        self.assertFalse(Transaction.objects.filter(category_customized=True).exists())

    def test_no_reclassification_on_replay_or_provider_correction(self):
        self.sync(added=[purchase("first"), purchase("override")])
        initial = entry("first")
        changed = Category.objects.create(
            user=self.user, category_type="expense", name="Travel"
        )
        MerchantRule.objects.update(category=changed)
        Transaction.objects.filter(plaid_transaction_id="override").update(
            category=entry("history").category, category_customized=True
        )
        self.sync(
            added=[purchase("first"), purchase("new")],
            modified=[
                purchase(i, amount="13.00") for i in ("history", "override", "first")
            ],
        )
        self.assertEqual(entry("new").category, changed)
        self.assertEqual(entry("first").category, self.food)
        self.assertGreater(entry("first").updated_at, initial.updated_at)
        for identifier in ("history", "override"):
            self.assertEqual(entry(identifier).category.name, "Uncategorized")

    def test_mutation_restart_only_categorizes_first_time_postings_on_replay(self):
        self.sync(added=[purchase("hold", is_pending=True)])
        gateway = FakeSyncGateway(
            [
                make_page(
                    added=[purchase("first")], next_cursor="partial", has_more=True
                ),
                PlaidSyncMutationError(),
                make_page(
                    added=[
                        purchase("new"),
                        purchase("first"),
                        purchase("history"),
                        purchase("pending", is_pending=True),
                    ],
                    modified=[purchase("hold")],
                    next_cursor="partial",
                    has_more=True,
                ),
                make_page(next_cursor="final", status="HISTORICAL_UPDATE_COMPLETE"),
            ]
        )
        result = perform_sync(self.bank, gateway=gateway)
        self.assertTrue(result.history_complete)
        for identifier in ("first", "new", "hold"):
            self.assertEqual(entry(identifier).category, self.food)
        for identifier in ("history", "pending"):
            self.assertEqual(entry(identifier).category.name, "Uncategorized")

    def test_skips_disabled_foreign_and_unusable_rules(self):
        other = get_user_model().objects.create_user(email="other@example.com")
        foreign = Category.objects.create(
            user=other, category_type="expense", name="Other"
        )
        archived = Category.objects.create(
            user=self.user, category_type="expense", name="Old", is_archived=True
        )
        income = Category.objects.create(
            user=self.user, category_type="income", name="Pay"
        )
        self.add_rule("Paused", enabled=False)
        self.add_rule("Other owner", user=other, category=foreign)
        self.add_rule("Foreign category", category=foreign)
        self.add_rule("Archived", category=archived)
        self.add_rule("Wrong type", category=income)
        self.add_rule("Employer", transaction_type="income", category=income)
        self.sync(
            added=[
                purchase(name, name=name)
                for name in (
                    "Paused",
                    "Other owner",
                    "Foreign category",
                    "Archived",
                    "Wrong type",
                )
            ]
            + [purchase("pay", name="Employer", transaction_type="income")],
        )
        self.assertEqual(entry("pay").category, income)
        self.assertEqual(
            Transaction.objects.filter(category_customized=True).count(), 1
        )
