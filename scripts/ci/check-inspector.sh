#!/bin/sh
# Проверяем реальный браузер из собранного образа без сети и доступа к данным.
set -eu
docker run --rm -i --network none --read-only --tmpfs /tmp:size=64m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --security-opt seccomp=deploy/chromium-seccomp.json "${1:?Укажите образ API}" python - <<'PY'
from base64 import b64encode, b64decode
from io import BytesIO

from PIL import Image
from review_platform.site_inspector import render

viewport = {"width": 390, "height": 800}
pages = []
for size in (20, 32):
    html = f"""<h1 data-review-id="title" style="font-size:{size}px">Заголовок</h1>
    <div data-review-private style="position:absolute;top:200px;left:0;background:red;width:100px;height:80px">
    <button data-review-id="private">Скрыто</button></div>
    <script>document.body.insertAdjacentHTML("beforeend",'<button data-review-id="buy">Купить</button>')</script>"""
    pages.append({"target": "/", "files": {}, "document": b64encode(html.encode()).decode()})
diff = render(pages, viewport, False)["changes"]
assert diff[0]["key"] == "id:title" and "Текст стал крупнее" in diff[0]["summary"]
result = render(pages[1:], viewport, True)
assert {item["key"] for item in result["blocks"]} == {"id:title", "id:buy"}
image = Image.open(BytesIO(b64decode(result["image"])))
assert image.getpixel((40, 220))[:3] == (238, 238, 238)
PY
