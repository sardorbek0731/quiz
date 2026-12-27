# Quiz loyihasi bo‘yicha qarorlar

## 1. Test yaratish

### 1.1. Qoralamani saqlash

**Kelishildi.** Qoralamani saqlash uchun faqat test nomi majburiy. O‘qituvchi savollarni tanlash, guruhni belgilash va jadvalni tuzishni keyin davom ettira oladi.

| Maydon | Qoralamani saqlashda | Testni e’lon qilishda |
|---|---|---|
| Test nomi | Majburiy, faqat bo‘shliqlardan iborat bo‘lmasin, ko‘pi bilan 100 belgi | Xuddi shu talab |
| Guruh | Ixtiyoriy | O‘qituvchining bitta guruhi tanlangan bo‘lishi kerak |
| Davomiylik | Ixtiyoriy | 1–300 daqiqa, butun son |
| Ochilish va yopilish vaqtlari | Ixtiyoriy | Ikkalasi ham belgilangan bo‘lishi kerak |
| Savollar | 0–100 ta | 1–100 ta |
| Aralashtirish va natijani ko‘rsatish | Standart sozlamalar bilan saqlash mumkin | Yakuniy sozlamalar qo‘llanadi |

Ixtiyoriy maydon to‘ldirilsa, uning qiymati tekshiriladi. Masalan, davomiylik kiritilsa, u 1–300 oralig‘idagi butun son bo‘lishi kerak. Ikkala sana berilsa, yopilish vaqti ochilish vaqtidan keyin bo‘lishi kerak.

**Tekshirish mezonlari**

- Faqat “Algebra nazorat ishi” nomi bilan qoralama saqlanadi. Uni keyin qayta ochib tahrirlash mumkin.
- Bo‘sh nom yoki noto‘g‘ri kiritilgan qiymat bilan saqlash rad etiladi. Qaysi maydonda xato borligi ko‘rsatiladi.
- Faqat nomi bor qoralamani e’lon qilib bo‘lmaydi. Yetishmayotgan ma’lumotlar ko‘rsatiladi va qoralama saqlanib qoladi.
- Qoralama e’lon qilinmaguncha o‘quvchilarga ko‘rinmaydi.

### 1.2. Savollar bankidagi o‘zgarishlar

**Kelishildi (C varianti).** Qoralama savollar bankiga bog‘langan holda qoladi. Har bir tanlangan savolning ID raqami va o‘qituvchi ko‘rgan versiyasi saqlanadi. Versiya savol matni, variantlari va to‘g‘ri javoblar kalitini qamrab oladi.

| Bankdagi holat | Qoralamada nima bo‘ladi? |
|---|---|
| Savol o‘zgarmagan | Qayta tasdiqlash talab qilinmaydi. |
| Savol, variantlar yoki kalit tahrirlangan | O‘qituvchi yangi mazmunni ko‘rib tasdiqlaydi, savolni almashtiradi yoki tanlovdan olib tashlaydi. |
| Savol o‘chirilgan | O‘rni saqlanadi va o‘chirilgani ko‘rsatiladi. O‘qituvchi uni almashtiradi yoki olib tashlaydi. |

Qoralamani ochganda o‘zgarishlar ko‘rsatiladi. Boshqa maydonlarni saqlash savolning yangi versiyasini avtomatik tasdiqlamaydi. E’lon qilish paytida server versiyalarni yana tekshiradi. Hal qilinmagan o‘zgarish bo‘lsa, qoralama saqlanib qoladi va e’lon qilish to‘xtaydi. E’lon qilingan testning mustaqil nusxasiga bankdagi keyingi o‘zgarishlar ta’sir qilmaydi.

Eski qoralamada savolning avvalgi versiyasi saqlanmagan bo‘lsa, o‘qituvchi uni e’lon qilishdan oldin bir marta tekshirib tasdiqlaydi. Avval e’lon qilingan testlar uchun bu talab yo‘q.

**Tekshirish mezonlari**

- 20 ta savoldan 2 tasi tahrirlansa va 1 tasi o‘chirilsa, o‘qituvchi 17 ta o‘zgarmagan, 2 ta tahrirlangan va 1 ta o‘chirilgan savolni ko‘radi. Faqat test nomini saqlash bu holatni o‘zgartirmaydi.
- Faqat javob kaliti o‘zgarganda ham qayta tasdiq talab qilinadi.
- Tasdiqdan keyin, e’lon qilishdan oldin savol yana o‘zgarsa, o‘qituvchi oxirgi versiyani tekshirguncha test e’lon qilinmaydi.

### 1.3. Testdagi savollar tartibi

**Kelishildi (C varianti).** O‘qituvchi tanlangan savollarni alohida ro‘yxatda ko‘radi va yuqoriga yoki pastga ko‘chirib tartiblaydi. Savollarni aralashtirish va javob variantlarini aralashtirish alohida sozlanadi.

| Savollarni aralashtirish | Variantlarni aralashtirish | O‘quvchi ko‘radigan tartib |
|---|---|---|
| Yo‘q | Yo‘q | Ikkalasi ham o‘qituvchi belgilagan tartibda |
| Yo‘q | Ha | Savollar ketma-ket, variantlar aralash |
| Ha | Yo‘q | Savollar aralash, variantlar asl tartibda |
| Ha | Ha | Ikkalasi ham aralash |

Tartib urinish boshlanganda bir marta belgilanadi. Sahifa yangilanganda, boshqa qurilmaga o‘tilganda yoki urinish davom ettirilganda u o‘zgarmaydi. Eski testda bitta aralashtirish sozlamasi bo‘lsa, uning qiymati ikkala sozlamaga ham qo‘llanadi.

### 1.4. Test ochilishi, yopilishi va urinish davomiyligi

**Kelishildi (C varianti).** O‘qituvchi test uchun ikki vaqt rejimidan birini tanlaydi. Yangi qoralamalarda va rejimi avval saqlanmagan testlarda standart tanlov “Qat’iy yakunlash” bo‘ladi. Ikkala rejimda ham testga ochilish paytidan boshlab kirish mumkin. Yopilish paytida yangi oddiy urinish qabul qilinmaydi.

| 10:00–11:00 oralig‘ida, davomiyligi 30 daqiqa | Qat’iy yakunlash | To‘liq vaqt berish |
|---|---|---|
| O‘quvchi 10:15 da boshladi | 10:45 gacha | 10:45 gacha |
| O‘quvchi 10:55 da boshladi | 11:00 gacha | 11:25 gacha |
| O‘qituvchi testni erta yopdi | Oddiy urinishlar shu paytda tugaydi | Boshlangan urinishlar davom etadi |
| O‘qituvchi yopilishdan oldin muddatni uzaytirdi | Faol o‘quvchi boshlaganidan hisoblaganda ko‘pi bilan 30 daqiqa oladi | Boshlangan urinishning tugash vaqti o‘zgarmaydi |

