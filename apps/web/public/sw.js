// Кабинет работает онлайн. Приватные страницы и ответы API не попадают в Cache Storage.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.mode !== "navigate" || request.method !== "GET") return;
  event.respondWith(
    fetch(request).catch(
      () =>
        new Response(
          '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Notemora</title><h1>Нет подключения</h1><p>Проверьте интернет и обновите страницу.</p></html>',
          {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "Content-Security-Policy": "default-src 'none'; sandbox",
            },
            status: 503,
          },
        ),
    ),
  );
});
