# Patch Panel — Ցանցային ռաքերի և փաչ պանելների կառավարման համակարգ

Անկախ Node.js (24.x) + MySQL/MariaDB վեբ հավելված՝ նախատեսված cPanel / CloudLinux Passenger հոսթինգի համար։ Աշխատում է առանց Docker-ի, առանց root հասանելիության, առանց Vercel-ի և առանց Supabase-ի։

- **Արտադրական դոմեն**: `https://phachpanel.smarttechllc.am`
- **Մեկնարկային ֆայլ**: `new-start.js`
- **Տվյալների բազա**: MySQL / MariaDB (`mysql2` connection pooling, `mdvovqwqjkwglcdq_PhachPanel`)
- **Առողջության ստուգում**: `GET /api/health`

## Հիմնական հնարավորություններ

- Ռաքերի, փաչ պանելների, սվիչների, պորտերի և VLAN-ների կառավարում
- 3D վիզուալիզացիա (`rack3d.js`)
- Ցանցային սխեմաներ և գծագրություն (`drawings.js`)
- Հատակագծեր և քարտեզներ (`maps.js`)
- Բազմաընկերություն աջակցություն՝ նախագծերի պատճենում և տեղափոխում
- Հայերեն (HY), ռուսերեն (RU) և անգլերեն (EN) լեզուներ
- Excel (`.xlsx`) և PDF (`.pdf`) հաշվետվություններ (DejaVu Sans հայերեն աջակցությամբ)
- PWA և բջջային աջակցություն, ցերեկային/գիշերային թեմա
- Անկախ օգտատերերի և թիմային/անձնական հաշիվների կառավարում (`scrypt` գաղտնաբառերի hash-ավորում, դերեր՝ `admin`, `editor`, `viewer`, `personal`)
- Թիմային և անձնական PIN մուտք՝ ընկերությունների հասանելիության սահմանափակմամբ և մինչև 3 սարքի նիստով
- Ավտոմատ 72-ժամյա պահուստավորում, 50 տարբերակի պատմություն և վերականգնում
- Իրական ժամանակի համաժամացում (SSE `/api/live`) և առցանց օգտատերերի ցուցակ
- Անվտանգ միայն դիտելու PDF հղումներ (`/api/shares` և `/api/shared/:token`)
- Անվտանգ տվյալների տեղափոխում PostgreSQL-ից և SQLite-ից դեպի MySQL

## Արագ մեկնարկ (cPanel / Production)

Մանրամասն հրահանգները տես [docs/DEPLOY-CPANEL.md](docs/DEPLOY-CPANEL.md) փաստաթղթում։

```bash
cp .env.example .env
# Լրացրեք DB_USER, DB_PASSWORD, SESSION_SECRET արժեքները .env ֆայլում
npm ci --omit=dev
npm run db:migrate
npm run db:init
npm run user:create -- --email admin@smarttechllc.am --role admin --team --password "STRONG_PASSWORD_12+"
npm run pin:cloud -- --count 3 --admin
npm start
```

## Ստուգումներ և փաթեթավորում

```bash
npm run check
npm test
npm run build
npm run package:cpanel
```