Server o‘quvchi tasdiqlashidan oldin taxminiy vaqtni hisoblaydi. Shu paytda urinish yaratilmaydi. O‘quvchi tasdiqlagach, server kirish huquqi va muddatni yana tekshiradi. Qat’iy rejimda ochilish va yopilish orasidagi vaqt davomiylikdan qisqa bo‘lsa, qoralama saqlanadi, lekin e’lon qilinmaydi. To‘liq vaqt rejimida qisqa kirish oralig‘iga ruxsat bor.

**Alohida holatlar**

- Testni qayta ochish muddati tugagan urinishni avtomatik tiklamaydi. O‘qituvchi bergan qayta ishlash ruxsati o‘z muddati ichida to‘liq vaqt bilan boshlash imkonini beradi.
- Alohida berilgan qo‘shimcha daqiqalar joriy tugash vaqtidan, muddat o‘tgan va urinish hali topshirilmagan bo‘lsa hozirgi vaqtdan boshlab hisoblanadi. Jadval o‘zgarsa, o‘quvchi uchun keyinroq tugaydigan muddat amal qiladi.
- Avval boshlangan, vaqt rejimi saqlanmagan urinishlar o‘zining saqlangan muddatini saqlab qoladi. Ularda avval berilgan alohida vaqtni oddiy muddatdan ajratib bo‘lmaydi.
- Shaxsiy muddatdan keyingi 5 soniyalik tarmoq zaxirasi qat’iy yopilishdan o‘tmaydi. Server yopilishni darhol hisobga oladi. Ekrandagi taymer keyingi sinxronlashda yoki javob yuborilganda yangilanadi.
- “Testga kirish yopilgach” tanlansa, o‘quvchi ballini urinishni topshirgach va umumiy kirish yopilgach ko‘radi. Boshqa o‘quvchilar hali to‘liq vaqt rejimida ishlayotgan bo‘lishi mumkin.

### 1.5.1. O‘quvchi natijasini qachon ko‘radi?

**Kelishildi (C varianti).** Yangi test uchun “Kirish yopilib, barcha urinishlar baholangach” tanlanadi. Eski test va qoralamalarning tanlovi saqlanadi. Avval rejim yozilmagan bo‘lsa, “Testga kirish yopilgach” amal qiladi.

| Rejim | O‘quvchi o‘z ballini ko‘rish sharti |
|---|---|
| Darhol (`instant`) | O‘z urinishi baholandi. |
| Testga kirish yopilgach (`afterClose`) | O‘z urinishi baholandi va umumiy kirish yopildi. |
| Kirish yopilib, barcha urinishlar baholangach (`afterAll`) | Umumiy kirish yopildi va shu testdagi barcha boshlangan urinishlar baholandi. |
| Men e’lon qilganda (`manual`) | O‘z urinishi baholandi va o‘qituvchi natijalarni e’lon qildi. |

Masalan, kirish 11:00 da yopildi. Bir o‘quvchi oldinroq topshirdi, ikkinchi o‘quvchining to‘liq vaqti 11:25 gacha. Ikkinchisi 11:12 da topshirsa, birinchisi `afterClose` rejimida 11:00 dan, `afterAll` rejimida esa ikkinchi urinish baholangan 11:12 dan boshlab ballini ko‘ra oladi.

- `afterAll` alohida qo‘shimcha vaqtni, tarmoq zaxirasini va boshlangan qayta urinishlarni ham hisobga oladi. Testni boshlamaganlar va ishlatilmagan ruxsatlar e’lonni kechiktirmaydi.
- Shartlar bajarilguncha server o‘quvchiga ballni yubormaydi. O‘quvchi kutish sababini ko‘radi va “Natijani yangilash” tugmasi bilan tekshirishi mumkin.
- E’lon qilingan urinishlarning bali kirish qayta ochilganda yoki boshqa o‘quvchi qayta ishlashni boshlaganda yashirilmaydi. Yangi topshirilgan urinishlarga joriy e’lon shartlari qo‘llanadi. Qayta ishlash boshlanganidan yangi natija e’lon qilinguncha o‘quvchi oxirgi ochiq natijasini ko‘radi.
- Urinishni yakunlash va natijani so‘rash paytidagi tekshiruv fon vazifasini to‘ldiradi. `afterAll` bir so‘rovda muddati o‘tgan 300 tagacha qolgan urinishni 100 tadan baholaydi. Ko‘proq urinish qolsa, keyingi so‘rov davom ettiradi. Oxirgi baholar va e’lon birga saqlanadi. Tekshiruvda uzilish bo‘lsa, o‘quvchi qayta tekshirishi mumkin.

### 1.5.2. Natijalarni qo‘lda e’lon qilish

**Kelishildi (C varianti).** “Men e’lon qilganda” rejimida o‘qituvchi natijalarni ko‘rib chiqadi va alohida tasdiqlaydi. Server quyidagi shartlarni ro‘yxatni ko‘rsatishda ham, e’lon qilishda ham tekshiradi.

- Test e’lon qilingan, bekor qilinmagan va umumiy kirish yopilgan.
- Boshlangan barcha urinishlar yakunlangan va baholangan. To‘liq vaqt, qo‘shimcha vaqt, tarmoq zaxirasi va boshlangan qayta urinishlar hisobga olinadi.
- Kamida bitta yangi natija bor. Nol ball ham baholangan natija hisoblanadi. Testni boshlamaganlar va ishlatilmagan ruxsatlar e’lonni kechiktirmaydi.

Tasdiqlash oynasi guruhdagi o‘quvchilar, baholanganlar, ishlayotganlar, baholashni kutayotganlar, qatnashmaganlar va e’lon qilinadigan natijalar sonini ko‘rsatadi. Guruhdan chiqarilganlarning boshlangan urinishlari ham hisobga olinadi va alohida ko‘rsatiladi. Ro‘yxatda har bir joriy ballning e’lon holati bor. Bekor qilish hech qanday natijani ochmaydi.

Masalan, 27 ta natija e’lon qilingach, bir o‘quvchi qayta topshirdi. Qolgan 26 o‘quvchining natijalari ochiq qoladi. O‘qituvchi keyingi safar faqat bitta yangi natijani tasdiqlaydi. O‘quvchi qayta ishlashni boshlaganda oldingi urinish tarixga ko‘chadi.

**Saqlash va moslik**

- Tasdiq testning va uning joriy urinishlarining ko‘rib chiqilgan versiyalariga bog‘lanadi. Son o‘zgarmagan taqdirda ham baho, urinish yoki jadval o‘zgarsa, o‘qituvchi ro‘yxatni yangilab, qayta tekshiradi.
- 1.5.4 dan boshlab yangi urinish yaratilganda yoki tarixga ko‘chirilganda barcha rejimlarda `attemptChanges/{testId}` yangilanadi. Bu vazifani oldin qo‘lda e’lon qilinadigan testlarda `manualStarts/{testId}` bajargan. E’lon tranzaksiyasi shu hujjatni va urinishlarni o‘qib, test versiyasini tekshiradi. Muvaffaqiyatli tasdiqda `resultsRound` bittaga oshadi. Avvalgi tasdiqni qayta yuborish yangi natijalarni ochmaydi.
- Eski `resultsPublished: true` belgisi bilan e’lon qilingan natijalar ochiq qoladi. Keyingi baholar alohida tasdiq kutadi. Mavjud hujjatlarni oldindan o‘zgartirish talab qilinmaydi.

