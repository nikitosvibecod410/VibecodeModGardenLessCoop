![PvZ2 Gardendless 0.16.31 Co-op Mod](banner.png)

# PvZ2 Gardendless 0.16.31 (PvZGE) — Co-op Mod + оптимизация для слабых ПК

Сборка **Plants vs. Zombies 2: Gardendless 0.16.31 (PvZGE)** для игры вдвоём через **Radmin VPN** и стабильного FPS на слабых ПК. Графика, спрайты и анимации полностью сохранены как в оригинале.

> Online Co-op / Multiplayer Mod for PvZ2 Gardendless (1 shared lawn, 2 independent sun balances, 2 independent plant decks) + Low-End PC Performance Optimization via Radmin VPN.

## Скачать

Всё собрано в одном архиве во вкладке **[Releases](https://github.com/nikitasuper5588-cpu/VibecodeModGardenLessCoop/releases/tag/v0.16.31-coop)**:
- `PvZ2_Gardendless_0.16.31_Coop_Radmin.zip` — внутри сама игра (`pvzge-0.16.31-coop.exe`), файлы сервера для хоста (`Start_Radmin_Server.bat`, `radmin_coop_server.ps1`) и `Инструкция.txt`.

Распакуй архив в отдельную папку. Если просто скидываешь игру другу, чтобы он подключился к тебе — ему вообще достаточно одного файла `pvzge-0.16.31-coop.exe`.

## Как поиграть вдвоём

1. Зайдите оба в одну сеть в **Radmin VPN**. Хост смотрит свой IP в окне Radmin (обычно `26.x.x.x`).
2. **Хост** запускает `Start_Radmin_Server.bat` (разрешает доступ в брандмауэре, если спросит) и оставляет окно открытым.
3. Оба запускают `pvzge-0.16.31-coop.exe` и жмут **`F9`** (кнопка `CO-OP (F9)` справа сверху):
   - **Хост:** «Создать (Host P1)»
   - **Гость:** вводит Radmin IP хоста и жмёт «Войти (Guest P2)»
4. Заходите в один уровень, каждый набирает свою колоду и жмёт старт. Бой идёт на общем поле, но солнца и перезарядка карточек у каждого свои.

Подробности простыми словами — в [`Инструкция.txt`](Инструкция.txt).

## Что изменено

- **Слабые ПК (без порезки картинки):** переключён WebGL на `high-performance`, убраны лишние покадровые прогоны и пересборки материалов/мешей, когда ничего не менялось (`Pass.setUniform`, `UIRenderer.customMaterial`, невидимые слои DragonBones), почищены тяжёлые покадровые сканы и сбросы пулов.
- **Кооператив:** встроенный ретранслятор на PowerShell (порт `25566`), 1 общее поле, 2 отдельных счёта солнц, 2 независимые колоды и верхний HUD с пингом и солнцами напарника.

## Файлы в репозитории
- `coop_opt_mod.js` — код оптимизаций и кооператива (уже вшит в `pvzge-0.16.31-coop.exe`)
- `radmin_coop_server.ps1` — WebSocket-сервер для хоста
- `Start_Radmin_Server.bat` — запуск сервера
- `Инструкция.txt` — инструкция по запуску
