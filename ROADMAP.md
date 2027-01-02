# Quiz · Ishga tushirish yo‘l xaritasi

> **Hozirgi holat — ichki sinovga tayyor.** 1–6-bosqichlar bo‘yicha mahalliy tekshiruv yakunlandi. Sinf ulashdan oldin [ishga tushirish shartlarini](#chiqarish) alohida Firebase va Cloudflare muhitida tekshirish kerak.
>
> **Navbatdagi ish — [7.1–7.3 · Uch rol vakolatlari](#tayyorlash).** Administrator, ikki o‘qituvchi va ikki o‘quvchi uchun ruxsat etilgan va rad etilishi kerak bo‘lgan amallarni solishtiramiz.

[Holat va dalillar](#holat) · [Saqlanadigan qoidalar](#asos) · [Guruhlar](#guruhlar) · [Savollar banki](#bank) · [Ishga tayyorlash](#tayyorlash) · [Chiqarish qarori](#chiqarish) · [Keyingi imkoniyatlar](#keyin) · [Yangilash tartibi](#yangilash)

## Ish tartibi

| Navbat | Ish | Qachon keyingisiga o‘tamiz |
|---|---|---|
| 1 | **7** · Vakolatlar va ma’lumotlarni himoyalash | Uch rol uchun server va Firestore ruxsatlari alohida sinov muhitida tekshirilgan. |
| 2 | **8–10** · Tiklanish, sig‘im va kod sifati | Alohida sinov muhitida tiklash, yuklama va yangilanish mezonlari bajarilgan. Avtomatik tekshiruvni imkon qadar erta yoqamiz. |
| 3 | **11** · Qurilmalar va kichik sinf | Birinchi sinfdagi dalillarga qarab ko‘lamni oshirish yoki to‘xtash haqida qaror qilamiz. |
| 4 | **12–13** · Qo‘shimcha imkoniyatlar, [yangi nom, logo va sahifalar](#dizayn) | Ustuvorlikni sinfdagi ehtiyoj belgilaydi. Testni bajarishga xalaqit beradigan qulaylik muammolari 11 da hal qilinadi. |

Bosqich raqami vazifani bildiradi. Bajarish navbati muammoning ta’siriga qarab o‘zgarishi mumkin. **Kodda bor** — mavjud qoidani saqlaymiz. **Xato** — mahalliy sinovda takrorlandi. **Tekshirish** — dalil yetishmaydi. **Qaror** — mahsulot qoidasini avval kelishamiz.

<a id="holat"></a>
## Tekshiruv natijalari va chegaralari

**So‘nggi keng tekshiruv — `43e6f39` asosida, shu commitdagi tuzatishlar bilan.** Dastlab 1 073 ta sinov o‘tdi. Qo‘shimcha sinovlarda to‘rtta muammo takrorlandi va tuzatildi. Jadval yakuniy mahalliy holatni ko‘rsatadi.

| Tekshiruv | Natija | Chegarasi |
|---|---|---|
| Tarkib va bog‘lanishlar | 193 fayl, jumladan 127 ta dastur TS/TSX fayli. [React](src/main.tsx) va [Worker](worker/index.ts) orqali barcha dastur modullariga yo‘l bor. Ikki tur faqat o‘z moduli ichida qoldirildi, takroriy hujjat turlari olib tashlandi. | Statik tahlil barcha fayllarni qamradi. Qo‘lda kod ko‘rigi foydalanuvchi amallari va xato yo‘llariga qaratildi. |
| Avtomatik sinov | Node 24.16.0 bilan 49 faylda **1 088 ta sinov o‘tdi**, 0 xato, 0 o‘tkazib yuborildi. Qamrovga kirgan 82 faylda qatorlar 99,15%, tarmoqlar 92,62%. | 38 ta `.tsx` va 7 ta `.ts` fayl qamrovdan tashqarida. [Worker orqali sinov](tests/workerFlow.test.mjs) guruh ochishdan bahoni e’lon qilish va tarixgacha boradi. Auth va Firestore mahalliy modelda. |
| Yig‘ish | ESLint, TypeScript, Vite va Worker’ni yuklamasdan yig‘ish o‘tdi. | Asosiy JS 967,07 kB, gzip bilan 294,16 kB. Vite hajm haqida ogohlantirdi. 9.12 da rollar bo‘yicha yuklashni o‘lchaymiz. |
| Mahalliy brauzer | Uchala panel ochildi. Javobsiz savol haqida ogohlantirish chiqdi. Tanlov saqlandi. Ikkinchi oynadan davom ettirish to‘xtatildi. O‘quvchi va o‘qituvchida **1/1**. Ko‘rinmas mavzu rad etildi, tuzatilgach bitta savol yaratildi. | React ekranlari va Worker mahalliy sinov akkauntlari bilan ishladi. Haqiqiy kirish, mobil fon rejimi va ikki qurilma sinovi qoladi. |
| Aralash yakunlash | 30 va 100 ta bir savolli urinishdan 65 tasini o‘quvchilar topshirdi, 65 tasini navbat yakunladi. **130/130** baho mos keldi. 44 ta bo‘sh javob 0 ball oldi. | `afterAll` rejimi, vaqt boshqarildi. Haqiqiy tarmoq sig‘imi o‘lchanmadi. |
| 100 ta savol | Eskirgan qoralama to‘xtatildi. Tasdiqlab e’lon qilingach, savolni bankdan o‘chirish nusxaga ta’sir qilmadi. Kalit tuzatilgach 100 ball 99 ga tushdi. Tarixda 99 ball, tahlilda 100 savol. | [6.9 da avtomatik sinovga kiritildi](tests/bankLifecycle.test.mjs). |

**Tekshiruvda tuzatilgan holatlar**

- [Tahlilni ochish](tests/analysis.test.mjs) paytida ruxsatlar chala o‘qilsa, server tahlilni yopiq saqlaydi. Yangi ruxsat mavjud bo‘lsa eski tasdiq bilan javoblar ochilmaydi. `runQuery` javoblari uchun [umumiy tekshiruv](worker/groups.ts) ishlatiladi.
- [Oxirgi javob](tests/attemptRequests.test.mjs) uchun `408` yoki tanlov versiyasini tasdiqlamaydigan `200` kelsa, muddat ichida ayni tanlovni qayta yuborish imkoniyati saqlanadi.
- [Google xizmat tokeni](tests/google.test.mjs) bo‘sh bo‘lsa saqlanmaydi. Amal muddati, xatodan keyin tiklanish va bitta HTTP so‘rovidagi parallel o‘qishlar vaqtinchalik kalit bilan tekshirildi.
- [6.2](#bank) da savol mavzusi, matni va variantlarini saqlash va nashr qilish tekshiruvi birlashtirildi.

### Ro‘yxatlarni ochishdagi o‘qishlar

Avvalgi o‘lchovlarda mahalliy model qaytargan hujjatlar sanalgan. Bo‘sh so‘rovlar, indekslar, Auth va tarmoq sarfi alohida o‘lchanadi. Bu sonlardan tarif narxini bevosita chiqarib bo‘lmaydi.

| Amal | Kuzatuv | Qaysi qarorga ta’sir qiladi |
|---|---|---|
| O‘qituvchi paneli, 10 guruh, har birida 100 a’zo | 5.6 da a’zolar ro‘yxatlari uchun **2 010** hujjat. 5.7 da panel ochilganda **0**, bitta guruhning birinchi sahifasiga **51** hujjat. | 9.4 da katta guruhlar va eski formatdagi yozuvlar bilan xizmatdagi sarfni o‘lchash. |
| O‘quvchida 10 tasdiqlangan guruh, test yo‘q | Dastlab 21 hujjat va 10 ta test qidiruvi. O‘zgarishsiz qayta tekshiruvda 21 hujjat, 0 ta test qidiruvi. | 5.7 da ham shu natija olindi. 9.6 da takroriy o‘qishlarni o‘lchash. |
| 1 000 va 10 000 savolli bankni ochish | Filtrsiz birinchi sahifada 16 ta savol va 15 ta kalit olindi. Avval 1 000 savolga 2 000 hujjat kerak edi. | Tarix, vaqt kesimi, tanlangan savollar va indeks qamrovi xarajatini 8–9 da haqiqiy muhitda o‘lchash. |
| 100 o‘quvchi, har birida 5 urinish, eng yuqori ball | Birinchi 25 o‘quvchi uchun **352** hujjat, qolgan uch sahifaga **531**. Jami 100 ta turli o‘quvchi. | 9.7 da birinchi sahifaga butun guruhdan olinadigan a’zolik va urinishlar sarfini ajratish. |

Brauzerdagi sinovlar va qo‘shimcha o‘lchovlar doimiy testlar soniga kirmaydi. Haqiqiy Firebase va Cloudflare sozlamalari, zaxira, tarif va qurilmalar bo‘yicha tasdiq hali yo‘q.

<a id="asos"></a>
## 1–5.6 · Kodda bor va saqlanishi kerak

| Bosqich | Amaldagi qoida | Qayta tekshirish uchun tayanch |
|---|---|---|
| 1.1–1.4 | Nom bilan qoralama saqlash, bankdagi o‘zgarishni tasdiqlash, savol va variantni alohida aralashtirish, qat’iy muddat yoki to‘liq vaqt. | [Qoralamalar](tests/drafts.test.mjs), [vaqt](tests/timing.test.mjs) |
| 1.5.1–1.5.4 | Natija darhol, kirish yopilgach, barchasi baholangach yoki qo‘lda e’lon qilinadi. Bo‘sh javob 0 ball. Kalit yoki urinish ma’lumoti mos kelmasa, baho tekshiruvga qoladi. Sog‘lom urinishlar baholanadi. | [Baho yaxlitligi](tests/gradeIntegrity.test.mjs), [qayta baholash](tests/regrading.test.mjs) |
| 1.5.5–1.5.7 | Kechikkan birinchi urinish va qayta urinish farqlanadi. Yakuniy baho e’lon qilingan eng yuqori yoki oxirgi ballga tayanadi. Yashirin natija eski ochiq ballni berkitmaydi. Tahlil va ball alohida ochiladi. Natija o‘zgarishi va uni o‘quvchi ko‘rgani qayd etiladi. Tahlil ochilgach yangi ruxsat va qayta ochish cheklanadi. | [Yakuniy ball](tests/finalScore.test.mjs), [tarix](tests/resultHistory.test.mjs), [tahlil](tests/analysis.test.mjs) |
| 2.1–2.4 | Qoralama versiyasi, guruh, savol va kalit e’lon oldidan tekshiriladi. E’lon qilingan test mustaqil nusxaga ega. | [E’lon qilish](tests/publication.test.mjs) |
| 2.5–2.10 | Yangi kirishni yopish va faol urinishni tugatish alohida. Bekor qilish, qayta ochish, jadval tarixi, bir xil nomlar va test arxivi hisobga olingan. E’lon qilingan test o‘chirib yuborilmaydi. | [Yopish](tests/closure.test.mjs), [jadval](tests/schedule.test.mjs), [arxiv](tests/testArchive.test.mjs) |
| 3.1–3.6 | Tasdiq va vaqt bo‘yicha ro‘yxat yangilanadi. 5.7 dan boshlab bitta guruh testlari yuklanmasa, boshqalari yangilanishda davom etadi. Shartlar oldindan ko‘rinadi. Takroriy boshlash, boshqa oyna va qurilma almashishi tekshiriladi. | [Boshlash](tests/studentEntry.test.mjs), [qurilma](tests/deviceTransfer.test.mjs) |
| 3.7–3.13 | Brauzerda qolgan tasdiqlanmagan javoblarni tiklash mexanizmi bor. Server saqlagan javoblar baholanadi. Muddat, oxirgi javob, topshirishdagi to‘qnashuv va eski oyna nazorat qilinadi. Oynadan chiqishlar hisoblanadi, ball avtomatik kamaymaydi. | [Javoblar](tests/pendingAnswers.test.mjs), [saqlash](tests/answerSync.test.mjs), [oynalar](tests/testWindow.test.mjs) |
| 4.1–4.4 | Akkaunt yaratish, ro‘yxatdan o‘tishni davom ettirish, kirish, uzilgan sessiya va bloklangan akkauntning faol testga kirishi boshqariladi. | [Akkaunt](tests/accountFlow.test.mjs), [bloklash](tests/blocking.test.mjs) |
| 4.5–4.9 | O‘qituvchi tiklashni so‘raydi, administrator bir martalik kod beradi. Shaxsiy parol, profil, sessiya va amallar tarixi birga tekshiriladi. | [Tiklash](tests/passwordReset.test.mjs), [profil](tests/profiles.test.mjs), [sessiya](tests/session.test.mjs) |
| 5.1–5.2 | Bitta yaratish so‘rovi bitta guruhga bog‘lanadi. Eskirgan boshqaruv versiyasi va almashtirilgan kod yangi yozilishga yo‘l bermaydi. | [Guruhlar](worker/groups.ts) · `e4617b4`, `48faf0b` |
| 5.3–5.4 | Ariza va profil indeksi birga yoziladi. Tasdiq, rad etish va chiqarish tarixga tushadi. Eski qaror yangi arizaga qo‘llanmaydi. 5.7 dan boshlab bitta ariza uchun tasdiqlangan barcha so‘rov raqamlari shu arizaga bog‘lanadi. | [Arizalar sinovi](tests/enrollment.test.mjs) · `f589a21`, `75cd77c` |
| 5.5–5.6 | Shu guruhdagi faol ish va oxirgi javoblar saqlanishi tugamaguncha chiqarish kutiladi. Qayta tasdiqlash yangi a’zolik davrini boshlaydi. Avvalgi baholar va urinishlar soni saqlanadi. Eski ruxsat va boshlash tasdig‘i ko‘chmaydi. | [A’zolik](worker/members.ts), [ruxsatlar](tests/permissions.test.mjs) · `31e1ff3`, `97e7714` |

<a id="guruhlar"></a>
## 5.7 · Bir nechta guruh bilan ishlash

**Mahalliy sinovdan o‘tdi.** 15 ta sinov qo‘shildi. Jami **1 017 ta test o‘tdi**, xato va o‘tkazib yuborilgan sinov yo‘q. ESLint, TypeScript, Vite va Worker’ni yuklamasdan yig‘ish o‘tdi. Vite asosiy JS hajmi haqida ogohlantirdi (962,83 kB, gzip bilan 292,59 kB). Hajmni kamaytirish 9.12 da.

| Qaysi muammo tuzatildi | Saqlanadigan qoida va tekshiruv |
|---|---|
| Ikki oynadagi eski ariza | [Server](worker/studentGroups.ts) bir ariza uchun tasdiqlangan ikkala so‘rov raqamini ham saqlaydi. [Rad etish va chiqarishdan so‘ng](tests/enrollment.test.mjs) ikkala takror ham `409` oldi. Yangi murojaat bilan ariza berish mumkin. |
| Bir profilga parallel yozilish | Versiya to‘qnashsa, server cheklangan marta qayta urinadi. [8 guruhga bir vaqtda yozilganda](tests/enrollment.test.mjs) profilda 8 xil guruh va har birida bittadan a’zolik saqlandi. |
| Bitta guruhdagi uzilish | [Test yoki urinish o‘qilmasa](worker/studentTests.ts), ishlayotgan guruhlarning testlari va muddatlari ko‘rinadi. [Panel](src/features/student/StudentPage.tsx) qaysi guruhda xato bo‘lganini ko‘rsatadi. [Uzoq uzilishda ham](tests/studentDashboard.test.mjs) qolgan guruhlar yangilanadi. |
| Boshqa guruhdagi ruxsat | [Urinish va ruxsatlar](worker/groupActivity.ts) guruh bo‘yicha tekshiriladi. [Sinovda](tests/permissions.test.mjs) B dagi ruxsatni bekor qilish A dan chiqarishga to‘sqinlik qilmadi. A dagi faol urinish himoyasi saqlandi. |
| Barcha a’zolarni oldindan yuklash | [Ro‘yxat](src/features/teacher/GroupMembers.tsx) ochilganda 25 tadan yuklanadi. Kutilayotgan arizalar oldinda. [100 a’zo](tests/profiles.test.mjs) 4 sahifada takrorsiz ko‘rindi. Qarordan keyin ro‘yxat birinchi sahifadan yangilanadi. |

**Brauzer va sarf.** 10 guruhli panel ochilganda a’zolar ro‘yxati uchun so‘rov ketmadi. 1 va 10 guruhli sinovda birinchi sahifa va uni yangilash har safar 51 ta hujjat oldi (1 guruh, 25 a’zolik, 25 profil). Faol urinishi va ruxsati bo‘lmagan o‘quvchini yangi guruhdan chiqarishda 4 ta hujjat o‘qildi, 2 ta so‘rov bo‘sh qaytdi va 3 ta yozuv o‘zgardi. O‘quvchi panelida bir xil nomli ikki guruhdan biri tiklangach, ikkala test avtomatik ko‘rindi.

**Chegara.** Eski guruhda [a’zolik qarori](worker/members.ts) uchun shu guruhning e’lon qilingan testlari ham o‘qiladi. Eski ma’lumotlar ko‘chirilmadi. Avvalgi versiya umuman saqlamagan ikkinchi so‘rov raqamini ortga qarab aniqlab bo‘lmaydi. 7.4 da haqiqiy indekslarni, 8.6–8.7 da eski yozuvlar bilan versiya almashishini, 9.4 da sarfni tekshiramiz.

<a id="guruh-nomi"></a>
### 5.8 · Guruh ma’lumotlari va ko‘rinadigan nomlar

**Bajarildi.** 8 ta yangi sinov qo‘shildi. Jami **1 034 ta test o‘tdi**, xato va o‘tkazib yuborilgan sinov yo‘q. ESLint, TypeScript, Vite va Worker’ni yuklamasdan yig‘ish o‘tdi. Asosiy JS hajmi bo‘yicha ogohlantirish saqlanmoqda (965,37 kB, gzip bilan 293,57 kB). Brauzerda Firebase va Firestore mahalliy model bilan almashtirildi.

**Mahalliy tekshiruv.** Ikki brauzer oynasida birinchi tahrirning javobi uzildi. Takroriy so‘rov o‘sha tahrirni tasdiqladi. Eski oynaga `409` qaytdi, kiritilgan matn saqlandi. Qayta tekshirib saqlangach ikkala oynada ham ayni guruh ID’si va kodi qoldi.

| Band | Saqlanadigan qoida | Sinov |
|---|---|---|
| **5.8 · Nom almashtirish** | Faqat egasi joriy boshqaruv versiyasi bilan nomni o‘zgartiradi. Kod, yozilish holati, a’zolar, jadval va avvalgi baholar saqlanadi. | [Parallel amallar](tests/enrollment.test.mjs), [hisobot va qoralama](tests/profiles.test.mjs) |
| **Ro‘yxat va tarix** | O‘quvchi paneli keyingi tekshiruvda yangi nomni testlarda ham ko‘rsatadi. Savol tarixi bank yuklangan paytdagi nomga tayanadi. Bank yangilangach joriy nom chiqadi. Nomlar uchun alohida tarix yaratilmaydi. | [Faol urinish](tests/studentDashboard.test.mjs), [guruh ID’si](tests/testIdentity.test.mjs) |
| **Nom va sarlavha** | [Umumiy qoida](src/shared/identity.ts) faqat ko‘rinmas belgilarni rad etadi. Eski yozuvlar ommaviy o‘zgartirilmaydi. Nom va sarlavhani tuzatish mumkin. Tekshiruv e’lon oldidan ham takrorlanadi. | [Qoralama](tests/drafts.test.mjs), [e’lon](tests/publication.test.mjs) |
| **Profil** | Yangi o‘qituvchi va o‘quvchining ismi ko‘rinishi kerak. Eski profilda ism yaroqsiz bo‘lsa, shaxsni tasdiqlashga asos bo‘lmaydi. Faol test va oldingi baho saqlanadi. | [Akkaunt](tests/accounts.test.mjs), [sessiya](tests/session.test.mjs), [a’zolik](tests/profiles.test.mjs) |

<a id="guruh-arxivi"></a>
### 5.9–5.11 · Guruhning keyingi holatlari

| Band | Hozir | Qabul mezoni yoki kerakli qaror |
|---|---|---|
| **5.9 · Arxiv** | Mahalliy sinovdan o‘tdi. Kutilayotgan ariza, ochiq yoki rejalangan test, faol urinish yoki amaldagi ruxsat arxivlashni to‘xtatadi. | Guruh egasi arxivlaganda eski kod bekor bo‘ladi. A’zolik, qoralamalar, baholar va tarix saqlanadi. Arxivda yangi test e’loni, jadval, a’zolik va ruxsat berish yopiq. Tiklanganda guruh ID si saqlanadi, yangi kod bilan yozilishni o‘qituvchi alohida ochadi. |
| **5.10 · O‘chirish** | Mahalliy sinovdan o‘tdi. Faqat egasi arxivdagi bo‘sh guruhni alohida tasdiq bilan o‘chiradi. Eski formatda faoliyatni ishonchli tekshirib bo‘lmasa, guruh arxivda qoladi. | A’zo, ariza, qaror tarixi, profil bog‘lanishi, qoralama, test, jadval izi, urinish yoki ruxsat bo‘lsa o‘chirish bloklanadi. Guruh tiklanmaydi. Kod qayta ishlatilmaydi. Eski yaratish so‘rovi guruhni qayta ochmaydi. |
| **5.11 · Yakuniy sinov** | [5.1–5.10 birgalikda tekshirildi](tests/groupLifecycle.test.mjs). Ikki o‘qituvchi, bir xil nomli guruhlar va testlar, bitta o‘quvchi. | Chiqarish va qayta tasdiqlash eski ballni saqlaydi. Eski ruxsat ishlamaydi, boshqa guruhdagi ruxsat amal qiladi. Uzilishda sog‘lom guruh ko‘rinadi. Tarixli guruh saqlanadi, bo‘sh nusxa alohida o‘chiriladi. |

**5.9 tekshiruvi.** [12 ta sinov](tests/groupArchive.test.mjs) parallel ariza va ruxsat, eski oyna, uzilish, 31 ta testli guruh va baholarni qamraydi. Brauzerda birinchi tasdiq yo‘qolganda qayta so‘rash, qoralama e’lonini cheklash va tiklash tekshirildi. [Ruxsat berish](tests/questionUsage.test.mjs) va yangi urinish uchun tegishli guruh bitta qo‘shimcha hujjat sifatida o‘qiladi. Haqiqiy Firestore’da arxiv so‘rovlari, indekslar va bir vaqtdagi yozuvlarni tekshirish qoladi.

**5.10 tekshiruvi.** [18 ta sinov](tests/groupDeletion.test.mjs) va [qoralama sinovlari](tests/drafts.test.mjs) kechikkan ariza, qoralama, parallel tiklash va uzilgan tasdiqni qamraydi. Brauzerda bekor qilish, qoralamali guruhni saqlash va bo‘sh guruhni o‘chirish tekshirildi. Yaratish tasdig‘i va bekor qilingan koddagi amal tasdig‘i saqlanadi. Bog‘lanishlar faqat o‘chirishda har bir to‘plamdan ko‘pi bilan bitta hujjat manzili orqali tekshiriladi. Haqiqiy Firestore’da parallel yozuvlar va o‘qish sarfini tekshirish qoladi.

**5.11 da tuzatilgan holatlar.** [A’zolik qarori](worker/members.ts) kech saqlangan jadvalni taymer bilan bir xil hisoblaydi. Qisqartirish kuchga kirmagan bo‘lsa, avvalgi muddat va oxirgi javoblar uchun kutish vaqti saqlanadi. [So‘rov javobi](worker/groups.ts) bo‘sh ro‘yxatni tasdiqlamasa, arxivlash, o‘chirish va a’zolik amallari to‘xtaydi. [O‘qituvchi panelida](src/features/teacher/TeacherPage.tsx) boshqa oynada arxivlangan guruhning nom tahriri arxivni to‘sib qo‘ymaydi.

**5.11 tekshiruvi.** 9 ta yangi sinov bilan jami 1 073 ta sinov o‘tdi. ESLint, TypeScript, Vite va Worker’ni joylamasdan yig‘ish o‘tdi. Asosiy JS hajmi haqidagi ogohlantirish saqlanmoqda. Ikki brauzer oynasida eski tahrir rad etildi, guruh tiklangach matn saqlanib qoldi va yangi holatni tasdiqlash talab qilindi. Firebase va Firestore o‘rnida mahalliy model ishlatildi. Haqiqiy indekslar, parallel yozuvlar va sarf 7–9 bosqichlarda tekshiriladi.

<a id="bank"></a>
## 6 · Savollar banki

**6.9 mahalliy sinovdan o‘tdi.** 1 143 ta sinov o‘tdi, xato va o‘tkazib yuborilgan sinov yo‘q. ESLint, TypeScript, Vite va Worker’ni yuklamasdan yig‘ish o‘tdi. Asosiy JS hajmi bo‘yicha ogohlantirish saqlanmoqda (982,62 kB, gzip bilan 299,13 kB).

**[Yakuniy tekshiruv](tests/bankLifecycle.test.mjs).** 1 va 100 savolli testlarda takroriy yaratish, sahifalash, indeks tayyorlash, eskirgan tahrir va qayta tasdiq tekshirildi. 100 savolli qoralamada o‘chirilgan 51-savol almashtirildi, tartib saqlandi. Faol urinishda bankdan o‘chirish nashr nusxasini o‘zgartirmadi. Kalit tuzatilgach avvalgi ball hisoblash tugaguncha ko‘rindi. So‘ng 1 → 0 va 100 → 99 o‘zgarishlari natija, tarix va tahlilda mos keldi.

**Tuzatilgan holatlar.** Bank, qoralama va nashr endi [bitta tekshiruv](worker/questions.ts) bilan eski savolning yaroqliligini aniqlaydi. Xato savol tahrir uchun ochiq qoladi. [Tarix](tests/questionUsage.test.mjs) chala javobda qayta urinadi. Chrome’da mahalliy javoblar bilan qidiruvdan keyin yolg‘on saqlash ogohlantirishi chiqmasligi va kechikkan javob o‘chirilgan qatorni qaytarmasligi tekshirildi. Haqiqiy tarmoq va Firestore bilan takrorlash 8–9 da qoladi.

**Tarix va indeks.** [Mahalliy sinovda](tests/questionUsage.test.mjs) bitta mazmun kaliti yo‘qolganda ham ochilgan tahlil aniqlandi. 100 savolli nashrda mazmun bo‘yicha 7 ta qidiruv so‘rovi oxirgi savolga tegishli 1 ta testni qaytardi. Bu faqat qidiruv o‘lchovi. Eski indekslarda kengroq o‘qish ishlaydi. Yangilashdan keyin bankdagi «Eski testlar indeksini tayyorlash» orqali indeksni tiklash va o‘tkazib yuborilgan yozuvlarni tekshirish kerak. Yangi indeksda bir juft kalitning ikkalasi ham yo‘qolib, versiya belgisi saqlansa, tor qidiruv yozuvni o‘tkazib yuborishi mumkin. 8–9 da to‘liq tekshiruv bilan solishtirish va haqiqiy sarfni o‘lchash kerak.

**Nusxalar.** [Solishtirish qoidasi](src/shared/questionCopies.ts) 210 ta apostrof, ko‘rinmas belgi va variant tartibi kombinatsiyasida tekshirildi. Brauzerda zid kalit haqida ogohlantirishdan tahrirga qaytildi, mos kalitli nusxa tasdiq bilan bir marta yaratildi. Nazorat testi qayta ochilganda rozilik yangidan so‘raldi. [Eski v3 tarixi](tests/questionUsage.test.mjs) v4 indeksini tayyorlashdan oldin ham, keyin ham nashr nusxasi va kalitini o‘zgartirmasdan tekshirildi.

**6.8 · Sahifalash.** [Mahalliy o‘lchovda](tests/bankSearch.test.mjs) 10, 15, 20 va 25 savolli sahifalar uchun savol va kalitlar soni mos ravishda 21, 31, 41 va 51 ta bo‘ldi. Indekslangan test tarixini qidirishga 2, 2, 3 va 4 so‘rov ketdi. 15 talik sahifa tanlandi. Filtrlar birgalikda qo‘llanganda bir so‘rovda 60 tagacha nomzod tekshiriladi. Bo‘sh sahifadan keyin ham davom etish mumkin. Saqlangan savol alohida yangilanadi. Chrome’da mahalliy javoblar bilan sahifalararo tanlov, kechikkan javob, filtr va oxirgi sahifadan qaytish tekshirildi.

**Eski bankni tayyorlash.** [Qidiruv indeksi](worker/bankSearch.ts) yetishmasa, bankda «Qidiruv indeksini tayyorlash» tugmasini bosing. 50 tadan ishlanadi. Indeks tayyor bo‘lguncha qidirish mumkin, yaratish va tahrirni saqlash kutadi. Texnik yozuv avvalgi savol versiyasini saqlaydi. Parallel o‘zgarishda qayta urinish kerak. Birinchi sahifa va yozishda ikkita hisoblash so‘rovi indeks qamrovini tekshiradi. Bu xarajat, indeks hajmi va eski bankni ko‘chirish alohida Firebase muhitida tekshiriladi.

**O‘chirish.** Brauzerda tasdiq uzilgach bitta savol holati tekshirildi. Bank qayta yuklanmadi, saqlanmagan tahrir oynada qoldi. [Faol urinishda](tests/drafts.test.mjs) ikki savol bankdan o‘chirilgach boshqa qurilmada yakuniy baho 2/2 bo‘ldi.

**Parallel tahrir.** Mahalliy brauzerning ikki oynasida bir savol tahrirlandi. Tasdiq uzilgach birinchi tahrir qayta yozmasdan tekshirildi. Ikkinchi oynada matn va farqlar saqlandi, alohida savolga o‘tish tekshirildi. [Faol urinishda](tests/drafts.test.mjs) bankdagi matn va kalit o‘zgargach ham boshqa qurilmada baho nashr qilingan nusxa bo‘yicha hisoblandi. Haqiqiy Firestore bilan parallel sinov 8-bosqichda.

**Kalitni tuzatish.** [Takroriy savollar](tests/publication.test.mjs) bitta test ichida variant matni bo‘yicha birga yangilanadi. O‘qituvchi nusxa raqamlarini va baholarga ta’sirini ko‘rib tasdiqlaydi. Brauzerda tasdiqqacha 2/2 saqlandi. Ikkala kalit B dan A ga o‘zgargach ikkala B javobi ham xato hisoblandi va 0/2 chiqdi. Ko‘rinmas sabab rad etildi.

**Eski testlar.** [Qayta baholashda](tests/regrading.test.mjs) ko‘p javobli savol uchun bitta yoki barcha javoblar alohida tasdiqlanadi. Bitta va ko‘p javobli nusxalar birga uchrasa, tuzatish ko‘p javobli nusxadan boshlanadi. Ikkala turga mos kelmaydigan o‘zgarish to‘xtatiladi. Haqiqiy xizmatda parallel tuzatish va uzilishlar 8-bosqichda tekshiriladi.

**6.2 mahalliy sinovdan o‘tdi.** [Yaratish va tahrirlash](tests/questionCreation.test.mjs) ko‘rinmas belgilar, chegara uzunliklari, ko‘p tilli matn va emoji bilan tekshirildi. [Nashrdan oldin](tests/publication.test.mjs) yaroqsiz eski savol tuzatish uchun bankda qoladi. Avval e’lon qilingan testlar qayta yozilmaydi.

**6.1 mahalliy sinovdan o‘tdi.** [9 ta yangi sinov](tests/questionCreation.test.mjs) qo‘shildi. Jami **1 026 ta test o‘tdi**, xato va o‘tkazib yuborilgan sinov yo‘q. ESLint, TypeScript, Vite va Worker’ni yuklamasdan yig‘ish o‘tdi. Asosiy JS hajmi haqidagi ogohlantirish saqlanmoqda (963,58 kB, gzip bilan 292,80 kB).

**Saqlash qoidasi.** Bir xil so‘rov 6 marta parallel yuborilganda bitta savol va bitta kalit saqlandi. Bir raqam bilan turli matn va kalitlar kelganda faqat bir juftlik yoziladi. Eski so‘rov tahrirni bekor qilmaydi va o‘chirilgan savolni tiklamaydi.

**Brauzer sinovi.** Mahalliy Firestore modelida saqlashdan keyingi javob uzildi. Sahifa yangilanib, kalit o‘zgartirib yuborilganda bankdagi kalit saqlandi. Asl javob bilan qayta yuborilganda bankda 1 ta savol qoldi. Tasdiqdan keyin alohida saqlash 2-savolni yaratdi.

**Chegara.** [Forma](src/features/teacher/QuestionBank.tsx) shu oynada har o‘qituvchi uchun faqat tasdiqlanmagan so‘rov raqamini saqlaydi. Sahifa yangilanganda raqamni tiklash uchun `sessionStorage` kerak. Mustaqil yangi oynadagi saqlash alohida amal bo‘lishi mumkin. Eski sahifa `X-Question-Request` yubormasa, server uni yangilashni so‘raydi. 8.3–8.5 da haqiqiy xizmat bilan takrorlash kerak.

| Band | Hozirgi holat va ishning tugash mezoni |
|---|---|
| **6.1 · Bajarildi** | [Server](worker/questions.ts) o‘qituvchi va so‘rov raqamidan doim bir xil savol ID sini hosil qiladi. Savol va kalit birga yoziladi. Tasdiq noaniq bo‘lsa, ikkala hujjatning egasi va mazmuni tekshiriladi. ID hisoblash tartibi va o‘chirilgan savol belgisi saqlansin. |
| **6.2 · Bajarildi** | [Umumiy qoida](worker/questions.ts) mavzu uchun 60, savol matni uchun 1 000, har bir variant uchun 300 belgi chegarasini tekshiradi. Har maydonda ko‘rinadigan matn bo‘lishi shart. |
| **6.3 · Bajarildi** | [Kalit qoidasi](src/shared/keyPolicy.ts) bo‘yicha bitta javobli savolda aynan bitta, ko‘p javobli savolda kamida ikkita to‘g‘ri variant kerak. Barchasi to‘g‘ri bo‘lsa [bankda](tests/questionCreation.test.mjs) alohida tasdiq so‘raladi va nashrdan oldin savol raqami ko‘rsatiladi. Eski bir javobli ko‘p tanlov savoli yangi nashrga o‘tmaydi. Faqat to‘liq mos tanlovga 1 ball beriladi. |
| **6.4 · Bajarildi** | [Tahrir](src/features/teacher/QuestionBank.tsx) ziddiyatda saqlanadi, almashtirishdan oldin tasdiq so‘raladi. [Server](worker/questions.ts) savol va kalitni bir tranzaksiyada tekshiradi, faqat o‘zgargan hujjatni yozadi. [Qoralama](src/features/teacher/DraftQuestions.tsx) yangilangan hujjatni ko‘rsatadi va qayta tasdiq talab qiladi. |
| **6.5 · Bajarildi** | [Server](worker/questions.ts) parallel o‘chirishda egasi belgisi va kalit yo‘qligini tekshiradi. Chala javobda yozmaydi. [Bank](src/features/teacher/QuestionBank.tsx) oqibatlar haqida ogohlantiradi, tasdiq yo‘qolsa holatni tekshiradi. Qoralamadagi o‘rin va nashr qilingan nusxa saqlanadi. |
| **6.6 · Bajarildi** | [Bank](worker/bankCopies.ts) yaratish va tahrirda topilgan nusxani tasdiqlatadi. [Qoralama](src/features/teacher/DraftQuestions.tsx) takror, zid kalit va taxminiy o‘xshashlikni ajratadi. [Nashr](worker/publication.ts) zid kalitni to‘xtatadi. Nazoratda takroriy ball uchun alohida rozilik kerak. O‘xshash savollar mustaqil baholanadi. |
| **6.7 · Bajarildi** | [Tarix](worker/questionUsage.ts) qoralama, nashr va bekor qilingan testlarni alohida sanaydi. Avvalgi mazmun, ochilgan tahlil va noma’lum versiya ajratildi. [Bank](src/features/teacher/QuestionUsage.tsx) chala tarixni belgilaydi, eskirgan sahifani yangilashni taklif qiladi. Nazorat, mashq, qayta ruxsat va 10 tadan sahifalash tekshirildi. |
| **6.8 · Bajarildi** | [Bank va qoralama](src/features/teacher/BankControls.tsx) so‘z boshidan qidiradi, mavzu va tur bo‘yicha filtrlaydi. [Tanlov](src/features/teacher/useQuestionBank.ts) sahifadan alohida saqlanadi. 100 ta tanlov, versiyalar, sahifadan tashqaridagi nusxa, eski indeks va parallel tahrir tekshirildi. |
| **6.9 · Bajarildi** | [1 va 100 savolli sinovlar](tests/bankLifecycle.test.mjs) bankdagi tahrir, qoralama, nashr nusxasi, urinish, kalit tuzatishi, qayta baholash, tarix va tahlilni birgalikda tekshiradi. |

<a id="tayyorlash"></a>
## 7–10 · Ishga tayyorlash

### 7 · Vakolatlar va ma’lumotlarni himoyalash

| Band | Mavjud tekshiruv | Yopish uchun dalil |
|---|---|---|
| **7.1–7.3 · Uch rol** | [Sessiya va rol](worker/auth.ts), [panel tanlash](src/app/ProtectedRoute.tsx) bor. | Administrator, ikki o‘qituvchi va ikki o‘quvchi bilan har muhim amalning ruxsatli va rad etiladigan holatini solishtirish. Bloklangan, guruhdan chiqarilgan va qayta kirgan hisoblarni ham tekshirish. |
| **7.4 · Firestore qoidalari** | [Profil kuzatuvi](src/features/auth/AuthProvider.tsx) foydalanuvchi hujjatini bevosita o‘qiydi. Gitda xizmatda qo‘llangan qoidalar va indekslarning nusxasi yo‘q. | Sinov muhitida brauzer faqat o‘z profilini o‘qishi, bevosita yozish yopiq bo‘lishi haqidagi talabni tekshirish. 5.7 dagi a’zolar tartibi, sahifa almashishi va ikkala formatdagi guruh so‘rovlarini haqiqiy Firestore bilan sinash. Qoidalar va zarur indekslarning versiyasini tiklash mumkin bo‘lsin. |
| **7.5–7.6 · API va kalitlar** | [26 ta API yo‘li](worker/index.ts) va alohida amal tekshiruvlari bor. | Har yo‘l uchun usul, sessiya, rol, egalik va javob maydonlarini tekshirish. O‘quvchiga yopiq kalit, begona javob yoki yashirin baho qaytmasin. Tahlilning yopiq, faqat xatolar va to‘liq rejimlari mos chiqsin. |
| **7.7–7.8 · Cheklov va maxfiylik** | [Worker sozlamalari](wrangler.jsonc) ro‘yxatdan o‘tish va guruhga yozilishni cheklaydi. [Kirish](src/features/auth/LoginPage.tsx) Firebase Auth orqali ishlaydi. | Bir tarmoqdagi sinf, cheklovdan so‘ng kutish va tiklanishni sinash. Log, mijoz yig‘masi va umumiy qurilmadagi saqlangan javoblarni tekshirish. Boshqa akkauntga javob ko‘chmasin. |
| **7.9 · Yakun** | Mahalliy testlarning bir qismi xizmatlarni almashtiradi. | Sinov muhitida uchala rol bo‘yicha kutilgan va olingan natijalar mos. Ochiq qolgan vakolat xatosi bo‘lsa, sinf ulanmaydi. |

### 8 · Yaxlitlik, uzilish va tiklash

| Band | Amal va qabul mezoni |
|---|---|
| **8.1–8.2 · Hujjatlar va bog‘lanishlar** | Profil ↔ a’zolik ↔ guruh, test ↔ nusxa ↔ kalit, urinish ↔ ruxsat ↔ natija bog‘lanishlarini faqat o‘qish bilan solishtirish. Yetim yozuv va egasi mos kelmagan holat alohida ko‘rinsin. Noma’lum baho 0 ga aylanmasin. |
| **8.3–8.5 · Tranzaksiya va takror** | Yozishdan oldin, yozilgach tasdiqdan oldin va ko‘p hujjatli javob o‘rtasida uzilishlarni sinash. Yaratish, qaror, vaqt qo‘shish, topshirish va e’lon bir marta ta’sir qilsin. 5.7 va 6.1 sinovlaridan foydalanish. |
| **8.6–8.7 · Navbat va eski format** | Har daqiqaga sozlangan [baholash](worker/grading.ts) va [qayta baholash](worker/regrading.ts) ishlarini to‘xtatib davom ettirish. Eski format, bir vaqtdagi ikki ish, yetishmagan indeks va qisman xatoda sog‘lom baholar saqlansin. Tugamagan ish aniqlansin. |
| **8.8 · Zaxira** | Akkauntlar, ma’lumotlar, qoidalar va indekslar uchun mavjud imkoniyatni aniqlash. Ajratilgan muhitda tiklashni bajarish. UID, a’zolik, kalit, baho va tarixni solishtirish. Qancha vaqt ketgani va qaysi oraliqdagi o‘zgarishlar yo‘qolishi mumkinligini qayd etish. |
| **8.9–8.10 · Kuzatuv va yakun** | `/api/health` faqat javob beradi. Navbat jurnali mavjud. Auth uzilishi, kechikkan navbat, tekshiruvga qolgan baho va saqlash xatolarini qanday bilishimizni sinash. Xabar kelishi, tiklash va qayta tekshirishni bir mashqda bajarish. |

### 9 · Sig‘im va bepul tarifdagi sarf

| Band | Nimani o‘lchaymiz | Qaror mezoni |
|---|---|---|
| **9.1–9.2 · O‘qish va yozish** | Kirish, panel, test boshlash, bitta javob, yakunlash, baholash va hisobot uchun alohida o‘qish, yozish va takrorlar. | Bir dars hamda bir kun sarfini hisoblash mumkin. Tasdiq va tarix uchun zarur yozuvlar saqlanadi. |
| **9.3 · Admin** | [Barcha profillar](worker/adminUsers.ts) olinadi, Auth holati 100 tadan so‘raladi. | Katta ro‘yxatda qidirish va sahifalashni sinash. Tiklash so‘rovi ko‘zdan qochmaydi, amal to‘g‘ri UID ga tegishli. |
| **9.4–9.6 · A’zolar, bank, o‘quvchi** | 5.7 o‘lchovlarini eski va yangi guruhlarda xizmat ko‘rsatkichlari bilan solishtirish. 6.8 dan so‘ng bank sarfini qayta o‘lchash. Faol, rejalangan va eski testlarni alohida sanash. | Dastlabki sahifa sarfi, keyingi sahifa va o‘zgarishsiz yangilash sarfi ma’lum. Ro‘yxat to‘liqligi va muddatdagi yangilanish saqlanadi. |
| **9.7 · Hisobot** | [25 talik sahifalar](worker/resultPages.ts), ruxsat tarixi, joriy ruxsatni yangilash va arxiv. | 100 × 5 holatida birinchi sahifa va jami sarfni alohida solishtirish. Qisman yangilashda umumiy e’lon va tahlil holati eskirmaydi. |
| **9.8–9.9 · Boshlash va topshirish** | Alohida muhitda avval 30, keyin 100 ishtirokchi. Bir paytda boshlash, oxirgi javob, qo‘lda va avtomatik yakunlash. | Tasdiqlangan javob yo‘qolishi, ortiqcha urinish va bahodagi tafovut 0. So‘rovlarning 95 foizi qancha vaqtda tugashi, xatolar soni va navbatdagi eng eski ish qancha kutgani qayd etiladi. |
| **9.10–9.11 · Worker va Auth** | Bajarilish vaqti, tashqi chaqiriqlar, sessiya tekshiruvlari, cheklovlar va qayta ulanish. | Eng band daqiqaning sarfi ma’lum. Tejash bloklash va sessiyani bekor qilishni kechiktirmaydi. |
| **9.12–9.13 · Mijoz va tarif** | [Rollar birga yuklanadi](src/App.tsx). Kerak bo‘lganda yuklashni o‘lchash. Sinov sanasidagi xizmat limitlari bilan kunlik sarfni solishtirish. | Sekin tarmoqda birinchi ochilish va yangilanish sinovdan o‘tadi. Eng tor limit, zaxira va bir kunda qo‘llab-quvvatlanadigan sinflar soni dalil bilan belgilanadi. |

### 10 · Kodni uzoq muddat saqlash

| Band | Qaysi ish foyda beradi |
|---|---|
| **10.1–10.2 · Takrorlar va katta fayllar** | [attempts.ts](worker/attempts.ts) va [TestManager.tsx](src/features/teacher/TestManager.tsx) bir nechta vazifani bajaradi. [TakeTest](src/features/student/TakeTest.tsx) ichida yangilash va yakunlashdagi ayrim xato tekshiruvlari takrorlangan. Avval umumiy xatti-harakatni sinovda mahkamlash. Faqat bir xil qoida o‘zgaradigan joylarni birlashtirish. |
| **10.3–10.5 · API, turlar va tozalash** | TypeScript qat’iy rejimi va ishlatilmagan lokal nomlar tekshiruvi bor. Serverdan keladigan chala javoblarni tekshirish, xato kodlari va qayta urinish shartlarini moslashtirish. Eski formatni qo‘llovchi kodni o‘chirishdan oldin bunday yozuvlar hali ishlatilishini tekshirish. |
| **10.6–10.7 · Sinov va avtomatlashtirish** | React ekranlari, haqiqiy so‘rov yo‘nalishi va Firebase bilan integratsiyani qamrash. Gitda avtomatik tekshiruv jarayoni ko‘rinmadi. Har o‘zgarishda test, lint, yig‘ish va muhim brauzer ssenariylarini takrorlashni yo‘lga qo‘yish. |
| **10.8 · Yakun** | Tuzilma o‘zgargach eski va yangi javoblar, baholar, ruxsatlar hamda o‘qishlar solishtiriladi. Fayl hajmining o‘zi qayta yozish uchun sabab bo‘lmaydi. |

<a id="chiqarish"></a>
## 11 · Haqiqiy foydalanishga o‘tish qarori

Quyidagilar tavsiya etilgan qabul shartlari. Har biriga tekshirilgan versiya, muhit va natija kerak.

| Band | Sinov | O‘tish sharti |
|---|---|---|
| **11.1–11.3** | Administrator o‘qituvchi yaratadi. O‘qituvchi guruh, ariza, savol, test va e’lonni boshqaradi. O‘quvchi ro‘yxatdan o‘tib test ishlaydi. Keyin ruxsat, qayta baholash va tiklash sinab ko‘riladi. | Uchala rol qatnashgan jarayon alohida Firebase va Worker muhitida o‘tgan. Nazorat javoblari, hisobot va o‘quvchi bahosi bir xil. |
| **11.4–11.6** | Haqiqiy Android, iPhone Safari, kompyuterda Chrome, Edge va Firefox. Kichik ekran, klaviatura, fon rejimi, uyqu, qaytish va qurilma almashishi. | Test shartlari, taymer, saqlash holati va topshirish tugmasi tushunarli. Eski oyna javobni o‘zgartirmaydi. |
| **11.7–11.9** | Aloqani oxirgi javob paytida uzish, sekin ulanish, 9 dagi yuklama, faol urinish vaqtida yangi versiyaga o‘tish va avvalgisiga qaytish. | Tasdiqlangan javob va baho saqlanadi. Tasdiqsiz tanlov holati ko‘rinadi. Qayta ulanish ortiqcha urinish ochmaydi. Navbat qolgan ishni tugatadi. |
| **11.10** | Kichik sinf oldidan 5–10-bosqichlar dalillarini ko‘rish, so‘ng bitta o‘qituvchi va kichik sinf bilan nazorat darsi. | Kuzatilgan sarf, kechikish, muammo va qaytish tartibi qayd etiladi. Natijalar qayta solishtirilgach ko‘lam oshiriladi. |

**Kichik sinfgacha** — tasdiqlangan asosiy xatolar yopilgan, vakolatlar va zaxiradan tiklash tekshirilgan, sinf hajmi o‘lchovga mos, 11.1–11.9 o‘tgan bo‘lsin. Import va dizayn bo‘yicha qarorlarni alohida qoldirish mumkin.

**To‘xtash sharti** — bitta tasdiqlangan javob yo‘qolsa, baho mos kelmasa, ruxsatsiz amal bajarilsa yoki yopiq ma’lumot ko‘rinsa, yangi sinflarni ulamaymiz. Faol ishlarni himoyalaymiz, ta’sirlangan yozuvlarni aniqlaymiz, sababni tuzatib aynan o‘sha ssenariyni qayta sinaymiz.

<a id="keyin"></a>
## 12–13 · Ehtiyojga qarab rivojlantirish

| Band | Kelishiladigan imkoniyat va chegara |
|---|---|
| **12.1–12.4** | Matn va `.txt` dan savol olish, oldindan ko‘rish, keyin `.docx`. Qator boshida `?` savol, `=` to‘g‘ri, `#` noto‘g‘ri variant. 2–6 variant, bir nechta `=` bo‘lsa ko‘p javobli. Xato qatori ko‘rsatilsin, qisman saqlanmasin. 6 dagi tekshiruvlardan foydalanish. |
| **12.5–12.7** | Boshqa guruhga nusxalash faqat yangi qoralama yaratadi. Urinish, ruxsat va baho ko‘chmaydi. Guruhga qo‘shimcha vaqt berishdan oldin shaxsiy muddat bilan munosabatini kelishish. Mavzu filtri 6.8 da tayyor bo‘lsa shu band yopiladi. |
| **12.8–12.9** | O‘qituvchi statistikasi va o‘quvchi rivojlanishi. Qatnashmagan, chiqarilgan, qayta uringan va qayta baholanganlar qanday sanalishini avval belgilash. |
| **12.10–12.11** | Talab va 9.13 o‘lchovidan keyin obuna, muddat va to‘lovlar haqida qaror. Faol test paytida muddat tugashini oldindan hal qilish. |

<a id="dizayn"></a>
### 13 · Loyiha nomi, logo va interfeys

Asosiy ishlar va 11-bosqichdagi sinovlar tugagach, quyidagi uch ishni bajaramiz.

- [ ] **Loyiha nomini o‘zgartirish.** Qisqa, talaffuzi oson va esda qoladigan nom tanlash. Tasdiqlangan nomni kirish ekranida, sahifa sarlavhalarida va barcha panellarda bir xil qo‘llash.
- [ ] **Logo yaratish.** Yangi nomga mos original logo va brauzer yorlig‘i uchun kichik belgi tayyorlash. Telefonda ham, kompyuterda ham aniq ko‘rinishini tekshirish.
- [ ] **UI’ni alohida sahifalarga ajratish.** Har bir rolning asosiy vazifalariga alohida URL berish. Havolani bevosita ochish, sahifani yangilash va ortga qaytishda rol cheklovlari saqlanishini tekshirish. Faol testda taymer va javoblar saqlanishini qayta sinash.

| Band | Rejalashtirilgan ish |
|---|---|
| **13.1–13.5** | Yagona ranglar va shriftlarni tanlash. Kirish va ro‘yxatdan o‘tish sahifalarini yangilash. Administrator uchun foydalanuvchilar va tiklash so‘rovlarini, o‘qituvchi uchun guruhlar, savollar banki, testlar va hisobotlarni, o‘quvchi uchun guruhlar, testlar va natijalarni alohida sahifalarda tashkil qilish. |
| **13.6–13.10** | Test ishlash, natija va tahlil sahifalarini telefonga moslash. Xato, bildirishnoma va yuklanish holatlarini ko‘rsatish. O‘qituvchi yordamsiz test yarata olishini, o‘quvchi esa testni topshirib, bahosini tushuna olishini kuzatish. |

<a id="yangilash"></a>
## Hujjatni qanday dolzarb saqlaymiz

1. **Ish boshida** `git status -sb` va `git log -1 --oneline -- . ':(exclude)ROADMAP.md'` bilan kod versiyasini tekshiramiz. Quyidagi buyruq oxirgi keng tekshiruvdan keyingi farqni ko‘rsatadi. Yangi va saqlanmagan fayllarni ham hisobga olamiz.

   ```powershell
   $baseline = git log -1 --format=%H -G'^[*][*]So.* keng tekshiruv ' -- ROADMAP.md
   git diff --name-status $baseline -- . ':(exclude)ROADMAP.md'
   ```

2. **Farq bo‘lsa** ta’sirlangan qoidalarni qayta tekshiramiz. Eski o‘lchov o‘z versiyasiga tegishli qoladi. Xizmat sozlamalari Gitdan tashqarida o‘zgarsa, muhit dalilini ham yangilaymiz. Keng tekshiruv qaytarilgandagina «So‘nggi keng tekshiruv» satrini yangilaymiz. Buyruq shu satr o‘zgargan oxirgi commitni oladi.
3. **Bitta muammo bir joyda yuritiladi.** Tuzatilgan holatni qayta yozmaymiz. 5.7 va 6.1 dagi takrorlar 8.4 uchun ham dalil. 9 da shu ishlardan keyingi sarfni solishtiramiz. Yangidan topilgan holatni tegishli bandga qo‘shamiz. Raqamni boshqa ma’noda ishlatmaymiz.
4. **Bandni yopishdan oldin** xatoni ko‘rsatadigan sinov, odatiy holat va tegishli qo‘shni jarayonlar tekshiriladi. Kod o‘zgarsa `npm test`, `npm run lint`, `npm run build`, `git diff --check` va o‘zgarishlar ko‘rigi bajariladi. Worker o‘zgarsa lokal yig‘ish, ekran o‘zgarsa brauzer sinovi qo‘shiladi. Tekshirilmagan muhit ochiq ko‘rsatiladi.
5. **Yakunida** yuqoridagi birinchi ishni almashtiramiz. Bajarilgan bandni qisqartirib, saqlanadigan qoida va sinovga havola qoldiramiz. Shu bosqichning kodi, sinovlari va reja yangilanishi bitta alohida commitga kiradi. Tafsilotlar Git tarixida qoladi. Push alohida kelishiladi.
