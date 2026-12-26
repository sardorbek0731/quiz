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

## Mahalliy tekshiruv

Node.js 24 bilan loyiha papkasida `npm test` buyrug‘ini ishga tushiring. Sinovlar server funksiyalarini chaqiradi va Firestore javoblarini xotirada taqlid qiladi. Haqiqiy bazaga ulanilmaydi. Lint va build uchun `npm run lint` hamda `npm run build` buyruqlari ishlatiladi.
