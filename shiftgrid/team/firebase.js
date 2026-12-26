// The Firebase web SDK, loaded from Google's CDN (pinned version, no build step needed).
// Keep this version in step with a release that exists at https://www.gstatic.com/firebasejs/.
export { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
export {
  getAuth, signInAnonymously, onAuthStateChanged, signOut, deleteUser, connectAuthEmulator,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
export {
  getFirestore, connectFirestoreEmulator, doc, collection, getDoc, setDoc, addDoc, updateDoc,
  deleteDoc, onSnapshot, query, where, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
export {
  getMessaging, getToken, deleteToken, isSupported,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-messaging.js";
