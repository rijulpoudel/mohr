"""A bank update must choose the same pending replacement at any page size."""

from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from categories.models import Category
from plaid_integration.models import PlaidConnection
from plaid_integration.services import perform_sync
from plaid_integration.tests_sync_page import added_tx, removed_tx
from plaid_integration.tests_sync_run import (
    CHECKING_ACCOUNT_ID,
    CREDIT_ACCOUNT_ID,
    PLAID_API_SETTINGS,
    SYNTHETIC_ACCESS_TOKEN,
    FakeSyncGateway,
    _encrypt,
    checking_outcome,
    credit_card_outcome,
    make_page,
)
from plaid_integration.transaction_sync import PlaidSyncMutationError
from transactions.models import MerchantRule, Transaction
from transactions.rules import merchant_key


def posting(identifier, account=CHECKING_ACCOUNT_ID):
    return added_tx(
        transaction_id=identifier, account_id=account, pending_transaction_id="hold"
    )


def page(cursor, *postings, more=False):
    return make_page(
        next_cursor=cursor,
        has_more=more,
        status="HISTORICAL_UPDATE_COMPLETE",
        added=postings,
        removed=() if more else (removed_tx("hold"),),
    )


@override_settings(**PLAID_API_SETTINGS)
class PendingPageTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user(email="pending@example.com")
        cls.bank = PlaidConnection.objects.create(
            user=cls.user,
            item_id="item-sandbox-pending",
            institution_name="Test Bank",
            access_token_encrypted=_encrypt(SYNTHETIC_ACCESS_TOKEN),
            encryption_key_id="key-a",
        )
        cls.food = Category.objects.create(
            user=cls.user, name="Food", category_type="expense"
        )
        cls.travel = Category.objects.create(
            user=cls.user, name="Travel", category_type="expense"
        )
        initial = make_page(
            next_cursor="start",
            status="HISTORICAL_UPDATE_COMPLETE",
            account_outcomes=[checking_outcome(), credit_card_outcome()],
            added=[
                added_tx(
                    transaction_id="hold",
                    account_id=CHECKING_ACCOUNT_ID,
                    is_pending=True,
                )
            ],
        )
        perform_sync(cls.bank, gateway=FakeSyncGateway([initial]))

    def entry(self, identifier):
        return Transaction.objects.get(
            user=self.user, connection=self.bank, plaid_transaction_id=identifier
        )

    def edit(self, identifier, **fields):
        response = self.client.patch(
            reverse("transaction-detail", args=[self.entry(identifier).pk]),
            fields,
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.json())

    def setUp(self):
        self.client.force_login(self.user)
        self.edit("hold", category=self.food.pk, note="Dinner")

    def rule(self):
        merchant = posting("a").name
        MerchantRule.objects.create(
            user=self.user,
            merchant=merchant,
            merchant_key=merchant_key(merchant),
            transaction_type="expense",
            category=self.travel,
        )

    def sync(self, *pages, **options):
        result = perform_sync(self.bank, gateway=FakeSyncGateway(pages), **options)
        self.assertFalse(result.blocked)
        return result

    def assert_ambiguous(self):
        for identifier in ("a", "b"):
            row = self.entry(identifier)
            with self.subTest(posting=identifier):
                self.assertEqual((row.category.name, row.note), ("Uncategorized", ""))
                self.assertFalse(row.category_customized or row.note_customized)
        hold = self.entry("hold")
        self.assertTrue(hold.is_pending and hold.is_provider_removed)
        self.assertEqual((hold.category, hold.note), (self.food, "Dinner"))
        self.assertTrue(hold.category_customized and hold.note_customized)
        self.assertFalse(hold.is_superseded)
        self.assertIsNone(hold.superseded_by)

    def test_same_page(self):
        self.sync(page("end", posting("a"), posting("b")))
        self.assert_ambiguous()

    def test_failure_on_last_page_leaves_the_first_page_ready_for_retry(self):
        self.sync(page("mid", posting("a"), more=True), page_cap=1)
        first = self.entry("a")
        self.assertTrue(first.awaiting_pending_match)
        with (
            patch(
                "plaid_integration.services._apply_merchant_rules",
                side_effect=RuntimeError("interrupted"),
            ),
            self.assertRaisesRegex(RuntimeError, "interrupted"),
        ):
            self.sync(page("end"))
        self.bank.refresh_from_db()
        self.assertEqual(self.bank.sync_cursor, "mid")
        self.assertEqual(self.entry("a").note, "")
        self.assertTrue(self.entry("a").awaiting_pending_match)
        self.assertFalse(self.entry("hold").is_superseded)
        self.sync(page("end"))
        final = self.entry("a")
        self.assertFalse(final.awaiting_pending_match)
        self.assertEqual((final.note, final.category), ("Dinner", self.food))
        self.assertGreater(final.updated_at, first.updated_at)

    def test_removed_replacement_receives_neither_pending_edits_nor_a_rule(self):
        self.rule()
        self.sync(page("mid", posting("a"), more=True), page_cap=1)
        self.sync(
            make_page(
                next_cursor="end",
                status="HISTORICAL_UPDATE_COMPLETE",
                removed=[removed_tx("a"), removed_tx("hold")],
            )
        )
        removed = self.entry("a")
        self.assertTrue(removed.is_provider_removed)
        self.assertFalse(removed.awaiting_pending_match)
        self.assertEqual((removed.category.name, removed.note), ("Uncategorized", ""))
        self.assertFalse(self.entry("hold").is_superseded)

    def test_split_pages(self):
        self.sync(page("mid", posting("a"), more=True), page("end", posting("b")))
        self.assert_ambiguous()

    def test_split_pages_reverse_order(self):
        self.sync(page("mid", posting("b"), more=True), page("end", posting("a")))
        self.assert_ambiguous()

    def test_reposted_candidate_still_needs_a_unique_match_before_rules(self):
        self.rule()
        self.sync(
            page("mid", posting("a"), more=True),
            make_page(
                next_cursor="mid2",
                has_more=True,
                modified=[
                    added_tx(
                        transaction_id="a",
                        account_id=CHECKING_ACCOUNT_ID,
                        is_pending=True,
                    )
                ],
            ),
            make_page(
                next_cursor="end",
                added=[posting("b")],
                modified=[posting("a")],
                removed=[removed_tx("hold")],
                status="HISTORICAL_UPDATE_COMPLETE",
            ),
        )
        self.assert_ambiguous()

    def test_ambiguous_claims_skip_rules_after_a_capped_run(self):
        self.rule()
        self.sync(page("mid", posting("a"), more=True), page_cap=1)
        self.bank.refresh_from_db()
        self.assertEqual(self.bank.sync_cursor, "mid")
        self.sync(page("end", posting("b")))
        self.assert_ambiguous()

    def test_replayed_page_gains_second_claim_on_mutation_restart(self):
        self.rule()
        self.sync(
            page("mid", posting("a"), more=True),
            PlaidSyncMutationError(),
            page("mid", posting("b"), posting("a"), more=True),
            page("end"),
        )
        self.assert_ambiguous()

    def test_unique_match_keeps_owner_edits_made_before_final_page(self):
        self.sync(page("mid", posting("a"), more=True), page_cap=1)
        self.edit("a", category=self.travel.pk, note="After posting")
        self.sync(page("end"))
        first = self.entry("a")
        self.assertEqual(self.entry("hold").superseded_by, first)
        self.assertEqual((first.category, first.note), (self.travel, "After posting"))

    def test_rule_waits_for_unique_match_and_preserves_pending_note(self):
        self.rule()
        self.sync(
            make_page(
                next_cursor="new-hold",
                status="HISTORICAL_UPDATE_COMPLETE",
                added=[
                    added_tx(
                        transaction_id="another",
                        account_id=CHECKING_ACCOUNT_ID,
                        is_pending=True,
                    )
                ],
            )
        )
        self.edit("another", note="Lunch")
        replacement = added_tx(
            transaction_id="a",
            account_id=CHECKING_ACCOUNT_ID,
            pending_transaction_id="another",
        )
        self.sync(page("mid", replacement, more=True), page_cap=1)
        first = self.entry("a")
        self.assertFalse(first.category_customized or first.note_customized)
        self.sync(
            make_page(
                next_cursor="end",
                status="HISTORICAL_UPDATE_COMPLETE",
                removed=[removed_tx("another")],
            )
        )
        first.refresh_from_db()
        self.assertEqual((first.category, first.note), (self.travel, "Lunch"))
        self.assertTrue(first.category_customized and first.note_customized)
        self.assertEqual(self.entry("another").superseded_by, first)

    def test_other_connections_cannot_finalize_an_open_update(self):
        self.sync(page("mid", posting("a"), more=True), page_cap=1)
        other_user = get_user_model().objects.create_user(email="other@example.com")
        for owner in (self.user, other_user):
            other = PlaidConnection.objects.create(
                user=owner,
                item_id=f"item-sandbox-second-{owner.pk}",
                institution_name="Other Bank",
                access_token_encrypted=_encrypt(SYNTHETIC_ACCESS_TOKEN),
                encryption_key_id="key-a",
            )
            unrelated = make_page(
                status="HISTORICAL_UPDATE_COMPLETE",
                account_outcomes=[checking_outcome()],
                added=[posting("unrelated")],
            )
            result = perform_sync(other, gateway=FakeSyncGateway([unrelated]))
            self.assertFalse(result.blocked)
            row = Transaction.objects.get(connection=other)
            self.assertEqual((row.category.name, row.note), ("Uncategorized", ""))
            self.assertFalse(self.entry("hold").is_superseded)
        self.sync(page("end", posting("b")))
        self.assert_ambiguous()

    def test_unique_claim_beats_rule_and_replay_preserves_owner_changes(self):
        self.rule()
        self.sync(page("mid", posting("a"), more=True), page("end"))
        first = self.entry("a")
        hold = self.entry("hold")
        self.assertTrue(hold.is_provider_removed and hold.is_superseded)
        self.assertEqual(hold.superseded_by, first)
        self.assertEqual((first.category, first.note), (self.food, "Dinner"))
        self.assertTrue(first.category_customized and first.note_customized)

        self.edit("a", category=self.travel.pk, note="Updated")
        self.sync(page("repeat", posting("a")))
        first.refresh_from_db()
        self.assertEqual((first.category, first.note), (self.travel, "Updated"))
        hold.refresh_from_db()
        self.assertEqual((hold.category, hold.note), (self.food, "Dinner"))

    def test_claim_on_another_account_does_not_make_match_ambiguous(self):
        self.sync(
            page("mid", posting("a", account=CREDIT_ACCOUNT_ID), more=True),
            page("end", posting("b")),
        )
        wrong = self.entry("a")
        right = self.entry("b")
        self.assertEqual((wrong.category.name, wrong.note), ("Uncategorized", ""))
        self.assertEqual((right.category, right.note), (self.food, "Dinner"))
        self.assertEqual(self.entry("hold").superseded_by, right)
