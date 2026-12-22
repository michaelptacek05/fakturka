# Fakturka

Self-hosted fakturační aplikace pro české OSVČ. Slouží k vedení odběratelů, vystavování faktur, tisku, QR platbě, PDF exportu a rychlému přehledu příjmů.

Tento projekt je vibe coded. Vzniká iterativně s pomocí AI asistenta, s důrazem na rychlé ověření funkčního toku a postupné zpřesňování detailů.

## Funkce

- Lokální OSVČ profil vystavitele včetně bankovních údajů.
- Přihlášení jedním heslem přes proměnnou prostředí.
- Adresář odběratelů.
- Vystavení faktury přímo z adresáře a automatické roční opakování.
- Vyhledávání firem přes ARES.
- Vytvoření, úprava, storno a označení faktury jako zaplacené.
- Částečné úhrady: faktura se eviduje po splátkách a zůstává nezaplacená,
  dokud součet plateb nedosáhne celkové částky.
- Údaje odběratele se na faktuře zamrazí, pozdější úprava adresáře doklad nezmění.
- Číslování faktur podle volitelného formátu s resetem řady na začátku období.
- Import odběratelů a faktur z CSV exportu Fakturoidu (i z jiného CSV).
- Projekty vedené pod odběrateli, se stavem, prioritou a termíny.
- Úkoly na nástěnce ve stylu Jiry: sloupce podle stavu, drag & drop, priority.
- Poznámky u úkolů s datem a časem.
- Hromadný výběr faktur, mazání a CSV export přehledu.
- Výpočty položek, DPH a celkové částky v CZK.
- Množství položek až na 9 desetinných míst, včetně importu a web/PDF výstupu.
- Detail faktury v A4 rozložení vhodném pro tisk.
- QR platba ve formátu SPAYD.
- Server-side PDF export faktury.
- Logo, podpis a razítko na webové faktuře i v PDF.
- Dashboard příjmů podle skutečně přijatých plateb, nezaplacených
  zbytků a DPH limitu.
- Odhad daně a odvodů s režimem hlavní i vedlejší činnosti (student).
- Světlý i tmavý motiv.

## Technologie

- Next.js App Router
- TypeScript
- Tailwind CSS
- Prisma
- PostgreSQL
- Docker Compose
- PDFKit
- Vitest

## Lokální spuštění

Nainstalujte závislosti:

```bash
npm install
```

Vytvořte lokální `.env` ze vzoru:

```bash
cp .env.example .env
```

Spusťte PostgreSQL pro vývoj:

```bash
npm run db
```

Aby příkaz fungoval, musí běžet Docker (například Docker Desktop).

Aplikujte migrace:

```bash
npm run prisma:deploy
```

Volitelně nahrajte demo data:

```bash
npm run prisma:seed
```

Spusťte vývojový server:

```bash
npm run dev
```

Aplikace poběží na `http://localhost:3000`.

Pokud v `.env` nastavíte `AUTH_PASSWORD`, aplikace se zeptá na heslo. Bez něj běží
otevřená a nahoře svítí varovný pruh.

## Docker

Repozitář obsahuje dva compose soubory:

- `docker-compose.yml` — produkční stack pro Portainer. Tahá hotové image z GHCR
  a připojuje se do externí sítě `nginx-proxy-manager_default`.
- `docker-compose.dev.yml` — lokální vývoj. Databáze publikuje port a aplikace se
  staví ze zdrojáků.

Dockerfile staví dva image:

- `runner` → `ghcr.io/michaelptacek05/fakturka:latest` — samotná aplikace.
- `migrator` → `ghcr.io/michaelptacek05/fakturka:migrate` — Prisma CLI a migrace,
  spouští se jednorázově před startem aplikace.

Aplikační image neobsahuje Prisma CLI ani adresář s migracemi, proto migrace
**musí** běžet z image `:migrate`. Oba image publikuje GitHub Actions při pushi
do `main`.

Lokální build a push obou image:

```bash
npm run docker:build && npm run docker:push
```

Celý stack ze zdrojáků:

```bash
docker compose -f docker-compose.dev.yml up --build
```

## Nasazení přes Portainer

1. Vytvořte externí síť, pokud ještě neexistuje:

```bash
docker network create nginx-proxy-manager_default
```