### 1.5.3. Muddati tugagan urinishlarni avtomatik baholash

**Kelishildi (C varianti).** O‘quvchi sahifani yopib ketsa ham server saqlangan javoblarni baholaydi. Cloudflare Worker uchun `wrangler.jsonc` da har daqiqalik jadval belgilangan. O‘quvchi natijani so‘raganda yoki o‘qituvchi natijalarni ochganda ham shu baholash qoidalari ishlaydi. O‘qituvchi bir so‘rovda 300 tagacha muddati tugagan urinishni baholatib, yangilangan ballarni ko‘radi.

- Shaxsiy muddatdan keyin oxirgi javoblar yetib kelishi uchun 5 soniya zaxira bor. Qat’iy yopilish bu zaxirani ham to‘xtatadi. Yopilishdan keyinga alohida qo‘shimcha vaqt berilgan bo‘lsa, yangi shaxsiy muddat amal qiladi. Taymer nolga yetganda yangi javob tanlab bo‘lmaydi.
- `startedAt` boshlanishni, `deadline` amaldagi oxirgi muddatni, `submittedAt` topshirish vaqtini, `gradedAt` baholangan vaqtni saqlaydi. O‘quvchi erta topshirsa `finishReason` qiymati `manual`, vaqt tugasa `expired` bo‘ladi. Masalan, muddat 10:40 da tugab, server 10:42 da baholasa, topshirish vaqti 10:40 bo‘lib qoladi.
- Bekor qilingan test baholanmaydi. Baholangan urinishga vaqt qo‘shib bo‘lmaydi. Zarur bo‘lsa, o‘qituvchi qayta ishlashga ruxsat beradi. Baholash e’lon tartibini o‘zgartirmaydi. `manual` rejimida o‘qituvchi tasdig‘i, `afterAll` rejimida kirish yopilishi va barcha boshlangan urinishlar baholanishi kutiladi.

**Navbat va tiklanish**

- Yangi urinish yoki qo‘shimcha vaqt bilan birga `nextGradeAt` yoziladi. Fon vazifasi muddati yetgan urinishlarni 100 tadan, bir chaqiruvda 300 tagacha oladi. Test, javoblar va kalit tranzaksiyada qayta tekshiriladi. Ballni saqlash bilan birga navbat belgisi o‘chiriladi. Bir nechta so‘rov bir vaqtda kelsa ham bitta urinish faqat bir marta yakunlanadi.
- Kalit yetishmasa, urinish bir daqiqadan so‘ng qayta tekshiriladi. Saqlash uzilsa, ish navbatda qoladi. Katta navbat yoki uzilishda baho kechroq chiqishi mumkin.
- Qat’iy yopilish oldinga surilsa, `gradingScans` orqali tegishli testning faol urinishlari qayta ko‘riladi. Har chaqiruvda ko‘pi bilan uchta shunday vazifaning har biridan 100 tagacha urinish tekshiriladi. Eski faol urinishlar ham 100 tadan bir marta ko‘rib chiqiladi. Davom etish nuqtasi va tugash belgisi `gradingState/legacy` da saqlanadi.

### 1.5.4. Javoblar kalitini tuzatish va qayta baholash

**Kelishildi (C varianti).** Test egasi kirish yopilib, barcha boshlangan urinishlar baholangach bitta savolning kalitini tuzatishi mumkin. Bekor qilingan testda tuzatish taqiqlanadi. Testning o‘z kaliti o‘zgaradi. Savollar banki va shu savoldan foydalangan boshqa testlar o‘z holicha qoladi.

1. O‘qituvchi amaldagi kalitni ochadi, javobni o‘zgartiradi va sababini yozadi. Izohni bali o‘zgargan o‘quvchilar ham ko‘rishi mumkin. Izohga to‘g‘ri javobni kiritmaslik kerak.
2. Server har bir urinishni saqlangan javoblardan qayta hisoblab, ta’sirini ko‘rsatadi. Jami, oshadigan, kamayadigan va o‘zgarmaydigan ballar soni joriy hamda tarixdagi urinishlarni qamraydi. Tarixdagilar va o‘quvchilarga ochiq joriy natijalar soni alohida ko‘rsatiladi.
3. Hisobotni bekor qilish ballarga ta’sir qilmaydi. O‘qituvchi aynan ko‘rib chiqilgan o‘zgarishni tasdiqlaydi. Kalit yoki urinishlar o‘zgarsa, avvalgi hisobot hisoblarni almashtira olmaydi.
4. Hisoblash davomida avvalgi kalit va baholar amal qiladi. Barcha joriy va arxiv urinishlari tekshirilgach, kalit, baholar versiyasi va jurnal holati birga yangilanadi. Uzilishda keyingi so‘rov yoki fon vazifasi oxirgi saqlangan joydan davom etadi.
5. E’lon tartibi saqlanadi. Avval ochilgan ball o‘zgarsa, o‘quvchi natijani ochganda yoki yangilaganda so‘nggi o‘zgarish, avvalgi va yangi ball, farq va o‘qituvchi izohini ko‘radi. Yashirin ball va tuzatish tafsilotlari o‘quvchiga uzatilmaydi.

**Saqlash va tiklanish**

- Versiya belgisi bo‘lmagan test va urinishlar V1 deb olinadi. Birinchi tuzatishda V1 ham arxivlanadi. `keyVersions` har bir kalit nusxasini, `auditLog` muallif, vaqt, sabab, oldingi va yangi javob, hisobot hamda ish holatini, `gradeChanges` har bir urinishdagi oldingi va yangi ballni saqlaydi. To‘xtagan hisoblashlar faollashgan versiya hisoblanmaydi.
- `regradeJobs/{testId}` ko‘rib chiqish va hisoblashning joriy holatini saqlaydi. Urinishlar 100 tadan o‘qiladi. Hisobotda va hisoblashda hujjat nomlari hamda versiyalari ketma-ket solishtiriladi. Har bir qismdagi baholar, o‘zgarishlar tarixi va davom etish nuqtasi bitta amal bilan saqlanadi.
- `currentGrade` bahoni testdagi `gradeSet` ga qarab tanlaydi. `stagedGrade` faqat shu hisoblash faollashganda ko‘rinadi. Keyingi hisoblashda joriy ball asosiy maydonlarga o‘tkaziladi. Shu sababli faqat `attempts.score` maydonini o‘qish yetarli emas.
- O‘qituvchi oynasi ochiq bo‘lsa, hisoblash ketma-ket davom etadi. Bir daqiqa davomida siljish bo‘lmasa, fon vazifasi bir chaqiruvda ikkita tasdiqlangan ishning har biridan bitta qismni davom ettiradi. Tasdiqlanmagan hisobot avtomatik ishga tushmaydi.

