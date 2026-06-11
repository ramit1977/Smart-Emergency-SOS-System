// Import the functions you need
import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";

// Your Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyAqcSlqCjXKq6rA_xPQ3Qm8y3tRK2g-MN4",
  authDomain: "emergencysafetysystem.firebaseapp.com",
  projectId: "emergencysafetysystem",
  storageBucket: "emergencysafetysystem.firebasestorage.app",
  messagingSenderId: "728511949401",
  appId: "1:728511949401:web:7f21451446fa32c589df48",
  measurementId: "G-5HZ7Z1PJQZ"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Initialize Firestore
export const db = getFirestore(app);