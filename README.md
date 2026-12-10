# Vikunja — форк v2.8.0

Форк [go-vikunja/vikunja](https://github.com/go-vikunja/vikunja) от тега `v2.8.0` (`6e788bf87`). Свои изменения живут в ветке `v2.8.0-dev`, а `main` — зеркало upstream.

Документация upstream — [vikunja.io/docs](https://vikunja.io/docs/). Правила работы с кодом — в [`CLAUDE.md`](CLAUDE.md) и [`.agents/docs/`](.agents/docs/).

## Доработки

| Коммит | Что изменено |
|---|---|
| `1e9067c43` | На карточке видно, сколько времени она провела в текущей колонке. Миграция БД добавляет поле `task_buckets.entered_at` |
| `e69be4759` | Задача открывается сразу после создания |
| `000440d8f` | Главная страница — пульт: карточки из отмеченных колонок, избранные доски, дедлайны. У колонок есть отметка «показывать / скрывать на главной» |
| `e883f96fc` | Новые карточки появляются внизу колонки или списка |
| `c27bdac49` | Карточка с датой начала в будущем «спит»; дата окончания больше не заполняется сама |
| `bad0a430a` | Близкий и просроченный дедлайн подсвечивается |
| `3f461a52a` | Пять уровней приоритета со значками |
| `a50c02848` | На узких экранах и при сенсорном управлении без наведения меню рядом с названием проекта переключает список, Гант, таблицу и канбан. Там же открываются фильтры задач списка, таблицы и канбана |
| `b5e89a04f` | На планшете в альбомной ориентации кнопка в правом нижнем углу разворачивает канбан на всю доступную область. Повторное нажатие возвращает шапку и навигацию |
| `1f5c6490a` | Задачу на канбане можно добавить кнопкой «+» в заголовке первой колонки, даже если она пуста |
| `4df25f877` | Нажатие на ключ или номер в шапке карточки копирует прямую ссылку на отдельную страницу задачи |
| `db33851b3` | При смене колонки из карточки задача встаёт после последней с тем же приоритетом. Если совпадений нет, она встаёт перед первой задачей с меньшим приоритетом в текущем порядке колонки, а если таких задач нет — в конец. Остальные карточки сохраняют свой порядок |
| `27a24d0e4` | Новые задачи, созданные в интерфейсе, по умолчанию получают средний приоритет. Его можно снять в карточке |
| `236f14624` | Новые абсолютные ссылки на доступные задачи в описании и комментариях автоматически создают двусторонние связи между карточками |
| `412c6e0bc` | Карточка задачи получила компактные поля с мягкой подсветкой и единое оформление описания, вложений, связей и комментариев. На широкой карточке действия расположены справа, на узкой — под содержимым. На сенсорных экранах увеличены области нажатия верхних полей, а срок можно очистить прямо в календаре |
| `3d172cf29` | `VIKUNJA_SERVICE_ENABLEPASSWORDRESET=false` отключает восстановление пароля в форме входа и API, включая сброс по ранее выданному токену. В настройках аккаунта по-прежнему можно менять пароль и почту |

## Сборка и деплой

Для выпуска сборки опубликуй в `hermanTenuki/vikunja` релиз с новым тегом `v2.8.0-build-N`, где `N` — очередной номер сборки. Тег должен указывать на коммит из `v2.8.0-dev` с обновлённым [`fork-image.yml`](.github/workflows/fork-image.yml). GitHub берёт workflow и исходники из коммита под тегом, поэтому `main` может оставаться зеркалом upstream.

Workflow публикует образ `ghcr.io/hermantenuki/vikunja` для `linux/amd64` с точным тегом релиза и тегом `latest`. Бинарник и фронтенд получают тег релиза как версию. В окне «О Vikunja» есть описание форка, ссылка на GitHub и точный тег сборки, даже если образ запущен по `latest` (`4eadd852e`). Теги upstream, например `v2.8.0`, служат базой для переноса доработок. Теги форка с `-build-` исключены из upstream CI.

Сервер запускает образ через [`deploy/`](deploy/) с PostgreSQL 16.15. Если уже есть установка на SQLite, сначала выполни шаги из раздела [«Переход с SQLite»](#переход-с-sqlite).

Из `deploy/` задай в `.env` настройки экземпляра и ограничь доступ к файлу (`chmod 600 .env`):

- Если `IMAGE_TAG` пуст или отсутствует, Compose берёт `latest`.
- Чтобы закрепить версию или откатить образ, задай в `IMAGE_TAG` точный тег нужной сборки, например `v2.8.0-build-12`.
- Уже опубликованные образы `build-N` по-прежнему доступны по старому тегу, например `IMAGE_TAG=build-11`. В них отображается версия бинарника, записанная при старой сборке. Новые релизы публикуются в новом формате.
- `VIKUNJA_DATABASE_PASSWORD` обязателен. Сгенерируй длинный случайный пароль, например `openssl rand -hex 32`, и сохрани его в закрытом файле настроек. Compose передаёт его PostgreSQL и Vikunja. Старые значения `VIKUNJA_DATABASE_TYPE` и `VIKUNJA_DATABASE_PATH` для SQLite можно удалить после перехода.
- Compose читает `.env` для подстановки переменных. Если файл расположен в другом месте, укажи его через `docker compose --env-file …` и задай `COMPOSE_APP_SETTINGS_FILE` с путём к нему, чтобы Vikunja также получила настройки приложения.

PostgreSQL слушает только в сети Compose. Vikunja подключается к `postgres:5432` под пользователем `vikunja` к базе `vikunja` и ждёт готовности сервера перед запуском миграций. PostgreSQL хранит данные в именованном томе `postgres-data`. Пароль из файла инициализирует роль при первом запуске пустого тома. Для смены пароля на существующем томе сначала измени пароль роли в PostgreSQL, затем обнови файл настроек и пересоздай контейнер Vikunja.

Для новой установки создай каталог вложений перед запуском (команда для Linux, с правами администратора):

```bash
install -d -m 0750 -o 1000 -g 1000 data/postgres-files
```

Перед обновлением сними дамп и запиши точный тег текущего образа. После выбора тега выполни из `deploy/`:

```bash
docker compose pull && docker compose up -d
```

За reverse proxy на том же сервере Vikunja доступна по `127.0.0.1:3456` по умолчанию.
Vikunja добавляет заголовок `X-Robots-Tag: noindex` к HTTP-ответам, чтобы поисковики не индексировали экземпляр (`abf0df484`).
В серверном `.env` задай `VIKUNJA_SERVICE_PUBLICURL=https://vikunja.example.com/` со своим доменом.
Для личной установки после создания или переноса учётной записи задай `VIKUNJA_SERVICE_ENABLEREGISTRATION=false`.
Для прямого доступа из LAN задай `VIKUNJA_BIND_IP` равным LAN-адресу сервера и укажи адрес, по которому клиенты открывают Vikunja, в `VIKUNJA_SERVICE_PUBLICURL`.

## Резервное копирование PostgreSQL

Выполни из `deploy/` с правами на чтение вложений. На время копирования останови Vikunja, чтобы база и файлы соответствовали одному состоянию. PostgreSQL остаётся запущенным.

```bash
umask 077
BACKUP=data/backups/postgres-$(date +%F-%H%M%S)
mkdir -p data/backups
mkdir "$BACKUP" &&
  docker compose stop vikunja &&
  docker compose exec -T postgres pg_dump -U vikunja -d vikunja -Fc > "$BACKUP/database.dump" &&
  tar -cf "$BACKUP/files.tar" -C data/postgres-files . &&
  docker compose up -d vikunja
```

Держи `database.dump` и `files.tar` вместе. Сохрани также точный тег образа Vikunja и настройки экземпляра. Копию вне сервера храни в зашифрованном виде. Для PostgreSQL используй этот способ. Восстановление ZIP от `vikunja dump` в этой версии может прерваться, если в JSON-поле PostgreSQL есть SQL `NULL` (например, в `users.frontend_settings`).

### Восстановление PostgreSQL

Выбери тот же тег Vikunja, что был при копировании. Для восстановления используй отдельную копию `deploy/` с пустым томом PostgreSQL, пустым каталогом `data/postgres-files/` и свободным портом. В настройках этой копии задай отдельное имя Compose-проекта (`COMPOSE_PROJECT_NAME=vikunja-restore`). Подготовь каталог вложений с доступом UID 1000 на запись. Распакуй файлы на хосте с правами, позволяющими сохранить числовые UID и GID из архива. Задай `BACKUP` путём к каталогу с обоими файлами резервной копии.

```bash
docker compose up -d --wait postgres &&
  docker compose exec -T postgres pg_restore -U vikunja -d vikunja \
    --exit-on-error --single-transaction < "$BACKUP/database.dump" &&
  tar --numeric-owner -xf "$BACKUP/files.tar" -C data/postgres-files &&
  docker compose up -d vikunja
```

Проверь вход, проекты, задачи, связи и скачивание вложения. Сохрани прежний экземпляр до проверки восстановленного.

## Переход с SQLite

1. Сохрани исходный Compose рядом под именем `docker-compose.sqlite.yml`, его настройки и точный тег образа. До остановки рабочего экземпляра повтори шаги 2–3 в отдельном Compose-проекте на копии исходного SQLite и его вложений.
2. С зафиксированным тегом останови Vikunja на SQLite и сними финальный дамп. Сохрани исходные `data/db/` и `data/files/` для отката. Оставь старый экземпляр остановленным до переключения.

   ```bash
   install -d -m 0700 -o 1000 -g 1000 data/backups
   NAME=vikunja-sqlite-$(date +%F-%H%M%S)
   docker compose -f docker-compose.sqlite.yml stop vikunja &&
     docker compose -f docker-compose.sqlite.yml run --rm -T \
       -v "$PWD/data/backups:/backups" vikunja dump -p /backups -f "$NAME" &&
     unzip -tq "data/backups/$NAME.zip"
   ```

   Дамп содержит таблицы, вложения и настройки, в том числе секреты. Проверь сообщение `Done creating dump` и результат `unzip -tq`.

3. Подготовь новые настройки, пустые `data/postgres-files/` и том PostgreSQL. Используй образ Vikunja той же версии, которой снял дамп. Задай `NAME` равным имени ZIP без расширения. UID 1000 нужен доступ на чтение архива и на запись в каталог вложений. Команда `restore` стирает данные из целевой базы. Флаг `--preserve-config` сохраняет настройки PostgreSQL.

   ```bash
   docker compose up -d --wait postgres &&
     printf 'Yes, I understand\n' | docker compose run --rm -T \
       -v "$PWD/data/backups:/backups:ro" vikunja restore --preserve-config "/backups/$NAME.zip"
   ```

   Проверь вывод на ошибки и сообщение `Done restoring dump.` на уровне `INFO`. Команда может вернуть код `0` даже при ошибке. Затем запусти `docker compose up -d vikunja` и проверь вход, проекты, задачи, связи и вложения до возобновления записи. Образ Vikunja можно обновить отдельным шагом после переноса.

4. Для отката останови новые сервисы, верни исходные настройки и подними приложение из `docker-compose.sqlite.yml` с сохранённым тегом. Откат возвращает состояние SQLite на момент остановки. Записи, сделанные после переключения, останутся в PostgreSQL.

## Тесты и линтеры

- Бэкенд: `mage test:web`, `mage test:feature`, `mage test:filter <фильтр>`, `mage lint:fix`.
- Фронт, в `frontend/`: `pnpm lint:fix`, `pnpm lint:styles:fix`, `pnpm typecheck`.
- e2e: `mage test:e2e`.

Подробности — в [`.agents/docs/testing.md`](.agents/docs/testing.md).

## Обновление на новый upstream

Доработки переносятся на новый тег в отдельную ветку, а `v2.8.0-dev` остаётся как есть:

```bash
git fetch upstream --tags
git switch main && git merge --ff-only upstream/main && git push origin main
git branch vNEW-dev v2.8.0-dev
git rebase --onto vNEW v2.8.0 vNEW-dev
git push origin vNEW-dev
```

Релизы с новой ветки помечаются `vNEW-build-N`, где `vNEW` — тег стабильного релиза upstream вида `vMAJOR.MINOR.PATCH`.

Перед обновлением сервера снимается дамп. Новые миграции upstream, которые трогают `task_buckets`, могут задеть поле `entered_at`:

```bash
git diff v2.8.0 vNEW -- pkg/migration | grep task_buckets
```

---

## License

Most of this repository is licensed under [AGPL‑3.0‑or‑later](LICENSE).
The contents of [`desktop/`](desktop/) are licensed under
[GPL‑3.0‑or‑later](desktop/LICENSE).

Это модифицированная версия Vikunja; исходники изменений — ветка `v2.8.0-dev` этого репозитория.

### Unsplash Images

Background images from Unsplash are distributed under the [Unsplash License](https://unsplash.com/license). The license requires giving credit to the photographer and Unsplash. See [Unsplash’s terms](https://unsplash.com/terms) for more information.
