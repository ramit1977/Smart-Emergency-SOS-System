import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: process.env.REACT_APP_FIREBASE_API_KEY || "AIzaSyAqcSlqCjXKq6rA_xPQ3Qm8y3tRK2g-MN4",
  authDomain: process.env.REACT_APP_FIREBASE_AUTH_DOMAIN || "emergencysafetysystem.firebaseapp.com",
  projectId: process.env.REACT_APP_FIREBASE_PROJECT_ID || "emergencysafetysystem",
  storageBucket: process.env.REACT_APP_FIREBASE_STORAGE_BUCKET || "emergencysafetysystem.firebasestorage.app",
  messagingSenderId: process.env.REACT_APP_FIREBASE_MESSAGING_SENDER_ID || "728511949401",
  appId: process.env.REACT_APP_FIREBASE_APP_ID || "1:728511949401:web:7f21451446fa32c589df48"
};

const app = initializeApp(firebaseConfig);

export const db = getFirestore(app);
