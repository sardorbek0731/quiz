# Quiz loyihasining yo‘l xaritasi

**Navbatdagi ish — 5.7. Bir nechta guruh bilan ishlash.** Birinchi vazifa — rad etilgan arizaning boshqa oynadan qayta yaratilishini to‘xtatish. 5.7 hali kodga kiritilmagan.

**Maqsad.** O‘quvchi javobini yo‘qotmasin, baho va ruxsatlar to‘g‘ri odamga tegishli bo‘lsin, o‘qituvchi qarorining oqibati tushunarli bo‘lsin. Avval shu mantiq va bepul tarifdagi ishlash xarajatlari, keyin interfeys va qo‘shimcha imkoniyatlar.

**Tayanch versiya — `97e7714`** (mahalliy `main`, 5.6 yakuni). Hujjat dastlab shu kod, Git tarixi, avtomatik sinovlar, `quiz-loyiha-tarixi.md` va 5.7 bo‘yicha kelishilgan reja asosida tuzildi. Keyingi ishni boshlashda joriy kod bilan solishtiring.

| Holat | Qamrov |
|---|---|
| Bajarilgan | 1–4 va 5.1–5.6 kodga kiritilgan. Quyida saqlanishi kerak bo‘lgan qoidalar keltirilgan. |
| Kelishilgan | 5.7 va guruhlar bo‘yicha yakuniy tekshiruv. |
| Taklif | 6–10 uchun quyidagi tartib joriy tahlildan kelib chiqadi. Bosqich raqamlari va chegaralari hali kelishilmagan. |
| Keyinga qoldirilgan | Alohida ro‘yxatdagi imkoniyatlar. Ular sinov versiyasini chiqarish sharti emas. |

## 5.7 — Bir nechta guruh bilan ishlash

Bitta o‘quvchi bir nechta o‘qituvchining guruhiga a’zo bo‘la oladi. Bir guruhdagi amal yoki uzilish boshqa guruhning a’zoligi, testi, ruxsati yoki natijasini o‘zgartirmasligi kerak.

### Tekshiruvda aniqlangan holatlar

Quyidagi kuzatuvlar `97e7714` da mahalliy Firestore modeli bilan takrorlandi. Sonlar aynan shu ssenariylarga tegishli. Haqiqiy tarif xarajati va server sig‘imi alohida o‘lchanadi.

| Holat | Kuzatilgan natija |
|---|---|
| Bir ariza, ikki oyna, ikki so‘rov raqami | A oynasi `201`, B oynasi `200` oldi. Rad etilgach A qayta yuborilganda `409`, B esa `201` bilan yana ariza yaratdi. Hozir tasdiq yozuvi faqat arizani birinchi yaratgan so‘rov uchun saqlanadi. |
| Bir o‘quvchi bir vaqtda turli guruhlarga yozildi | 2 va 3 ta so‘rov muvaffaqiyatli bo‘ldi. 4 tadan 1 tasi, 8 tadan 5 tasi `503` oldi. O‘sha raqamlar bilan ketma-ket takrorlanganda barcha guruhlar profilda saqlandi. Tasdiqlangan a’zolik yo‘qolishi kuzatilmadi. |
| Ikki tasdiqlangan guruhdan birining test so‘rovi uzildi | Avval boshqa guruhning bitta testi ko‘rindi. Ikkinchi guruh `503` qaytarganda umumiy javobda `tests: null` keldi. |
| 100 a’zoli bitta guruh ochildi | 1 guruh, 100 a’zolik va 100 profil, jami 201 hujjat olindi. O‘qituvchi paneli hozir har bir guruh uchun darhol ro‘yxat so‘raydi. Shunday 10 guruh uchun taxminan 2 010 hujjat. |
| 10 ta testsiz guruhli o‘quvchi paneli | Dastlab 21 hujjat va 10 ta test so‘rovi. O‘zgarishsiz qayta tekshiruvda 21 hujjat va 0 ta test so‘rovi. Mavjud tejashni saqlash muhim. |
| O‘quvchini bitta guruhdan chiqarish | Faqat boshqa guruhlarga tegishli 4 ta ruxsat va ularning 4 ta testi ham o‘qildi. Filtrlash o‘qishdan keyin bajariladi. |

### Bajarish tartibi va qabul mezonlari

Quyidagilar bitta 5.7 bosqichining ishlari. Avval xatoni doimiy testda takrorlash, so‘ng yechimni tekshirish kerak.

