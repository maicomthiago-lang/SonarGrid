"""Melhoria na Varedura

Entrypoint serverless para deploy do SonarGrid na Vercel.
"""

import sys
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent.parent / "server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import database as db  # noqa: E402
from main import app  # noqa: E402

db.init_db()
