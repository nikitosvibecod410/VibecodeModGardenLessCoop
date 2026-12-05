![PvZ2 Gardendless 0.16.31 Co-op Mod](banner.png)

# PvZ2 Gardendless 0.16.31 (PvZGE) — Co-op Mod + оптимизация для слабых ПК

Сборка **Plants vs. Zombies 2: Gardendless 0.16.31 (PvZGE)** с онлайн-кооперативом через **Radmin VPN** и максимальной оптимизацией для слабых ПК — при этом графика, спрайты и анимации полностью сохранены.

> Online Co-op / Multiplayer Mod for PvZ2 Gardendless (1 shared lawn, 2 independent sun balances, 2 independent plant decks) + Toggleable Low-End PC Optimization + Auto-Updating Setup Launcher.

## Установка в 1 клик (обновы потом качаются сами)

Перейди в **[Releases](https://github.com/nikitosvibecod410/VibecodeModGardenLessCoop/releases/tag/v0.16.31-coop)** и скачай **только один файл**:
- **`PvZ2_Coop_Setup.exe`** (`~32 КБ`)

Дальше просто запусти его:
1. При первом запуске он сам скачает базу игры (только 1 раз), создаст ярлык **«PvZ2 Gardendless Co-op»** на Рабочем столе и откроет порт `25566`.
2. При каждом следующем запуске с ярлыка лаунчер сам за секунду проверит GitHub и подтянет свежий патч (`coop_opt_mod.js` ~95 КБ) — **перекачивать всю игру больше не нужно**.
3. Отдельные `.bat` запускать не надо: Co-op сервер и локальный мост поднимаются автоматически при старте игры.

*(Файл `pvzge-0.16.31-coop.exe` в Releases лежит как базовая версия, которую `PvZ2_Coop_Setup.exe` качает автоматически при первой установке — вручную его качать не обязательно.)*

## Как поиграть вдвоём

1. Зайдите оба в одну сеть в **Radmin VPN**.
2. Оба запускают игру с ярлыка **«PvZ2 Gardendless Co-op»**.
3. В игре нажмите **`F9`** (кнопка `CO-OP / Настройки (F9)` справа сверху):
   - **Хост:** нажимает «Копировать» рядом со своим Radmin IP, кидает другу и жмёт **«Создать (Host P1)»**.
   - **Гость:** вставляет IP хоста и жмёт **«Войти (Guest P2)»**.
4. Заходите в один уровень, каждый собирает свою колоду и жмёт старт.

Подробная памятка — в [`Инструкция.txt`](Инструкция.txt).

## Настройки оптимизации (внутри игры по `F9` → «Оптимизация ПК»)

Включены по умолчанию без потери качества картинки, каждую можно включать/выключать отдельно прямо во время игры:
- **GPU / WebGL ускорение** (`high-performance`)
- **Кэш шейдеров и материалов** (`Pass.setUniform`, `Pass.getHandle`, `UIRenderer.customMaterial`, батчинг `ParticleSelfdestroy`)
- **Скелеты DragonBones и тени** (пропуск пересчёта невидимых мешей `alpha === 0` + dirty-check цветов/теней)
- **Пулы объектов и быстрые сканы** (`NodePools`, `ZombiePool`, `TombPool`, `CharacterManager`, `Lane`, `AnimationController`)
- **Оптимизация UI, скролла и сцен** (`SeedChooser`, `lawn`, `SettingWindow`)
- **Кэш звуковых кулдаунов** (`SoundRescourses`)
- **Счётчик FPS** в правом верхнем углу (по желанию)
