import json
import sys
from pathlib import Path

import pytest

PIPELINE = Path(__file__).resolve().parents[1]
if str(PIPELINE) not in sys.path:
    sys.path.insert(0, str(PIPELINE))

from lepak_pipeline import config  # noqa: E402  (also puts the repo root on sys.path)
from lepak_pipeline.build import run  # noqa: E402
from lepak_pipeline.download import tag_for  # noqa: E402


@pytest.fixture(scope="session")
def bishan_dirs(tmp_path_factory):
    """Two independent builds of the dev bbox from its snapshot (offline). Skipped if no snapshot yet."""
    snap = config.DATA_RAW / tag_for(config.DEV_BBOX) / "snapshot.pkl"
    if not snap.exists():
        pytest.skip("no Bishan snapshot; run build with --bbox first")
    a, b = tmp_path_factory.mktemp("a"), tmp_path_factory.mktemp("b")
    for d in (a, b):
        run(config.DEV_BBOX, d, skip_download=True)
    return a, b


def _datasets():
    out = ["bishan"]
    if (config.DEFAULT_OUT / "manifest.json").exists():
        out.append("committed")
    return out


@pytest.fixture(scope="session", params=_datasets())
def dataset(request, bishan_dirs):
    """(directory, bbox or None). 'committed' is web/public/data, which may be the full island."""
    if request.param == "bishan":
        return bishan_dirs[0], config.DEV_BBOX
    m = json.loads((config.DEFAULT_OUT / "manifest.json").read_text(encoding="utf-8"))
    full = m["counts"]["nodes"] > 20000
    return config.DEFAULT_OUT, None if full else config.DEV_BBOX
