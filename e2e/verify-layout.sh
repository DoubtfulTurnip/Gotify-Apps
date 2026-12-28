#!/usr/bin/env bash
set -euo pipefail
python3 -m venv .visual-venv
.visual-venv/bin/python -m pip install --disable-pip-version-check --no-deps -r e2e/requirements-visual.txt
.visual-venv/bin/python -m playwright install --with-deps firefox
.visual-venv/bin/python e2e/layout_regression.py dist/gotify-ext firefox
# The hosted runner already has Chrome for the Karma check.
.visual-venv/bin/python e2e/layout_regression.py dist/gotify-ext chromium "$(command -v google-chrome)"
