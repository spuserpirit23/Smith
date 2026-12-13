"""The mitra CLI module imports and parses (a syntax error here breaks every operator command)."""
import subprocess
import sys


def test_cli_help_runs():
    r = subprocess.run([sys.executable, "-m", "mitra.cli", "provision", "--help"], capture_output=True, text=True)
    assert r.returncode == 0 and "--phone-link" in r.stdout
