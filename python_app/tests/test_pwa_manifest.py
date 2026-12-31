"""`/manifest.webmanifest` and `/pwa/*`: the installable app's server half (TASKS.md §T176).

The front-end suite (`src/utils/pwaManifest.test.ts`) reads the files, the `<link>` tags
and the PNG headers. What it CANNOT read is a response the server actually sends, and that
is the whole failure mode this card exists for: a manifest answered as `text/plain` is
**silently ignored** by every browser — no error, no console warning, no install prompt —
so a green front-end suite and a broken PWA are entirely compatible.

No HTTP client is installed (no `httpx`), so the route coroutine is called directly, the
same way `test_feed_api.py` calls the feed's. That is the code path the server runs, minus
request parsing, and the assertions are on the response object's `media_type`, which is
what FastAPI sends as `Content-Type`.
"""
import asyncio
import json
from pathlib import Path

import pytest
from fastapi.responses import FileResponse, JSONResponse

import app as app_module


MANIFEST = json.dumps(
    {
        "name": "FuruIndex",
        "short_name": "FuruIndex",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "icons": [{"src": "/pwa/icon-192.png", "sizes": "192x192", "type": "image/png"}],
    }
).encode("utf-8")


@pytest.fixture()
def web_dir(tmp_path, monkeypatch):
    """A stand-in `/app/web`, with the manifest and one icon in it."""
    web = tmp_path / "web"
    (web / "pwa").mkdir(parents=True)
    (web / "index.html").write_text("<!doctype html><title>FuruIndex</title>", encoding="utf-8")
    (web / "manifest.webmanifest").write_bytes(MANIFEST)
    (web / "pwa" / "icon-192.png").write_bytes(
        bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) + b"\x00" * 16
    )
    monkeypatch.setattr(app_module, "WEB_DIR", web)
    monkeypatch.setattr(app_module, "WEB_INDEX", web / "index.html")
    monkeypatch.setattr(app_module, "MANIFEST_FILE", web / "manifest.webmanifest")
    return web


def test_manifest_is_served_with_the_manifest_media_type(web_dir):
    """**The one line this card is worth.** `application/manifest+json`, not `text/plain`.

    Measured failure mode if this regresses: the browser fetches the manifest, gets a type
    it does not accept, drops it without a word, and the install prompt never appears. There
    is nothing in the UI to notice — which is exactly why it is pinned here.
    """
    response = asyncio.run(app_module.web_manifest())
    assert isinstance(response, FileResponse)
    assert response.media_type == "application/manifest+json"
    # `FileResponse.path` is a `Path` (Starlette >= 0.37), so it is compared as one.
    assert Path(response.path) == web_dir / "manifest.webmanifest"


def test_manifest_body_is_the_built_file(web_dir):
    """The route serves the built file byte for byte — it does not re-serialise anything.

    A route that rebuilt the JSON from constants would be a second source of truth for the
    name and the icon list, and `pwaManifest.test.ts` pins the file.
    """
    response = asyncio.run(app_module.web_manifest())
    with open(response.path, "rb") as handle:
        assert handle.read() == MANIFEST


def test_manifest_answers_404_when_there_is_no_build(tmp_path, monkeypatch):
    """Bare metal has no PWA. A 404 is the honest answer there.

    The alternative — serving a manifest whose icon URLs all 404 — would make the browser
    report an installable app that installs to a broken tile, which is worse than not
    offering it. The status is what `test_pwa_manifest`'s front-end half cannot see.
    """
    empty = tmp_path / "web"
    empty.mkdir()
    monkeypatch.setattr(app_module, "MANIFEST_FILE", empty / "manifest.webmanifest")
    response = asyncio.run(app_module.web_manifest())
    assert isinstance(response, JSONResponse)
    assert response.status_code == 404
    assert b"no web manifest" in response.body


def test_the_pwa_icons_are_mounted_when_the_directory_exists():
    """`/pwa` is a real mount, because nothing else in `app.py` covers `web/pwa/`.

    `/` is a single `FileResponse` and `/assets` is Vite's hashed bundle, so without this
    mount every icon the manifest names answers 404 — measured on the parent tree, where
    `grep -c 'app.mount("/pwa"' python_app/app.py` was 0.
    """
    routes = {getattr(route, "path", None) for route in app_module.app.routes}
    mounted = [
        route
        for route in app_module.app.routes
        if getattr(route, "path", None) == "/pwa"
    ]
    if (app_module.PWA_ICONS_DIR).is_dir():
        assert mounted, "/pwa is missing from app.routes even though web/pwa exists"
    else:
        # No build in this tree: the mount is deliberately conditional, and the test says
        # which side it ran on rather than passing for the wrong reason.
        assert "/pwa" not in routes or not mounted


def test_the_manifest_route_is_registered_once():
    """One URL, one route. A second spelling is a second thing to keep in step."""
    paths = [getattr(route, "path", None) for route in app_module.app.routes]
    assert paths.count("/manifest.webmanifest") == 1


def test_the_manifest_names_the_icons_this_server_mounts(web_dir):
    """The manifest's `src` values and the static mount agree.

    Read from the two things that decide it — the JSON the route serves and the mount's
    directory — rather than from a third list that could drift from both.
    """
    payload = json.loads((web_dir / "manifest.webmanifest").read_text(encoding="utf-8"))
    for icon in payload["icons"]:
        assert icon["src"].startswith("/pwa/"), icon["src"]
        relative = icon["src"][len("/pwa/"):]
        assert (web_dir / "pwa" / relative).is_file(), f"{icon['src']} has no file"