- [ ] **Takroriy va parallel arizalar.** Bitta ariza uchun muvaffaqiyatli javob olgan har bir so‘rov raqami shu arizaga tegishli bo‘lsin. Rad etish yoki chiqarishdan so‘ng eski raqamlarning hech biri ariza yaratmasin. O‘quvchi qayta murojaat qilsa, yangi raqam bilan yozila olsin. Parallel yozilishda profilda barcha guruhlar bir martadan saqlansin. Vaqtinchalik to‘qnashuvda urinishlar soni cheklansin. Kod almashgan, yozilish yopilgan yoki profil o‘zgargan bo‘lsa, avvalgi tasdiqni tekshirish yangi ariza yaratmasin.
- [ ] **O‘quvchi testlarini guruhlar bo‘yicha ajratish.** Bitta guruh yuklanmasa, sog‘lom guruh testlari va muddatlari ko‘rinsin. Xato chiqqan guruh nomi va qayta urinish imkoniyati bo‘lsin. Chala ro‘yxat to‘liq yuklangan deb qayd etilmasin. Kechikkan javob chiqarilgan guruhni qaytarmasin. Umumiy profil yoki a’zolikni tekshirib bo‘lmasa, eski ma’lumot asosida kirish berilmasin.
- [ ] **A’zolarni talab bo‘yicha yuklash.** O‘qituvchi paneli ochilganda yopiq guruhlar uchun a’zolik va profil so‘rovlari soni 0 bo‘lsin. Faqat ochilgan guruh yuklansin. Katta ro‘yxat serverda sahifalansin, faqat ko‘rinadigan sahifadagi profillar olinsin. Kutilayotgan arizalar topilsin. Sahifa almashganda takror, tushib qolish yoki boshqa guruhga tegishli eski javob bo‘lmasin.
- [ ] **Ruxsatlar va faol urinishlarni tekshirish.** Yangi yozuvlarni tegishli guruh bo‘yicha tanlash imkonini tekshirish. Eski, guruh belgisi yo‘q hujjatlar ham hisobga olinsin. Boshqa guruhlar ko‘payganda bitta guruhdan chiqarish uchun nechta hujjat o‘qilishini o‘lchash. Tekshiruv uzilsa, a’zolik, ruxsat va qaror tarixi qisman o‘zgarmasin.
- [ ] **Profil va hisobot yaxlitligi.** 4.7 dagi UID, ism va login tekshiruvi saqlansin. A’zolar ro‘yxatini sahifalash natijalar hisobotidagi umumiy o‘quvchilar sonini kamaytirmasin. Bir xil nomli guruhlar, boshqa o‘qituvchi, yo‘q profil, qayta tasdiqlash, eski oyna va cheklangan internet bilan sinash.

**Kodga kirish nuqtalari.** Arizalar — `worker/studentGroups.ts`, `src/features/student/StudentPage.tsx`. Testlar — `worker/studentTests.ts`, `src/features/student/studentDashboard.ts`. A’zolar — `TeacherPage.tsx`, `GroupMembers.tsx` (`src/features/teacher/`), `worker/members.ts`, `worker/studentProfiles.ts`. Qarorlar va hisobot — `worker/permissions.ts`, `worker/results.ts`, `worker/resultPages.ts`.

### 5-bosqichni yopish

- [ ] `tests/` ichidagi `enrollment`, `profiles`, `studentDashboard`, `permissions`, `resultPages` sinovlarini yuqoridagi holatlar bilan to‘ldirish. 5.1–5.6 da himoyalangan holatlarni qayta tekshirish.
- [ ] Ikki o‘qituvchi va bitta o‘quvchi bilan sinash. Bir xil nomdagi A va B guruhlarini yaratish, parallel ariza, tasdiqlash, test, qo‘shimcha vaqt, chiqarish, qayta yozilish va avvalgi bahoni ko‘rish. A dagi amallar davomida B dagi test va ruxsat o‘zgarmasin.
- [ ] 1 va 10 guruh, har birida 100 a’zo bilan panelni ochish, bitta sahifani ko‘rish, ro‘yxatni yangilash va a’zoni chiqarish uchun o‘qish hamda yozishlarni alohida solishtirish. Yangi indeks yoki eski ma’lumotni ko‘chirish kerak bo‘lsa, joriy etishdan oldin tekshirish.
- [ ] Umumiy testlar, lint, build va o‘zgarishlar ko‘rigidan keyin natijani qayd etish. Haqiqiy brauzer yoki sinov muhiti tekshirilmagan bo‘lsa, buni ochiq qoldirish.

