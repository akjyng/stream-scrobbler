import pytest


def pytest_addoption(parser):
    parser.addoption(
        "--live",
        action="store_true",
        default=False,
        help="run live integration checks against real APIs (needs .env credentials)",
    )


def pytest_collection_modifyitems(config, items):
    if config.getoption("--live"):
        return
    skip_live = pytest.mark.skip(reason="live check; run with --live")
    for item in items:
        if "live" in item.keywords:
            item.add_marker(skip_live)