### 1.5.5.1. Har bir urinishga alohida identifikator

**Kelishildi (C varianti, birinchi qism).** Server yangi urinish yaratganda `attemptId` uchun UUID ajratadi. Test qayta ochilganda, boshqa qurilmada davom ettirilganda, vaqt qo‘shilganda, baholanganda, qayta hisoblanganda va tarixga ko‘chirilganda shu ID saqlanadi. Qayta ishlash boshlansa, yangi ID beriladi. Ikkala urinish aynan bir vaqtda boshlangan bo‘lsa ham ularni farqlash mumkin.

- Testni boshlashdan oldingi ko‘rib chiqish urinish yaratmaydi. Brauzer test va unga tegishli ruxsat holatini ifodalovchi `startRevision` qiymatini oladi. Yangi urinish yaratishda `X-Start-Revision` yuboriladi. Server test, a’zolik va ruxsatni tranzaksiyada qayta tekshiradi. Bir vaqtning o‘zida kelgan ikki so‘rov bitta urinish yaratadi.
- Testlar va natijalar ro‘yxatida joriy urinish ID si beriladi. Davom ettirish, taymerni tekshirish, javob saqlash, yakunlash, natijani yangilash va oynadan chiqish so‘rovlari `X-Attempt-Id` bilan yuboriladi. O‘qituvchi ham javoblarni ko‘rish, vaqt qo‘shish va qayta ishlashga ruxsat berishda shu ID ni yuboradi. Joriy urinish bo‘lmasa, ruxsat berishda `none` qiymati ishlatiladi. Server ushbu holatni ham tranzaksiyada tekshiradi.
- Eski yoki yetishmayotgan identifikator bilan joriy urinishga murojaat qilinganda server `412 STALE_ATTEMPT` qaytaradi. O‘quvchi ro‘yxatni yangilab, kerakli urinishni ochadi. Qurilma almashgan bo‘lsa, avvalgi `409` qoidasi saqlanadi.
- Oynadan chiqishlar, qo‘shimcha vaqt, avtomatik baholash va qayta hisoblash yozuvlari tegishli urinishga bog‘lanadi. Fon vazifasi navbatdagi urinish almashib qolgan bo‘lsa, yangi urinishni o‘sha eski so‘rovda yakunlamaydi.
- Avvalgi joriy hujjatda ID bo‘lmasa, test, o‘quvchi va boshlanish vaqtidan barqaror `legacy-` identifikatori olinadi. Oldin arxivlangan urinishda ID bo‘lmasa, arxivdagi hujjat nomi ishlatiladi. Eski ma’lumotlarni oldindan ko‘chirish shart emas. Yangi server va brauzer kodini birga chiqarish kerak. Yangilanishdan oldin ochilgan sahifani qayta yuklash talab qilinishi mumkin.

Joriy urinish `attempts/{testId}_{studentId}` manzilida saqlanadi. Ruxsat bilan yangi urinish boshlanganda shu manzildagi avvalgi urinish o‘z ID si bilan arxivlanadi.

### 1.5.5.2. Kechikib topshirish va qayta ishlash ruxsatlari

**Kelishildi (C varianti).** Test egasi e’lon qilingan va bekor qilinmagan test uchun guruhning tasdiqlangan a’zosiga bir martalik ruxsat bera oladi. Server o‘quvchining holatiga qarab ruxsat turini tekshiradi.

| O‘quvchi holati | Ruxsat |
|---|---|
| Test hali ochilmagan | Berilmaydi. O‘qituvchi testni oldindan yopgan bo‘lsa ham dastlabki ochilish vaqti kutiladi. |
| Boshlamagan, umumiy kirish ochiq | Odatdagi tartibda boshlaydi. |
| Boshlamagan, umumiy kirish yopilgan | Kechikib topshirish (`makeup`) |
| Ishlayapti, muddati tugab baholanmagan yoki balli yaroqsiz | Berilmaydi. |
| Yakunlagan va baholangan, shu jumladan 0 ball | Qayta ishlash (`retake`). Natija e’lon qilingan bo‘lishi shart emas. |

- O‘qituvchi sababni yozadi va 1, 3, 6, 12, 24 yoki 48 soatni yoxud aniq mahalliy sana va vaqtni tanlaydi. Standart muddat 24 soat. Ruxsatni ishlatishdan oldin sababi bilan bekor qilish mumkin. Har bir sabab 1–500 belgidan iborat va faqat o‘qituvchiga ko‘rinadi.
- Muddat **boshlash uchun** qo‘yiladi. Ruxsat 18:00 da tugasa, 17:59 da boshlangan 30 daqiqalik test 18:29 gacha davom etadi. Aynan 18:00 da yangi urinishni boshlab bo‘lmaydi. Boshlangan urinishda qo‘shimcha vaqt va avtomatik baholashning odatdagi qoidalari ishlaydi.
- Umumiy kirish qayta ochilsa, birinchi marta topshirayotgan o‘quvchi shu oynada oddiy tartibda boshlaydi. Bunday boshlash bilan ishlatilmagan `makeup` ruxsati avtomatik bekor qilinib, sababi yoziladi. O‘quvchi boshlamasa, umumiy kirish yana yopilgach hali amal qiladigan ruxsatdan foydalanishi mumkin.
- Bitta test va o‘quvchi uchun bir vaqtda faqat bitta amaldagi ruxsat bor. Takroriy so‘rov muddatni uzaytirmaydi. Yangisini berishda va bekor qilishda oxirgi `permissionId` hamda joriy `X-Attempt-Id` tekshiriladi. O‘quvchining boshlash tasdig‘i test, o‘quvchi, joriy urinish va ruxsat versiyalariga bog‘langan.

**Natija va tarix**

1. Ruxsat berish, boshlash oynasini ko‘rish, bekor qilish yoki muddat tugashi joriy urinishni o‘zgartirmaydi. Avvalgi natijani ko‘rish uchun alohida tugma bor. O‘qituvchi avvalgi bahoni hali ham e’lon qila oladi.
2. Boshlash tranzaksiyasi test, a’zolik, urinish, ruxsat va muddatni qayta tekshiradi. Avvalgi urinish bo‘lsa, u `attemptHistory/{attemptId}` ga ko‘chadi. Yangi urinish va ruxsatdagi `usedAt`, `attemptId` birga yoziladi. Ikki qurilma ustma-ust boshlaganda ham bitta urinish yaratiladi.
3. Avvalgi natija o‘sha paytda ochiq bo‘lganligi `releasedAtArchive` da saqlanadi. `afterAll` rejimida kirish yopilib, barcha urinishlar baholangan bo‘lsa, yangi urinish boshlanishida butun guruhning e’lon bosqichi saqlanadi. Natijani oldindan ochib ko‘rish shart emas.
4. Yangi urinish paytida va uning bali e’lon qilinmaguncha o‘quvchi `previousReleasedId` orqali oxirgi ochiq natijani ko‘radi. Bir necha yashirin urinish avvalgi ochiq natijani almashtirmaydi. Server arxivdagi test, o‘quvchi, urinish, e’lon holati va amaldagi kalit versiyasini tekshiradi. Qayta hisoblangan ball va tegishli izoh ko‘rinadi. Yangi natija e’lon qilingach, oxirgi urinish bali va 1.5.5.3 bo‘yicha yakuniy ball alohida ko‘rsatiladi.