## 5 dan keyingi tavsiya etilgan ketma-ketlik

### 6 — Savollar banki va qoralama

- [ ] **Avval takroriy saqlashni tuzatish.** Mahalliy sinovda savol yozilgach javob uzildi. Xuddi shu `POST` takrorlanganda bankda ikki xil ID bilan ikkita savol paydo bo‘ldi. Bitta saqlash amalini qayta yuborish bitta savol va bitta kalit bilan tugasin. O‘qituvchi ataylab yaratgan alohida nusxani tasodifiy takror bilan aralashtirmaslik.
- [ ] Bank hozir talab bo‘yicha ochiladi, ammo ochilganda barcha savol va kalitlar olinadi. Mavzu bo‘yicha filtrlash, qidirish va sahifalashda qoralamadagi tanlov, tartib, savol versiyasi va foydalanish tarixi saqlansin.
- [ ] Savol tahrirlanganda, o‘chirilganda yoki kaliti o‘zgarganda eski qoralama va avval e’lon qilingan test nusxasini tekshirish. Savollarni qayta ishlatish va tahlil ochish cheklovlari saqlansin.
- [ ] Bankdan savol tanlashda ham, fayldan import qo‘shilganda ham bir xil tekshiruvlardan foydalanish. Hozirgi chegara bir savolga 2–6 variant, bir testga 100 tagacha savol. Ko‘p javobli savolda faqat to‘liq mos tanlov ball beradi.

Tayanch — `worker/questions.ts`, `worker/questionUsage.ts`, `worker/questionLookup.ts`, `QuestionBank.tsx`, `DraftQuestions.tsx`.

### 7 — Katta ro‘yxatlar va bepul tarifdagi sarf

- [ ] Administrator ro‘yxati hozir barcha profillarni oladi, Auth holatini 100 tadan tekshiradi. Foydalanuvchilarni serverda qidirish va sahifalashni baholash. Tiklash so‘rovlari ko‘zdan qochmasin, noto‘g‘ri akkauntga amal bajarilmasin.
- [ ] O‘qituvchining joriy testlari va guruhlari, o‘quvchining ko‘p guruhli paneli uchun so‘rovlar, hujjatlar va javob hajmini o‘lchash. Arxiv, natija va tarixdagi mavjud sahifalashdan foydalanish. O‘lchov bo‘yicha eng qimmat joyni birinchi tuzatish.
- [ ] Bir vaqtda test boshlash, javob saqlash va yakunlashni 30 va 100 o‘quvchilik sinovlarda tekshirish. Kechikish, xato, qayta urinishlar, baholash navbatining eng eski ishi va o‘qish/yozish sonini qayd etish. Bepul tarifga sig‘ish xulosasini haqiqiy sarfga tayash.

### 8 — Ishonchlilik va sinov muhiti

- [ ] Alohida sinov muhitida Firebase Auth, Firestore qoidalari va indekslari, Worker sozlamalari, so‘rov cheklovlari hamda rejalashtirilgan baholashni tekshirish. Repozitoriydagi sozlama bilan xizmatda amalda ishlayotgan sozlamani solishtirish.
- [ ] Administrator, o‘qituvchi va o‘quvchi bilan to‘liq brauzer sinovi. Bloklash, parol tiklash, qurilma almashtirish, uzilish, oxirgi javob, qayta baholash va tahlilni tekshirish. Boshqa foydalanuvchining javoblari va yopiq kalit ko‘rinmasin.
- [ ] Navbat to‘xtashi, bahoni tekshirishga qoldirish va qisman uzilishlarni aniqlash tartibini sinash. Jurnalga maxfiy ma’lumot chiqmasin. Zaxiradan tiklash va oldingi ishlaydigan versiyaga qaytishni sinov ma’lumotlarida tekshirish.

### 9 — Interfeys va qulaylik

