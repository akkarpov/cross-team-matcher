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


def editor_search(stack, editor, manager, r1):
    nickname = "E2E-" + uuid4().hex[:12]
    editor.locator('nav a[href="/employees"]').click()
    editor.locator('[data-action="employee.create"]').first.click()
    editor.locator("#field-nickname").fill(nickname)
    ui.submit_dialog(editor)
    editor.locator("#list-filter").fill(nickname)
    editor.get_by_role("link", name=nickname, exact=True).click()
    editor.locator('[data-action="employee.update"]').click()
    editor.locator("#field-experience_months").fill("36")
    ui.submit_dialog(editor)
    employee_id = editor.url.rstrip("/").rsplit("/", 1)[1]
    editor.locator('[data-action="employee.skills"]').click()
    editor.get_by_label("JavaScript", exact=True).check()
    ui.submit_dialog(editor)
    editor.locator('[data-action="calendar.capacity"]').click()
    editor.locator("#field-date_from").fill("2027-03-08")
    editor.locator("#field-date_to").fill("2027-03-12")
    editor.locator("#field-hours_per_week").fill("10")
    ui.submit_dialog(editor)
    owner = stack.sql("region2", """
        SELECT experience_months FROM r2_data.employees e
        JOIN r2_data.employee_competencies s USING (owner_region,employee_id)
        JOIN r2_data.capacity_periods c USING (owner_region,employee_id)
        WHERE e.employee_id=:'id' AND s.competency_id=:'skill' AND c.hours_per_week=10
    """, id=employee_id, skill=identity("competency:1"))
    assert owner == "36", owner
    ui.visit(manager, r1, "/search")
    manager.locator("#search-query").fill(nickname)
    manager.locator("#search-from").fill("2027-03-08")
    manager.locator("#search-to").fill("2027-03-12")
    manager.locator("#search-hours").fill("8")

    def search(mode, expected):
        manager.locator(f'[data-mode="{mode}"]').click()
        with manager.expect_response(lambda r: "/api/search?" in r.url) as reply:
            manager.locator('#search-form button[type=submit]').click()
        assert reply.value.ok
        manager.locator("#search-results .count-pill").wait_for()
        assert manager.locator("#search-results .count-pill").inner_text() == str(expected)
        assert manager.locator("#search-results").get_by_role("link", name=nickname, exact=True).count() == expected
        return expected

    local = search("LOCAL", 0)
    available = search("ALL", 1)
    editor.locator('[data-action="calendar.unavailability"]').click()
    editor.locator("#field-date_from").fill("2027-03-10")
    editor.locator("#field-date_to").fill("2027-03-10")
    ui.submit_dialog(editor)
    absence = search("ALL", 0)
    editor.locator(".calendar-row").filter(has_text="Недоступен для новых назначений").locator('[data-action="calendar.remove"]').click()
    ui.submit_dialog(editor)
    restored = search("ALL", 1)
    ui.screenshot(manager, "manager-r1-finds-r2-profile.png")
    assert stack.sql("region1", "SELECT nickname FROM global.employees WHERE owner_region=2 AND employee_id=:'id'", id=employee_id) == nickname
    until("employee projection on C", lambda: stack.sql("central", "SELECT nickname FROM r2_data.employees WHERE employee_id=:'id'", id=employee_id) == nickname)
    editor.locator('[data-action="employee.update"]').click()
    editor.locator("#field-active").uncheck()
    ui.submit_dialog(editor)
    inactive = search("ALL", 0)
    return {"employee_id": employee_id, "local": local, "all": available, "during_absence": absence,
            "after_removal": restored, "after_deactivation": inactive}


def verify_links(stack, invitation):
    topology = {}
    for region, node in enumerate(DATABASES):
        subscriptions = stack.sql(node, "SELECT unnest(subpublications) FROM pg_subscription ORDER BY 1").splitlines()
        assert subscriptions == (["r1_analytics", "r2_analytics"] if region == 0 else ["cat_catalog"]), subscriptions
        topology[node] = {"subscriptions": subscriptions}
        if region:
            peer = 3 - region
            plan = stack.sql(node, "EXPLAIN (VERBOSE,COSTS OFF) SELECT nickname FROM global.employees WHERE owner_region=:'peer'", peer=peer)
            assert "Foreign Scan" in plan and "Remote SQL" in plan, plan
            topology[node]["peer_profile_read"] = "Foreign Scan"
            columns = stack.sql(node, "SELECT tablename,cardinality(attnames) FROM pg_publication_tables ORDER BY tablename").splitlines()
            assert columns == ["assignments|11", "employees|3", "project_reports|13"], columns
            topology[node]["publication_columns"] = columns
    deliveries = {}
    for region in (1, 2):
        peer = 3 - region
        where = "payload->>'invitation_id'=:'id'"
        def delivered():
            sent = stack.sql(DATABASES[region], f"SELECT kind,command_id,payload_hash FROM private.outbox WHERE target_region=:'peer' AND {where} AND state='DELIVERED' ORDER BY command_id", peer=peer, id=invitation)
            received = stack.sql(DATABASES[peer], f"SELECT kind,command_id,payload_hash FROM r{peer}_data.processed_commands WHERE source_region=:'region' AND {where} AND result IS NOT NULL ORDER BY command_id", region=region, id=invitation)
            rows = sent.splitlines()
            kinds = [row.split("|")[0] for row in rows]
            expected = {"OFFER", "COMPLETE"} if region == 1 else {"RESULT"}
            return kinds if sent == received and set(kinds) == expected else None
        deliveries[f"R{region} to R{peer}"] = until("matching source commands and receiver receipts", delivered)
    return {"topology": topology, "matched_receipts": deliveries}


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


