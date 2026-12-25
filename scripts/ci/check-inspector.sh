#!/bin/sh
# Проверяем реальный браузер из собранного образа без сети и доступа к данным.
set -eu
docker run --rm -i --network none --read-only --memory 2g --tmpfs /tmp:size=768m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --security-opt seccomp=deploy/chromium-seccomp.json "${1:?Укажите образ API}" python - <<'PY'
from base64 import b64decode
from io import BytesIO

from PIL import Image
from review_platform.site_inspector import inspection_slot, render

viewport = {"width": 390, "height": 800}
html = """<link rel="stylesheet" href="/style.css">
<h1 data-review-id="title">Заголовок</h1>
<div data-review-private style="position:absolute;top:200px;left:0;background:red;width:100px;height:80px">
<button data-review-id="private">Скрыто</button></div>
<script>document.body.insertAdjacentHTML("beforeend",'<button data-review-id="buy">Купить</button>')</script>"""
with inspection_slot() as folder:
    pages = []
    for size in (20, 32):
        document = folder / f"{size}.html"
        css = folder / f"{size}.css"
        css.write_text(f"h1 {{ font-size: {size}px }}", encoding="utf-8")
        document.write_text(html, encoding="utf-8")
        files = {"/style.css": {"file": str(css), "type": "text/css"}}
        pages.append({"target": "/", "files": files, "document": str(document)})
    diff = render(pages, viewport, False)["changes"]
    result = render(pages[1:], viewport, True)
assert not folder.exists()
assert diff[0]["key"] == "id:title" and "Текст стал крупнее" in diff[0]["summary"]
assert {item["key"] for item in result["blocks"]} == {"id:title", "id:buy"}
image = Image.open(BytesIO(b64decode(result["image"])))
assert image.getpixel((40, 220))[:3] == (238, 238, 238)
PY
