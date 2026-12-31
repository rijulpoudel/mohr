from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import connection
from rest_framework.test import APIClient, APITestCase, APITransactionTestCase

from accounts.models import Account
from planning.models import Bill, SpendPlan
from planning.snapshot import account_snapshot
from transactions.models import Transaction

ROOT = "/api/planning/"
BILLS = ROOT + "bills/"
PLAN = ROOT + "plan/"


class PlanningApiTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user(email="planner@example.com")
        cls.other = get_user_model().objects.create_user(email="other@example.com")
        cls.account = Account.objects.create(
            user=cls.owner,
            name="Current",
            account_type="checking",
            opening_balance="20.00",
        )
        cls.their_account = Account.objects.create(
            user=cls.other,
            name="Private",
            account_type="checking",
            opening_balance="44.00",
        )
        cls.bill = {
            "name": "Club",
            "kind": "subscription",
            "account": cls.account.pk,
            "amount": "9.99",
            "frequency": "monthly",
            "start_date": "2028-01-31",
            "next_index": 0,
            "paused": False,
        }
        cls.plan = {
            "account": cls.account.pk,
            "payday": "2028-02-29",
            "essentials": "0.00",
            "other": "3.45",
            "cushion": "200.00",
        }

    def setUp(self):
        self.client.force_authenticate(self.owner)

    def test_snapshot_is_empty_then_reflects_schedules_and_plan_without_posting(self):
        empty = self.client.get(ROOT)
        self.assertEqual(empty.status_code, 200)
        self.assertEqual(set(empty.data), {"bills", "plan", "accounts", "expenses"})
        self.assertEqual(empty.data["bills"], [])
        self.assertIsNone(empty.data["plan"])
        self.assertEqual(empty.data["expenses"], [])
        self.assertEqual([a["id"] for a in empty.data["accounts"]], [self.account.pk])

        bill = self.client.post(BILLS, self.bill, format="json")
        self.assertEqual(bill.status_code, 201)
        bill_id = bill.data["id"]
        self.assertEqual(bill.data, {"id": bill_id, **self.bill})
        plan = self.client.put(PLAN, self.plan, format="json")
        self.assertEqual(plan.status_code, 200)
        self.assertEqual(plan.data, self.plan)
        url = f"{BILLS}{bill_id}/"
        advanced = self.client.patch(url, {"next_index": 1}, format="json")
        self.assertEqual(advanced.status_code, 200)
        self.assertEqual(advanced.data, {**bill.data, "next_index": 1})
        snapshot = self.client.get(ROOT)
        self.assertEqual(snapshot.data["bills"], [advanced.data])
        self.assertEqual(snapshot.data["plan"], self.plan)
        self.assertEqual(snapshot.data["accounts"][0]["current_balance"], "20.00")
        self.assertFalse(Transaction.objects.exists())

    def test_edit_pause_and_delete_only_affect_target_schedule(self):
        first = self.client.post(BILLS, self.bill, format="json").data
        second = self.client.post(
            BILLS,
            {
                **self.bill,
                "kind": "bill",
                "name": "  घर  ",
                "amount": "1.2",
                "frequency": "biweekly",
            },
            format="json",
        ).data
        self.assertEqual(second["name"], "घर")
        self.assertEqual(second["amount"], "1.20")
        url = f"{BILLS}{second['id']}/"
        changes = {
            "paused": True,
            "amount": "12.30",
            "user": self.other.pk,
            "id": first["id"],
        }
        updated = self.client.patch(url, changes, format="json")
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.data, {**second, "paused": True, "amount": "12.30"})
        self.assertEqual(self.client.get(ROOT).data["bills"], [first, updated.data])
        self.assertEqual(self.client.delete(url).status_code, 204)
        self.assertEqual(self.client.delete(url).status_code, 404)
        self.assertEqual(self.client.get(ROOT).data["bills"], [first])

    def test_put_replaces_one_plan_and_delete_clears_it(self):
        self.client.put(PLAN, self.plan, format="json")
        replacement = {**self.plan, "other": "0.00", "cushion": "9999999999.99"}
        result = self.client.put(
            PLAN, {**replacement, "user": self.other.pk}, format="json"
        )
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data, replacement)
        self.assertEqual(SpendPlan.objects.get().user_id, self.owner.pk)
        self.assertEqual(self.client.get(ROOT).data["plan"], replacement)
        target = {"account": self.account.pk}
        self.assertEqual(
            self.client.delete(PLAN, target, format="json").status_code, 204
        )
        self.assertEqual(
            self.client.delete(PLAN, target, format="json").status_code, 404
        )
        self.assertIsNone(self.client.get(ROOT).data["plan"])

    def test_delete_requires_an_explicit_positive_account_id(self):
        self.client.put(PLAN, self.plan, format="json")
        for value in [None, False, True, "1", 0, -1, 1.5, 2**63, {}, []]:
            with self.subTest(value=value):
                result = self.client.delete(PLAN, {"account": value}, format="json")
                self.assertEqual(result.status_code, 400)
                self.assertIn("account", result.data)
        self.assertEqual(self.client.delete(PLAN).status_code, 400)
        self.assertEqual(self.client.delete(PLAN, [], format="json").status_code, 400)
        self.assertEqual(self.client.get(ROOT).data["plan"], self.plan)

    def test_delete_cannot_clear_reassigned_plan_but_allows_archived_account(self):
        self.client.put(PLAN, self.plan, format="json")
        replacement = Account.objects.create(
            user=self.owner,
            name="New",
            account_type="checking",
            opening_balance="50.00",
        )
        updated = {**self.plan, "account": replacement.pk}
        self.client.put(PLAN, updated, format="json")
        stale = self.client.delete(PLAN, {"account": self.account.pk}, format="json")
        self.assertEqual(stale.status_code, 404)
        self.assertEqual(self.client.get(ROOT).data["plan"], updated)
        replacement.is_archived = True
        replacement.save()
        result = self.client.delete(PLAN, {"account": replacement.pk}, format="json")
        self.assertEqual(result.status_code, 204)
        self.assertIsNone(self.client.get(ROOT).data["plan"])

    def test_active_checking_only_for_plan_but_other_bill_accounts_allowed(self):
        self.client.put(PLAN, self.plan, format="json")
        for kind in ("savings", "cash", "credit_card"):
            with self.subTest(kind=kind):
                account = Account.objects.create(
                    user=self.owner,
                    name=kind,
                    account_type=kind,
                    opening_balance="0.00",
                )
                self.assertEqual(
                    self.client.post(
                        BILLS, {**self.bill, "account": account.pk}, format="json"
                    ).status_code,
                    201,
                )
                attempt = self.client.put(
                    PLAN, {**self.plan, "account": account.pk}, format="json"
                )
                self.assertEqual(attempt.status_code, 400)
                self.assertIn("account", attempt.data)
        self.assertEqual(self.client.get(ROOT).data["plan"], self.plan)

    def test_archived_references_remain_visible_for_reassignment(self):
        bill = self.client.post(BILLS, self.bill, format="json").data
        url = f"{BILLS}{bill['id']}/"
        self.client.put(PLAN, self.plan, format="json")
        self.account.is_archived = True
        self.account.save()
        before = self.client.get(ROOT).data
        self.assertEqual(before["bills"], [bill])
        self.assertEqual(before["plan"], self.plan)
        self.assertTrue(before["accounts"][0]["is_archived"])
        self.assertEqual(
            self.client.post(BILLS, self.bill, format="json").status_code, 400
        )
        self.assertEqual(
            self.client.put(PLAN, self.plan, format="json").status_code, 400
        )
        self.assertEqual(
            self.client.patch(url, {"paused": True}, format="json").status_code, 200
        )
        replacement = Account.objects.create(
            user=self.owner,
            name="New",
            account_type="checking",
            opening_balance="30.00",
        )
        changed = self.client.patch(url, {"account": replacement.pk}, format="json")
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(changed.data["account"], replacement.pk)

    def test_other_users_cannot_access_bills_or_plans(self):
        bill = self.client.post(
            BILLS, {**self.bill, "user": self.other.pk}, format="json"
        ).data
        url = f"{BILLS}{bill['id']}/"
        self.client.put(PLAN, self.plan, format="json")
        self.client.force_authenticate(self.other)
        snapshot = self.client.get(ROOT)
        self.assertEqual(snapshot.data["bills"], [])
        self.assertIsNone(snapshot.data["plan"])
        self.assertEqual(
            self.client.patch(url, {"paused": True}, format="json").status_code, 404
        )
        self.assertEqual(self.client.delete(url).status_code, 404)
        other_plan = {**self.plan, "account": self.their_account.pk}
        self.client.put(PLAN, other_plan, format="json")
        stale = self.client.delete(PLAN, {"account": self.account.pk}, format="json")
        self.assertEqual(stale.status_code, 404)
        self.assertEqual(self.client.get(ROOT).data["plan"], other_plan)
        self.assertEqual(
            self.client.patch(BILLS + "999999/", {}, format="json").status_code, 404
        )
        self.client.force_authenticate(self.owner)
        restored = self.client.get(ROOT)
        self.assertEqual(restored.data["bills"], [bill])
        self.assertEqual(restored.data["plan"], self.plan)

    def test_foreign_and_missing_account_look_the_same(self):
        bill = self.client.post(BILLS, self.bill, format="json").data
        for method, url, data in (
            (self.client.post, BILLS, self.bill),
            (self.client.patch, f"{BILLS}{bill['id']}/", {}),
            (self.client.put, PLAN, self.plan),
        ):
            with self.subTest(url=url):
                missing = method(url, {**data, "account": 999999}, format="json")
                foreign = method(
                    url, {**data, "account": self.their_account.pk}, format="json"
                )
                self.assertEqual(foreign.status_code, 400)
                self.assertEqual(missing.status_code, 400)
                self.assertEqual(foreign.data, missing.data)
                self.assertIn("account", foreign.data)
        self.assertEqual(self.client.get(ROOT).data["bills"], [bill])
        self.assertFalse(SpendPlan.objects.exists())

    def test_malformed_cross_user_links_are_hidden(self):
        bill = self.client.post(BILLS, self.bill, format="json").data
        self.client.put(PLAN, self.plan, format="json")
        Bill.objects.update(account=self.their_account)
        SpendPlan.objects.update(account=self.their_account)
        snapshot = self.client.get(ROOT)
        self.assertIsNone(snapshot.data["plan"])
        self.assertEqual(snapshot.data["bills"], [])
        self.assertEqual(self.client.delete(f"{BILLS}{bill['id']}/").status_code, 404)

    def test_authentication_and_csrf_are_required(self):
        guest = APIClient(enforce_csrf_checks=True)
        signed_in = APIClient(enforce_csrf_checks=True)
        signed_in.force_login(
            self.owner, backend="django.contrib.auth.backends.ModelBackend"
        )
        self.assertEqual(guest.get(ROOT).status_code, 401)
        self.assertEqual(signed_in.get(ROOT).status_code, 200)
        for method, url in (
            ("post", BILLS),
            ("patch", BILLS + "1/"),
            ("delete", BILLS + "1/"),
            ("put", PLAN),
            ("delete", PLAN),
        ):
            with self.subTest(method=method, url=url):
                self.assertEqual(getattr(guest, method)(url).status_code, 401)
                self.assertEqual(getattr(signed_in, method)(url).status_code, 403)
        self.assertFalse(Bill.objects.exists())
        self.assertFalse(SpendPlan.objects.exists())

    def test_other_methods_are_rejected(self):
        for method, url in (
            ("post", ROOT),
            ("get", BILLS),
            ("delete", BILLS),
            ("put", BILLS + "1/"),
            ("post", PLAN),
            ("patch", PLAN),
        ):
            with self.subTest(method=method, url=url):
                self.assertEqual(getattr(self.client, method)(url).status_code, 405)

    def test_reject_invalid_fields_on_create_and_patch(self):
        bill = self.client.post(BILLS, self.bill, format="json").data
        url = f"{BILLS}{bill['id']}/"
        for field, values in {
            "account": [0, -1, True, 2**80],
            "name": ["", "  ", "x" * 101, 1],
            "kind": ["income"],
            "amount": ["0.00", "-1.00", "0.001", "1e2", "10000000000.00", "NaN", 1.25],
            "frequency": ["daily"],
            "start_date": ["2027-02-29", "20271211", "0000-01-01"],
            "paused": ["yes", 1],
            "next_index": [1.1, -1, 52001],
        }.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    data = {field: value}
                    created = self.client.post(
                        BILLS, {**self.bill, **data}, format="json"
                    )
                    self.assertEqual(created.status_code, 400)
                    self.assertIn(field, created.data)
                    changed = self.client.patch(url, data, format="json")
                    self.assertEqual(changed.status_code, 400)
                    self.assertIn(field, changed.data)
        self.assertEqual(self.client.get(ROOT).data["bills"], [bill])

    def test_full_form_required_and_invalid_values_do_not_erase_previous_plan(self):
        self.client.put(PLAN, self.plan, format="json")
        for method, url, data in (
            (self.client.post, BILLS, self.bill),
            (self.client.put, PLAN, self.plan),
        ):
            with self.subTest(url=url):
                response = method(url, {}, format="json")
                self.assertEqual(response.status_code, 400)
                self.assertEqual(set(response.data), set(data))
        for field in ("essentials", "other", "cushion", "payday"):
            with self.subTest(field=field):
                response = self.client.put(
                    PLAN, {**self.plan, field: "-0.01"}, format="json"
                )
                self.assertEqual(response.status_code, 400)
                self.assertIn(field, response.data)
        self.assertEqual(self.client.get(ROOT).data["plan"], self.plan)


class SnapshotIsolationTests(APITransactionTestCase):
    def test_snapshot_runs_in_a_read_only_repeatable_read_transaction(self):
        if connection.vendor != "postgresql":
            self.skipTest("Production uses PostgreSQL")
        user = get_user_model().objects.create_user(email="snapshot@example.com")
        self.client.force_authenticate(user)

        def check_snapshot(owner):
            with connection.cursor() as cursor:
                cursor.execute("SHOW transaction_isolation")
                self.assertEqual(cursor.fetchone()[0], "repeatable read")
                cursor.execute("SHOW transaction_read_only")
                self.assertEqual(cursor.fetchone()[0], "on")
            return account_snapshot(owner)

        with patch("planning.views.account_snapshot", side_effect=check_snapshot):
            result = self.client.get(ROOT)
        self.assertEqual(result.status_code, 200)
        self.assertIn("no-store", result.headers["Cache-Control"])
        self.assertTrue(connection.get_autocommit())
