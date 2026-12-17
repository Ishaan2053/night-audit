"""pytest plugin that writes the outcome of every test to the file in $NIGHTAUDIT_PYTEST_REPORT.

Load it with `-p nightaudit_pytest_report` and this directory on PYTHONPATH. The file is a JSON
list of {"file", "name", "status", "failure"?}.
"""

import json
import os

_results = {}


def _identify(nodeid):
    file, _, name = nodeid.partition("::")
    return {"file": file, "name": name.replace("::", " ")}


def pytest_collectreport(report):
    if report.failed:
        failure = {"status": "failed", "failure": report.longreprtext}
        _results[report.nodeid] = {**_identify(report.nodeid), "name": "", **failure}


def pytest_runtest_logreport(report):
    result = _results.setdefault(report.nodeid, {**_identify(report.nodeid), "status": "passed"})
    if report.failed:
        # A test can fail twice: in its body and in the teardown of a fixture.
        previous = result.get("failure")
        result["status"] = "failed"
        result["failure"] = "\n".join(filter(None, [previous, report.longreprtext]))
    elif report.skipped and result["status"] == "passed":
        result["status"] = "skipped"


def pytest_sessionfinish(session):
    # The workers of pytest-xdist load this plugin too, but only the main process has all results.
    if hasattr(session.config, "workerinput"):
        return
    with open(os.environ["NIGHTAUDIT_PYTEST_REPORT"], "w", encoding="utf-8") as file:
        json.dump(list(_results.values()), file)
