import "server-only";
import { sendNotification, WebPushError } from "web-push";
import { db } from "@/lib/admin/db";

type Sub = { endpoint: string; p256dh: string; auth: string };

function vapid() {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = process.env;
  if (!publicKey || !privateKey) return null;
  return { subject: process.env.ADMIN_ORIGIN?.replace(/\/$/, "") || "https://joowonkim.me", publicKey, privateKey };
}

export const pushPublicKey = () => vapid()?.publicKey ?? null;

/** 구독한 모든 기기로 알림. 실패해도 흐름은 계속하고, 만료된 구독(404·410)은 지운다. 보낸 기기 수를 돌려준다. */
export async function push(title: string, body: string, url = "/admin/jk") {
  const vapidDetails = vapid();
  if (!vapidDetails) return 0;
  const subs = (await db.prepare("SELECT endpoint,p256dh,auth FROM jkos_push_subs").all().catch(() => [])) as Sub[];
  const payload = JSON.stringify({ title, body: body.slice(0, 300), url });
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        await sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { vapidDetails, TTL: 3600, timeout: 10_000 });
        sent++;
      } catch (e) {
        if (e instanceof WebPushError && (e.statusCode === 404 || e.statusCode === 410))
          await db.prepare("DELETE FROM jkos_push_subs WHERE endpoint=?").run(s.endpoint).catch(() => {});
      }
    }),
  );
  return sent;
}

/** 텔레그램용 메시지(HTML 가능)를 푸시로: 첫 줄은 제목, 나머지는 본문. */
export function pushMessage(text: string, url = "/admin") {
  const plain = text.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const [title, ...rest] = plain.trim().split("\n");
  return push(title, rest.join("\n").trim(), url);
}