2. Vytvořte nový Stack z `docker-compose.yml`.
3. Nastavte proměnné prostředí podle `.env.example`. Povinné jsou
   `POSTGRES_PASSWORD`, `AUTH_PASSWORD` a `AUTH_SECRET` — bez nich stack
   záměrně nenaběhne.
4. `AUTH_SECRET` vygenerujte náhodně:

```bash
openssl rand -base64 32
```

5. Po nasazení zkontrolujte logy služby `migrate`. Musí skončit úspěšně, teprve
   pak startuje `app`.
6. V nginx proxy manageru nasměrujte doménu na hostitele `app` a port `3000`.
   Obě služby musí být ve stejné síti `nginx-proxy-manager_default`.

7. Pokud přístup vede pouze přes tuto důvěryhodnou proxy, nastavte ve stacku
   `AUTH_TRUST_PROXY=true`. NPM přepisuje `X-Real-IP`, ze kterého aplikace odvodí
   zdroj pro omezení přihlašování. Ponechte `APP_BIND=127.0.0.1` a nepovolujte
   obcházení proxy z nedůvěryhodné sítě. Za další proxy ověřte skutečnou klientskou
   IP v konfiguraci NPM. Při `AUTH_TRUST_PROXY=false` se hlavičkám nevěří a všechny
   požadavky sdílejí jeden přihlašovací limit. Za stejnou IP (např. NAT) je limit
   společný i při zapnuté důvěře; nejde o ochranu proti distribuovanému útoku.

### HTTPS a bezpečnostní hlavičky

V nginx proxy manageru otevřete **Hosts → Proxy Hosts → Edit → SSL**. Vyberte
platný certifikát a zapněte **Force SSL**. Po ověření funkčního HTTPS zapněte
**HSTS Enabled**; **HSTS Subdomains** ponechte vypnuté, pokud HTTPS nevynucujete
také pro všechny podřízené subdomény daného hostitele. **Trust Upstream Forwarded
Proto Headers** je potřeba pouze za další důvěryhodnou proxy, která ukončuje TLS.

Aplikace sama posílá `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy` a základní CSP pro rámce, pluginy a base URL. Není třeba je znovu
zadávat do NPM. Tento CSP profil ještě neomezuje zdroje skriptů; plná script-src
politika vyžaduje nonce/hash pro Next.js a inicializaci tématu. HSTS patří do HTTPS
proxy, protože aplikace nemusí vědět, zda je veřejný vstup šifrovaný.

Hlavičky lze po nasazení ověřit v síťovém panelu prohlížeče na `GET /login`
nebo příkazem `curl -I https://VAŠE_DOMÉNA/login`. U NPM nemusí `add_header`
v hlavním poli Advanced přejít do vnořeného location, který definuje vlastní
hlavičky; rozhodující je skutečná HTTP odpověď.

### Aktualizace se zachováním databáze

Aktualizujte existující stack, zachovejte jeho název i připojení volumes
`postgres_data` a `invoice_storage`. Skutečné názvy mohou mít prefix stacku.
Před aktualizací ověřte dostupný bod obnovy serveru včetně obou volumes.
Neodstraňujte volumes a nepoužívejte `docker compose down -v`.

App i migrátor nasazujte ze stejného vydání (SHA tagy mají tvar `:<sha>` a
`:migrate-<sha>`). Zkontrolujte, že migrátor daného vydání skutečně proběhl a
skončil kódem 0 před startem nové aplikace. Pouhá existence starého úspěšně
ukončeného kontejneru není potvrzením nové migrace. PostgreSQL ponechte ve verzi 16.

Bezpečnostní migrace `20261101120000_auth_sessions_and_throttle` přidává pouze
tabulky `AuthSession` a `LoginThrottle`; existující doklady nepřepisuje.
Předchozí přihlášení po aktualizaci přestane platit a je třeba se znovu přihlásit.
Session jsou náhodné podepsané tokeny s otiskem uloženým v DB; odhlášení token
odvolá i pro další klienty, kteří měli jeho kopii. Limiter rezervuje nejvýše osm
pokusů na zdroj za pět minut atomicky v DB a počítá i úspěšné pokusy. Restart
aplikace počítadlo nevymaže. Produkční stack má `AUTH_REQUIRED=true`, takže
neúplná auth konfigurace nevede k nechráněnému veřejnému provozu. Lokální režim
bez hesla zůstává podporovaný s `AUTH_REQUIRED=false`.

### Omezený databázový účet aplikace

