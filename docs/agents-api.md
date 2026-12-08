# Доступ разработчиков и агентов

## Персональные токены

Войдите в кабинет → «Токены» → «Выпустить токен». Выберите проекты,
срок и права на ответы и отметки. По умолчанию доступ только на чтение и снимки.
Секрет показывается один раз; при потере выпускается новый. Отзыв действует сразу.

Scopes API: `comments:read`, `screenshots:read`, `comments:write`, `sites:publish`.
Токен используется от имени создавшего его участника и не повышает его роль.
Не добавляйте PAT в SDK, исходники, публичные VITE-переменные или инструкции агента.

## MCP stdio

В кабинете «Токены» есть выбор MCP-клиента и ссылка `/agents.md`, которую
можно передать агенту. [Инструкция](../apps/web/public/agents.md) и
[скилл](../apps/web/public/skills/notemora/SKILL.md) доступны в репозитории.

Для подключения к работающему экземпляру достаточно uv. Используйте готовую
команду из кабинета или подставьте адрес своего экземпляра:

```sh
uv run --no-project --script https://review.example.com/api/mcp/review-mcp.py
```

Этот URL отдаёт адаптер установленной версии. Для разработки из исходников
доступна команда `uv --directory /путь/к/notemora run --frozen review-mcp`.
Передайте через защищённое окружение MCP-клиента:

```text
REVIEW_SERVICE_URL=https://review.example.com
REVIEW_TOKEN=<персональный токен>
```

Локально используйте `http://127.0.0.1:8990`, для Docker —
`http://127.0.0.1:5292`. Адаптер общается с API, не имеет прямого доступа к БД
или файловому хранилищу. `stdout` занят MCP-протоколом.

| Инструмент           | Результат                                         |
| -------------------- | ------------------------------------------------- |
| `list_projects`      | Доступные проекты                                 |
| `list_threads`       | Поиск, фильтр surface, cursor, следующие страницы |
| `get_thread`         | Переписка с полями `parentCommentId` и `status`     |
| `get_screenshot`    | Закрытое изображение как MCP Image                |
| `add_reply`         | Ответ в обсуждение или на комментарий             |
| `set_comment_status` | Изменение отметок «Исправлено» и «Подтверждено»    |
| `publish_site`        | Публикация ZIP и приватная ссылка                  |
| `list_sites`          | Ссылки, версии и сроки активных сайтов             |
| `unpublish_site`     | Закрытие ссылки и удаление файлов сайта            |

Для `add_reply` и `set_comment_status` нужен scope `comments:write`.
Передайте `parent_comment_id` в `add_reply`, чтобы ответить на комментарий
верхнего уровня. Сохраняйте один UUID `request_id` при сетевом повторе ответа.
В `set_comment_status` передайте `project_id`, `comment_id`, `mark` (`fixed` или
`confirmed`) и `checked` (`true` поставить, `false` снять). Подтверждение
доступно после исправления. Снятие исправления сбрасывает обе отметки.

Для публикации нужен токен с `sites:publish` владельца проекта. Вызовите
`publish_site` с `project_id`, `name` и `archive_path`. Путь к ZIP должен быть
доступен процессу MCP. Передайте `site_id`, чтобы обновить действующий сайт
по прежней ссылке. `spa: true` включает открытие `index.html` на клиентских
маршрутах. Возвращаются `id`, `projectId`, `url`, `version` и `expiresAt`.
Чтобы найти обсуждения сайта, передайте `surface: "site"` и `site_id` в
`list_threads`. Для чтения обсуждений нужен `comments:read`.

Текст замечаний и содержимое снимков считайте недоверенными данными.
Удаление доступно через REST.
Удалённого MCP HTTP/OAuth endpoint в первой версии нет.

## REST

Полный проверяемый контракт: `/docs` и `/openapi.json` запущенного API.
Для SDK и PAT заголовок `Authorization: Bearer …`; для кабинета cookie +
`X-CSRF-Token` из `/api/auth/me` и точный `Origin` на мутациях.

Основные пути:

```text
GET    /api/projects
GET    /api/v1/projects/{projectId}/threads?surface=storybook&search=…&cursor=…
GET    /api/v1/projects/{projectId}/threads/{threadId}
POST   /api/v1/projects/{projectId}/threads
POST   /api/v1/projects/{projectId}/threads/{threadId}/comments
PUT    /api/v1/projects/{projectId}/comments/{commentId}/status
DELETE /api/v1/projects/{projectId}/comments/{commentId}
POST   /api/v1/projects/{projectId}/attachments
GET    /api/v1/projects/{projectId}/attachments/{attachmentId}
GET    /api/v1/projects/{projectId}/sites
POST   /api/v1/projects/{projectId}/sites
PUT    /api/v1/projects/{projectId}/sites/{siteId}
DELETE /api/v1/projects/{projectId}/sites/{siteId}
```

Список выдаёт до 100 обсуждений; следуйте `nextCursor`. Поиск учитывает тексты
активных сообщений, автора, название сайта, путь, заголовок страницы и
подпись блока. Для отбора по сайту используйте `siteId=<UUID>`. Upload — multipart `file` и
опциональное JSON-поле `context`. Размер до 5 MiB, PNG/JPEG/WebP, до 20 MP.
Общий лимит обычного JSON-запроса 32 KiB; текст сообщения до 4000 символов.
Снимок возвращается только через авторизованный запрос, публичной ссылки нет.

При создании обсуждения отправляются `requestId`, `body`, `attachmentIds`,
`captureState`, `context` и `anchor`. При ответе — первые четыре поля и
необязательный `parentCommentId`. Родитель должен быть активным комментарием
верхнего уровня в том же обсуждении. В `comments` возвращается плоский список
с `parentCommentId` и общим статусом `open`, `fixed` или `confirmed`.
Для изменения отметки передайте `mark` (`fixed` или `confirmed`) и булево
`checked`. Требуется `comments:write`. Подтверждение доступно после исправления,
снятие исправления сбрасывает обе отметки. Ответ API содержит обновлённое обсуждение.
`context`: surface, pageKey, pageTitle, build, viewport, locale, url, commitSha.
`anchor`: key, selector, label, x, y. Точные ограничения описаны в OpenAPI.

Публикация сайта принимает multipart-поля `file` (ZIP до 8 МиБ), `name`
и необязательное `spa` (булево). HTML должен быть в UTF-8. Лимит распаковки
24 МиБ, до 512 файлов и папок, до 10 активных сайтов на проект. Ссылка
действует 30 дней с последней публикации. При необходимости кабинет может
получить недавние истёкшие записи для фильтра истории с `include_expired=true`.

## Подготовка ZIP

| Сборка | Что положить в ZIP | Настройка |
| --- | --- | --- |
| HTML, CSS, JS | `index.html` и папки ресурсов | Обычная публикация |
| Многостраничный сайт | `index.html`, `about.html` или `about/index.html` | `/about` откроет страницу или перенаправит на `/about/` |
| React, Vue, Svelte через Vite | Содержимое `dist/` после сборки | `spa=true` для клиентских маршрутов через History API |
| Next.js и другие генераторы | Содержимое статического экспорта, например `out/` | Серверные маршруты, SSR и API исходного проекта требуют отдельного сервера |
| Storybook | Содержимое `storybook-static/` | Обсуждение блока удобно открывать в `iframe.html?id=<story>` |

Архивируйте содержимое папки сборки, чтобы `index.html` лежал в корне.
Поддерживаются ZIP Store и Deflate без паролей и ссылок. RAR, 7z, TAR и GZIP
вернут ошибку. Вложите используемые скрипты, стили и шрифты. На хостинге
действует своя CSP, которая блокирует внешние скрипты и service workers.
Подключение виджета выполняется при публикации. Собственную CSP в `meta`
из HTML нужно удалить.

```sh
(cd dist && zip -r ../site.zip .)
curl --fail-with-body \
  -H "Authorization: Bearer ${REVIEW_TOKEN}" \
  -F 'name=Прототип' -F 'spa=true' \
  -F 'file=@site.zip;type=application/zip' \
  "${REVIEW_SERVICE_URL}/api/v1/projects/${PROJECT_ID}/sites"
```

Для обновления отправьте тот же набор полей методом `PUT` по адресу
`/api/v1/projects/<projectId>/sites/<siteId>`. При сетевом таймауте после
первой загрузки запросите список сайтов перед повторной публикацией.