def employee_activity(stack, browser, accounts, report):
    _, manager, r2 = ui.login_context(browser, accounts, "manager.r2", report)
    _, employee, r1 = ui.login_context(browser, accounts, "employee.r1", report)
    _, editor, _ = ui.login_context(browser, accounts, "editor.r1", report)
    person = employee.request.get(r1 + "/api/me").json()["user"]["employee_id"]
    profile = {"employee_id": person}
    active = "SELECT active FROM r1_data.employees WHERE employee_id=:'id'"
    assert stack.sql("region1", active, id=person) == "t"

    project = action(manager, r2, "project.create", {"name": "Activity " + uuid4().hex[:8],
                     "date_from": "2027-06-07", "date_to": "2027-06-11"})["project_id"]
    route = "/projects/2/" + project
    try:
        position = action(manager, r2, "position.create", {"project_id": project, "title": "Engineer",
                          "hours_per_week": 1, "competency_ids": [str(identity("competency:1"))]})["position_id"]
        invitation = action(manager, r2, "invitation.create", {"position_id": position,
                            "employee_region": 1, **profile})["invitation_id"]
        terms = until("R1 receives offer", lambda: stack.sql("region1",
            "SELECT terms_version,terms_hash FROM r1_data.invitation_responses WHERE project_region=2 AND invitation_id=:'id'",
            id=invitation))
        version, digest = terms.split("|")
        action(employee, r1, "invitation.respond", {"project_region": 2, "invitation_id": invitation,
               "terms_version": int(version), "terms_hash": digest, "decision": "ACCEPTED"})
        marker = "SELECT assignment_status,employee_active FROM r2_data.invitations WHERE invitation_id=:'id'"
        def snapshot():
            return stack.sql("region2", marker, id=invitation)
        until("R2 receives consent", lambda: snapshot() == "ACTIVE|")
        with stack.stopped("region2"):
            action(editor, r1, "employee.update", {**profile, "active": False})
            assert stack.sql("region1", active, id=person) == "f"
            message = stack.sql("region1", """SELECT message_id FROM private.outbox WHERE target_region=2
                AND kind='EMPLOYEE_ACTIVITY' AND payload->'invitations' ? :'id' AND state='PENDING'""", id=invitation)
            assert len(message.splitlines()) == 1
        until("R2 database ready", lambda: stack.run("ps", "region2", "--format", "{{.Health}}") == "healthy")
        until("R2 receives deactivation", lambda: snapshot() == "ACTIVE|f")
        ui.visit(manager, r2, route)
        warning = manager.get_by_text("Сотрудник деактивирован. Проверьте назначение.", exact=True)
        warning.wait_for()
        assert warning.locator("xpath=ancestor::tr").get_by_role("button", name="Отменить").is_visible()
        ui.screenshot(manager, "employee-deactivated.png")
        action(editor, r1, "employee.update", {**profile, "active": True})
        until("R2 receives reactivation", lambda: snapshot() == "ACTIVE|t")
        replay = stack.sql("region1", """INSERT INTO private.outbox(target_region,kind,actor_id,payload)
            SELECT target_region,kind,actor_id,payload FROM private.outbox WHERE message_id=:'id'
            RETURNING message_id""", id=message)
        until("late notification delivered", lambda: stack.sql("region1",
              "SELECT state FROM private.outbox WHERE message_id=:'id'", id=replay) == "DELIVERED")
        assert snapshot() == "ACTIVE|t"
        ui.visit(manager, r2, route)
        manager.locator('[data-action="assignment.cancel"]').wait_for()
        assert warning.count() == 0
        return {"queued_while_r2_offline": True, "manager_saw_warning": True, "late_deactivation_ignored": True}
    finally:
        if stack.sql("region1", active, id=person) == "f":
            action(editor, r1, "employee.update", {**profile, "active": True})
        version = stack.sql("region2", "SELECT version FROM r2_data.projects WHERE project_id=:'id'", id=project)
        action(manager, r2, "project.transition", {"project_id": project, "version": int(version), "status": "CANCELLED"})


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
            _, editor, _ = ui.login_context(browser, accounts, "editor.r2", report)
            report["editor_ui_search"] = editor_search(stack, editor, manager, r1)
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
            report["node_links"] = verify_links(stack, invitation)
            analyst.locator('nav a[href="/analytics"]').click()
            analyst.locator('[data-action="reload"]').click()
            name = stack.sql("region1", "SELECT name FROM r1_data.projects WHERE project_id=:'id'", id=project)
            analyst.get_by_role("row").filter(has_text=name).nth(1).wait_for()
            assert all(row["status"] == 200 for row in report["browser_writes"]), report["browser_writes"]
            report["employee_activity"] = employee_activity(stack, browser, accounts, report)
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