Výchozí účet vytvořený pomocí `POSTGRES_USER` má administrátorská oprávnění.
Pro omezení dopadu kompromitace vytvořte zvlášť runtime účet a nastavte
`APP_DATABASE_URL` pouze službě aplikace; migrátor dál používá původní účet.
Změna účtu nemění volume ani nepřenáší faktury do jiné databáze.

Účet nejprve vytvořte administrátorem v existující aplikační databázi jako
`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`. Nastavte mu vlastní heslo mimo Git,
například interaktivním `\password` v psql. Potřebuje `CONNECT` k této databázi,
`USAGE` ve schématu `public`, `SELECT, INSERT, UPDATE, DELETE` nad aplikačními
tabulkami (včetně obou auth tabulek) a potřebná oprávnění k sekvencím. Nastavte
také `ALTER DEFAULT PRIVILEGES` pro vlastníka, pod kterým běží budoucí migrace.
Nedávejte mu vlastnictví schématu ani právo vytvářet role nebo databáze.

Než přepnete `APP_DATABASE_URL`, ověřte připojení a granty tohoto účtu do stejné
databáze. Zvláštní znaky hesla v URL musí být percent-encoded. Při problému lze
vrátit předchozí connection string bez změny dat. Samotná změna
`POSTGRES_PASSWORD` v prostředí již inicializovanému účtu heslo nezmění.

Aplikace publikuje port i na hostiteli, ale ve výchozím stavu jen na `127.0.0.1`
kvůli ladění. Přímé vystavení na veřejné rozhraní zapnete přes `APP_BIND=0.0.0.0`.

Služba `app` má healthcheck na `/api/health`, který ověřuje i spojení s databází.

### Zálohování

Pro zálohu nestačí jen databáze. Zálohujte:

- PostgreSQL volume `postgres_data`
- aplikační volume `invoice_storage` (logo, podpis, razítko)

## Import z Fakturoidu

V aplikaci najdete sekci **Import**. Podporuje CSV export z Fakturoidu, který
pojmenovává sloupce podle svého API (`name`, `registration_no`, `issued_on`,
`lines__line__unit_price` a podobně), i běžné české hlavičky (`nazev`, `ico`,
`datum_vystaveni`, `celkem`).

- **Odběratelé** — Kontakty → Exportovat → CSV.
- **Faktury** — Faktury → Exportovat. Export včetně položek dá každé položce
  vlastní řádek se stejným číslem faktury, import je zase složí dohromady.
  Export bez položek se naimportuje jako jedna položka s celkovou částkou.

Před uložením se vždy zobrazí náhled, rozpoznané sloupce a upozornění. Nic se
neuloží bez potvrzení. Import je bezpečné spustit opakovaně: faktura s již
existujícím číslem se přeskočí, odběratel se stejným IČO se aktualizuje.
Importované faktury si nechají původní čísla a číselná řada se podle nich posune.

Nové faktury mohou mít nejvýše 500 položek na doklad a 5000 položek v jednom
importu. Náhled při překročení limitu zobrazí vysvětlení a nepovolí potvrzení.
Existující čísla se do limitů nepočítají; jejich obsah se nepřepisuje ani znovu
neověřuje podle přísnějších pravidel. Server nezávisle zkontroluje všechny nové
doklady před prvním zápisem.

Rozpoznají se oddělovače `;`, `,`, tabulátor i `|`, kódování UTF-8 i Windows-1250
a české i anglické zápisy čísel a dat.

## Projekty a úkoly

**Projekty** sdružují práci pro jednoho odběratele. Odběratel je volitelný, takže
jde vést i interní projekt. Každý projekt má stav (Plánováno, Běží, Pozastaveno,
Dokončeno, Zrušeno), prioritu, termíny a popis. V přehledu jsou projekty
seskupené podle odběratele.

**Úkoly** patří vždy pod projekt a zobrazují se na nástěnce s pěti sloupci:
Zásobník, K udělání, Dělá se, Blokováno a Hotovo. Stav se mění přetažením karty
mezi sloupci; na dotykových displejích slouží k témuž rozbalovací seznam přímo
na kartě. Přesun do sloupce Hotovo automaticky vyplní datum dokončení a návrat
zpět ho zase zruší.

Pořadí karet ve sloupci se drží ručně podle toho, kam je přetáhnete. Karty se
stejným pořadím se řadí podle priority a pak podle termínu. Úkol po termínu má
datum červeně, dokud není hotový.

