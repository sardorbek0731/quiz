import { History } from "../../shared/History";
const labels = {
  block: "Bloklash",
  unblock: "Blokdan chiqarish",
  syncBlocked: "Profilni yangilash (bloklangan)",
  syncEnabled: "Profilni yangilash (faol)",
  requestReset: "Parolni tiklash so‘rovi",
  issueReset: "Tiklash kodini tayyorlash",
};
interface Entry {
  id: string;
  at: string;
  actor: string;
  action: keyof typeof labels;
  confirmed: boolean;
}

export function AccountHistory({ uid }: { uid: string }) {
  return (
    <History<Entry>
      key={uid}
      url={"/api/admin/users?history=" + encodeURIComponent(uid)}
      title="Amallar tarixi"
      render={(e) => (
        <>
          {new Date(e.at).toLocaleString("uz-UZ")} · {labels[e.action]} ·{" "}
          {e.action === "requestReset" ? "O‘qituvchi" : "Administrator"} ID —{" "}
          {e.actor} · {e.confirmed ? "Tasdiqlandi" : "Natija tasdiqlanmadi"}
        </>
      )}
    >
      <p>
        Akkaunt ID — {uid}. Kod tayyorlanishi parol o‘zgarganini bildirmaydi.
      </p>
    </History>
  );
}
