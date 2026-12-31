from datetime import UTC, date, datetime
from unittest.mock import patch

from django.test import RequestFactory, SimpleTestCase
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from config.reporting import reporting_date


class ReportingDateTests(SimpleTestCase):
    def date_for(self, zone, moment):
        headers = {} if zone is None else {"X-Mohr-Time-Zone": zone}
        request = RequestFactory().get("/", headers=headers)
        with patch("django.utils.timezone.now", return_value=moment):
            return reporting_date(request)

    def test_midnight_and_year_rollover_are_local_to_each_request(self):
        before = datetime(2027, 1, 1, 5, 59, tzinfo=UTC)
        after = datetime(2027, 1, 1, 6, 0, tzinfo=UTC)
        with timezone.override("America/Los_Angeles"):
            self.assertEqual(
                self.date_for("America/Chicago", before), date(2026, 12, 31)
            )
            self.assertEqual(self.date_for(None, before), date(2027, 1, 1))
            self.assertEqual(self.date_for("America/Chicago", after), date(2027, 1, 1))
            self.assertEqual(
                timezone.get_current_timezone_name(), "America/Los_Angeles"
            )

    def test_fractional_offset_ahead_of_utc(self):
        instant = datetime(2026, 12, 31, 18, 15, tzinfo=UTC)
        self.assertEqual(self.date_for("Asia/Kathmandu", instant), date(2027, 1, 1))

    def test_daylight_saving_changes_local_midnight(self):
        for day, expected_day in ((8, 7), (9, 9)):
            with self.subTest(day=day):
                instant = datetime(2026, 3, day, 5, 30, tzinfo=UTC)
                self.assertEqual(
                    self.date_for("America/Chicago", instant),
                    date(2026, 3, expected_day),
                )

    def test_invalid_zone_is_rejected_without_echoing_input(self):
        for value in (
            "",
            " UTC",
            "unknown",
            "America/Chicago,UTC",
            "../UTC",
            "localtime",
            "A" * 129,
        ):
            with self.subTest(value=value), self.assertRaises(ValidationError) as exc:
                self.date_for(value, datetime(2027, 1, 1, tzinfo=UTC))
            self.assertEqual(
                exc.exception.detail, {"time_zone": ["Choose a valid IANA time zone."]}
            )