Nástěnku najdete jednak v agendě **Úkoly** (přes všechny projekty, s filtrem na
projekt a prioritu), jednak na detailu projektu, kde ukazuje jen jeho úkoly.

**Poznámky** se píšou na detailu úkolu. Každá nese datum a čas a řadí se od
nejnovější — hodí se na průběh práce, domluvy s klientem nebo co ještě zbývá.
Počet poznámek je vidět i na kartě na nástěnce.

## Odhad daně a odvodů

Dashboard ukazuje orientační odhad toho, co se doplácí po podání přiznání
a přehledů. Vychází ze zaplacených faktur v aktuálním kalendářním roce.

V **Nastavení → Odvody a daně** se nastavuje:

- **Režim činnosti** — hlavní, nebo vedlejší. Vedlejší platí pro studenty,
  zaměstnance, rodiče na rodičovské a důchodce.
- **Paušální výdaje** — 40, 60 nebo 80 % včetně příslušného stropu.
- **Sleva na poplatníka** a jestli se uplatňuje.
- **Rozhodná částka** pro účast na důchodovém pojištění.

U vedlejší činnosti se sociální pojistné neplatí, dokud zisk nepřekročí
rozhodnou částku — karta pak ukazuje, kolik do ní ještě zbývá. Zdravotní se
u státních pojištěnců počítá ze skutečného zisku bez minimálního základu.
U každé položky je vysvětlivka, proč vyšla zrovna tak.

Sazby daně a pojistného jsou konstanty v [tax-estimate.ts](src/lib/tax-estimate.ts).
Částky, které se mění každý rok, jsou naopak v nastavení, aby se daly opravit
bez zásahu do kódu.

Odhad je zjednodušený: nepočítá minimální zálohy u hlavní činnosti, zvýšenou
sazbu daně 23 %, ani jiné slevy než na poplatníka. **Nenahrazuje účetní ani
daňové poradenství** — aktuální sazby si ověřte na ČSSZ a u své zdravotní
pojišťovny.

## Faktura z adresáře a roční opakování

V **Odběratelích** klikněte na **Nová faktura** v seznamu nebo na detailu
odběratele. Zkontrolujte adresu a doplňte položky. Faktura se při uložení
propojí s vybraným záznamem i bez IČO a e-mailu. Údaje můžete před vystavením
opravit přes **Upravit odběratele**.

V části **Termíny** můžete při vytváření faktury zaškrtnout **Opakovat každý rok**.
Volba je ve výchozím nastavení vypnutá a funguje i při ručním zadání odběratele.
Formulář ukáže nejbližší budoucí výročí. První fakturu vystavíte sami, každou
další aplikace automaticky vystaví jako neuhrazenou v CZK s novým číslem
a variabilním symbolem. **Odeslání odběrateli zůstává na vás.**

- Další faktura použije aktuální údaje z adresáře. Z posledního dokladu
  převezme položky včetně cen a sazeb, poznámku, konstantní a specifický symbol
  i počet dnů mezi vystavením a splatností nebo DUZP. Texty položek ani rok
  v poznámce se automaticky nepřepisují.
- Termíny najdete v přehledu faktur a na detailu odběratele. Na poslední
  faktuře můžete zvolit **Zastavit opakování** i po úhradě. Doklady i platby
  zůstanou zachované. Storno nebo smazání poslední faktury plán také ukončí.
  Pokud poslední doklad upravíte, další faktura použije nové položky.
  Změnou data vystavení posunete i výročí.
- Běžící server kontroluje termíny po startu a pak každých 15 minut podle UTC.
  Prohlížeč můžete zavřít. Po výpadku vystaví za každý zmeškaný plán jednu
  fakturu s aktuálním datem a pokračuje od dalšího výročí. Výročí 29. února
  připadá v běžném roce na 28. února a v přestupném opět na 29. února.
- Při změně plátcovství DPH nebo neúplných údajích odběratele vystavení počká.
  Údaje opravte v adresáři. Při změně režimu DPH zastavte původní opakování
  a založte nové s odpovídajícími sazbami.

Před prvním spuštěním nové verze aplikujte migraci
`20261222000000_annual_invoice_schedule`. Přidá tabulku
`AnnualInvoiceSchedule` bez změn stávajících faktur. Plánovač běží přímo
v serveru Node.js a nepotřebuje samostatný cron ani veřejnou URL.

## Úhrady faktur