**Saqlash va eski ma’lumotlar**

- `permissions/{testId}_{studentId}` oxirgi ruxsatni saqlaydi. Ruxsat holati `available`, `used`, `expired` yoki `revoked` bo‘ladi. Server har safar o‘qiganda `expiresAt` bo‘yicha muddatni tekshiradi. Fon vazifasini kutish shart emas. Keyingi ruxsat berilganda avvalgisi yakuniy holati, sabablari, vaqtlar va mualliflar bilan `permissionHistory/{permissionId}` ga ko‘chadi.
- Eski tur va holat belgisisiz ruxsat yonida joriy urinish bo‘lsa, ruxsat ishlatilgan deb olinadi. Joriy urinishsiz eski ruxsat dastlabki ochilishdan keyin o‘z muddatigacha bir marta amal qiladi. Eski arxivlarda o‘sha paytdagi e’lon holati qayd etilmagan. Ularning ballari avtomatik ravishda ochilmaydi.

### 1.5.5.3. Yakuniy ballni hisoblash tartibi

**Kelishildi (C varianti).** O‘qituvchi test qoralamasida yakuniy ballni hisoblash tartibini tanlaydi. Test e’lon qilinganda tanlov saqlanadi va keyin o‘zgarmaydi. Testni qayta ochish, muddatni uzaytirish, ruxsat berish yoki kalitni tuzatish bu qoidani almashtirmaydi. O‘quvchi qoidani testlar ro‘yxatida, boshlashni tasdiqlashda va natija oynasida ko‘radi.

| `scorePolicy` | Hisoblash qoidasi | Ketma-ket 25, 28, 19 ball e’lon qilinsa |
|---|---|---|
| `best` | E’lon qilingan urinishlar orasidagi eng yuqori ball. Tenglikda shu ballni birinchi olgan urinish tanlanadi. | Yakuniy 28/30, oxirgi 19/30 |
| `latest` | Eng so‘nggi e’lon qilingan urinish bali | Yakuniy 19/30, oxirgi 19/30 |

- Yangi qoralamalarda standart qiymat `best`. Sozlamasi yo‘q eski test va qoralamalarda `latest` saqlanadi. Tahrirlash so‘rovida maydon tushirib qoldirilsa, mavjud tanlov saqlanadi.
- Test natijasini qachon e’lon qilish qoidasi alohida ishlaydi. Yakuniy ballga faqat e’lon qilingan urinishlar kiradi. E’lon qilingan 0 ball ham hisoblanadi. Hali ochiq baho bo‘lmasa, yakuniy ball yo‘q.
- O‘qituvchi joriy urinish bali, e’lon holati va yakuniy ballni alohida ko‘radi. O‘quvchining yangi bali yashirin bo‘lsa, server uning balini, kalit versiyasini va izohini uzatmaydi. Avvalgi ochiq natijalar o‘z kuchida qoladi. E’lon qilinmay tarixga o‘tgan urinish keyingi tasdiq bilan ochilmaydi.
- Har bir urinishning `previousReleasedId` maydoni avvalgi e’lon qilingan urinishga olib boradi. Server shu tartibda hisoblaydi. Bir millisekundda topshirilgan urinishlar ham adashmaydi. `latest` uchun birinchi ochiq baho yetarli. `best` uchun kerakli arxiv baholari shu o‘quvchi va test bo‘yicha guruhlab o‘qiladi.
- `score` joriy urinishga tegishli. `finalResult` yakuniy ball, jami, tanlangan urinish ID si, kalit versiyasi va tegishli tuzatish izohini qaytaradi. Baholar faqat faol kalit versiyasidan olinadi. Kalit tuzatilganda eng yuqori ball boshqa urinishga o‘tishi mumkin. Alohida eskirib qoladigan yakuniy ball nusxasi saqlanmaydi.
- Arxiv o‘qilmasa, bog‘lanish uzilsa yoki versiyalar mos kelmasa, taxminiy yakuniy ball ko‘rsatilmaydi. `finalUnavailable` orqali natijani yangilash tavsiya qilinadi. Urinish va uning javoblari saqlanadi.

### 1.5.5.4. O‘quvchi va o‘qituvchi uchun urinishlar tarixi

**Kelishildi (C varianti).** Har bir testda urinishlar eng yangisidan boshlab ko‘rsatiladi. Yakuniy ball va tanlangan urinish 1.5.5.3 dagi qoida bo‘yicha aniqlanadi. Yakuniy urinish boshqa sahifada bo‘lsa ham, uning bali birinchi sahifada ko‘rinadi.

| Kim | Qayerdan ochadi | Ko‘rinadigan ma’lumot |
|---|---|---|
| O‘quvchi | Testlar ro‘yxati yoki natija oynasi | Faqat o‘z urinishlari, holati, e’lon qilingan ballari, baholash tartibi va yakuniy natija |
| Test egasi | Natijalar ro‘yxatidagi har bir o‘quvchi, jumladan sobiq a’zolar | Har bir urinishning bali, sarflangan vaqti, yakunlanish sababi, e’lon holati va yakuniy ballga tanlangan urinish |

- O‘quvchi hozir ham guruhning tasdiqlangan a’zosi bo‘lishi kerak. Server uning ID sini hisobidan oladi. Bekor qilingan testga o‘quvchi kira olmaydi. Joriy natijaga testning e’lon qoidasi, arxivga esa aynan arxivlangan paytdagi `releasedAtArchive` qo‘llanadi. Yashirin ball, jami, tuzatish, ruxsat sababi, javoblar, kalit va kuzatuv ma’lumotlari o‘quvchining tarixiga uzatilmaydi.
- Test egasi yakunlangan urinishni alohida ochadi. Server `X-Attempt-Id`, tanlangan arxiv hujjati, test, o‘quvchi va egalikni tekshiradi. Javoblar saqlangan savol va variantlar tartibida amaldagi kalit bilan solishtiriladi. Baholash bilan bir xil qoida ishlatiladi. To‘g‘ri, noto‘g‘ri va javobsiz savollar alohida sanaladi.
- Sarflangan vaqt `submittedAt − startedAt` bo‘yicha hisoblanadi. Vaqti tugagan urinishda server baholagan vaqt davomiylikka qo‘shilmaydi. Qo‘shimcha daqiqalar, oynadan chiqishlar, aynan shu urinishni boshlash uchun ishlatilgan ruxsat sababi hamda tugallangan qayta baholashlar urinish ID si orqali topiladi. Ma’lumot saqlanmagan bo‘lsa, nol yoki taxminiy qiymat berilmaydi.
- `GET /api/student/history` va `GET /api/teacher/history` faqat o‘qiydi. Tarixni ochishdan urinish boshlanmaydi, baholanmaydi va e’lon qilinmaydi. Arxivga javob yozish yoki uni qayta topshirish mumkin emas.

