// Shows ShiftGrid alerts (swap asks, approvals) when the employee page isn't open.
// Classic service worker with the compat SDK, so it works in every browser that has web push.
// Keep the version in step with firebase.js and the config with config.js.
importScripts(
  "https://www.gstatic.com/firebasejs/13.5.1/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/13.5.1/firebase-messaging-compat.js",
);

firebase.initializeApp({
  apiKey: "AIzaSyBTNIjVh9rmXApTdnxrlD_tjPx4kszIm8E",
  authDomain: "shiftgrid-f7fbb.firebaseapp.com",
  projectId: "shiftgrid-f7fbb",
  storageBucket: "shiftgrid-f7fbb.firebasestorage.app",
  messagingSenderId: "330903473314",
  appId: "1:330903473314:web:9bda7c210598b2f4371bfb",
});
// The server sends "notification" messages, which this displays by itself; a tap opens the page.
firebase.messaging();
