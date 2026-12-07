// 관리자 PWA 서비스워커: 웹 푸시를 받아 알림으로 띄우고, 누르면 J.K 탭을 연다. 캐시·fetch 처리는 하지 않는다.
const SW = `
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil(self.registration.showNotification(d.title || "J.K", {
    body: d.body || "",
    icon: "/android-icon-192x192.png",
    badge: "/android-icon-96x96.png",
    data: { url: d.url || "/admin/jk" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/admin/jk", self.location.origin).href;
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const w = list.find((c) => c.url.startsWith(self.location.origin + "/admin"));
    if (!w) return self.clients.openWindow(url);
    await w.focus();
    try { await w.navigate(url); } catch {}
  })());
});
`;

export const dynamic = "force-static";

export function GET() {
  return new Response(SW, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" } });
}
