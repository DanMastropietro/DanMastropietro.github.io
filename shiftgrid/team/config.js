// Firebase web app settings for the ShiftGrid project (Project settings > Your apps > ShiftGrid Team Web).
// These values are meant to be public: access is controlled by firebase/firestore.rules.
export const firebaseConfig = {
  apiKey: "AIzaSyBTNIjVh9rmXApTdnxrlD_tjPx4kszIm8E",
  authDomain: "shiftgrid-f7fbb.firebaseapp.com",
  projectId: "shiftgrid-f7fbb",
  storageBucket: "shiftgrid-f7fbb.firebasestorage.app",
  messagingSenderId: "330903473314",
  appId: "1:330903473314:web:9bda7c210598b2f4371bfb",
};

// Web push key for employee alerts: Firebase console > Project settings > Cloud Messaging >
// Web configuration > Web Push certificates > Generate key pair, then paste the public key here.
// While it's empty the page doesn't offer alerts.
export const vapidKey = "BOj7mL3zsZAs8K5kQa2trdm0oAW4GOaAuT23Mf7fY4NzO-BbKLETKgx0Mrbj-1oQmGDit7Rd7y2nsIGBGxGNtU0";
