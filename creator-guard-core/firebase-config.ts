import { initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';

function getRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

const firebaseConfig = {
  apiKey: getRequiredEnv('FIREBASE_API_KEY'),
  authDomain: getRequiredEnv('FIREBASE_AUTH_DOMAIN'),
  projectId: getRequiredEnv('FIREBASE_PROJECT_ID'),
  storageBucket: getRequiredEnv('FIREBASE_STORAGE_BUCKET'),
};

const app = initializeApp(firebaseConfig);

export const db = getFirestore(app);