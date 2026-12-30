"""Starts Wikeep, the team wiki, with the Node.js that is installed next to it."""

import os
import subprocess
import sys


def main() -> None:
    from nodejs_wheel.executable import ROOT_DIR

    windows = os.name == "nt"
    node = os.path.join(ROOT_DIR, "node.exe") if windows else os.path.join(ROOT_DIR, "bin", "node")
    app = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app", "dist", "wikeep.js")
    command = [node, app, *sys.argv[1:]]
    if not windows:
        os.execv(node, command)
    child = subprocess.Popen(command)
    while True:
        try:
            sys.exit(child.wait())
        except KeyboardInterrupt:
            pass  # Ctrl C reaches Wikeep as well. Wait for it to save and stop.