Faktura může být zaplacená po částech. Každá úhrada je samostatný záznam
s částkou, datem a poznámkou, takže je vidět celá historie plateb.

- Dokud součet úhrad nedosáhne celkové částky, faktura zůstává ve stavu
  **Vystaveno** a v přehledech se ukazuje jako **Částečně uhrazeno**.
- Po doplacení se doklad překlopí na **Zaplaceno** a datum úhrady odpovídá
  poslední platbě.
- Tlačítko *Označit jako zaplacené* je zkratka, která doplatí zbývající částku
  jednou platbou.
- QR platba na webu i v PDF zní na **zbývající** částku, aby odběratel
  naskenoval doplatek, ne celou fakturu znovu.
- Dashboard počítá příjmy ze skutečně přijatých plateb. Karta *Nezaplaceno*
  a *Po splatnosti* ukazují zbývající částky, ne celé doklady.
- Filtr v seznamu faktur pracuje s tím, co je vidět na štítku, takže jde
  vyfiltrovat i *Částečně uhrazeno* a *Po splatnosti*.
- Fakturu s evidovanou úhradou už nelze upravovat. Nejdřív je potřeba smazat
  platby, aby se změnou položek nespadla celková částka pod už přijaté peníze.

### Storno faktury, na kterou přišly peníze

Storno ruší doklad, ale s penězi nedělá nic — proto se aplikace při stornu
faktury s evidovanou úhradou zeptá, jestli jste peníze odběrateli vrátili:

- **Peníze si necháváme** — platby zůstanou beze změny a částka se dál počítá
  do příjmů. Doklad je stornovaný, peníze na účtu ale zůstaly.
- **Vrátili jsme je** — zapíše se vrácení jako záporná platba k dnešnímu dni.
  V příjmech se odečte přesně v období, kdy peníze odešly, takže roční součet
  i odhad odvodů sedí.

Historie plateb se při stornu nikdy nemaže, takže je pohyb peněz dohledatelný.

Pozor: tohle je zjednodušení pro neplátce DPH. **Plátce DPH** zaplacenou
fakturu nestornuje — vystavuje opravný daňový doklad (dobropis) jako
samostatný doklad, což aplikace zatím neumí. Konzultujte to s účetní.

Stav *Částečně uhrazeno* se dopočítává z uhrazené částky, stejně jako *Po
splatnosti* z data. V databázi se neukládá, `InvoiceStatus` zůstává beze změny.

## Číslování faktur

Formát se nastavuje v **Nastavení → Číslování faktur**. Zástupné znaky:

- `YYYY` — rok
- `MM` — měsíc
- `###` — pořadové číslo, počet znaků `#` určuje počet míst

Pokud formát obsahuje `MM`, řada se resetuje každý měsíc. Pokud jen `YYYY`, tak
každý rok. Bez obojího běží průběžně. Změna formátu se projeví až u další
vystavené faktury, existující doklady si své číslo ponechají.

## Užitečné příkazy

```bash
npm run dev
npm run db
npm run build
npm run lint
npm run typecheck
npm test
npm run prisma:generate
npm run prisma:deploy
npm run prisma:seed
docker compose config
```

## Proměnné prostředí

Kompletní seznam je v `.env.example` i s komentáři. Nejdůležitější:

| Proměnná | Význam |
| --- | --- |
| `DATABASE_URL` | Připojení k PostgreSQL pro Prisma. |
| `APP_DATABASE_URL` | Volitelné připojení omezeného účtu produkční aplikace; migrátor zůstává oddělený. |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Údaje databáze v compose. |
| `AUTH_PASSWORD` | Heslo do aplikace. Prázdné = běh bez přihlášení a varovný pruh. |
| `AUTH_SECRET` | Náhodný klíč pro podpis session cookie. |
| `AUTH_SESSION_HOURS` | Platnost přihlášení, výchozí 720 hodin. |
| `AUTH_TRUST_PROXY` | Důvěřovat `X-Real-IP` pouze od důvěryhodné proxy; výchozí false. |
| `AUTH_REQUIRED` | Při true odmítnout přístup bez hesla a secretu; produkční compose jej vynucuje. |
| `NEXT_PUBLIC_APP_URL` | Veřejná URL aplikace. |
| `APP_PORT`, `APP_BIND` | Port a rozhraní publikované na hostiteli. |

Změna `AUTH_PASSWORD` nebo `AUTH_SECRET` odhlásí všechny existující relace.

