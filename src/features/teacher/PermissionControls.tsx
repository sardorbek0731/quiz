import { useState, type SubmitEvent } from "react";
import { api } from "../../shared/api";

type Kind = "makeup" | "retake";
export interface Permission {
  permissionId: string;
  type: Kind;
  reason?: string;
  grantedBy?: string;
  grantedAt?: string;
  expiresAt: string;
  status: "available" | "used" | "expired" | "revoked" | "cancelled";
  usedAt?: string;
  revokedAt?: string;
  revokeReason?: string;
  revokedBy?: string;
}
export type PermissionSummary =
  | Permission
  | {
      permissionId: string;
      status: Exclude<Permission["status"], "available">;
    };
type HistoryProps = { testId: string; studentId: string; revision: string };
type HistoryPage = {
  items: Permission[];
  nextCursor: string | null;
  byId: boolean;
};
const kind = { makeup: "Kechikib topshirish", retake: "Qayta ishlash" };
const state = {
  available: "Amalda",
  used: "Ishlatilgan",
  expired: "Muddati tugagan",
  revoked: "Bekor qilingan",
  cancelled: "Test bekor qilingani uchun kuchini yo‘qotgan",
};
const date = (value: string) => new Date(value).toLocaleString();

function PermissionRecord({ item }: { item: Permission }) {
  return (
    <div>
      <strong>
        {kind[item.type]} — {state[item.status]}
      </strong>
      {item.grantedAt && <div>Berildi — {date(item.grantedAt)}</div>}
      <div>Boshlash muddati — {date(item.expiresAt)}</div>
      {item.reason && <div>Sabab — {item.reason}</div>}
      {item.usedAt && <div>Boshlandi — {date(item.usedAt)}</div>}
      {item.revokedAt && (
        <div>
          {item.revokedBy === "system"
            ? "Avtomatik bekor qilindi"
            : "Bekor qilindi"}{" "}
          — {date(item.revokedAt)}. {item.revokeReason}
        </div>
      )}
    </div>
  );
}

function PermissionHistory(props: HistoryProps) {
  const [data, setData] = useState<HistoryPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    setBusy(true);
    setError("");
    const query = new URLSearchParams({
      ...props,
      ...(data?.nextCursor && { cursor: data.nextCursor }),
    });
    try {
      const response = await api("/api/teacher/permission-history?" + query);
      if (!response.ok) {
        if (response.status < 500) setData(null);
        setError(
          (await response.json()).error ||
            "Ruxsatlar tarixini yuklab bo‘lmadi.",
        );
        return;
      }
      const page: HistoryPage = await response.json();
      setData(data ? { ...page, items: [...data.items, ...page.items] } : page);
    } catch {
      setError("Ruxsatlar tarixini yuklab bo‘lmadi. Qayta urinib ko‘ring.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={busy}
        aria-expanded={!!data}
        onClick={() => {
          if (!data) return void load();
          setData(null);
          setError("");
        }}
      >
        {data ? "Ruxsatlar tarixini yopish" : "Ruxsatlar tarixi"}
      </button>
      {busy && <span role="status"> Ruxsatlar yuklanmoqda…</span>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <section aria-label="Ruxsatlar tarixi">
          {data.byId && <p>Arxivdagi ruxsatlar ID bo‘yicha tartiblangan.</p>}
          {data.items.length === 0 && <p>Oldingi ruxsatlar yo‘q.</p>}
          <ol>
            {data.items.map((item) => (
              <li key={item.permissionId}>
                <PermissionRecord item={item} />
              </li>
            ))}
          </ol>
          {data.nextCursor && (
            <button type="button" disabled={busy} onClick={load}>
              Yana yuklash
            </button>
          )}
        </section>
      )}
    </>
  );
}

export function PermissionControls({
  permission,
  testId,
  studentId,
  revision,
  canGrant,
  enabled,
  busy,
  onSave,
}: {
  permission?: PermissionSummary;
  testId: string;
  studentId: string;
  revision?: string;
  canGrant?: Kind;
  enabled: boolean;
  busy: boolean;
  onSave: (body: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState("24");
  const revoke = permission?.status === "available";
  const label = revoke
    ? "Ruxsatni bekor qilish"
    : canGrant && kind[canGrant] + "ga ruxsat";
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const reason = String(data.get("reason")).trim();
    const base = { reason, permissionId: permission?.permissionId };
    if (revoke) return onSave({ ...base, action: "revoke" });
    const end =
      hours === "custom"
        ? { expiresAt: new Date(String(data.get("end"))).toISOString() }
        : { hours: Number(hours) };
    onSave({ ...base, action: "grant", type: canGrant, ...end });
  }
  return (
    <>
      {revoke && <PermissionRecord item={permission} />}
      {permission?.status === "cancelled" && (
        <div>Ruxsat test bekor qilinganda kuchini yo‘qotgan.</div>
      )}
      {enabled &&
        label &&
        (!open ? (
          <button disabled={busy} onClick={() => setOpen(true)}>
            {label}
          </button>
        ) : (
          <form onSubmit={submit}>
            <strong>{label}</strong>
            {!revoke && (
              <>
                <p>
                  Ruxsat bir marta ishlaydi. Muddat ichida boshlagan o‘quvchiga
                  to‘liq vaqt beriladi.
                </p>
                <label>
                  Boshlash muddati{" "}
                  <select
                    value={hours}
                    onChange={(e) => setHours(e.target.value)}
                  >
                    {[1, 3, 6, 12, 24, 48].map((n) => (
                      <option value={n} key={n}>
                        {n} soat
                      </option>
                    ))}
                    <option value="custom">Aniq sana va vaqt</option>
                  </select>
                </label>{" "}
                {hours === "custom" && (
                  <label>
                    Mahalliy vaqt{" "}
                    <input type="datetime-local" name="end" required />
                  </label>
                )}
              </>
            )}
            <label>
              {revoke ? "Bekor qilish sababi" : "Ruxsat berish sababi"}{" "}
              <input
                name="reason"
                maxLength={500}
                required
                pattern={".*\\S.*"}
              />
            </label>
            <button disabled={busy}>
              {revoke ? "Bekor qilishni tasdiqlash" : "Ruxsat berish"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Ortga
            </button>
          </form>
        ))}
      {revision && (
        <PermissionHistory
          key={revision}
          testId={testId}
          studentId={studentId}
          revision={revision}
        />
      )}
    </>
  );
}
