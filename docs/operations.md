# Свой сервер Notemora

Нужны Docker Compose v2, свой домен и HTTPS reverse proxy. Готового публичного
серверного образа пока нет: собирайте его из этого репозитория.

## Docker и HTTPS

1. Направьте DNS на сервер и настройте HTTPS reverse proxy на `http://127.0.0.1:5292`.
   API, кабинет, `/sdk/` и `/api/` обслуживаются одним origin.
2. Создайте приватный файл вне Git с правами `0600`:

   ```ini
   POSTGRES_PASSWORD=<свой случайный пароль>
   REVIEW_DATABASE_URL=postgresql+psycopg://review:<URL-encoded пароль>@db:5432/review
   REVIEW_WEB_ORIGIN=https://review.example.com
   ```

   Пароль в URI соответствует `POSTGRES_PASSWORD`; специальные символы кодируются.
   Значения выше — placeholders, их нужно заменить.

3. Запустите production override:

   ```sh
   docker compose --env-file /private/path/notemora.env \
     -f compose.yaml -f deploy/compose.production.example.yaml up --build -d
   ```

4. Проверьте `/healthz`, `/readyz`, `/version` через свой HTTPS-домен. Создайте администратора:

   ```sh
   docker compose --env-file /private/path/notemora.env \
     -f compose.yaml -f deploy/compose.production.example.yaml \
     exec api review-admin create-user --email owner@example.com --name 'Владелец' --admin
   ```

   Пароль вводится скрыто.

Override включает production, Secure cookies и обязательные собственные credentials.
Порты остаются на loopback. `compose.yaml` предназначен для локальной разработки.
Для поддержки входа из виджета в iframe используйте
`Cross-Origin-Opener-Policy: same-origin-allow-popups`, если задаёте этот заголовок.

## Домен мини-сайтов

Ссылки имеют вид `https://review.example.com/sites/<id>/страница`.
Укажите `REVIEW_WEB_ORIGIN=https://review.example.com` и настройте HTTPS для
этого домена. Просмотр работает в sandbox-фрейме с непрозрачным origin.
Для проверки просмотра в локальной среде используйте HTTPS.

Передавайте `/sites/*`, `/__notemora/content/*` и `/api/site-access/*`
в тот же API, сохраняя query string и заголовки приложения. Проксируйте
эти пути без кэширования. CSP и X-Frame-Options формирует приложение для
каждого ответа. Глобальные настройки этих заголовков на reverse proxy
перекроют политику фрейма. Переменная `REVIEW_SITE_ORIGIN` больше не нужна.

Публичный адрес содержит параметр `__notemora_view`. На прокси передавайте его для всех путей, включая корень и маршруты SPA. Исключите такие ответы из общего кэша и уберите из логов значение параметра и идентификатор после `/__notemora/content/`. Убедитесь, что после отключения ссылки запросы из нового окна без входа отклоняются для документа и ресурсов.

Для установки PWA передавайте `/manifest.webmanifest`, `/sw.js`, `/my-work` и `/appearance` в приложение. Не подменяйте манифест и скрипт HTML-страницей. Проверьте обновление служебного скрипта по HTTPS.

Файлы сайтов хранятся в PostgreSQL. Учитывайте их объём при настройке диска
и резервных копий. Срок сайта по умолчанию составляет 30 дней. Доступны 1–3650 суток или бессрочная публикация.
При истечении срока API сразу закрывает ссылку, фоновая задача удаляет файлы.
Сборки раздаются как статика. Включайте JS, CSS и используемые библиотеки в ZIP.

Инспектор может одновременно сравнивать две пары версий. Четыре распакованные
сборки занимают до 512 МиБ. Дополнительное место нужно Chromium и временным
файлам загрузок. После сравнения инспектор удаляет временные копии.
При обновлении проверьте, что ваши настройки сохраняют лимит памяти API
в 2 ГиБ и размер `/tmp` в 768 МиБ. В Compose файлы на `tmpfs` расходуют
память контейнера, в Helm для `emptyDir` нужно свободное место на диске узла.

## Kubernetes

Нужны Traefik, cert-manager и StorageClass с постоянными volumes. Создайте namespace,
свой ClusterIssuer и Secret `notemora-env` с `POSTGRES_PASSWORD` и `REVIEW_DATABASE_URL`.
В Kubernetes адрес базы в URI: `review-postgres:5432/review`.

```sh
kubectl create namespace notemora
kubectl -n notemora create secret generic notemora-env --from-env-file=/private/path/runtime.env
```

Соберите образ, опубликуйте в своём registry и получите настоящий digest:

```sh
helm upgrade --install notemora deploy/chart --namespace notemora \
  --set-string host=review.example.com \
  --set-string image.repository=registry.example.com/notemora \
  --set-string image.tag=<ваш-tag> \
  --set-string image.digest=sha256:<настоящий-digest> \
  --set-string storageClass=<ваш-storage-class> \
  --set-string ingress.clusterIssuer=<ваш-issuer> \
  --rollback-on-failure --wait --wait-for-jobs --timeout 8m
```

Замените placeholders. Для закрытого registry передайте `pullSecret` со своим reader
Secret. По умолчанию credentials registry не требуются. Chart использует одну
реплику, Recreate, миграционный Job, PostgreSQL/PVC и отдельный PVC для снимков.
Это не HA; резервное копирование и проверка восстановления настраиваются отдельно.

## Аккаунты и данные

