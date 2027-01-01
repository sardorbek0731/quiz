const busy =
  "Bu test boshqa oynada ochiq. O‘sha oynada davom eting yoki javoblar saqlangach, u yerdan «Orqaga» tugmasi bilan chiqing.";
const unavailable =
  "Oynalarni tekshirib bo‘lmadi. Testni yangilangan brauzerda oching.";

// Qulf faqat shu o‘quvchining shu testiga tegishli. Yashirin yoki
// internetsiz qolgan oyna ham tasdiqlanmagan javoblarga ega bo‘lishi mumkin.
export function testWindow(uid: string) {
  let current: { id: string; release: () => void } | undefined;

  function owns(id: string) {
    return current?.id === id;
  }

  function release() {
    current?.release();
    current = undefined;
  }

  async function acquire(
    testId: string,
  ): Promise<{ id: string } | { error: string } | undefined> {
    if (current) return { error: busy };
    const id = crypto.randomUUID();
    const held = new Promise<void>((done) => {
      current = { id, release: done };
    });
    const error = await new Promise<string>((resolve, reject) => {
      const name = JSON.stringify(["quiz", uid, testId]);
      // Navbatda kutmaymiz. Birinchi oyna yopilganda ikkinchisida
      // o‘quvchining tasdig‘isiz test ochilmasin.
      navigator.locks
        .request(name, { ifAvailable: true }, (lock) => {
          resolve(lock ? "" : busy);
          return held;
        })
        .catch(reject);
    }).catch(() => unavailable);
    if (!owns(id)) return;
    if (error) {
      release();
      return { error };
    }
    return { id };
  }

  return { acquire, release, owns, held: () => !!current };
}
