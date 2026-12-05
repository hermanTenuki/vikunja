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
| `abf0df484` | Отключена индексация в поисковиках |
| `a50c02848` | На узких экранах и при сенсорном управлении без наведения меню рядом с названием проекта переключает список, Гант, таблицу и канбан. Там же открываются фильтры задач списка, таблицы и канбана |
| `1f5c6490a` | Задачу на канбане можно добавить кнопкой «+» в заголовке первой колонки, даже если она пуста |
| `4df25f877` | Нажатие на ключ или номер в шапке карточки копирует прямую ссылку на отдельную страницу задачи |
| `db33851b3` | При смене колонки из карточки задача встаёт после последней с тем же приоритетом. Если совпадений нет, она встаёт перед первой задачей с меньшим приоритетом в текущем порядке колонки, а если таких задач нет — в конец. Остальные карточки сохраняют свой порядок |
| `27a24d0e4` | Новые задачи, созданные в интерфейсе, по умолчанию получают средний приоритет. Его можно снять в карточке |
| `236f14624` | Новые абсолютные ссылки на доступные задачи в описании и комментариях автоматически создают двусторонние связи между карточками |
| `4eadd852e` | В окне «О Vikunja» есть описание форка, ссылка на GitHub и точный тег установленной сборки `v2.8.0-build-N` |

## Сборка и деплой

Для выпуска сборки опубликуй в `hermanTenuki/vikunja` релиз с новым тегом `v2.8.0-build-N`, где `N` — очередной номер сборки. Тег должен указывать на коммит из `v2.8.0-dev` с обновлённым [`fork-image.yml`](.github/workflows/fork-image.yml). GitHub берёт workflow и исходники из коммита под тегом, поэтому `main` может оставаться зеркалом upstream.

Workflow публикует образ `ghcr.io/hermantenuki/vikunja` для `linux/amd64` с точным тегом релиза и тегом `latest`. Бинарник и фронтенд получают тег релиза как версию. В окне «О Vikunja» этот тег виден и при запуске образа по `latest`. Теги upstream, например `v2.8.0`, служат базой для переноса доработок. Теги форка с `-build-` исключены из upstream CI.

Сервер запускает образ через [`deploy/`](deploy/). Переменные задаются в `.env` по образцу `.env.example`.

- Если `IMAGE_TAG` пуст или отсутствует, Compose берёт `latest`.
- Чтобы закрепить версию или откатить образ, задай в `IMAGE_TAG` точный тег нужной сборки, например `v2.8.0-build-12`.
- Уже опубликованные образы `build-N` по-прежнему доступны по старому тегу, например `IMAGE_TAG=build-11`. В них отображается версия бинарника, записанная при старой сборке. Новые релизы публикуются в новом формате.

Перед обновлением сними дамп и запиши точный тег текущего образа. После выбора тега выполни из `deploy/`:

```bash
docker compose pull && docker compose up -d
```

За reverse proxy на том же сервере Vikunja доступна по `127.0.0.1:3456` по умолчанию.
В серверном `.env` задай `VIKUNJA_SERVICE_PUBLICURL=https://vikunja.example.com/` со своим доменом.
Для личной установки после создания или переноса учётной записи задай `VIKUNJA_SERVICE_ENABLEREGISTRATION=false`.
Для прямого доступа из LAN задай `VIKUNJA_BIND_IP` равным LAN-адресу сервера и укажи адрес, по которому клиенты открывают Vikunja, в `VIKUNJA_SERVICE_PUBLICURL`.

## Дамп

Все команды запускаются из `deploy/`.

Снять дамп и скопировать его на хост:

```bash
NAME=vikunja-dump-$(date +%F-%H%M)
docker compose exec -T vikunja /app/vikunja/vikunja dump -p /tmp -f "$NAME"
docker compose cp "vikunja:/tmp/$NAME.zip" ./
```

Для восстановления выбери в `IMAGE_TAG` точный тег образа, которым снимали дамп. При восстановлении текущая БД стирается.

```bash
docker compose pull vikunja &&
  docker compose stop vikunja &&
  cp "$NAME.zip" data/db/ &&
  chown 1000:1000 "data/db/$NAME.zip" &&
  printf 'Yes, I understand\n\n' | docker compose run --rm -T vikunja restore "/db/$NAME.zip"
```

Перед запуском проверь вывод `restore` на ошибки. Команда может вернуть код `0` даже при неудачном восстановлении. При включённых логах уровня `INFO` успешное восстановление подтверждает сообщение `Done restoring dump.`

```bash
docker compose up -d vikunja
```

Особенности:
- **`-p /tmp` обязателен.** Папка по умолчанию `/app/vikunja/` принадлежит root, и без `-p` дамп падает с `permission denied`.
- **Имя файла должно быть новым.** Существующий файл дамп не перезаписывает.
- **Нужен `chown`.** Дамп создаётся с правами `0600`, а после `docker compose cp` его владелец — root.
- **Версии должны совпадать.** Restore сверяет версию из дампа с версией бинарника. Для старого дампа используй соответствующий `build-N`, для нового — `v2.8.0-build-N`. Если `latest` уже указывает на другую сборку, он не подходит для восстановления.
- **Дамп снимается до обновления образа.** `dump`, как и старт сервера, сначала прогоняет миграции.
- **В архиве лежит `.env` с секретами.** Копия вне сервера хранится только зашифрованной.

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
