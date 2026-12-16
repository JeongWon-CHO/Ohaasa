import unittest
from unittest.mock import patch

from check_schedule import check_schedule


class ScheduleTest(unittest.TestCase):
    def setUp(self):
        self.settings = {
            "stack_name": "ohaasa-scheduler", "region": "ap-northeast-2",
            "parameter_overrides": "CrawlScheduleState=ENABLED NotificationScheduleState=DISABLED",
        }
        self.config = {"scheduler": {"deploy": {"parameters": self.settings}}}
        run = patch("check_schedule.subprocess.run")
        self.aws = run.start()
        self.addCleanup(run.stop)
        self.aws.return_value.stdout = """[
            {"ParameterKey":"CrawlScheduleState","ParameterValue":"ENABLED"},
            {"ParameterKey":"NotificationScheduleState","ParameterValue":"DISABLED"}
        ]"""

    def test_preserves_mixed_states(self):
        check_schedule("scheduler", self.config)

    def test_rejects_stale_missing_and_duplicate(self):
        for overrides in [
            "CrawlScheduleState=DISABLED NotificationScheduleState=DISABLED",
            "CrawlScheduleState=ENABLED",
            self.settings["parameter_overrides"] + " CrawlScheduleState=ENABLED",
        ]:
            self.settings["parameter_overrides"] = overrides
            with self.assertRaises(ValueError):
                check_schedule("scheduler", self.config)

    def test_queries_deploy_profile(self):
        self.settings["profile"] = "example"
        check_schedule("scheduler", self.config)
        self.assertEqual(self.aws.call_args.args[0][-2:], ["--profile", "example"])

    def test_missing_live_values(self):
        self.aws.return_value.stdout = "[]"
        with self.assertRaises(ValueError):
            check_schedule("scheduler", self.config)

    def test_broadcast_requires_its_own_stack(self):
        config = {"broadcast": self.config["scheduler"]}
        self.settings["parameter_overrides"] = "BroadcastScheduleState=DISABLED"
        self.aws.return_value.stdout = '[{"ParameterKey":"BroadcastScheduleState","ParameterValue":"DISABLED"}]'
        with self.assertRaises(ValueError):
            check_schedule("broadcast", config)
        self.settings["stack_name"] = "ohaasa-broadcast-collector"
        check_schedule("broadcast", config)
