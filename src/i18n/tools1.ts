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

export const fr: Record<string, string> = {
  // PingTool
  "connected to {ip}: seq={seq} time={time} ms": "connecté à {ip} : seq={seq} temps={time} ms",
  "{bytes} bytes from {ip}: icmp_seq={seq}": "{bytes} octets de {ip} : icmp_seq={seq}",
  "time={time} ms": "temps={time} ms",
  "Request timeout for seq {seq}": "Délai dépassé pour seq {seq}",
  Host: "Hôte",
  "e.g. 1.1.1.1 or google.com": "p. ex. 1.1.1.1 ou google.com",
  Mode: "Mode",
  "TCP connect": "Connexion TCP",
  Port: "Port",
  Size: "Taille",
  "Count (0 = ∞)": "Nombre (0 = ∞)",
  "Interval ms": "Intervalle, ms",
  Auto: "Auto",
  Sent: "Envoyés",
  Received: "Reçus",
  Loss: "Perte",
  Min: "Min",
  Avg: "Moy.",
  Max: "Max",
  StdDev: "Éc. type",
  Jitter: "Gigue",
  "Round-trip time": "Temps aller-retour",
  "Copy report": "Copier le rapport",
  "Press Start to begin pinging.": "Appuyez sur « Démarrer » pour lancer le ping.",

  // LedPingTool: patterns and methods
  "Blink (0.5 s)": "Clignotement (0,5 s)",
  "Slow (1 s)": "Lent (1 s)",
  "Fast (0.15 s)": "Rapide (0,15 s)",
  "Count N + pause": "N éclats + pause",
  "Morse text": "Texte en morse",
  "Solid (constant traffic)": "Fixe (trafic constant)",
  "Traffic (any switch)": "Trafic (tout switch)",
  "MikroTik: LED blink": "MikroTik : LED clignotante",
  "MikroTik: port off/on": "MikroTik : port coupé/rétabli",
  "SNMP: port off/on (Cisco, TP-Link, D-Link…)": "SNMP : port coupé/rétabli (Cisco, TP-Link, D-Link…)",

  // LedPingTool: messages
  "Type the switch address.": "Entrez l’adresse du switch.",
  "Type the router address (e.g. 192.168.88.1).": "Entrez l’adresse du routeur (p. ex. 192.168.88.1).",
  "{host} ({mac}) is not in the switch's MAC table: it may be behind another switch, or idle. Ping it and try again, or pick the port by hand.":
    "{host} ({mac}) n’est pas dans la table MAC du switch : il est peut-être derrière un autre switch, ou inactif. Faites un ping et réessayez, ou choisissez le port à la main.",
  "No MAC address for {host}: ping it first, or pick the port by hand.":
    "Pas d’adresse MAC pour {host} : faites d’abord un ping, ou choisissez le port à la main.",
  "Press “Find port” or pick a port first.": "Appuyez d’abord sur « Trouver le port » ou choisissez un port.",
  "The pattern is empty: type letters or digits for Morse.": "Le motif est vide : entrez des lettres ou des chiffres pour le morse.",

  // LedPingTool: form
  Method: "Méthode",
  "Traffic works on any switch. MikroTik methods log in to the router (API, port 8728). SNMP works on most managed switches (v1/v2c; port off/on needs a write community).":
    "Le trafic fonctionne avec tous les switchs. Les méthodes MikroTik se connectent au routeur (API, port 8728). SNMP fonctionne avec la plupart des switchs administrables (v1/v2c ; couper/rétablir un port demande une write community).",
  "Device (optional: finds its port)": "Appareil (facultatif : trouve son port)",
  "Host (device on the switch port)": "Hôte (appareil branché au port du switch)",
  "e.g. 192.168.1.50": "p. ex. 192.168.1.50",
  Pattern: "Motif",
  Blinks: "Éclats",
  "N blinks, then a pause: e.g. the port number": "N éclats, puis une pause : p. ex. le numéro du port",
  Text: "Texte",
  "Dot ms": "Point, ms",
  Tempo: "Tempo",
  "Stretch the pattern for LEDs that update slowly (e.g. once a second)":
    "Étirer le motif pour les LED qui se mettent à jour lentement (p. ex. une fois par seconde)",
  Rate: "Cadence",
  "Packets per second while the LED should be lit": "Paquets par seconde quand la LED doit être allumée",
  "ICMP counts replies. UDP is one-way (port 9) and works where ICMP is blocked.":
    "ICMP compte les réponses. UDP est à sens unique (port 9) et fonctionne là où ICMP est bloqué.",
  "Loop the pattern until Stop": "Répéter le motif jusqu’à l’arrêt",
  Repeat: "Répéter",
  Switch: "Switch",
  Router: "Routeur",
  "Read community": "Read community",
  "Not saved: kept only while the app is open": "Non enregistré : conservé seulement tant que l’app est ouverte",
  "Write community": "Write community",
  "Needed to switch the port off/on. Not saved.": "Nécessaire pour couper/rétablir le port. Non enregistrée.",
  User: "Utilisateur",
  Password: "Mot de passe",
  "Find port": "Trouver le port",
  "Load ports": "Charger les ports",
  device: "appareil",
  "this computer": "cet ordinateur",
  disabled: "désactivé",
  "no link": "pas de lien",
  "{host} ({mac}) is on {port}": "{host} ({mac}) est sur {port}",
  "Port off/on disconnects the device on {port} during the “off” steps. Every step lasts at least 3 s; the port is switched back on when you press Stop.":
    "Couper/rétablir le port déconnecte l’appareil sur {port} pendant les phases coupées. Chaque phase dure au moins 3 s ; le port est rétabli quand vous appuyez sur « Arrêter ».",
  "that port": "ce port",

  // LedPingTool: LED card and stats
  "LED on": "LED allumée",
  "LED off": "LED éteinte",
  Stopped: "Arrêté",
  "The router is blinking the port LED": "Le routeur fait clignoter la LED du port",
  "Port ON: link LED should be lit": "Port ACTIF : la LED de lien doit être allumée",
  "Port OFF: link LED should be dark": "Port COUPÉ : la LED de lien doit être éteinte",
  "Traffic: LED should be ON": "Trafic : la LED doit être ALLUMÉE",
  "Silence: LED should be OFF": "Silence : la LED doit être ÉTEINTE",
  "Pick a device on the switch port": "Choisissez un appareil branché au port du switch",
  "One cycle: {s} s": "Un cycle : {s} s",
  Replies: "Réponses",
  Cycles: "Cycles",
  "Few replies: the device may be off, block ICMP, or rate-limit it. The LED still blinks while packets reach the port; try UDP mode.":
    "Peu de réponses : l’appareil est peut-être éteint, bloque ICMP ou en limite le débit. La LED clignote quand même tant que les paquets atteignent le port ; essayez le mode UDP.",

  // LedPingTool: help
  "How it works": "Comment ça marche",
  'The app sends packets to the device only while the pattern is "on".':
    "L’app n’envoie des paquets à l’appareil que pendant les phases allumées du motif.",
  "The activity (ACT) LED": "La LED d’activité (ACT)",
  "of the switch port the device is plugged into flickers or lights during traffic and goes dark in the pauses, so it blinks your pattern.":
    "du port du switch où l’appareil est branché scintille ou s’allume pendant le trafic et s’éteint pendant les pauses : elle reproduit donc votre motif.",
  "The device must be": "L’appareil doit être",
  "on, connected and recently seen": "allumé, connecté et vu récemment",
  "(ping it once). If the switch does not know its MAC, the traffic is flooded and every port blinks.":
    "(faites un ping une fois). Si le switch ne connaît pas sa MAC, le trafic est envoyé partout et tous les ports clignotent.",
  "Your own uplink port blinks too. Background traffic (Wi-Fi APs, cameras, PCs) adds noise: use":
    "Votre propre port d’uplink clignote aussi. Le trafic de fond (points d’accès Wi-Fi, caméras, PC) ajoute du bruit : utilisez",
  "Count N": "N éclats",
  or: "ou",
  Slow: "Lent",
  "and a higher rate to make it stand out.": "et une cadence plus élevée pour bien le distinguer.",
  "Managed switches:": "Switchs administrables :",
  "finds the port in the switch's MAC table and switches it off/on with the write community (most brands; turn SNMP on in the switch's web UI).":
    "trouve le port dans la table MAC du switch et le coupe/rétablit avec la write community (la plupart des marques ; activez SNMP dans l’interface web du switch).",
  ": the methods log in to the router and find the port by the device's MAC. “LED blink” flashes the port LED without cutting the link; “port off/on” switches the link itself, which every LED shows.":
    " : les méthodes se connectent au routeur et trouvent le port d’après la MAC de l’appareil. « LED clignotante » fait clignoter la LED du port sans couper le lien ; « port coupé/rétabli » coupe le lien lui-même, ce que toute LED montre.",
  "Some managed switches show link speed, PoE or nothing on the LEDs; switch the LED mode to activity first. A port with nothing plugged in cannot be found this way.":
    "Sur certains switchs administrables, les LED indiquent la vitesse du lien, le PoE ou rien ; passez d’abord les LED en mode activité. Un port où rien n’est branché ne peut pas être trouvé ainsi.",
};
