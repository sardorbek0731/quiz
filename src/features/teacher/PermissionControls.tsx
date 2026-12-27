import { useState, type SubmitEvent } from "react";

type Kind = "makeup" | "retake";
export interface Permission {
  permissionId: string;
  type: Kind;
  reason?: string;
  grantedBy?: string;
  grantedAt?: string;
  expiresAt: string;
  status: "available" | "used" | "expired" | "revoked";
  usedAt?: string;
  revokedAt?: string;
  revokeReason?: string;
  revokedBy?: string;
}
const kind = { makeup: "Kechikib topshirish", retake: "Qayta ishlash" };
const state = {
  available: "Amalda",
  used: "Ishlatilgan",
  expired: "Muddati tugagan",
  revoked: "Bekor qilingan",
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

export function PermissionControls({
  permission,
  history,
  canGrant,
  enabled,
  busy,
  onSave,
}: {
  permission?: Permission;
  history: Permission[];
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
  const records = permission && !revoke ? [permission, ...history] : history;
  return (
    <>
      {revoke && <PermissionRecord item={permission} />}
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
      {records.length > 0 && (
        <details>
          <summary>Ruxsatlar tarixi ({records.length})</summary>
          <ol>
            {records.map((item) => (
              <li key={item.permissionId}>
                <PermissionRecord item={item} />
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}
