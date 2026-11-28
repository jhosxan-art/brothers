/* Service worker de los CLIENTES: recibe las promociones push de Brother's Deliverys con la app cerrada. */
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");
firebase.initializeApp({
  apiKey: "AIzaSyD_Rl3u322VMFNyOqVflaSXqDxTTTid_lM",
  authDomain: "brothers-deliverys.firebaseapp.com",
  databaseURL: "https://brothers-deliverys-default-rtdb.firebaseio.com",
  projectId: "brothers-deliverys",
  messagingSenderId: "985252496445",
  appId: "1:985252496445:web:71cc6ca8c92692f4b39654"
});
firebase.messaging();   // las notificaciones con «notification» las muestra el navegador solas
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  const url = (d.FCM_MSG && d.FCM_MSG.fcmOptions && d.FCM_MSG.fcmOptions.link) || d.link || "./cliente-app.html";
  const pid = (d.FCM_MSG && d.FCM_MSG.data && d.FCM_MSG.data.id) || d.id || (url.match(/[?&]promo=([A-Za-z0-9_-]+)/) || [])[1] || "";
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((l) => {
    for (const c of l) { if ("focus" in c) { try { if (pid) c.postMessage({ promo: pid }); } catch (_) {} return c.focus(); } }
    return clients.openWindow(url);
  }));
});