Docker image má napevno `TZ=UTC`, aby se data vystavení a splatnosti neposouvala
o den podle časové zóny hostitele.

## Testy

Testy pokrývají čistou logiku bez databáze — číslování faktur, parsování CSV,
mapování importu z Fakturoidu, řazení úkolů na nástěnce, odhad daně a odvodů,
výpočet úhrad a stavu faktury, sestavení dashboardu a validace IČO, DIČ, účtu,
IBANu a částek.

```bash
npm test
```

### Integrační testy

Zvlášť běží testy nad skutečnou databází. Pokrývají evidenci úhrad, kde se
peníze počítají v transakci — přidání a smazání platby, doplacení, odmítnutí
přeplatku, zámek editace a chování při souběžném odeslání dvou plateb.

Potřebují spuštěný PostgreSQL a proměnnou `DATABASE_URL`. Testy si vedle
vývojové databáze **založí vlastní** (`<název>_test`) a dotáhnou na ni migrace,
takže o lokální data nepřijdeš.

```bash
npm run db
npm run test:integration
```

### Testy v prohlížeči (E2E)

Malá sada Playwright testů běží proti produkčnímu buildu v Chromium. Ověřuje
přihlášení a ochranu dat, vystavení a editaci faktury, shodu náhledu s uložením,
vyšší přesnost množství, částečnou úhradu a doplacení, skutečný QR na webu
i ve vyrenderovaném PDF a import s náhledem, potvrzením a opakováním.

Potřebuje Chromium a Poppler (`pdftotext`, `pdftoppm`). Na macOS nainstalujte
Poppler přes `brew install poppler`; na Ubuntu přes `apt-get install poppler-utils`.

```bash
npx playwright install chromium
npm run build
DATABASE_URL=postgresql://fakturka:test-only@127.0.0.1:5432/fakturka npm run test:e2e
```

Použijte **jednorázový lokální PostgreSQL**, nikdy produkční připojení. Příklad
URL nahraďte syntetickými údaji své testovací instance. Runner záměrně nečte
`.env`, vyžaduje explicitní `DATABASE_URL`, vytvoří databázi s unikátním názvem,
aplikuje migrace a po běhu ji odstraní. Používá vlastní testovací heslo,
produkční server na `127.0.0.1:3100` (volitelně `E2E_PORT`) a jeden worker.
Existující server nepřebírá. Výsledky při selhání jsou v `test-results/`.
CI používá Node 24 a PostgreSQL 16; E2E je součástí kontroly před publikací image.

Množství se ukládá jako `Decimal(18,9)` bez převodu přes JavaScriptové číslo;
hodnoty nad 9 desetinných míst nebo mimo kladný rozsah pod 1 miliardu se
odmítnou. Ceny a výsledky zůstávají v haléřích: nejprve se zaokrouhlí základ
každé položky, poté její DPH a nakonec se sečtou položky. Rozšíření přesnosti
nepřepočítává historické doklady a nedokáže obnovit dříve oříznuté číslice.

## Stav projektu

Hlavní end-to-end tok je funkční a ověřený: profil vystavitele, odběratelé,
faktury, ARES, tiskové rozložení, QR platba, PDF export, assety, import
z Fakturoidu, projekty s úkoly a dashboard.

Známá omezení:

- Aplikace je single-user, přihlášení je jedno sdílené heslo.
- QR platbu je vhodné ověřit v cílové bankovní aplikaci.
- PDF výstup může vyžadovat další typografické doladění.
- Podporovaná měna je CZK. Faktury v jiné měně se naimportují, ale přehledy
  a QR platba s nimi nepočítají.
- Aplikace nenahrazuje účetní ani daňové poradenství.

Další plánované kroky:

- exporty pro účetní programy (ISDOC),
- propojení projektů s fakturací (vyfakturováno na projektu),
- lepší produkční observabilita.

## Agenti a code review

Projekt obsahuje kontroly hlavní větve a všech PR, guidelines pro Codex review
a GitHub upozornění při selhání CI nebo při nálezu v review. Nastavení propojení
Codexu přes ChatGPT a aktivaci popisuje [návod pro agenty](docs/agents.md).

Pravidla projektu a code review jsou v [AGENTS.md](AGENTS.md). Logiku notifikací
ověří `npm run test:agents`.

## Licence

Projekt je dostupný pod licencí MIT. Podrobnosti jsou v souboru `LICENSE`.
