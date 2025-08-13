// firebaseConfig.js (ESM + CDN, con Firestore y persistencia offline)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.3/firebase-app.js";
import {
  getFirestore,
  enableIndexedDbPersistence,
  collection, doc, setDoc, addDoc, updateDoc, deleteDoc,
  getDocs, getDoc, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.3/firebase-firestore.js";

// Tu configuración
const firebaseConfig = {
  apiKey: "AIzaSyCaTqgIugA4VzCiyAldVdtrUF0DQmyqeMs",
  authDomain: "finance-9ccae.firebaseapp.com",
  projectId: "finance-9ccae",
  storageBucket: "finance-9ccae.firebasestorage.app",
  messagingSenderId: "667639335536",
  appId: "1:667639335536:web:5cc8d8b01f65f6e3e4c2b5"
};

// Inicializa Firebase
export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);

// Activa persistencia offline (si falla en Safari/privado, no rompe)
enableIndexedDbPersistence(db).catch(() => { /* noop */ });

// Re-export utilidades de Firestore (para importarlas desde app.js)
export {
  collection, doc, setDoc, addDoc, updateDoc, deleteDoc,
  getDocs, getDoc, onSnapshot
};
