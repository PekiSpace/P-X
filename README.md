# P-X

Lehký prohlížeč pro Android nad systémovým WebView. Balíček `cz.peki.px`, APK kolem 100 kB.

- Rychlý přístup, záložky se složkami a importem HTML, historie
- stavový řádek s černým pozadím, v nastavení jde skrýt (pak se ukáže tahem od horního okraje)
- panely v přehledu od spodu vpravo (u palce), nové přibývají vlevo a nahoru
- stahování ve službě v popředí s průběhem a tlačítkem Zrušit v oznámení – běží i po přepnutí do jiné aplikace; soubor jde do složky Stažené, při chybě nebo zrušení nezůstane rozbitý kus
- blokování reklam a sledování jako uBlock (EasyList, EasyPrivacy, uBlock filters, EasyList Czech/Slovak, aktualizace jednou denně) plus vestavěný seznam domén a vlastní hosts; obecná pravidla schovávání se vkládají jen pro třídy a id, které na stránce opravdu jsou, styly jako `adoptedStyleSheets` (do DOM stránky nic nepřibude); na X schovává reklamy No ads X
- záloha celé aplikace do jednoho souboru (nastavení i nastavení webů, záložky, Rychlý přístup, historie, otevřené panely, vlastní hosts, uložená hesla), volitelně šifrovaná heslem (PBKDF2 + AES-256-GCM); obnova přidáním k současným datům, nebo nahrazením všeho. Export záložek do HTML (formát prohlížečů, i se složkou Rychlý přístup)
- videa z X: podržením prstu na videu nebo v menu „Stáhnout video“ (na stránce příspěvku i v prohlížeči videa) stáhne MP4 ve zvolené kvalitě (s odhadem velikosti), i GIFy; adresy si bere z dat, která X posílá (podle ID média, i když X změní tvar dat), a jako zálohu sleduje, co přehrávač stahuje ze sítě. V prohlížeči videa / fotky otevře klepnutí na text příspěvku samotný příspěvek
- diagnostika blokování (menu): zablokované požadavky s pravidlem, povolení domény pro web, Prozkoumat místo (co schovává prvek / proč chybí obrázek)
- správce hesel: nabídne uložení po přihlášení, „Vyplnit přihlášení“ po klepnutí do pole; hesla jen v telefonu, šifrovaná AES-256-GCM klíčem z úložiště klíčů Androidu, volitelně zamčená otiskem / zámkem obrazovky (BiometricPrompt, po ověření 5 minut); šifrovaná záloha s vlastním heslem (PBKDF2 + AES-256-GCM, soubor `.pxpw`), import CSV (Chrome, Firefox, Proton Pass, Bitwarden)
- tmavé stránky, kamera / mikrofon / poloha jen na povolení
- překlad stránky do češtiny přes Google Překladač nebo DeepL – volba v menu (Přeložit přes Google / Přeložit přes DeepL, u přeložené stránky jde službu přepnout); jazyk stránky pozná služba sama; text stránky se pošle vybrané službě; Google bez klíče, DeepL s vlastním API klíčem (DeepL API Free stačí, zadává se v nastavení); na stejném webu se překládá dál i po prokliku
- lze nastavit jako výchozí prohlížeč

Bez rozšíření, anonymních panelů a obnovy panelů. Telemetrie WebView a Safe Browsing jsou vypnuté.

Zabezpečení: jen HTTPS (http adresy i přesměrování jdou přes https; když web https neumí, zeptá se a odpověď si pamatuje – zrušit jde v nastavení webu), jiné aplikace se z webu otevírají bez klepnutí jen po dotazu, most mezi stránkou a aplikací přijímá příkazy (hesla, schování prvku, překlad) jen od hlavní stránky panelu s tajným klíčem pro každé načtení – vložené rámce a reklamy ne, WebView nemá přístup k souborům ani `content://`.

APK se sestaví commitem s `[release]` ve zprávě (nebo ručním spuštěním workflow) a objeví se v Releases (tag `vX`). Podpis vydávacím klíčem `signing/px-release.p12`, heslo v secretu `PX_KEY_PASSWORD`.

## Licence

GNU GPL v3 (soubor `LICENSE`).