**Sahifalash va eski testlar**

- Yangi test e’lon qilinganda sahifa sig‘imi 10 ta qilib belgilanadi. Har boshlashda `attemptNumber` yoziladi. Qayta boshlashda arxivning `historyPage` maydoni, yangi urinishning `previousAttemptId` havolasi va ruxsat bir tranzaksiyada saqlanadi. 12 ta urinish bo‘lsa, dastlab 12 va 11, keyin 10 dan 1 gacha ko‘rinadi.
- Har so‘rov ichida ma’lumotlar Firestore qaytargan bir xil `readTime` bilan o‘qiladi. Keyingi sahifa uchun `cursor` va `revision` yuboriladi. Test, joriy urinish yoki e’lon holati o‘zgarsa, server eskirgan sahifani rad etadi. Tafsilotlar faqat tanlangan urinishga yuklanadi.
- `best` uchun birinchi sahifada zarur bo‘lsa shu o‘quvchining e’lon qilingan arxiv baholari ham o‘qiladi. Keyingi sahifalarda yakuniy ball qayta hisoblanmaydi. Eski testlarda sahifa raqami yo‘qligi sababli server shu test va o‘quvchi arxivining qisqa yozuvlarini o‘qib, bog‘lanish va vaqt bo‘yicha tartiblaydi. Tartib aniq bo‘lmasa raqam noma’lum qoladi. Eski hujjatlar qayta yozilmaydi.

### 1.5.5.5. O‘quvchiga javoblar tahlilini ochish

**Kelishildi (C varianti).** Ballni e’lon qilish va javoblar tahlilini ochish alohida boshqariladi. O‘qituvchi qoralamada tahlil rejimini tanlaydi. Test e’lon qilingach rejim o‘zgarmaydi. O‘qituvchi tahlilni natijalar oynasida alohida tasdiqlaydi.

| `analysisMode` | O‘quvchiga ko‘rinadigan ma’lumot |
|---|---|
| `closed` | Tahlil yopiq. Yangi qoralama, sozlamasiz eski test yoki noma’lum rejim uchun standart qiymat. |
| `mistakes` | Noto‘g‘ri va javobsiz savollarning urinishdagi raqami, matni va holati. Server variantlar, tanlangan javoblar va kalitni yubormaydi. |
| `full` | Urinishda saqlangan tartibdagi savol va variantlar, o‘quvchi tanlovi va amaldagi kalit bo‘yicha to‘g‘ri javoblar. |

**Ochish shartlari**

1. Test egasi e’lon qilingan va bekor qilinmagan testni tanlaydi. Kirish yopilgan bo‘lishi, barcha boshlangan urinishlar amaldagi kalit bilan baholangan bo‘lishi va kamida bitta joriy natija e’lon qilingan bo‘lishi kerak. Guruhdan chiqarilgan o‘quvchilarning davom etayotgan urinishlari ham hisobga olinadi.
2. Ishlatilmagan amaldagi ruxsat yoki davom etayotgan qayta baholash bo‘lsa, tahlil ochilmaydi. Ruxsatni ishlatish, bekor qilish yoki muddati tugashini kutish mumkin.
3. Tahlil ochilishi testni qayta ochish, kechikib topshirish va qayta ishlashga yangi ruxsat berishni shu test uchun butunlay yopadi. Bu qoida ikkala tahlil rejimida ham amal qiladi. Tasdiqlash oynasidan qaytish hech narsani o‘zgartirmaydi.
4. Ochish amalining o‘zi ballarni e’lon qilmaydi. Hali e’lon qilinmagan joriy ball va tahlil yashirin qoladi. Joriy ball keyinroq e’lon qilinsa uning tahlili ham ko‘rinadi. E’lon qilinmay arxivlangan urinish yopiq qoladi.

**Server kafolatlari**

- `POST /api/teacher/analysis` test egasi, tanlangan rejim va ko‘rib chiqilgan test, urinishlar, ruxsatlar versiyalarini qayta tekshiradi. Tranzaksiya `attemptChanges`, `permissionChanges` va qayta baholash vazifasini ham o‘qiydi. Yangi ruxsat yoki urinish tasdiq bilan bir paytga to‘g‘ri kelsa, eskirgan amal rad etiladi.
- `analysisOpenedAt` va `analysisOpenedBy` bilan birga `auditLog/analysis_{testId}` ga test, o‘qituvchi, vaqt, rejim va kalit versiyasi yoziladi. Bir vaqtda berilgan ikki tasdiqdan faqat bittasi saqlanadi.
- `GET /api/student/analysis` faqat guruhning tasdiqlangan a’zosiga o‘zining e’lon qilingan urinishini ko‘rsatadi. Server `X-Attempt-Id`, test, o‘quvchi, e’lon holati, kalit versiyasi, savollar soni va hisoblangan ball mosligini tekshiradi. Ro‘yxat va tarix javoblarida kalit uzatilmaydi.
- Tahlil ochilgach ham o‘qituvchi kalitdagi xatoni odatdagi tartibda tuzata oladi. Yangi baholar faollashgach eski versiyaga so‘rov rad etiladi. O‘quvchi natijani yangilab, yangi kalitga mos tahlilni ko‘radi.

### 1.5.5.6. Savollarning boshqa testlarda ishlatilishi

**Kelishildi (C varianti).** O‘qituvchi savollar bankida va qoralamada savol qaysi testlarda ishlatilganini, guruh, test turi, holati, versiya mosligi va ochilgan tahlilni ko‘radi. Tekshiruv bitta o‘qituvchining barcha guruhlarini qamrab oladi. Boshqa o‘qituvchining testlari va guruhlari ko‘rsatilmaydi.

**Test turlari**

| Test turi | Boshqa test tahliliga ta’siri |
|---|---|
| Nazorat (`control`) | Birorta savol takrorlansa, nazorat yakunlanguncha shu savol qatnashgan boshqa testning tahlili kutiladi. Yangi qoralama va turi belgilanmagan eski testlar uchun standart qiymat. |
| Mashq (`practice`) | Boshqa test tahliliga to‘sqinlik qilmaydi. Mashqning o‘z tahlili ham boshqa guruhdagi nazorat savollarini muddatidan oldin ochishi mumkin, shu sababli nazorat tugashini kutadi. |