- [ ] Avval uch rol uchun ekranlar va asosiy harakatlar ketma-ketligini chizish. O‘qituvchida testlar, guruhlar va savollarni ajratish. Xavfli amal oldidan oqibatini ko‘rsatish.
- [ ] O‘quvchi telefonda test shartlarini, qolgan vaqtni, saqlanmagan javoblarni va natija nega kutilayotganini aniq ko‘rsin. Klaviatura, kichik ekran, sekin aloqa, bo‘sh ro‘yxat va xato holatlarini sinash.
- [ ] `src/App.tsx` da rollar sahifalari hozir birga import qilinadi. Sahifalarni kerak bo‘lganda yuklash orqali boshlang‘ich hajmni kamaytirishni o‘lchash. Test davomida yangi versiya chiqsa, o‘quvchi javoblari saqlansin.

### 10 — Kichik sinf bilan sinov va chiqarish

- [ ] Bitta o‘qituvchi va kichik sinf bilan ro‘yxatdan o‘tishdan e’lon qilingan bahogacha to‘liq jarayonni o‘tkazish. O‘qituvchi hisoboti, o‘quvchi natijasi va qo‘lda tekshirilgan namunaviy baholar mos kelsin.
- [ ] Javob yo‘qolishi, noto‘g‘ri baho, begona ma’lumot ko‘rinishi yoki ruxsatsiz kirish aniqlansa, kengaytirishdan avval sababini tuzatish va takrorlanishini tekshiradigan test qo‘shish.
- [ ] Sinovdan o‘tgan versiya, kuzatilgan xarajat, ma’lum cheklov va qaytish tartibini qayd etish. Natijaga qarab foydalanuvchilar sonini bosqichma-bosqich oshirish.

## Keyinga qoldirilgan imkoniyatlar

| Imkoniyat | Ish boshlanganda saqlanadigan kelishuv yoki hal qilinadigan savol |
|---|---|
| Fayldan savol yuklash | Avval matn va `.txt`, keyin `.docx`. Qator boshidagi `?` savol, `=` to‘g‘ri, `#` noto‘g‘ri variant. 2–6 variant, bir nechta `=` bo‘lsa ko‘p javobli. Namuna va oldindan ko‘rish. Xato bo‘lsa qator raqamini ko‘rsatish va hech narsani saqlamaslik. |
| Testni boshqa guruhga nusxalash | Yangi qoralama yaratish. Eski urinish, natija va ruxsatlar ko‘chmasin. Ochiq tahlil bilan kesishishni tekshirish. |
| Butun guruhga vaqt qo‘shish | Qaysi urinishlar ta’sirlanishi, shaxsiy vaqt va takroriy tasdiq qoidalarini oldindan kelishish. |
| Guruhni arxivlash yoki o‘chirish | Faol test, kod, ariza, a’zolik, baho va tarix taqdirini avval belgilash. Amaldagi test arxivi guruh arxividan alohida. |
| Statistika | Bir nechta urinish, chiqarilgan o‘quvchi, qatnashmaganlar va qayta baholangan natija qanday sanalishini kelishish. |
| Obuna | Sinovdagi sarf va ehtiyojga qarab muddat, qo‘lda to‘lov hamda faol test paytida obuna tugashi qoidalarini belgilash. Narx tasdiqlanmagan. |

## Bajarilgan ishlar va saqlanadigan qoidalar

