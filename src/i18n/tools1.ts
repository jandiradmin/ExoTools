// Translations for: tools/PingTool.tsx, tools/LedPingTool.tsx. Key = English text exactly as passed to t().
export const uk: Record<string, string> = {
  // PingTool
  "connected to {ip}: seq={seq} time={time} ms": "з'єднано з {ip}: seq={seq} час={time} ms",
  "{bytes} bytes from {ip}: icmp_seq={seq}": "{bytes} байт від {ip}: icmp_seq={seq}",
  "time={time} ms": "час={time} ms",
  "Request timeout for seq {seq}": "Тайм-аут запиту для seq {seq}",
  Host: "Хост",
  "e.g. 1.1.1.1 or google.com": "напр. 1.1.1.1 або google.com",
  Mode: "Режим",
  "TCP connect": "TCP-з'єднання",
  Port: "Порт",
  Size: "Розмір",
  "Count (0 = ∞)": "Кількість (0 = ∞)",
  "Interval ms": "Інтервал, ms",
  Auto: "Авто",
  Sent: "Надіслано",
  Received: "Отримано",
  Loss: "Втрати",
  Min: "Мін",
  Avg: "Сер.",
  Max: "Макс",
  StdDev: "Ст. відх.",
  Jitter: "Джитер",
  "Round-trip time": "Час прийому-передачі",
  "Copy report": "Копіювати звіт",
  "Press Start to begin pinging.": "Натисніть «Старт», щоб почати пінгування.",

  // LedPingTool: patterns and methods
  "Blink (0.5 s)": "Блимання (0,5 с)",
  "Slow (1 s)": "Повільно (1 с)",
  "Fast (0.15 s)": "Швидко (0,15 с)",
  "Count N + pause": "N спалахів + пауза",
  "Morse text": "Текст азбукою Морзе",
  "Solid (constant traffic)": "Постійно (безперервний трафік)",
  "Traffic (any switch)": "Трафік (будь-який комутатор)",
  "MikroTik: LED blink": "MikroTik: блимання світлодіода",
  "MikroTik: port off/on": "MikroTik: вимк./увімк. порту",
  "SNMP: port off/on (Cisco, TP-Link, D-Link…)": "SNMP: вимк./увімк. порту (Cisco, TP-Link, D-Link…)",

  // LedPingTool: messages
  "Type the switch address.": "Введіть адресу комутатора.",
  "Type the router address (e.g. 192.168.88.1).": "Введіть адресу роутера (напр. 192.168.88.1).",
  "{host} ({mac}) is not in the switch's MAC table: it may be behind another switch, or idle. Ping it and try again, or pick the port by hand.":
    "{host} ({mac}) немає в MAC-таблиці комутатора: можливо, він за іншим комутатором або неактивний. Пропінгуйте його й спробуйте ще раз або виберіть порт вручну.",
  "No MAC address for {host}: ping it first, or pick the port by hand.":
    "Немає MAC-адреси для {host}: спершу пропінгуйте його або виберіть порт вручну.",
  "Press “Find port” or pick a port first.": "Спершу натисніть «Знайти порт» або виберіть порт.",
  "The pattern is empty: type letters or digits for Morse.": "Шаблон порожній: введіть літери або цифри для азбуки Морзе.",

  // LedPingTool: form
  Method: "Метод",
  "Traffic works on any switch. MikroTik methods log in to the router (API, port 8728). SNMP works on most managed switches (v1/v2c; port off/on needs a write community).":
    "Трафік працює на будь-якому комутаторі. Методи MikroTik входять на роутер (API, порт 8728). SNMP працює на більшості керованих комутаторів (v1/v2c; для вимк./увімк. порту потрібна write community).",
  "Device (optional: finds its port)": "Пристрій (необов'язково: знаходить його порт)",
  "Host (device on the switch port)": "Хост (пристрій на порту комутатора)",
  "e.g. 192.168.1.50": "напр. 192.168.1.50",
  Pattern: "Шаблон",
  Blinks: "Блимань",
  "N blinks, then a pause: e.g. the port number": "N блимань, потім пауза: напр. номер порту",
  Text: "Текст",
  "Dot ms": "Крапка, ms",
  Tempo: "Темп",
  "Stretch the pattern for LEDs that update slowly (e.g. once a second)":
    "Розтягнути шаблон для світлодіодів, які оновлюються повільно (напр. раз на секунду)",
  Rate: "Швидкість",
  "Packets per second while the LED should be lit": "Пакетів за секунду, поки світлодіод має світитися",
  "ICMP counts replies. UDP is one-way (port 9) and works where ICMP is blocked.":
    "ICMP рахує відповіді. UDP — односпрямований (порт 9) і працює там, де ICMP заблоковано.",
  "Loop the pattern until Stop": "Повторювати шаблон до натискання «Стоп»",
  Repeat: "Повтор",
  Switch: "Комутатор",
  Router: "Роутер",
  "Read community": "Read community",
  "Not saved: kept only while the app is open": "Не зберігається: тримається лише, поки застосунок відкритий",
  "Write community": "Write community",
  "Needed to switch the port off/on. Not saved.": "Потрібна для вимкнення/увімкнення порту. Не зберігається.",
  User: "Користувач",
  Password: "Пароль",
  "Find port": "Знайти порт",
  "Load ports": "Завантажити порти",
  device: "пристрій",
  "this computer": "цей комп'ютер",
  disabled: "вимкнено",
  "no link": "немає лінку",
  "{host} ({mac}) is on {port}": "{host} ({mac}) на порту {port}",
  "Port off/on disconnects the device on {port} during the “off” steps. Every step lasts at least 3 s; the port is switched back on when you press Stop.":
    "Вимкнення/увімкнення порту від'єднує пристрій на {port} під час кроків «вимк.». Кожен крок триває щонайменше 3 с; порт знову вмикається, коли ви натискаєте «Стоп».",
  "that port": "цьому порту",

  // LedPingTool: LED card and stats
  "LED on": "Світлодіод увімкнено",
  "LED off": "Світлодіод вимкнено",
  Stopped: "Зупинено",
  "The router is blinking the port LED": "Роутер блимає світлодіодом порту",
  "Port ON: link LED should be lit": "Порт УВІМК.: світлодіод лінку має світитися",
  "Port OFF: link LED should be dark": "Порт ВИМК.: світлодіод лінку має згаснути",
  "Traffic: LED should be ON": "Трафік: світлодіод має СВІТИТИСЯ",
  "Silence: LED should be OFF": "Тиша: світлодіод має бути ВИМКНЕНИЙ",
  "Pick a device on the switch port": "Виберіть пристрій на порту комутатора",
  "One cycle: {s} s": "Один цикл: {s} с",
  Replies: "Відповіді",
  Cycles: "Цикли",
  "Few replies: the device may be off, block ICMP, or rate-limit it. The LED still blinks while packets reach the port; try UDP mode.":
    "Мало відповідей: пристрій може бути вимкнений, блокувати ICMP або обмежувати його швидкість. Світлодіод усе одно блимає, поки пакети доходять до порту; спробуйте режим UDP.",

  // LedPingTool: help
  "How it works": "Як це працює",
  'The app sends packets to the device only while the pattern is "on".':
    "Застосунок надсилає пакети пристрою лише тоді, коли шаблон «увімкнено».",
  "The activity (ACT) LED": "Світлодіод активності (ACT)",
  "of the switch port the device is plugged into flickers or lights during traffic and goes dark in the pauses, so it blinks your pattern.":
    "порту комутатора, до якого підключено пристрій, мерехтить або світиться під час трафіку й гасне в паузах, тож він блимає вашим шаблоном.",
  "The device must be": "Пристрій має бути",
  "on, connected and recently seen": "увімкненим, підключеним і нещодавно активним",
  "(ping it once). If the switch does not know its MAC, the traffic is flooded and every port blinks.":
    "(пропінгуйте його один раз). Якщо комутатор не знає його MAC, трафік розсилається на всі порти, і блимають усі.",
  "Your own uplink port blinks too. Background traffic (Wi-Fi APs, cameras, PCs) adds noise: use":
    "Ваш власний uplink-порт теж блимає. Фоновий трафік (точки доступу Wi-Fi, камери, ПК) додає шум: використовуйте",
  "Count N": "N спалахів",
  or: "або",
  Slow: "Повільно",
  "and a higher rate to make it stand out.": "і вищу швидкість, щоб шаблон було помітно.",
  "Managed switches:": "Керовані комутатори:",
  "finds the port in the switch's MAC table and switches it off/on with the write community (most brands; turn SNMP on in the switch's web UI).":
    "знаходить порт у MAC-таблиці комутатора й вимикає/вмикає його через write community (більшість брендів; увімкніть SNMP у вебінтерфейсі комутатора).",
  ": the methods log in to the router and find the port by the device's MAC. “LED blink” flashes the port LED without cutting the link; “port off/on” switches the link itself, which every LED shows.":
    ": методи входять на роутер і знаходять порт за MAC пристрою. «Блимання світлодіода» блимає світлодіодом порту, не розриваючи лінк; «вимк./увімк. порту» перемикає сам лінк, що видно на будь-якому світлодіоді.",
  "Some managed switches show link speed, PoE or nothing on the LEDs; switch the LED mode to activity first. A port with nothing plugged in cannot be found this way.":
    "Деякі керовані комутатори показують на світлодіодах швидкість лінку, PoE або нічого; спершу перемкніть режим світлодіодів на активність. Порт, до якого нічого не підключено, так знайти не вийде.",
};