Test turi e’lon qilishda saqlanadi va keyin o‘zgarmaydi. Ikkala tur uchun ham 1.5.5.5 dagi o‘z testiga tegishli barcha shartlar amal qiladi.

**Tahlilni ochish**

1. Xatolar tahlili ham savol matnini ko‘rsatishi mumkin. Shu sababli `mistakes` va `full` rejimlarida testdagi barcha savollar tekshiriladi. Qoralama va bekor qilingan test kirishni cheklamaydi.
2. Hali boshlanmagan yoki kirish ochiq bo‘lgan e’lon qilingan nazorat himoyalanadi. Kirish yopilgach ham yakunlanmagan urinish, shaxsiy qo‘shimcha vaqt yoki ishlatilmagan amaldagi ruxsat qolsa, kutish davom etadi.
3. O‘qituvchi natijalar oynasida takrorlangan savollar sonini, har bir guruh va test bo‘yicha sababni, savolning asl tartib raqami va matnini ko‘radi. Bir savol uchta guruhda uchrasa, umumiy hisobda bir marta sanaladi.
4. To‘siq yo‘qolgach o‘qituvchi natijalarni yangilaydi va tahlilni alohida tasdiqlaydi. Server saqlashdan oldin holatni yana tekshiradi. Tekshiruv bajarilmasa tahlil yopiq qoladi. Ballar alohida e’lon qilinaveradi.

**Savol versiyasi va oldin ko‘rsatilgan savollar**

- Savol ID si va versiyasiga qo‘shimcha ravishda e’lon paytidagi matn va tartiblangan variantlarning SHA-256 qiymati `questionPrints` da saqlanadi. Unicode NFKC va ortiqcha bo‘shliqlarni birxillashtirish qo‘llanadi. Savolni ko‘chirish, mavzu yoki kalitni tuzatish, variantlar tartibini almashtirish avvalgi bog‘lanishni saqlaydi. Matn yoki variantlar tarkibi o‘zgargan versiya alohida hisoblanadi. Mazmuni bir xil, boshqacha yozilgan savollar avtomatik topilmaydi.
- Eski e’lon qilingan testlar uchun saqlangan `testContent` nusxasi ishlatiladi. Bankdagi keyingi tahrir eski testni o‘zgartirmaydi. Eski hujjatlar qayta yozilmaydi.
- Avval tahlili ochilgan savol yangi testga tushsa, ikkala test turi uchun ham server manba test, guruh, tahlil rejimi va yangi testdagi savol raqamlarini qaytaradi. Manba keyin bekor qilingan bo‘lsa ham ogohlantirish saqlanadi. Bu tahlilni ko‘rish mumkin bo‘lganini bildiradi. Muayyan o‘quvchi uni ko‘rganini isbotlamaydi.
- O‘qituvchi qoralamaga qaytishi yoki ogohlantirishni alohida tasdiqlashi mumkin. `X-Reuse-Revision` shu qoralama versiyasi va aynan ko‘rsatilgan manbalarga bog‘langan. Test e’lon qilinganda tasdiqlangan holat `acceptedExposure` ga yoziladi.
- Yopiq nazoratdagi savol keyinchalik boshqa test tahlilida ochilsa, nazoratni qayta ochish va yangi ruxsat berish cheklanadi. E’lon paytida tasdiqlangan eski ogohlantirishning o‘zi bunday cheklov qo‘ymaydi. Avvalgi natijalar va tarix saqlanadi.

**Bir vaqtdagi amallar va tekshiruv hajmi**

- `questionUsageChanges/{teacherId}` testni e’lon qilish, kirish muddatini o‘zgartirish va tahlilni ochish orasidagi o‘zgarishni qayd etadi. Nazoratni boshlash va ruxsat berish tranzaksiyalari ham shu hujjatni o‘qiydi. Yopilish chegarasida eskirgan so‘rov qayta tekshirish uchun rad etiladi.
- Tahlilni tasdiqlashda kesishgan yopiq nazoratlar uchun `attemptChanges` va `permissionChanges` ham tekshiriladi. Faol urinish va ruxsat so‘rovlari 30 tagacha test bo‘yicha guruhlanadi.
- Server bir o‘qituvchining testlaridan kerakli maydonlarni o‘qiydi. Bank uchun ID va matn bo‘yicha qidiruv ro‘yxatini bir marta tuzadi. O‘qishlar soni o‘qituvchi testlari, eski nusxalar va kesishgan nazoratlardagi ruxsatlar soni bilan o‘sadi.

### 1.5.5.7.1. Jadval o‘zgarganda e’lon qilingan natijani saqlash

**Kelishildi (C varianti).** E’lon sharti bajarilgan paytda o‘quvchi natija oynasini ochmagan bo‘lsa ham, uning bahosi test qayta ochilgach ko‘rinib turadi. Qayta ochilgandan keyin baholangan urinish o‘z davrining e’lon shartlarini kutadi. Kalit tuzatilsa, ko‘rinish saqlanadi va yangilangan ball ko‘rsatiladi. Guruhga a’zolik, testni bekor qilish va javoblar tahlili uchun oldingi qoidalar amal qiladi.

**Yopilish chegarasi**

Masalan, kirish 11:00 da yopiladi. O‘qituvchi muddatni 12:00 gacha uzaytirdi. Natija jadval Firestore’da saqlangan vaqtga bog‘liq.

| Jadval saqlangan vaqt | Avval baholangan urinish |
|---|---|
| 10:59:59.999 | Eski muddat tugamadi. Shu davrdagi e’lon qilinmagan ball yangi muddatni kutadi. |
| 11:00:00.000 yoki keyin | Eski muddat tugadi. `afterClose` rejimida tayyor ball saqlanadi. `afterAll` rejimida o‘sha vaqtda faol urinish qolmagan bo‘lishi ham kerak. |

- `instant` rejimida har bir baho hisoblanishi bilan ochiladi. `manual` rejimida muddatni o‘zgartirish o‘qituvchi tasdig‘i o‘rnini bosmaydi.
- O‘quvchi natijasi, tarix va o‘qituvchi ro‘yxatida eski jadvalning yopilish vaqti shu jadval o‘qilgan payt bilan solishtiriladi. So‘rovning o‘zida yangi baho saqlansa, bahoning saqlanish vaqti ishlatiladi. Tarixni o‘qish bazani o‘zgartirmaydi.
- Jadvalni uzaytirish tranzaksiyasi test, savollardan foydalanish holati, `attemptChanges` va kerakli urinishlarni tekshiradi. Ma’lumot o‘zgarsa, eskirgan qaror saqlanmaydi. O‘qituvchi yangilangan holatni ko‘rib qayta urinishi mumkin.
- So‘rov muddatdan oldin boshlansa, `scheduleBoundary` eski muddat va zarur bo‘lsa keyingi davr raqamini jadval bilan birga saqlaydi. Test hujjatining `updateTime` qiymati muddatga yetgan bo‘lsa, o‘qishlar darhol yangi davrni va avvalgi qat’iy yopilish chegarasini hisobga oladi. Eski qat’iy urinishga qaytadan vaqt berilmaydi.
- Muddat so‘rov davomida tugasa, server shu qarorni alohida maydonlarga ko‘chiradi. Uzilish bo‘lsa, keyingi o‘qishlar saqlangan chegara bilan ishlayveradi. E’lon qilingan testni o‘zgartiruvchi har bir amal `testWrites` orqali avvalgi chegarani saqlaydi yoki kuchga kirmagan bo‘lsa olib tashlaydi. Keyingi tahrir eski vaqtni o‘zgartira olmaydi.