| Bosqich | Amal qiladigan mantiq |
|---|---|
| 1.1–1.4 | Faqat nom bilan qoralama yaratish, bankdagi o‘zgarishni ko‘rib tasdiqlash, savol va variant tartibini alohida boshqarish, qat’iy yopilish yoki to‘liq davomiylik. |
| 1.5.1–1.5.4 | Natija darhol, kirish yopilgach, barcha urinishlar baholangach yoki qo‘lda e’lon qilinadi. Avtomatik baholash, kalitni tasdiqlash va uzilishdan davom etadigan qayta baholash. |
| 1.5.5–1.5.7 | Urinish ID si, kechikkan birinchi urinish va qayta urinish ruxsatlari, eng yuqori yoki oxirgi ball, tarix, tahlil va natija o‘zgarishi xabarlari. Yangi yashirin ball eski ochiq bahoni yashirmasin. |
| 2.1–2.4 | Parallel qoralamalar, bank va kalit yaxlitligi, e’lon oldidan yakuniy tekshiruv, test holatlari. E’lon qilingan test mustaqil nusxadan foydalanadi. |
| 2.5–2.10 | Kirishni yopish va faol ishni yakunlash alohida. Bekor qilish, muddat, qayta ochish, bir xil nomlar, test arxivi va jadval tarixi boshqariladi. E’lon qilingan test o‘chirib yuborilmaydi. |
| 3.1–3.6 | A’zolik va vaqt bo‘yicha yangilanish, shartlarni oldindan ko‘rish, takroriy boshlash, bitta faol oyna va qurilmalar o‘rtasida boshqaruvni topshirish. |
| 3.7–3.13 | Tasdiqlanmagan javoblarni saqlash va tiklash, aloqa uzilishi, javobsiz savollar, qo‘lda va avtomatik yakunlash, oynadan chiqish hisobi, eski oynalarni cheklash. Muddatni server belgilaydi. |
| 4.1–4.4 | Akkaunt yaratish, uzilgan ro‘yxatdan o‘tishni tiklash, kirish, sessiya, bloklash va faol urinishlarga kirishni tekshirish. |
| 4.5–4.9 | O‘qituvchi tiklashni so‘raydi, administrator bir martalik kod beradi. Shaxsiy parol, profil yaxlitligi, akkaunt amallari tarixi va yakuniy tekshiruv. |
| 5.1 · `e4617b4` | Guruh yaratish tasdig‘i yo‘qolsa, bir so‘rov bilan ikkinchi guruh yaratilmaydi. |
| 5.2 · `48faf0b` | Kodni almashtirish, eskisini muomaladan chiqarish va yozilish holati boshqaruv versiyasi bilan tekshiriladi. |
| 5.3 · `f589a21` | Ariza, profil va guruh indeksi birga yoziladi. Parallel va takroriy arizalar bo‘yicha qolgan chekka holatlar 5.7 da. |
| 5.4 · `75cd77c` | Tasdiqlash, rad etish va chiqarish alohida. Qaror va tarix bir tranzaksiyada. Eski oynadan yangi arizani o‘zgartirib bo‘lmaydi. |
| 5.5 · `31e1ff3` | Shu guruhda test yoki oxirgi javoblar saqlanishi davom etsa, chiqarish kutiladi. Chiqarilganda foydalanilmagan ruxsatlar bekor qilinadi, natijalar saqlanadi. |
| 5.6 · `97e7714` | Yangi tasdiq yangi a’zolik davrini boshlaydi. Eski ruxsat, boshlash tasdig‘i va faol ish yangi davrga o‘tmaydi. Avvalgi baholar va urinishlar soni saqlanadi. |

**Muhim qoidalar.** Bo‘sh javob 0 ball. Ma’lumot yoki kalit mos kelmasa, baho tekshiruvga qoladi. Ballni e’lon qilish va javoblar tahlilini ochish alohida qarorlar. Tahlil yopiq, faqat xatolar yoki to‘liq bo‘lishi mumkin. Tahlil ochilgach testni qayta ochish va yangi ruxsat berish cheklanadi. Oynadan chiqish sanaladi, avtomatik jazo qo‘llanmaydi.

## Hujjatni dolzarb saqlash

1. Ish boshida `git status -sb`, `git log -1 --oneline` va tegishli kodni tekshirish. Muammo tuzatilgan bo‘lsa, qayta yozish o‘rniga sinov bilan tasdiqlash. Noma’lum bosqich nomini taxmin qilmaslik.
2. Bitta kelishilgan bosqichni tugatib, tegishli va umumiy sinovlarni bajarish. Takrorlangan kodni shu vazifa doirasida, xatti-harakatni sinov bilan saqlagan holda soddalashtirish. Kod o‘zgarganda `npm test`, `npm run lint`, `npm run build` va `git diff --check` natijalarini tekshirish.
3. Shu faylda navbatdagi ishni va tugagan bandni yangilash. Bajarilgan bo‘limni qisqa saqlash, batafsil o‘zgarishlarni Git tarixida qoldirish. Kod, test va reja yangilanishini bosqichning alohida commitiga kiritish. Push alohida kelishiladi.

**Dastlabki tekshiruv.** `97e7714` da 43 ta test fayli, 1 002 ta avtomatik test o‘tdi. ESLint hamda ilova, Vite sozlamalari va Worker uchun TypeScript tekshiruvi o‘tdi. Jadvaldagi qo‘shimcha ssenariylar xotirada alohida tekshirildi, doimiy testlarga hali qo‘shilmagan. Haqiqiy Firebase, Cloudflare va katta sinfdagi sinovlar ochiq qolmoqda.
