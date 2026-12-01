import type { MailSettingsView } from "@tallis/contracts";
import type { NotificationsPanel } from "./notifications.ts";
import { t } from "./i18n.ts";

// Match the cell's unseen-only completion policies: push after 2 minutes, mail after 10.
// This explains how to come back; it does not claim the result being viewed was sent.
export function deliveryLine(start: string | null, end: string, push: NotificationsPanel | null, mail: MailSettingsView | null): string | null {
  const elapsed = start === null ? NaN : Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(elapsed)) return null;
  const phone = elapsed >= 120_000 && !push?.blocked && !push?.error && push?.view?.on === true && push.view.kinds.done === true
    && push.here !== null && push.view.devices.some((device) => device.id === push.here);
  const email = elapsed >= 600_000 && mail?.address && mail.mail !== "none" && mail.notices?.on === true && mail.notices.to !== null
    && mail.allowed.some((item) => item.address === mail.notices!.to);
  return phone && email ? t("chat.delivery.both") : phone ? t("chat.delivery.push") : email ? t("chat.delivery.email") : null;
}
