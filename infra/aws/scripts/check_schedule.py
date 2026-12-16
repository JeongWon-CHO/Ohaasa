"""Compare the documented SAM deployment settings with the live stack, read only."""

import argparse
import json
from pathlib import Path
import shlex
import subprocess
import sys
import tomllib

STACKS = {
    "scheduler": ("ohaasa-scheduler", ("CrawlScheduleState", "NotificationScheduleState")),
    "broadcast": ("ohaasa-broadcast-collector", ("BroadcastScheduleState",)),
}
REGION = "ap-northeast-2"


def check_schedule(env, config):
    stack, keys = STACKS[env]
    settings = config[env]["deploy"]["parameters"]
    if settings["stack_name"] != stack or settings["region"] != REGION:
        raise ValueError("unexpected deployment target")

    local = {}
    for item in shlex.split(settings["parameter_overrides"]):
        key, value = item.split("=", 1)
        if key in local or not key.isalnum():
            raise ValueError("ambiguous parameter")
        local[key] = value

    profile = config[env].get("global", {}).get("parameters", {}).get("profile")
    profile = settings.get("profile", profile)
    result = subprocess.run(
        ["aws", "cloudformation", "describe-stacks", "--region", REGION,
         "--stack-name", stack, "--query",
         "Stacks[0].Parameters[?ends_with(ParameterKey, 'ScheduleState')]",
         "--output", "json", "--no-cli-pager", *(["--profile", profile] if profile else [])],
        capture_output=True, check=True, text=True,
    )
    live = {p["ParameterKey"]: p["ParameterValue"] for p in json.loads(result.stdout)}
    for key in keys:
        if live.get(key) not in ("ENABLED", "DISABLED") or local.get(key) != live[key]:
            raise ValueError("missing or mismatched schedule")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("environment", choices=STACKS)
    env = parser.parse_args().environment
    try:
        with Path("samconfig.toml").open("rb") as file:
            check_schedule(env, tomllib.load(file))
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
        sys.exit(f"{env}: 배포 중단. AWS 조회 권한, 대상 스택 및 예약 파라미터를 확인하세요.")
    print(f"{env}: 운영 스택과 로컬 예약 설정이 일치합니다.")
