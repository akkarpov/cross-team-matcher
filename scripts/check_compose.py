"""Run end-to-end checks on a dedicated, seeded Compose project."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
import time
from uuid import uuid4
from urllib.error import URLError
from urllib.request import urlopen

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import browser_check as ui
from scripts.seed import identity

DATABASES = ("central", "region1", "region2")
APPS = ("app-c", "app-r1", "app-r2")
WORKERS = ("worker-r1", "worker-r2")
FINGERPRINTS = r"""
SET TIME ZONE 'UTC';
SELECT format('SELECT %L, count(*), md5(coalesce(string_agg(to_jsonb(t)::text,chr(10) ORDER BY to_jsonb(t)::text),'''')) FROM %I.%I t',
              schemaname||'.'||tablename,schemaname,tablename)
FROM pg_tables WHERE schemaname IN ('cat','private','r1_data','r2_data') ORDER BY 1
\gexec
"""


def until(description, check, timeout=60):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.35)
    raise AssertionError(f"Timed out: {description}")


class Stack:
    def __init__(self, project):
        self.command = ["docker", "compose", "-p", project, "--env-file", ".local/compose.env",
                        "-f", "deploy/compose.yaml"]

    def run(self, *args, input_text=None, timeout=120):
        result = subprocess.run([*self.command, *args], cwd=ROOT, input=input_text,
                                text=True, capture_output=True, timeout=timeout)
        if result.returncode:
            raise RuntimeError(f"Compose {args[0]} failed: {(result.stdout + result.stderr)[-3000:]}")
        return result.stdout.strip()

    def sql(self, node, query, database="matcher", **values):
        args = ["exec", "-T", node, "psql", "-XAtq", "-v", "ON_ERROR_STOP=1",
                "-U", "postgres", "-d", database]
        for key, value in values.items():
            args.extend(["-v", f"{key}={value}"])
        return self.run(*args, input_text=query)

    def start_services(self, *services):
        # Compose start also starts dependencies, which would end an active outage.
        ids = [self.run("ps", "-aq", service) for service in services]
        if not all(ids):
            raise RuntimeError(f"Missing test container: {services}")
        subprocess.run(["docker", "start", *ids], capture_output=True, check=True, timeout=90)

    @contextmanager
    def stopped(self, *services):
        try:
            self.run("stop", *services)
            yield
        finally:
            self.start_services(*services)

    def verify_services(self):
        services = {}
        for line in self.run("ps", "-a", "--format", "json").splitlines():
            item = json.loads(line)
            services[item["Service"]] = (item["State"], item["Health"], item["ExitCode"])
        for name in (*DATABASES, *APPS, *WORKERS):
            assert services[name][0] == "running", (name, services[name])
        for name in DATABASES:
            assert services[name][1] == "healthy", (name, services[name])
        assert services["bootstrap"][0::2] == ("exited", 0), services["bootstrap"]
        return services

    def backups(self):
        result = {}
        with self.stopped(*APPS):
            for node in DATABASES[1:]:
                until(f"drain {node}", lambda: self.sql(node, "SELECT count(*) FROM private.outbox WHERE state='PENDING'") == "0")
            with self.stopped(*WORKERS):
                self.run("run", "--rm", "--no-deps", "integration", "python", "-c",
                         "from scripts.backup import wait_consistent; from scripts.local import load_config; wait_consistent(load_config())")
                for node, expected_count in zip(DATABASES, (11, 20, 20)):
                    before = self.sql(node, FINGERPRINTS)
                    target = "drill_" + uuid4().hex
                    self.run("exec", "-T", node, "createdb", "-U", "postgres", "-T", "template0", target)
                    try:
                        self.run("exec", "-T", node, "bash", "-o", "pipefail", "-c",
                                 'pg_dump -U postgres --no-subscriptions -Fc matcher | '
                                 'pg_restore -U postgres --exit-on-error --single-transaction -d "$1"',
                                 "restore", target)
                        assert before == self.sql(node, FINGERPRINTS, database=target), node
                        assert len(before.splitlines()) == expected_count, node
                        result[node] = {"tables_verified": expected_count}
                    finally:
                        self.run("exec", "-T", node, "dropdb", "-U", "postgres", target)
        return result


def action(page, base, name, payload):
    token = page.request.get(base + "/api/me").json()["csrf_token"]
    reply = page.request.post(base + "/api/actions/" + name, data=payload, headers={"X-CSRF-Token": token})
    assert reply.ok, (name, reply.status, reply.text())
    result = reply.json()
    assert result.get("ok"), (name, result)
    return result


def catalog(stack, page, base):
    name = "Integration " + uuid4().hex[:12]
    ui.visit(page, base, "/catalog")
    page.locator('[data-action="competency.create"]').click()
    page.locator("#field-name").fill(name)
    ui.submit_dialog(page)
    page.get_by_role("row").filter(has_text=name).locator('[data-action="competency.update"]').click()
    page.locator("#field-description").fill("Проверка репликации")
    page.locator("#field-active").uncheck()
    ui.submit_dialog(page)
    query = "SELECT version=2 AND NOT active AND description='Проверка репликации' FROM cat.competencies WHERE name=:'name'"
    for node in DATABASES:
        until(f"catalog version 2 on {node}", lambda: stack.sql(node, query, name=name) == "t")


def recovery(stack, manager, r1, analyst, center, workflow):
    project_name = stack.sql("region1", "SELECT name FROM r1_data.projects WHERE project_id=:'id'", id=workflow["project_id"])
    project = action(manager, r1, "project.create", {"name": "Recovery " + uuid4().hex[:8],
                     "date_from": "2027-01-11", "date_to": "2027-01-15"})["project_id"]
    position = action(manager, r1, "position.create", {"project_id": project, "title": "Engineer", "hours_per_week": 1,
                      "competency_ids": [str(identity("competency:1"))]})["position_id"]
    employee = str(identity("employee:2:0"))
    with stack.stopped("worker-r1"):
        invitation = action(manager, r1, "invitation.create", {"position_id": position, "employee_region": 2,
                            "employee_id": employee})["invitation_id"]
        return exercise_delivery(stack, manager, r1, analyst, center, project_name, invitation, project)


def exercise_delivery(stack, manager, r1, analyst, center, project_name, invitation, project):
    query = "SELECT state FROM private.outbox WHERE kind='OFFER' AND payload->>'invitation_id'=:'id'"
    with stack.stopped("region2"):
        stack.start_services("worker-r1")
        until("failed attempt in source outbox", lambda: stack.sql("region1", query + " AND attempts>0 AND last_error IS NOT NULL", id=invitation) == "PENDING")
        assert manager.request.get(r1 + "/api/search?region_mode=OWN_ONLY").json()["total"] > 0
        remote = manager.request.get(r1 + "/api/search?region_mode=ALL")
        assert remote.status == 503 and remote.json()["error"]["code"] == "owner_unavailable", remote.text()
        ui.visit(analyst, center, "/analytics")
        rows = analyst.get_by_role("row").filter(has_text=project_name)
        assert rows.count() == 2, rows.all_text_contents()
        assert all("Завершен" in row for row in rows.all_text_contents())
        ui.screenshot(analyst, "analytics-during-region2-outage.png")
    until("original offer delivered after restart", lambda: stack.sql("region1", query, id=invitation) == "DELIVERED")
    receipt = "SELECT count(*) FROM r2_data.processed_commands WHERE source_region=1 AND kind='OFFER' AND payload->>'invitation_id'=:'id'"
    assert stack.sql("region2", receipt, id=invitation) == "1"
    assert stack.sql("region2", "SELECT decision FROM r2_data.invitation_responses WHERE project_region=1 AND invitation_id=:'id'", id=invitation) == "PENDING"
    assert stack.sql("region2", "SELECT count(*) FROM r2_data.assignments WHERE invitation_id=:'id'", id=invitation) == "0"
    with stack.stopped("central"):
        assert manager.request.get(r1 + "/api/search?region_mode=ALL").json()["total"] >= 300
        action(manager, r1, "invitation.cancel", {"invitation_id": invitation})
        until("cancellation returns while center is offline", lambda: stack.sql("region1",
              "SELECT status FROM r1_data.invitations WHERE invitation_id=:'id'", id=invitation) == "CANCELLED")
    return {"project_id": project, "invitation_id": invitation, "remote_search_http": remote.status,
            "offer_receipts": 1, "assignments_before_consent": 0, "analytics_rows_during_outage": 2}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="Name of the dedicated test Compose project")
    parser.add_argument("--browser-executable")
    args = parser.parse_args()
    stack = Stack(args.project)
    output = ROOT / ".local/test-results/compose" / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    output.mkdir(parents=True)
    ui.OUT = output
    report = {"project": args.project, "checks": [], "page_errors": [], "console_errors": [], "status": "failed"}
    try:
        report["services"] = stack.verify_services()
        stack.run("build", "integration", timeout=600)
        with stack.stopped(*WORKERS):
            log = stack.run("run", "--rm", "--no-deps", "integration", timeout=300)
            (output / "pytest.txt").write_text(log + "\n", encoding="utf-8")
            report["pytest"] = log.splitlines()[-1]
        accounts = json.loads((ROOT / ".local/demo-credentials.json").read_text())["accounts"]
        urls = []
        for app in APPS:
            address = stack.run("port", app, "8000")
            assert address.startswith("127.0.0.1:"), address
            urls.append("http://" + address)
        for account in accounts:
            account["url"] = urls[account["region"]]
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=args.browser_executable)
            ui.read_checks(browser, accounts, report)
            ui.workflow_check(browser, accounts, report)
            _, analyst, center = ui.login_context(browser, accounts, "analyst.c", report)
            _, admin, _ = ui.login_context(browser, accounts, "admin.c", report)
            _, manager, r1 = ui.login_context(browser, accounts, "manager.r1", report)
            for region, url in enumerate(urls):
                assert manager.request.get(url + "/health").json()["region"] == region
                assert manager.request.get(url + "/api/docs").ok
            assert analyst.request.get(center + "/api/events").status == 403
            catalog(stack, admin, center)
            report["catalog_version_on_all_nodes"] = 2
            project = report["workflow"]["project_id"]
            invitation = report["workflow"]["invitation_id"]
            for node, table, column in (("region1", "r1_data.invitations", "status"),
                                        ("region2", "r2_data.assignments", "status")):
                assert stack.sql(node, f"SELECT {column} FROM {table} WHERE invitation_id=:'id'",
                                 id=invitation) == "COMPLETED"
            query = "SELECT planned_hours,participants_count,completed_count FROM r1_data.project_reports WHERE project_status='COMPLETED' AND project_id=:'id'"
            until("completed project card on C", lambda: stack.sql("central", query, id=project) != "")
            card = stack.sql("central", query, id=project).split("|")
            assert float(card[0]) == 0.5 and card[1:] == ["1", "1"], card
            report["central_card"] = {"planned_hours": float(card[0]), "participants": 1, "completed": 1}
            report["recovery"] = recovery(stack, manager, r1, analyst, center, report["workflow"])
            assert not report["page_errors"] and not report["console_errors"], report["console_errors"]
            browser.close()
        with stack.stopped(*APPS, *WORKERS):
            stack.run("run", "--rm", "--no-deps", "bootstrap", timeout=240)
        report["restore"] = stack.backups()
        for region, node in enumerate(DATABASES):
            assert stack.sql(node, "SELECT count(*) FROM pg_subscription WHERE subenabled") == ("2" if region == 0 else "1")
            assert stack.sql(node, "SELECT count(*) FROM pg_subscription_rel WHERE srsubstate <> 'r'") == "0"
        stack.verify_services()
        def healthy(url, region):
            try:
                with urlopen(url + "/health", timeout=3) as response:
                    body = json.load(response)
                    return body["region"] == region and body["status"] == "ok"
            except (OSError, URLError):
                return False
        for region, url in enumerate(urls):
            until(f"HTTP recovery at {url}", lambda: healthy(url, region))
        report["healthy_after_restore"] = list(APPS)
        report["status"] = "passed"
    except Exception as error:
        report["failure"] = str(error)
        raise
    finally:
        path = output / "result.json"
        path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"{report['status']}: {path}", flush=True)


if __name__ == "__main__":
    main()
