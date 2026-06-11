import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyAqcSlqCjXKq6rA_xPQ3Qm8y3tRK2g-MN4",
  authDomain: "emergencysafetysystem.firebaseapp.com",
  projectId: "emergencysafetysystem",
  storageBucket: "emergencysafetysystem.firebasestorage.app",
  messagingSenderId: "728511949401",
  appId: "1:728511949401:web:7f21451446fa32c589df48",
  measurementId: "G-5HZ7Z1PJQZ"
};

const app = initializeApp(firebaseConfig);

export const db = getFirestore(app);