`review-admin create-user` создаёт пользователя; `--admin` назначает администратора,
`--project <UUID> --role member` добавляет в проект членом команды.
Используйте `guest` для гостя или `owner` для администратора проекта. `set-password` меняет пароль
и отзывает прежние сессии, токены и приглашения. Для автоматизации есть `--password-stdin`.

Сообщения живут 7 суток. API сразу скрывает истёкшие данные, фоновая задача удаляет
их раз в минуту. Явная очистка: `review-admin purge` в окружении приложения.
Очистка не удаляет данные из внешних backups.

Снимки находятся в закрытом filesystem volume. Для S3 задайте `REVIEW_S3_BUCKET`,
`REVIEW_S3_ENDPOINT_URL`, `REVIEW_S3_REGION`; credentials берутся из стандартной AWS
chain. Реальный S3 нужно проверить в своём контуре отдельно. Не записывайте
Authorization, cookies, пароли и одноразовые ссылки в журналы.

## Удалённый MCP

Прокси передаёт `GET`, `POST` и `DELETE` на `/mcp` без переадресации и
сохраняет заголовок `Authorization`. Инструменты доступны по HTTPS на том
же домене, что и кабинет. Проверка без токена должна вернуть HTTP 401.

Перед выпуском примените штатные миграции командой `review-admin migrate`
после резервного копирования базы. Для прямой публикации файлов разрешите
телу запроса до 12 МиБ на `POST /mcp`,
`POST /api/v1/projects/{projectId}/sites/files` и
`PUT /api/v1/projects/{projectId}/sites/{siteId}/files`. Публикация ZIP
через кабинет и REST ограничивается квотами проекта. Выставьте на прокси лимит с запасом на поля multipart. Для максимального ZIP в 64 МиБ подойдёт `client_max_body_size 65m` на маршруте публикации. Учтите место под временные файлы загрузки и просмотра.

Перед первым запуском выполните `uv run alembic upgrade head`. Миграция d315e245ea71 один раз суммирует размеры уже сохранённых файлов PostgreSQL для каждой версии. Проверьте свободное место и время миграции на копии базы. По умолчанию предыдущие версии доступны 30 суток. Квота проекта учитывает распакованные файлы доступных сборок. Миниатюры, сообщения, резервные копии, накладные расходы БД и задержка фоновой очистки требуют отдельного запаса места. Проверьте
подключение и публикацию тестового сайта через кабинет, MCP и REST.

## Общий вход через Keycloak

1. В существующем realm Keycloak добавьте клиент `notemora` типа OpenID Connect.
   Включите **Client authentication** и **Standard flow**, выберите PKCE **S256**
   и подпись ID token **RS256**. В **Valid redirect URIs** добавьте точный адрес
   `${REVIEW_WEB_ORIGIN}/api/auth/keycloak/callback` с доменом кабинета.
2. Откройте `<адрес realm>/.well-known/openid-configuration` и скопируйте
   значение `issuer`. Заполните три переменные в приватном файле окружения.

   ```ini
   REVIEW_KEYCLOAK_ISSUER=https://id.example.com/auth/realms/example
   REVIEW_KEYCLOAK_CLIENT_ID=notemora
   REVIEW_KEYCLOAK_CLIENT_SECRET=<секрет из вкладки Credentials>
   ```

3. Примените миграции, перезапустите кабинет и проверьте
   `GET /api/auth/keycloak` с ожидаемым ответом `{"enabled":true}`.
   На экране входа появится «Войти через Keycloak». Исключите строку запроса
   URL возврата из журналов прокси.

При первом входе через Keycloak подтвердите пароль существующего аккаунта
Notemora. Привязка использует точную пару issuer и subject из проверенного
ID token. Проекты, роли и история остаются у исходного аккаунта. Прямой
вход доступен и при недоступности Keycloak. Для отключения Keycloak уберите
все три переменные из окружения приложения.

Удалённый MCP продолжает использовать персональный токен Notemora. Создайте
его в разделе «Доступ агенту» после входа и выберите нужные проекты и полномочия.
[Настройка клиента в Keycloak](https://www.keycloak.org/docs/latest/server_admin/index.html)

Чтобы ограничить вход через Keycloak, создайте роль `access` у клиента Notemora.
Добавьте mapper типа **User Client Role** для этого клиента. Выберите имя
claim `service_roles`, тип String и несколько значений. Включите добавление
в ID token. Задайте `REVIEW_KEYCLOAK_ACCESS_ROLE=access` и выдавайте эту роль
пользователю напрямую или через группу. У каждого сервиса свой клиент и роль.
Проверка действует при новом входе через Keycloak. Состояние аккаунта и
действующих сессий управляется в Notemora, в том числе для входа по паролю.

## Проверки GitLab

Для GitLab Runner теги задаются переменными проекта `NOTEMORA_CI_SMALL` и `NOTEMORA_CI_MEDIUM`. По умолчанию используются `k8s-small` и `k8s-medium`. При использовании собственного зеркала задайте в настройках CI полные имена образов через `NOTEMORA_CI_PYTHON_IMAGE`, `NOTEMORA_CI_POSTGRES_IMAGE`, `NOTEMORA_CI_PLAYWRIGHT_IMAGE`, `NOTEMORA_CI_HELM_IMAGE` и `NOTEMORA_CI_NODE_IMAGE`. Сохраняйте версии и закреплённые дайджесты. Доступ к реестру настраивается на стороне Runner. Для локальной сборки и GitHub Actions эти переменные не требуются.