**E’lon davrlari**

- Testdagi `resultsRound` baholash paytida urinishga yoziladi. Urinishning raqami testning amaldagi raqamidan kichik bo‘lsa, ball avvalgi davrda ochilgan. Eski hujjatlarda raqamsiz baho 0-davrga kiradi, avvalgi `resultsPublished` tasdig‘i ham hisobga olinadi.
- Har bir saqlangan yangi davr uchun `resultReleases/{testId}_{resultsRound}` yozuvi bir marta yaratiladi. U test, o‘qituvchi, rejim, davr, sabab, yopilish vaqti va kalit versiyasini saqlaydi. Qo‘lda tasdiqlanganda yangi baholar soni, kechiktirib yozilganda jadvalning avvalgi saqlanish vaqti ham qayd etiladi. Eski davrlar uchun taxminiy yozuvlar yaratilmaydi.
- Davrni saqlash sababi qo‘lda tasdiqlash, `afterAll` bo‘yicha guruh natijasini ochish, yopilgandan keyin yangi urinish boshlanishi yoki jadvalni qayta ochish bo‘lishi mumkin. Jurnal davr chegarasini qayd etadi. O‘quvchi aynan qachon ballini ko‘rganini bildirmaydi. `afterClose` rejimida jadval saqlanguncha baho paydo bo‘lishi mumkinligi uchun faol urinish bo‘lsa ham davr ajratiladi.
- Guruhdagi barcha urinishlar qayta yozilmaydi. Jadvalni uzaytirishda faol urinishni va zarur bo‘lsa shu davrdagi bahoni qidirish uchun har bir so‘rovda ko‘pi bilan bittadan hujjatning holati olinadi.

### 1.5.5.7.2. Barcha boshlangan urinishlarning bahosini tekshirish

**Kelishildi (C varianti).** `afterAll` rejimida yangi davrni ochish uchun kirish yopilgan va shu testdagi har bir joriy urinish amaldagi kalit bilan baholangan bo‘lishi kerak. A’zolikdan chiqarilgan o‘quvchining boshlangan urinishi ham hisobga olinadi. Testni boshlamaganlar, ishlatilmagan ruxsatlar va arxivdagi oldingi urinishlar yangi davrni kechiktirmaydi.

**Baho qachon tayyor hisoblanadi?**

- `submitted` holatidagi urinishning bali butun son bo‘lib, 0 dan savollar sonigacha bo‘lishi kerak. Maksimal ball musbat va testdagi savollar soniga teng bo‘lishi kerak. Eski testda ro‘yxat saqlanmagan bo‘lsa, urinishdagi musbat maksimal ball ishlatiladi.
- Yangi baholashda server javoblar va kalitdan ballni hisoblaydi. E’lon paytida saqlangan bahoning chegaralari, savollar soni, kalit versiyasi va faol qayta hisoblash natijasi tekshiriladi. Har safar barcha javoblar qaytadan hisoblanmaydi.
- Test va kalitning `keyVersion` va `gradeSet` qiymatlari mos bo‘lishi kerak. Eski hujjatdagi versiyasiz baho 1-versiyaga tegishli. `stagedGrade` faqat testda aynan shu baholar to‘plami faollashganda ishlatiladi. Bitta urinish ikki marta sanalmaydi.
- O‘qituvchi ro‘yxati, o‘quvchi natijasi, tarix, yakuniy ball, qayta kirish va jadval o‘zgarishi shu mezonlarga tayanadi. O‘qituvchi o‘ziga ko‘rinadigan ball bilan o‘quvchiga e’lon qilingan holatni alohida ko‘radi.

**Bir vaqtdagi amallar**

1. Server har bir avtomatik baholash paketida test versiyasi, tanlangan urinish va `attemptChanges/{testId}` ni bitta tranzaksiyada o‘qiydi. Oxirgi paketda muvaffaqiyatli hisoblangan yangi baholar va e’lon birga saqlanadi.
2. Tekshiruv bilan e’lon orasida o‘quvchi maxsus ruxsat bilan ish boshlasa, avvalgi qaror bekor qilinadi. E’lon oldin saqlangan bo‘lsa, avvalgi ball ochiq qoladi. Yangi urinish keyingi davrga tegishli.
3. Boshqa so‘rov natijalarni e’lon qilgan bo‘lsa, server so‘ralgan urinish hamon joriyligini, baho va kalit mosligini yana tekshiradi. Yangi davr ochilishi arxivdagi yashirin natijani ochmaydi.
4. Tekshiruv uzilsa, o‘quvchining saqlangan javoblari va oldin e’lon qilingan ballari saqlanadi. Jadvalni o‘zgartirish yoki yangi ruxsatni ishlatishda avvalgi davrni tekshirib bo‘lmasa, server 503 qaytaradi. Bunda jadval, arxiv va ruxsat o‘zgarmaydi.

**Tekshiruv hajmi**

- Tarixni o‘qish bazaga yozmaydi. Ochiq davr uchun takroriy hisoblash kerak emas. Davom etayotgan urinish aniqlansa, tarix sahifasi umumiy hisoblashni boshlamaydi.
- [Firestore hisoblash so‘rovlari](https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/runAggregationQuery) bir xil tranzaksiya yoki tarixning `readTime` vaqti bilan ishlaydi. Server shu testdagi jami urinishlar sonini yaroqli baholar va oxirgi paketda tekshirilgan urinishlar yig‘indisi bilan solishtiradi. Ball qiymatlari [so‘rov cheklovlari](https://firebase.google.com/docs/firestore/query-data/queries#query_limitations) doirasida 15 tadan guruhlanadi.
- Eski hujjatlarda maydonlar yetishmasa, qayta hisoblangan va asosiy baho bir vaqtda joriy ko‘rinsa yoki murakkab indeks talab qilinsa, server faqat baho uchun kerakli maydonlarni 100 tadan tekshiradi. To‘liq o‘qilmagan sahifa e’lon uchun asos bo‘la olmaydi.

## Mahalliy tekshiruv

Node.js 24 bilan loyiha papkasida `npm test` buyrug‘ini ishga tushiring. Sinovlar server funksiyalarini chaqiradi va Firestore javoblarini xotirada taqlid qiladi. Haqiqiy bazaga ulanilmaydi. Lint va build uchun `npm run lint` hamda `npm run build` buyruqlari ishlatiladi.