export const ru: Record<string, string> = {
  // PingTool
  "connected to {ip}: seq={seq} time={time} ms": "соединение с {ip}: seq={seq} время={time} ms",
  "{bytes} bytes from {ip}: icmp_seq={seq}": "{bytes} байт от {ip}: icmp_seq={seq}",
  "time={time} ms": "время={time} ms",
  "Request timeout for seq {seq}": "Тайм-аут запроса для seq {seq}",
  Host: "Хост",
  "e.g. 1.1.1.1 or google.com": "напр. 1.1.1.1 или google.com",
  Mode: "Режим",
  "TCP connect": "TCP-соединение",
  Port: "Порт",
  Size: "Размер",
  "Count (0 = ∞)": "Количество (0 = ∞)",
  "Interval ms": "Интервал, ms",
  Auto: "Авто",
  Sent: "Отправлено",
  Received: "Получено",
  Loss: "Потери",
  Min: "Мин",
  Avg: "Сред.",
  Max: "Макс",
  StdDev: "Ст. откл.",
  Jitter: "Джиттер",
  "Round-trip time": "Время приёма-передачи",
  "Copy report": "Копировать отчёт",
  "Press Start to begin pinging.": "Нажмите «Старт», чтобы начать пинг.",

  // LedPingTool: patterns and methods
  "Blink (0.5 s)": "Мигание (0,5 с)",
  "Slow (1 s)": "Медленно (1 с)",
  "Fast (0.15 s)": "Быстро (0,15 с)",
  "Count N + pause": "N вспышек + пауза",
  "Morse text": "Текст азбукой Морзе",
  "Solid (constant traffic)": "Постоянно (непрерывный трафик)",
  "Traffic (any switch)": "Трафик (любой коммутатор)",
  "MikroTik: LED blink": "MikroTik: мигание светодиода",
  "MikroTik: port off/on": "MikroTik: выкл./вкл. порта",
  "SNMP: port off/on (Cisco, TP-Link, D-Link…)": "SNMP: выкл./вкл. порта (Cisco, TP-Link, D-Link…)",

  // LedPingTool: messages
  "Type the switch address.": "Введите адрес коммутатора.",
  "Type the router address (e.g. 192.168.88.1).": "Введите адрес роутера (напр. 192.168.88.1).",
  "{host} ({mac}) is not in the switch's MAC table: it may be behind another switch, or idle. Ping it and try again, or pick the port by hand.":
    "{host} ({mac}) нет в MAC-таблице коммутатора: возможно, он за другим коммутатором или неактивен. Пропингуйте его и попробуйте ещё раз или выберите порт вручную.",
  "No MAC address for {host}: ping it first, or pick the port by hand.":
    "Нет MAC-адреса для {host}: сначала пропингуйте его или выберите порт вручную.",
  "Press “Find port” or pick a port first.": "Сначала нажмите «Найти порт» или выберите порт.",
  "The pattern is empty: type letters or digits for Morse.": "Шаблон пуст: введите буквы или цифры для азбуки Морзе.",

  // LedPingTool: form
  Method: "Метод",
  "Traffic works on any switch. MikroTik methods log in to the router (API, port 8728). SNMP works on most managed switches (v1/v2c; port off/on needs a write community).":
    "Трафик работает на любом коммутаторе. Методы MikroTik заходят на роутер (API, порт 8728). SNMP работает на большинстве управляемых коммутаторов (v1/v2c; для выкл./вкл. порта нужна write community).",
  "Device (optional: finds its port)": "Устройство (необязательно: находит его порт)",
  "Host (device on the switch port)": "Хост (устройство на порту коммутатора)",
  "e.g. 192.168.1.50": "напр. 192.168.1.50",
  Pattern: "Шаблон",
  Blinks: "Миганий",
  "N blinks, then a pause: e.g. the port number": "N миганий, затем пауза: напр. номер порта",
  Text: "Текст",
  "Dot ms": "Точка, ms",
  Tempo: "Темп",
  "Stretch the pattern for LEDs that update slowly (e.g. once a second)":
    "Растянуть шаблон для светодиодов, которые обновляются медленно (напр. раз в секунду)",
  Rate: "Скорость",
  "Packets per second while the LED should be lit": "Пакетов в секунду, пока светодиод должен гореть",
  "ICMP counts replies. UDP is one-way (port 9) and works where ICMP is blocked.":
    "ICMP считает ответы. UDP — односторонний (порт 9) и работает там, где ICMP заблокирован.",
  "Loop the pattern until Stop": "Повторять шаблон до нажатия «Стоп»",
  Repeat: "Повтор",
  Switch: "Коммутатор",
  Router: "Роутер",
  "Read community": "Read community",
  "Not saved: kept only while the app is open": "Не сохраняется: хранится только пока приложение открыто",
  "Write community": "Write community",
  "Needed to switch the port off/on. Not saved.": "Нужна для выключения/включения порта. Не сохраняется.",
  User: "Пользователь",
  Password: "Пароль",
  "Find port": "Найти порт",
  "Load ports": "Загрузить порты",
  device: "устройство",
  "this computer": "этот компьютер",
  disabled: "отключён",
  "no link": "нет линка",
  "{host} ({mac}) is on {port}": "{host} ({mac}) на порту {port}",
  "Port off/on disconnects the device on {port} during the “off” steps. Every step lasts at least 3 s; the port is switched back on when you press Stop.":
    "Выключение/включение порта отключает устройство на {port} во время шагов «выкл.». Каждый шаг длится не меньше 3 с; порт снова включается, когда вы нажимаете «Стоп».",
  "that port": "этом порту",

  // LedPingTool: LED card and stats
  "LED on": "Светодиод горит",
  "LED off": "Светодиод не горит",
  Stopped: "Остановлено",
  "The router is blinking the port LED": "Роутер мигает светодиодом порта",
  "Port ON: link LED should be lit": "Порт ВКЛ.: светодиод линка должен гореть",
  "Port OFF: link LED should be dark": "Порт ВЫКЛ.: светодиод линка должен погаснуть",
  "Traffic: LED should be ON": "Трафик: светодиод должен ГОРЕТЬ",
  "Silence: LED should be OFF": "Тишина: светодиод должен быть ПОГАШЕН",
  "Pick a device on the switch port": "Выберите устройство на порту коммутатора",
  "One cycle: {s} s": "Один цикл: {s} с",
  Replies: "Ответы",
  Cycles: "Циклы",
  "Few replies: the device may be off, block ICMP, or rate-limit it. The LED still blinks while packets reach the port; try UDP mode.":
    "Мало ответов: устройство может быть выключено, блокировать ICMP или ограничивать его скорость. Светодиод всё равно мигает, пока пакеты доходят до порта; попробуйте режим UDP.",

  // LedPingTool: help
  "How it works": "Как это работает",
  'The app sends packets to the device only while the pattern is "on".':
    "Приложение отправляет пакеты устройству только пока шаблон «включён».",
  "The activity (ACT) LED": "Светодиод активности (ACT)",
  "of the switch port the device is plugged into flickers or lights during traffic and goes dark in the pauses, so it blinks your pattern.":
    "порта коммутатора, к которому подключено устройство, мерцает или горит во время трафика и гаснет в паузах, так что он мигает вашим шаблоном.",
  "The device must be": "Устройство должно быть",
  "on, connected and recently seen": "включено, подключено и недавно активно",
  "(ping it once). If the switch does not know its MAC, the traffic is flooded and every port blinks.":
    "(пропингуйте его один раз). Если коммутатор не знает его MAC, трафик рассылается на все порты, и мигают все.",
  "Your own uplink port blinks too. Background traffic (Wi-Fi APs, cameras, PCs) adds noise: use":
    "Ваш собственный uplink-порт тоже мигает. Фоновый трафик (точки доступа Wi-Fi, камеры, ПК) добавляет шум: используйте",
  "Count N": "N вспышек",
  or: "или",
  Slow: "Медленно",
  "and a higher rate to make it stand out.": "и более высокую скорость, чтобы шаблон было заметно.",
  "Managed switches:": "Управляемые коммутаторы:",
  "finds the port in the switch's MAC table and switches it off/on with the write community (most brands; turn SNMP on in the switch's web UI).":
    "находит порт в MAC-таблице коммутатора и выключает/включает его через write community (большинство брендов; включите SNMP в веб-интерфейсе коммутатора).",
  ": the methods log in to the router and find the port by the device's MAC. “LED blink” flashes the port LED without cutting the link; “port off/on” switches the link itself, which every LED shows.":
    ": методы заходят на роутер и находят порт по MAC устройства. «Мигание светодиода» мигает светодиодом порта, не разрывая линк; «выкл./вкл. порта» переключает сам линк, что видно на любом светодиоде.",
  "Some managed switches show link speed, PoE or nothing on the LEDs; switch the LED mode to activity first. A port with nothing plugged in cannot be found this way.":
    "Некоторые управляемые коммутаторы показывают на светодиодах скорость линка, PoE или ничего; сначала переключите режим светодиодов на активность. Порт, к которому ничего не подключено, так не найти.",
};
