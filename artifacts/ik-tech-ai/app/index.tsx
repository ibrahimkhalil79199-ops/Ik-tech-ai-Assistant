import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  Alert as NativeAlert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable as RNPressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  useColorScheme,
  ActivityIndicator,
  AppState,
  BackHandler,
  Keyboard,
  Linking,
  Share,
  Switch,
  PanResponder,
} from 'react-native';
import AsyncStorage from '@/lib/storage';

import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Speech from 'expo-speech';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useFonts } from 'expo-font';

import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';

import {
  clearHistory,
  createConversation,
  deleteConversation,
  generateMessageId,
  loadHistory,
  saveConversation,
  streamChat,
  ChatConversation,
  ChatMessage,
} from '@/lib/chat';

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  GoogleAuthProvider,
  OAuthProvider,
  signInWithCredential,
  signInWithPopup,
signInWithRedirect,
getRedirectResult,
  updatePassword,
  sendPasswordResetEmail,
  onAuthStateChanged,
  signOut,
  type User,
} from 'firebase/auth';

import firebaseApp, { auth, db } from '@/firebase';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
} from 'firebase/firestore';

const SUGGESTIONS = [
  'Explain something to me',
  'Help me learn programming',
  'Translate this for me',
  'Help me solve a problem',
];

type SelectedImage = {
  uri: string;
  mimeType?: string;
};

// A file waiting to be sent. `fullText` keeps the whole text of a text/code file (only used for splitting it into parts).
type AttachedDoc = { uri: string; name: string; mimeType: string; text?: string; fullText?: string; fileKey?: string };
// Text, pictures and files the user typed or picked but has not sent yet (kept when the app is closed).
type DraftSnapshot = { text: string; images: SelectedImage[]; docs: AttachedDoc[]; at: number };
const DRAFTS_KEY = 'ik-tech-ai:drafts:v1';
// One part produced when the user asks the app to split a file.
type SplitFile = { name: string; mimeType: string; size: number; text?: string; uri?: string };
const MAX_ATTACHMENTS = 10;

// ───────────────── Optional native modules (the app still runs if they are not installed) ─────────────────
let ClipboardModule: any = null;
try { ClipboardModule = require('expo-clipboard'); } catch (_error) { ClipboardModule = null; }
type DialogButton = { text?: string; style?: 'default' | 'cancel' | 'destructive'; onPress?: () => void };
type DialogState = { title: string; message?: string; buttons: DialogButton[]; cancelable: boolean };
let dialogListener: ((dialog: DialogState | null) => void) | null = null;

// Same call style as React Native's Alert.alert, but drawn by the app itself so it always shows.
const Alert = {
  alert: (title: string, message?: string, buttons?: DialogButton[], options?: { cancelable?: boolean }) => {
    if (dialogListener) {
      dialogListener({ title, message, buttons: buttons && buttons.length ? buttons : [{ text: 'OK' }], cancelable: options?.cancelable !== false });
      return;
    }
    NativeAlert.alert(title, message, buttons as any, options as any);
  },
};

function AppDialogHost() {
  const [dialog, setDialog] = useState<DialogState | null>(null);
  useEffect(() => {
    dialogListener = setDialog;
    return () => { if (dialogListener === setDialog) dialogListener = null; };
  }, []);
  const close = (button?: DialogButton) => {
    setDialog(null);
    if (button?.onPress) setTimeout(() => button.onPress && button.onPress(), 60);
  };
  if (!dialog) return null;
  const stacked = dialog.buttons.length > 2;
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={() => { if (dialog.cancelable) close(dialog.buttons.find((button) => button.style === 'cancel')); }}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.62)', alignItems: 'center', justifyContent: 'center', padding: 26 }}>
        <View style={{ width: '100%', maxWidth: 360, borderRadius: 22, backgroundColor: uiLightMode ? '#ffffff' : '#13202f', borderWidth: 1, borderColor: uiLightMode ? '#d5deea' : '#223650', padding: 20 }}>
          <Text style={{ color: uiLightMode ? '#142033' : '#ffffff', fontSize: 18, fontWeight: '800', marginBottom: dialog.message ? 8 : 16 }}>{dialog.title}</Text>
          {dialog.message ? (
            <ScrollView style={{ maxHeight: 260, marginBottom: 16 }}>
              <Text style={{ color: uiLightMode ? '#526176' : '#c4d3e6', fontSize: 15, lineHeight: 22 }}>{dialog.message}</Text>
            </ScrollView>
          ) : null}
          <View style={{ flexDirection: stacked ? 'column' : 'row', gap: 10 }}>
            {dialog.buttons.map((button, index) => {
              const destructive = button.style === 'destructive';
              const cancel = button.style === 'cancel';
              return (
                <Pressable
                  key={`${button.text}-${index}`}
                  onPress={() => close(button)}
                  style={{ flex: stacked ? undefined : 1, minHeight: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, backgroundColor: destructive ? 'rgba(255,90,90,0.18)' : cancel ? (uiLightMode ? '#e5edf6' : '#223650') : '#2563a8' }}
                >
                  <Text style={{ color: destructive ? (uiLightMode ? '#d92d20' : '#ff7b7b') : (cancel && uiLightMode) ? '#142033' : '#ffffff', fontSize: 15, fontWeight: '800' }}>{button.text || 'OK'}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>
    </Modal>
  );
}

// Makes a generated picture much smaller (JPEG, max 1024 px) so the Library does not run out of storage.
const compressImageDataUri = async (dataUri: string): Promise<string> => {
  try {
    const browser: any = globalThis as any;
    if (Platform.OS === 'web' && browser.document) {
      return await new Promise<string>((resolve) => {
        const img = new browser.Image();
        img.onload = () => {
          const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
          const canvas = browser.document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const context = canvas.getContext('2d');
          if (!context) { resolve(dataUri); return; }
          context.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.8));
        };
        img.onerror = () => resolve(dataUri);
        img.src = dataUri;
      });
    }
    if (ImageManipulatorModule?.manipulateAsync) {
      const result = await ImageManipulatorModule.manipulateAsync(dataUri, [{ resize: { width: 1024 } }], { compress: 0.8, format: 'jpeg', base64: true });
      if (result?.base64) return `data:image/jpeg;base64,${result.base64}`;
    }
  } catch (_error) { /* keep the original picture */ }
  return dataUri;
};

// ── Images through chat: the app understands "create ..." and "edit ..." messages ──
const IMAGE_NOUNS = 'image|images|picture|pictures|photo|photos|illustration|logo|poster|drawing|painting|wallpaper|portrait|artwork|art|icon|banner|flyer|cartoon|avatar|sketch|thumbnail|sticker';
const NOT_IMAGE_WORDS = /\b(code|script|function|program|app|application|website|webpage|html|css|python|javascript|java|sql|essay|story|poem|poetry|list|plan|email|letter|table|report|summary|document|doc|file|spreadsheet|song|lyrics|message|post|caption|name|names|title|idea|ideas|question|questions|quiz|schedule|resume|cv|speech|joke|jokes|recipe|sentence|paragraph|translation|account|folder|project|chart|graph|diagram|chat|password|username|nickname|number|numbers|key|random|text|prompt|outline|presentation|slide|slides|note|notes)\b/i;
const POLITE_START = '(please\\s+|pls\\s+|kindly\\s+|can you\\s+|could you\\s+|i want you to\\s+|i want\\s+|i need\\s+)?';

const detectImageIntent = (text: string, hasImage: boolean): 'create' | 'edit' | null => {
  const lower = text.trim().toLowerCase();
  if (lower.length < 6) return null;
  if (/^\/(image|imagine|draw)\b/.test(lower)) return hasImage ? 'edit' : 'create';
  if (hasImage) {
    const editVerb = /\b(edit|combine|merge|blend|mix|join|swap|haɗa|haxa|hade|hada|change|replace|remove|erase|delete|add|make it|make the|make this|turn it|turn this|convert|enhance|brighten|brightness|darken|blur|sharpen|retouch|colorize|colourise|restore|cartoon|background|filter|crop|gyara|canza|cire|goge|ƙara|kara|haskaka)\b/;
    const analysisWord = /\b(what|who|which|where|why|how|describe|explain|read|extract|text|translate|ocr|transcribe|copy|identify|tell me|menene|wane|wace|bayyana|fassara|rubutu|rubutun|karanta|fitomin|fito min)\b/;
    return editVerb.test(lower) && !analysisWord.test(lower) ? 'edit' : null;
  }
  if (/(ƙirƙiri|kirkiri|kirkira|zana|yi min|yi mini|kera|fito min da|fitomin da)\b.*\b(hoto|hotuna|hoton|zane|tambari|logo)/.test(lower)) return 'create';
  if (new RegExp('^' + POLITE_START + '(create|generate|draw|paint|imagine|design|make|produce|sketch|render)\\b').test(lower) && !NOT_IMAGE_WORDS.test(lower)) {
    const needsNoun = new RegExp('^' + POLITE_START + '(make|design|produce|render)\\b').test(lower);
    if (needsNoun && !new RegExp('\\b(' + IMAGE_NOUNS + ')\\b').test(lower)) return null;
    return 'create';
  }
  return null;
};

const readImageAsDataUrl = async (uri: string, mimeType?: string): Promise<string> => {
  if (uri.startsWith('data:')) return uri;
  if (Platform.OS === 'web') {
    const browser: any = globalThis as any;
    const blob = await (await browser.fetch(uri)).blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new browser.FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read the image.'));
      reader.readAsDataURL(blob);
    });
  }
  const FileSystem = await import('expo-file-system/legacy');
  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  return `data:${mimeType || 'image/jpeg'};base64,${base64}`;
};

// ───────────────── Keeping attached files on the web (so they still open after the page is reloaded) ─────────────────
const FILES_DB_NAME = 'ik-tech-ai-files';
const FILES_DB_STORE = 'files';
const openFilesDb = () => new Promise<any>((resolve, reject) => {
  const idb = (globalThis as any).indexedDB;
  if (!idb) { reject(new Error('Storage is not available.')); return; }
  const request = idb.open(FILES_DB_NAME, 1);
  request.onupgradeneeded = () => { request.result.createObjectStore(FILES_DB_STORE); };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const saveWebFileFromUri = async (uri: string, name: string): Promise<string | null> => {
  try {
    const blob = await (await fetch(uri)).blob();
    const database = await openFilesDb();
    const key = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`;
    await new Promise((resolve, reject) => {
      const tx = database.transaction(FILES_DB_STORE, 'readwrite');
      tx.objectStore(FILES_DB_STORE).put(blob, key);
      tx.oncomplete = () => resolve(null);
      tx.onerror = () => reject(tx.error);
    });
    return key;
  } catch (_error) {
    return null;
  }
};
const loadWebFileUrl = async (key: string): Promise<string | null> => {
  try {
    const database = await openFilesDb();
    const blob: any = await new Promise((resolve, reject) => {
      const request = database.transaction(FILES_DB_STORE, 'readonly').objectStore(FILES_DB_STORE).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return blob ? (globalThis as any).URL.createObjectURL(blob) : null;
  } catch (_error) {
    return null;
  }
};

// ───────────────── When the AI is busy: try again by itself, and explain clearly if it still fails ─────────────────
const BUSY_REGEX = /busy|overload|unavailable|\b50[234]\b|timeout|timed out|high demand|try again/i;
const streamWithRetry = async (messages: ChatMessage[], onChunk: (chunk: string) => void, onRetry?: (attempt: number) => void) => {
  let received = false;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await streamChat(messages, (chunk: string) => { received = true; onChunk(chunk); });
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || '');
      if (received || attempt >= 2 || !BUSY_REGEX.test(message) || LIMIT_MESSAGE_REGEX.test(message)) throw error;
      if (onRetry) onRetry(attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, 2500 * (attempt + 1)));
    }
  }
};
const friendlyChatError = (message: string, hasMedia: boolean): string => {
  if (hasMedia && BUSY_REGEX.test(message) && !LIMIT_MESSAGE_REGEX.test(message)) {
    return 'The AI is busy reading this video or audio. Please try again in a minute, or send a shorter or smaller file (under about 5 MB). / AI yana aiki da yawa yanzu. Sake gwadawa nan da minti ɗaya, ko ka aika ƙaramin file.';
  }
  return message;
};

// ───────────────── Conversations kept in the user's account (so they appear on another phone) ─────────────────
const chatSignature = (conv: any): string => {
  const { messages, ...rest } = conv || {};
  const list = Array.isArray(messages) ? messages : [];
  return `${JSON.stringify(rest)}|${list.length}|${list.length ? list[list.length - 1].id : ''}`;
};
const compactChatForCloud = (conv: any) => {
  const { messages, ...rest } = conv;
  const slim: any[] = [];
  let size = 0;
  const list: any[] = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0 && slim.length < 200; index -= 1) {
    const message = list[index];
    const item: any = { id: message.id, role: message.role, content: String(message.content || '').slice(0, 12000) };
    if (message.attachment?.name) item.attachment = { name: message.attachment.name, mimeType: message.attachment.mimeType || '' };
    size += JSON.stringify(item).length;
    if (size > 700000) break;
    slim.unshift(item);
  }
  return JSON.parse(JSON.stringify({ ...rest, messages: slim }));
};

// Asks the Worker to create (or edit, when a picture is given) an image. Returns a data: picture.
const requestGeneratedImage = async (prompt: string, sourceDataUrl: string | null, extraDataUrls: string[] = []): Promise<string> => {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Please sign in before creating images.');
  const token = await currentUser.getIdToken();
  const response = await fetch(WORKER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: 'generate_image', prompt, image: sourceDataUrl, ...(extraDataUrls.length && sourceDataUrl ? { images: [sourceDataUrl, ...extraDataUrls] } : {}) }),
  });
  let payload: any = null;
  try { payload = await response.json(); } catch (_error) { /* not JSON */ }
  if (!response.ok) throw new Error(payload?.error || `Image service error (${response.status}).`);
  const returned = typeof payload?.image === 'string' ? payload.image : '';
  if (!returned) throw new Error('The image service returned no image. Please try again.');
  return returned.startsWith('data:image/') ? returned : `data:${payload.mimeType || 'image/png'};base64,${returned}`;
};


const IMAGE_SAMPLES_CREATE = [
  {
    title: 'Photorealistic Animals',
    image: 'https://images.unsplash.com/photo-1546182990-dffeafbe841d?w=700',
    prompt: 'Create an ultra-realistic, professional wildlife photograph of a beautiful wild animal in its natural habitat. Use natural lighting, realistic textures, sharp details, cinematic composition and professional photography quality.'
  },
  {
    title: 'Modern Architecture',
    image: 'https://images.unsplash.com/photo-1511818966892-d7d671e672a2?w=700',
    prompt: 'Create a breathtaking futuristic city with elegant modern skyscrapers, beautiful architecture, realistic reflections, cinematic lighting and extraordinary detail. Make it look like a premium architectural photograph.'
  },
  {
    title: 'Professional Logos',
    image: 'https://images.unsplash.com/photo-1626785774573-4b799315345d?w=700',
    prompt: 'Design a premium, modern and professional technology brand logo for IK TECH. Create a unique visual identity, clean typography, balanced proportions, elegant colors and a memorable professional appearance.'
  },
  {
    title: 'Portrait Photography',
    image: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=700',
    prompt: 'Create a highly realistic professional portrait photograph of a confident African man wearing elegant traditional Nigerian attire. Preserve natural facial proportions, realistic skin texture, beautiful lighting and a premium photography style.'
  },
  {
    title: 'Food Photography',
    image: 'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=700',
    prompt: 'Create a mouthwatering, photorealistic food photograph of Nigerian jollof rice served with grilled chicken. Include realistic food textures, beautiful presentation, natural colors, soft studio lighting and professional restaurant photography.'
  },
  {
    title: 'Nature & Landscapes',
    image: 'https://images.unsplash.com/photo-1470770841072-f978cf4d019e?w=700',
    prompt: 'Create a breathtaking photorealistic landscape featuring beautiful green mountains, a peaceful lake and warm golden sunrise light. Use cinematic composition, atmospheric depth and extraordinary natural detail.'
  },
  {
    title: 'Creative Posters',
    image: 'https://images.unsplash.com/photo-1492684223066-81342ee5ff30?w=700',
    prompt: 'Design a stunning professional event poster with beautiful typography, creative layout, attractive colors, balanced spacing and premium graphic design quality. Make all requested text clear and readable.'
  },
  {
    title: 'Digital Illustrations',
    image: 'https://images.unsplash.com/photo-1579546929518-9e396f3cc809?w=700',
    prompt: 'Create an original high-quality digital illustration with beautiful artistic details, harmonious colors, clean composition, professional rendering and a visually captivating style.'
  },
];

const IMAGE_SAMPLES_EDIT = [
  {
    title: 'Change Background',
    image: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=700',
    prompt: 'Edit the uploaded photo by replacing only its background with a beautiful realistic tropical beach. Preserve the original person, face, identity, clothing, body proportions and pose exactly. Blend the subject naturally into the new environment.'
  },
  {
    title: 'Professional Enhancement',
    image: 'https://images.unsplash.com/photo-1470252649378-9c29740c9fa8?w=700',
    prompt: 'Professionally enhance this photograph. Improve exposure, lighting, sharpness, color balance and overall image clarity. Preserve the original person, face, identity, clothing and all important details without changing their appearance.'
  },
  {
    title: 'Artistic Style',
    image: 'https://images.unsplash.com/photo-1547891654-e66ed7ebb968?w=700',
    prompt: 'Transform the uploaded photograph into a beautiful high-quality artistic illustration. Preserve the subject identity, facial features, pose and important details while applying a polished artistic style.'
  },
  {
    title: 'Remove Unwanted Objects',
    image: 'https://images.unsplash.com/photo-1472214103451-9374bd1c798e?w=700',
    prompt: 'Carefully remove the unwanted object specified by the user from the uploaded photograph. Reconstruct the background naturally and seamlessly. Preserve the original subject, face, identity and image quality.'
  },
];


const VOICE_GROUP_NAMES: Record<string, string> = {
  'en-GB': 'British English', 'en-US': 'American English', 'en-NG': 'Nigerian English', 'en-AU': 'Australian English', 'en-IN': 'Indian English', 'en-ZA': 'South African English',
  'ha-NG': 'Hausa', 'fr-FR': 'French', 'ar-SA': 'Arabic', 'es-ES': 'Spanish', 'pt-BR': 'Portuguese (Brazil)', 'de-DE': 'German',
};
const voiceGroupLabel = (code: string) => {
  const normalized = (code || '').replace('_', '-');
  if (VOICE_GROUP_NAMES[normalized]) return VOICE_GROUP_NAMES[normalized];
  try {
    const names = new (Intl as any).DisplayNames(['en'], { type: 'language' });
    return names.of(normalized) || normalized || 'Other';
  } catch (_error) {
    return normalized || 'Other';
  }
};

type NoticeState = { title: string; body: string; id: number; category?: string };
let bannerListener: ((notice: NoticeState | null) => void) | null = null;
let bannerCounter = 0;
let noticeOpenHandler: ((category: string) => void) | null = null;
// In-app notification banner: shown while IK TECH AI is open. Tapping it opens the place it is about.
const showNoticeBanner = (title: string, body: string, category?: string) => {
  bannerCounter += 1;
  if (bannerListener) bannerListener({ title, body, id: bannerCounter, category });
};

// ── Web push (notifications that pop up on the phone) ──
const WORKER_URL = 'https://autumn-field-496d.ibrahimkhalil79199.workers.dev/';
const WEB_PUSH_VAPID_KEY = 'BLYQWOsvM-Gj-TKuefAoXf48sjVFZtm75N2MBwHQujzY-NgOS3AqTg_1gUmmFvCMOp2mqtE0oHRozpj-aCfQa0U';
const PUSH_TOKEN_KEY = 'ik-tech-ai:push-token:v1';

// The app may live at "/ik-tech-ai/" (Replit) or at the root "/" (Cloudflare Pages).
const getWebBasePath = () => {
  try {
    const path: string = (globalThis as any).location?.pathname || '/';
    return path === '/ik-tech-ai' || path.startsWith('/ik-tech-ai/') ? '/ik-tech-ai/' : '/';
  } catch (_error) {
    return '/';
  }
};

let serviceWorkerPromise: Promise<any> | null = null;
const getServiceWorkerRegistration = async (): Promise<any> => {
  const browser: any = globalThis as any;
  if (Platform.OS !== 'web' || !browser.navigator?.serviceWorker) return null;
  if (!serviceWorkerPromise) {
    const base = getWebBasePath();
    serviceWorkerPromise = browser.navigator.serviceWorker
      .register(`${base}firebase-messaging-sw.js`, { scope: base })
      .then(() => browser.navigator.serviceWorker.ready)
      .catch((error: unknown) => {
        console.warn('[IK TECH AI] Service worker could not start:', error);
        return null;
      });
  }
  return serviceWorkerPromise;
};

// Shows a real phone notification through the service worker (works when the page is in the background).
const showSystemNotification = async (title: string, body: string, category: string): Promise<boolean> => {
  try {
    const browser: any = globalThis as any;
    if (!browser.Notification || browser.Notification.permission !== 'granted') return false;
    const registration = await getServiceWorkerRegistration();
    if (!registration) return false;
        const iconBase = getWebBasePath();
    await registration.showNotification(title, {
      body,
      tag: category,
      icon: `${iconBase}icon-192.png`,
      badge: `${iconBase}notification-badge.png`,
      data: { category, url: `${registration.scope}?open=${encodeURIComponent(category)}` },
    });
    return true;
  } catch (_error) {
    return false;
  }
};

const callWorker = async (payload: Record<string, unknown>) => {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) return null;
  return fetch(WORKER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify(payload),
  });
};

function NoticeBannerHost() {
  const [notice, setNotice] = useState<NoticeState | null>(null);
  useEffect(() => {
    bannerListener = setNotice;
    return () => { if (bannerListener === setNotice) bannerListener = null; };
  }, []);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice((current) => (current && current.id === notice.id ? null : current)), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', top: Platform.OS === 'web' ? 14 : 48, left: 14, right: 14, zIndex: 9999, elevation: 30, alignItems: 'center' }}>
      <Pressable onPress={() => { const target = notice.category; setNotice(null); if (target && noticeOpenHandler) noticeOpenHandler(target); }} style={{ width: '100%', maxWidth: 520, flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 18, backgroundColor: '#13202f', borderWidth: 1, borderColor: '#2b4668' }} accessibilityLabel="Dismiss notification">
        <View style={{ width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2563a8', marginRight: 12 }}>
          <Ionicons name="notifications" size={20} color="#ffffff" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: '#ffffff', fontSize: 15, fontWeight: '800' }} numberOfLines={1}>{notice.title}</Text>
          <Text style={{ color: '#c4d3e6', fontSize: 14, marginTop: 2 }} numberOfLines={2}>{notice.body}</Text>
        </View>
        <Ionicons name="close" size={18} color="#8da4c0" />
      </Pressable>
    </View>
  );
}

let ImageManipulatorModule: any = null;
try { ImageManipulatorModule = require('expo-image-manipulator'); } catch (_error) { ImageManipulatorModule = null; }
let SvgModule: any = null;
try { SvgModule = require('react-native-svg'); } catch (_error) { SvgModule = null; }
let ViewShotModule: any = null;
try { ViewShotModule = require('react-native-view-shot'); } catch (_error) { ViewShotModule = null; }
let NotificationsModule: any = null;
try { NotificationsModule = require('expo-notifications'); } catch (_error) { NotificationsModule = null; }
let LocationModule: any = null;
try { LocationModule = require('expo-location'); } catch (_error) { LocationModule = null; }

// ───────────────── Location + past-chat awareness (context sent to the AI) ─────────────────
type PlaceInfo = { city: string; state: string; country: string; district: string; street: string; latitude: number; longitude: number; updatedAt: number };
const LOCATION_QUESTION = /(where am i|which (town|city|state|country)|what (town|city|state|country)|my location|near me|a wani (gari|gida|jiha|ƙasa|kasa|yanki)|wane (gari|jiha|yanki)|a ina (nake|muke)|ina nake|inda nake|wurin da nake|location (na|din|ɗina))/i;
const PAST_CHAT_QUESTION = /(previous|earlier|last|past|before|yesterday|remember|recall|we (talked|discussed|spoke)|you told me|i (told|asked) you|hirar(mu|ar)? (da|ta) (jiya|baya|farko)|(jiya|a baya|da farko|can baya|ɗazu|dazu)|mun yi hira|na gaya maka|na tambaye ka|ka tuna|tunawa|tuna)/i;
const placeFromGeocode = (geo: any, latitude: number, longitude: number): PlaceInfo => ({
  city: String(geo?.city || geo?.subregion || geo?.district || '').trim(),
  state: String(geo?.region || '').trim(),
  country: String(geo?.country || '').trim(),
  district: String(geo?.district || geo?.subregion || '').trim(),
  street: String(geo?.street || geo?.name || '').trim(),
  latitude,
  longitude,
  updatedAt: Date.now(),
});
const placeToLine = (place: PlaceInfo) => {
  const parts = [place.street, place.district && place.district !== place.city ? place.district : '', place.city, place.state, place.country].filter(Boolean);
  const unique = parts.filter((part, index) => parts.indexOf(part) === index);
  return `${unique.join(', ')} (lat ${place.latitude.toFixed(4)}, lon ${place.longitude.toFixed(4)})`;
};

// ───────────────── Theme helpers (light / dark), press feedback, toast ─────────────────
let uiLightMode = false;
let activeStyles: any = null;
const S = (): any => activeStyles || baseStyles;

const hexToRgb = (value: string): [number, number, number] | null => {
  let h = value.replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

const rgbToHsl = (r0: number, g0: number, b0: number): [number, number, number] => {
  const r = r0 / 255; const g = g0 / 255; const b = b0 / 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0; let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
};

const hslToHex = (h: number, s: number, l: number): string => {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0; let g = 0; let b = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
  const to = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
};

// Turns any colour that was designed for the dark theme into a matching light-theme colour.
const toLightColor = (key: string, value: string, accent: string): string => {
  const rgb = hexToRgb(value);
  if (!rgb) return value;
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  if (key === 'backgroundColor') {
    if (l < 0.36) return hslToHex(h, Math.min(s, 0.45), Math.min(0.97, 0.985 - l * 0.5));
    return value;
  }
  if (key === 'borderColor') {
    if (l < 0.42) return hslToHex(h, Math.min(s, 0.35), 0.86);
    if (l > 0.62 && s > 0.4) return accent;
    return value;
  }
  // text and icon colours
  if (l > 0.55) {
    const reddish = (h < 25 || h > 335) && s > 0.3;
    const greenish = h >= 90 && h <= 170 && s > 0.3;
    if (reddish) return '#c62828';
    if (greenish) return '#1b7f4b';
    if (s > 0.55 && l < 0.82 && h >= 190 && h <= 240) return accent;
    if (l > 0.82) return '#142033';
    return '#526176';
  }
  return value;
};

// Every button, row and icon in the app gives a small “pressed” feedback (dim + tiny vibration).
const Pressable = React.forwardRef<any, React.ComponentProps<typeof RNPressable>>((props, ref) => {
  const { style, onPress, ...rest } = props as any;
  return (
    <RNPressable
      ref={ref}
      {...rest}
      onPress={onPress ? (event: any) => {
        try { Haptics.selectionAsync().catch(() => {}); } catch (_error) { /* ignore */ }
        return onPress(event);
      } : undefined}
      style={(state: any) => [typeof style === 'function' ? style(state) : style, state.pressed ? { opacity: 0.7 } : null]}
    />
  );
});

// Small message that pops up for a moment (e.g. “Thank you for feedback”).
type ToastState = { id: number; message: string; icon?: string };
let toastListener: ((toast: ToastState | null) => void) | null = null;
let toastCounter = 0;
const showToast = (message: string, icon?: string) => {
  toastCounter += 1;
  if (toastListener) toastListener({ id: toastCounter, message, icon });
};

function ToastHost() {
  const [toast, setToast] = useState<ToastState | null>(null);
  useEffect(() => {
    toastListener = setToast;
    return () => { if (toastListener === setToast) toastListener = null; };
  }, []);
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast((current) => (current && current.id === toast.id ? null : current)), 2400);
    return () => clearTimeout(timer);
  }, [toast]);
  if (!toast) return null;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 16, right: 16, bottom: Platform.OS === 'web' ? 90 : 110, zIndex: 10000, elevation: 40, alignItems: 'center' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', maxWidth: 420, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 16, backgroundColor: uiLightMode ? '#1b2a3d' : '#22354d', borderWidth: 1, borderColor: uiLightMode ? '#2b4668' : '#35557a' }}>
        <Ionicons name={(toast.icon || 'checkmark-circle') as any} size={20} color="#4ade80" style={{ marginRight: 10 }} />
        <Text style={{ color: '#ffffff', fontSize: 14, fontWeight: '700', flexShrink: 1 }}>{toast.message}</Text>
      </View>
    </View>
  );
}

// ───────────────── Opening video / audio / PDF inside the app ─────────────────
let ExpoVideoModule: any = null;
try { ExpoVideoModule = require('expo-video'); } catch (_error) { ExpoVideoModule = null; }

function NativeMediaPlayer({ uri }: { uri: string }) {
  const player = ExpoVideoModule.useVideoPlayer(uri, (instance: any) => { instance.loop = false; instance.play(); });
  const VideoView = ExpoVideoModule.VideoView;
  return <VideoView player={player} style={{ width: '100%', height: '100%' }} nativeControls contentFit="contain" />;
}

type MediaItem = { uri: string; name: string; mimeType: string };

function MediaViewer({ media, onClose, onExternal }: { media: MediaItem; onClose: () => void; onExternal: () => void }) {
  const mime = (media.mimeType || '').toLowerCase();
  const isAudio = mime.startsWith('audio');
  const isPdf = mime === 'application/pdf';
  let body: React.ReactNode;
  if (Platform.OS === 'web') {
    if (isPdf) body = React.createElement('iframe', { src: media.uri, style: { width: '100%', height: '100%', border: 'none', backgroundColor: '#ffffff' } });
    else if (isAudio) body = React.createElement('audio', { src: media.uri, controls: true, autoPlay: true, style: { width: '90%', maxWidth: 520 } });
    else body = React.createElement('video', { src: media.uri, controls: true, autoPlay: true, playsInline: true, style: { width: '100%', height: '100%', backgroundColor: '#000000' } });
  } else if (ExpoVideoModule?.useVideoPlayer && !isPdf) {
    body = <NativeMediaPlayer uri={media.uri} />;
  } else {
    body = (
      <View style={{ padding: 28, alignItems: 'center' }}>
        <Ionicons name={isAudio ? 'musical-notes-outline' : 'document-text-outline'} size={54} color="#ffffff" />
        <Text style={{ color: '#ffffff', fontSize: 15, textAlign: 'center', marginTop: 16, lineHeight: 22 }}>
          Tap the button below to open this file in an app on your phone.
        </Text>
        <Pressable onPress={onExternal} style={{ marginTop: 20, height: 48, borderRadius: 24, paddingHorizontal: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: '#ffffff' }}>
          <Text style={{ color: '#000000', fontWeight: '800', fontSize: 15 }}>Open file</Text>
        </Pressable>
        <Text style={{ color: '#9a9a9f', fontSize: 12, textAlign: 'center', marginTop: 18, lineHeight: 18 }}>
          To play video and audio inside IK TECH AI, run: npx expo install expo-video
        </Text>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: '#000000', paddingTop: Platform.OS === 'web' ? 18 : 44 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingBottom: 10 }}>
        <Pressable onPress={onClose} style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2a2c' }} accessibilityLabel="Close">
          <Ionicons name="close" size={24} color="#ffffff" />
        </Pressable>
        <Text style={{ flex: 1, color: '#ffffff', fontSize: 15, fontWeight: '700', marginLeft: 12 }} numberOfLines={1}>{media.name}</Text>
      </View>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>{body}</View>
    </View>
  );
}

// ───────────────── Crop editor (replaces the old “Resize 75% / 50% / 25%”) ─────────────────
const CROP_RATIOS: { label: string; value: number | null }[] = [
  { label: 'Free', value: null },
  { label: '1:1', value: 1 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:4', value: 3 / 4 },
  { label: '16:9', value: 16 / 9 },
];

type CropRect = { x: number; y: number; w: number; h: number };
const cropClamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const applyCropGesture = (mode: string, start: CropRect, dx: number, dy: number, disp: { w: number; h: number }, ratio: number | null): CropRect => {
  const MIN = 48;
  if (mode === 'move') {
    return { x: cropClamp(start.x + dx, 0, disp.w - start.w), y: cropClamp(start.y + dy, 0, disp.h - start.h), w: start.w, h: start.h };
  }
  const left = mode === 'tl' || mode === 'bl';
  const top = mode === 'tl' || mode === 'tr';
  const fixedX = left ? start.x + start.w : start.x;
  const fixedY = top ? start.y + start.h : start.y;
  const movingX = left ? start.x + dx : start.x + start.w + dx;
  const movingY = top ? start.y + dy : start.y + start.h + dy;
  const roomX = left ? fixedX : disp.w - fixedX;
  const roomY = top ? fixedY : disp.h - fixedY;
  let w = cropClamp(Math.abs(movingX - fixedX), MIN, Math.max(MIN, roomX));
  let h = cropClamp(Math.abs(movingY - fixedY), MIN, Math.max(MIN, roomY));
  if (ratio) {
    h = w / ratio;
    if (h > roomY) { h = roomY; w = h * ratio; }
    if (w > roomX) { w = roomX; h = w / ratio; }
  }
  return { x: left ? fixedX - w : fixedX, y: top ? fixedY - h : fixedY, w, h };
};

function CropEditor({ uri, onCancel, onDone }: { uri: string; onCancel: () => void; onDone: (dataUrl: string) => void }) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const [rect, setRect] = useState<CropRect>({ x: 0, y: 0, w: 0, h: 0 });
  const [ratio, setRatio] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Image.getSize(uri, (w, h) => setNatural({ w, h }), () => Alert.alert('Could not open image', 'This image could not be read.'));
  }, [uri]);

  const disp = useMemo(() => {
    if (!natural || !area.w || !area.h) return null;
    const scale = Math.min(area.w / natural.w, area.h / natural.h);
    const w = natural.w * scale; const h = natural.h * scale;
    return { w, h, x: (area.w - w) / 2, y: (area.h - h) / 2, scale };
  }, [natural, area]);

  useEffect(() => {
    if (disp) setRect({ x: 0, y: 0, w: disp.w, h: disp.h });
  }, [disp?.w, disp?.h]);

  const rectRef = useRef(rect); rectRef.current = rect;
  const dispRef = useRef(disp); dispRef.current = disp;
  const ratioRef = useRef(ratio); ratioRef.current = ratio;
  const startRef = useRef<CropRect>(rect);

  const responders = useMemo(() => {
    const make = (mode: string) => PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => { startRef.current = { ...rectRef.current }; },
      onPanResponderMove: (_event, gesture) => {
        const d = dispRef.current;
        if (!d) return;
        setRect(applyCropGesture(mode, startRef.current, gesture.dx, gesture.dy, d, ratioRef.current));
      },
    });
    return { move: make('move'), tl: make('tl'), tr: make('tr'), bl: make('bl'), br: make('br') };
  }, []);

  const chooseRatio = (value: number | null) => {
    setRatio(value);
    if (!disp || !value) return;
    const w0 = Math.min(disp.w, disp.h * value) * 0.92;
    const h0 = w0 / value;
    setRect({ x: (disp.w - w0) / 2, y: (disp.h - h0) / 2, w: w0, h: h0 });
  };

  const finish = async () => {
    if (!disp || !natural) return;
    const originX = Math.round(cropClamp(rect.x / disp.scale, 0, natural.w - 1));
    const originY = Math.round(cropClamp(rect.y / disp.scale, 0, natural.h - 1));
    const width = Math.round(cropClamp(rect.w / disp.scale, 1, natural.w - originX));
    const height = Math.round(cropClamp(rect.h / disp.scale, 1, natural.h - originY));
    try {
      setBusy(true);
      if (ImageManipulatorModule?.manipulateAsync) {
        const result = await ImageManipulatorModule.manipulateAsync(uri, [{ crop: { originX, originY, width, height } }], { compress: 0.92, format: 'jpeg', base64: true });
        onDone(`data:image/jpeg;base64,${result.base64}`);
        return;
      }
      const browser: any = globalThis as any;
      if (Platform.OS === 'web' && browser.document) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const img = new browser.Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            const canvas = browser.document.createElement('canvas');
            canvas.width = width; canvas.height = height;
            const context = canvas.getContext('2d');
            if (!context) { reject(new Error('no-canvas')); return; }
            context.drawImage(img, originX, originY, width, height, 0, 0, width, height);
            resolve(canvas.toDataURL('image/jpeg', 0.92));
          };
          img.onerror = () => reject(new Error('load-failed'));
          img.src = uri;
        });
        onDone(dataUrl);
        return;
      }
      Alert.alert('Crop needs a package', 'Run this, then rebuild the app:\nnpx expo install expo-image-manipulator');
    } catch (_error) {
      Alert.alert('Could not crop', 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleSize = 44;
  const corner = (mode: 'tl' | 'tr' | 'bl' | 'br') => {
    const isLeft = mode === 'tl' || mode === 'bl';
    const isTop = mode === 'tl' || mode === 'tr';
    return (
      <View
        key={mode}
        {...responders[mode].panHandlers}
        style={{ position: 'absolute', width: handleSize, height: handleSize, left: isLeft ? -handleSize / 2 : undefined, right: isLeft ? undefined : -handleSize / 2, top: isTop ? -handleSize / 2 : undefined, bottom: isTop ? undefined : -handleSize / 2, alignItems: isLeft ? 'flex-start' : 'flex-end', justifyContent: isTop ? 'flex-start' : 'flex-end' }}
      >
        <View style={{ width: 26, height: 26, margin: handleSize / 2 - 13, borderColor: '#ffffff', borderTopWidth: isTop ? 4 : 0, borderBottomWidth: isTop ? 0 : 4, borderLeftWidth: isLeft ? 4 : 0, borderRightWidth: isLeft ? 0 : 4 }} />
      </View>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#000000', paddingTop: Platform.OS === 'web' ? 18 : 44 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, marginBottom: 10 }}>
        <Pressable onPress={onCancel} style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2a2c' }} accessibilityLabel="Cancel crop">
          <Ionicons name="close" size={24} color="#ffffff" />
        </Pressable>
        <Text style={{ flex: 1, textAlign: 'center', color: '#ffffff', fontSize: 16, fontWeight: '800' }}>Crop</Text>
        <Pressable onPress={finish} disabled={busy || !disp} style={{ height: 44, borderRadius: 22, paddingHorizontal: 22, justifyContent: 'center', backgroundColor: '#ffffff' }} accessibilityLabel="Save crop">
          {busy ? <ActivityIndicator color="#000000" /> : <Text style={{ color: '#000000', fontWeight: '800', fontSize: 15 }}>Save</Text>}
        </Pressable>
      </View>

      <View style={{ flex: 1 }} onLayout={(event) => setArea({ w: event.nativeEvent.layout.width, h: event.nativeEvent.layout.height })}>
        {disp ? (
          <View style={{ position: 'absolute', left: disp.x, top: disp.y, width: disp.w, height: disp.h }}>
            <Image source={{ uri }} style={{ width: disp.w, height: disp.h }} resizeMode="stretch" />
            <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width: disp.w, height: rect.y, backgroundColor: 'rgba(0,0,0,0.6)' }} />
            <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: rect.y + rect.h, width: disp.w, height: Math.max(0, disp.h - rect.y - rect.h), backgroundColor: 'rgba(0,0,0,0.6)' }} />
            <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: rect.y, width: rect.x, height: rect.h, backgroundColor: 'rgba(0,0,0,0.6)' }} />
            <View pointerEvents="none" style={{ position: 'absolute', left: rect.x + rect.w, top: rect.y, width: Math.max(0, disp.w - rect.x - rect.w), height: rect.h, backgroundColor: 'rgba(0,0,0,0.6)' }} />
            <View {...responders.move.panHandlers} style={{ position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h, borderWidth: 1.5, borderColor: '#ffffff' }}>
              <View pointerEvents="none" style={{ position: 'absolute', left: '33.3%', top: 0, bottom: 0, width: 1, backgroundColor: 'rgba(255,255,255,0.45)' }} />
              <View pointerEvents="none" style={{ position: 'absolute', left: '66.6%', top: 0, bottom: 0, width: 1, backgroundColor: 'rgba(255,255,255,0.45)' }} />
              <View pointerEvents="none" style={{ position: 'absolute', top: '33.3%', left: 0, right: 0, height: 1, backgroundColor: 'rgba(255,255,255,0.45)' }} />
              <View pointerEvents="none" style={{ position: 'absolute', top: '66.6%', left: 0, right: 0, height: 1, backgroundColor: 'rgba(255,255,255,0.45)' }} />
              {corner('tl')}{corner('tr')}{corner('bl')}{corner('br')}
            </View>
          </View>
        ) : <ActivityIndicator color="#ffffff" style={{ marginTop: 40 }} />}
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, paddingTop: 12, paddingBottom: Platform.OS === 'web' ? 18 : 30, paddingHorizontal: 10 }}>
        {CROP_RATIOS.map((item) => {
          const active = item.value === ratio;
          return (
            <Pressable key={item.label} onPress={() => chooseRatio(item.value)} style={{ minWidth: 56, height: 38, borderRadius: 19, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: active ? '#ffffff' : '#2a2a2c' }}>
              <Text style={{ color: active ? '#000000' : '#ffffff', fontSize: 14, fontWeight: '800' }}>{item.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

// ───────────────── Downloads / opening files (optional packages, graceful fallbacks) ─────────────────
let FileSystemModule: any = null;
try { FileSystemModule = require('expo-file-system/legacy'); } catch (_error) { FileSystemModule = null; }
if (!FileSystemModule) { try { FileSystemModule = require('expo-file-system'); } catch (_error) { FileSystemModule = null; } }
let SharingModule: any = null;
try { SharingModule = require('expo-sharing'); } catch (_error) { SharingModule = null; }
let IntentLauncherModule: any = null;
try { IntentLauncherModule = require('expo-intent-launcher'); } catch (_error) { IntentLauncherModule = null; }

const DOWNLOAD_DIR_KEY = 'ik-tech-ai:download-dir:v1';
const EXTENSION_MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', html: 'text/html', json: 'application/json', mp4: 'video/mp4', mp3: 'audio/mpeg', zip: 'application/zip', xml: 'text/xml' };
const MIME_EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf', 'text/plain': 'txt', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3' };

type DownloadSource = { name: string; mimeType?: string; text?: string; uri?: string };

const safeFileName = (name: string) => name.replace(/[\\/:*?"<>|\n\r]+/g, '_').trim().slice(0, 80) || 'file';

const describeDownload = (source: DownloadSource) => {
  let fileName = safeFileName(source.name);
  let ext = fileExtension(fileName);
  const mime = (source.mimeType || '').toLowerCase();
  if (!ext && MIME_EXTENSION[mime]) { ext = MIME_EXTENSION[mime]; fileName = `${fileName}.${ext}`; }
  const known = ext && EXTENSION_MIME[ext];
  return {
    fileName,
    safName: known ? fileName.slice(0, -(ext.length + 1)) : fileName,
    safMime: known ? EXTENSION_MIME[ext] : 'application/octet-stream',
  };
};

// Android asks once where downloads should be saved, then remembers the folder.
async function getDownloadDirectory(): Promise<string> {
  const SAF = FileSystemModule?.StorageAccessFramework;
  if (!SAF) return '';
  const stored = await AsyncStorage.getItem(DOWNLOAD_DIR_KEY);
  if (stored) return stored;
  await new Promise<void>((resolve) => {
    Alert.alert('Choose a download folder', 'Pick the folder where downloads will be saved (for example Documents or a new folder). You only need to do this once.', [{ text: 'Continue', onPress: () => resolve() }], { cancelable: false });
  });
  const permission = await SAF.requestDirectoryPermissionsAsync();
  if (!permission.granted) return '';
  await AsyncStorage.setItem(DOWNLOAD_DIR_KEY, permission.directoryUri);
  return permission.directoryUri;
}

async function saveToDevice(source: DownloadSource, options?: { dirUri?: string }): Promise<'saved' | 'shared' | 'cancelled'> {
  const info = describeDownload(source);
  const isText = source.text !== undefined;

  if (Platform.OS === 'web') {
    if (typeof document === 'undefined') throw new Error('Downloads are not available here.');
    const href = isText ? URL.createObjectURL(new Blob([source.text || ''], { type: 'text/plain;charset=utf-8' })) : (source.uri || '');
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = info.fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    return 'saved';
  }

  const FS = FileSystemModule;
  if (!FS) {
    if (isText) { await Share.share({ message: source.text || '', title: info.fileName }); return 'shared'; }
    throw new Error('Saving files needs the expo-file-system package.');
  }

  let base64 = '';
  if (!isText) {
    if (!source.uri) throw new Error('This item has no file to save.');
    try {
      base64 = source.uri.startsWith('data:') ? source.uri.slice(source.uri.indexOf(',') + 1) : await FS.readAsStringAsync(source.uri, { encoding: 'base64' });
    } catch (_error) {
      throw new Error('The file is no longer available on this phone. Please add it again.');
    }
  }
  const content = isText ? (source.text || '') : base64;
  const encoding = isText ? 'utf8' : 'base64';

  const SAF = FS.StorageAccessFramework;
  if (Platform.OS === 'android' && SAF) {
    let dirUri = options?.dirUri || '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!dirUri) {
        dirUri = await getDownloadDirectory();
        if (!dirUri) return 'cancelled';
      }
      try {
        const targetUri = await SAF.createFileAsync(dirUri, info.safName, info.safMime);
        await FS.writeAsStringAsync(targetUri, content, { encoding });
        return 'saved';
      } catch (error) {
        if (attempt === 1) throw error;
        dirUri = '';
        await AsyncStorage.removeItem(DOWNLOAD_DIR_KEY).catch(() => {});
      }
    }
    return 'cancelled';
  }

  // iPhone (and other platforms): write a temporary file and open the share sheet → “Save to Files”.
  const tempUri = `${FS.cacheDirectory}${info.fileName}`;
  await FS.writeAsStringAsync(tempUri, content, { encoding });
  if (SharingModule && (await SharingModule.isAvailableAsync())) {
    await SharingModule.shareAsync(tempUri, { mimeType: source.mimeType, dialogTitle: info.fileName });
    return 'shared';
  }
  await Share.share({ url: tempUri, title: info.fileName });
  return 'shared';
}

async function saveManyToDevice(sources: DownloadSource[], folderName?: string): Promise<number> {
  const SAF = FileSystemModule?.StorageAccessFramework;
  let count = 0;
  if (Platform.OS === 'android' && SAF) {
    const rootDir = await getDownloadDirectory();
    if (!rootDir) return 0;
    let targetDir = rootDir;
    if (folderName) {
      try { targetDir = await SAF.makeDirectoryAsync(rootDir, safeFileName(folderName)); } catch (_error) { targetDir = rootDir; }
    }
    for (const source of sources) {
      try { if ((await saveToDevice(source, { dirUri: targetDir })) !== 'cancelled') count += 1; } catch (_error) { /* skip this item */ }
    }
    return count;
  }
  for (const source of sources) {
    try {
      const result = await saveToDevice(source);
      if (result === 'cancelled') break;
      count += 1;
    } catch (_error) { /* skip this item */ }
  }
  return count;
}

// Keep a permanent copy of files added to the Library (the picker's cache can be cleared by the phone).
async function persistPickedFile(uri: string, name: string): Promise<string> {
  const FS = FileSystemModule;
  if (!FS?.documentDirectory) return uri;
  try {
    const dir = `${FS.documentDirectory}ik-library/`;
    await FS.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
    const target = `${dir}${Date.now()}-${Math.floor(Math.random() * 1000)}-${safeFileName(name)}`;
    await FS.copyAsync({ from: uri, to: target });
    return target;
  } catch (_error) {
    return uri;
  }
}

function removePersistedFile(uri?: string) {
  const FS = FileSystemModule;
  if (!FS?.documentDirectory || !uri || !uri.startsWith(FS.documentDirectory)) return;
  FS.deleteAsync(uri, { idempotent: true }).catch(() => {});
}

// ───────────────── Splitting a file into parts (done on the phone, so nothing is lost) ─────────────────
const SPLIT_NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, biyu: 2, uku: 3, hudu: 4, biyar: 5, shida: 6, bakwai: 7, takwas: 8, tara: 9, goma: 10 };

function detectSplitRequest(text: string): { parts: number; as: 'files' | 'document' } | null {
  const value = (text || '').toLowerCase();
  if (!value.trim()) return null;
  if (!/\b(split|divide|raba\w*|yanka\w*|yanki)\b/.test(value)) return null;
  const words = Object.keys(SPLIT_NUMBER_WORDS).join('|');
  const notThings = '(?!\\s*(?:steps?|ways?|points?|sentences?|paragraphs?|categories|tips?))';
  const match =
    value.match(new RegExp(`(?:into|to|zuwa|gida|sassa|parts?|pieces?)\\s*(\\d{1,2}|${words})\\b${notThings}`)) ||
    value.match(new RegExp(`\\b(\\d{1,2}|${words})\\s*(?:parts?|pieces?|gida|sassa|files?|fayil\\w*|documents?|docs?)\\b`));
  if (!match) return null;
  const raw = match[1];
  const parts = /^\d+$/.test(raw) ? parseInt(raw, 10) : SPLIT_NUMBER_WORDS[raw];
  if (!parts || parts < 2) return null;
  // The word the user mentions LAST decides the output ("split this file into 6 documents" -> documents).
  const lastIndex = (pattern: RegExp) => { let last = -1; let found: RegExpExecArray | null; const re = new RegExp(pattern.source, 'g'); while ((found = re.exec(value))) last = found.index; return last; };
  const fileAt = lastIndex(/\b(files?|fayil\w*)\b/);
  const docAt = lastIndex(/\b(documents?|docs?|decuments?|decumments?|dokument\w*|takarda|takardu)\b/);
  return { parts: Math.min(parts, 50), as: docAt > fileAt ? 'document' : 'files' };
}

function splitTextIntoParts(content: string, parts: number): string[] {
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) || [];
  if (lines.length < parts) {
    // Very few lines (for example one long line): cut by characters instead.
    const size = Math.max(1, Math.ceil(content.length / parts));
    const out: string[] = [];
    for (let i = 0; i < content.length; i += size) out.push(content.slice(i, i + size));
    return out.length ? out : [content];
  }
  const base = Math.floor(lines.length / parts);
  const extra = lines.length % parts;
  const out: string[] = [];
  let cursor = 0;
  for (let i = 0; i < parts; i += 1) {
    const take = base + (i < extra ? 1 : 0);
    out.push(lines.slice(cursor, cursor + take).join(''));
    cursor += take;
  }
  return out;
}

async function buildSplitFiles(originalName: string, pieces: string[], as: 'files' | 'document'): Promise<SplitFile[]> {
  const clean = safeFileName(originalName);
  const dot = clean.lastIndexOf('.');
  const base = dot > 0 ? clean.slice(0, dot) : clean;
  const originalExt = dot > 0 ? clean.slice(dot + 1).toLowerCase() : 'txt';
  const ext = as === 'document' ? 'txt' : originalExt;
  const mimeType = as === 'document' ? 'text/plain' : (EXTENSION_MIME[ext] || 'text/plain');
  const FS = FileSystemModule;
  const stamp = Date.now();
  const result: SplitFile[] = [];
  for (let i = 0; i < pieces.length; i += 1) {
    const name = `${base}_part_${i + 1}.${ext}`;
    const text = pieces[i];
    const size = text.length;
    if (Platform.OS !== 'web' && FS?.documentDirectory) {
      try {
        const dir = `${FS.documentDirectory}ik-split/`;
        await FS.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
        const uri = `${dir}${stamp}-${name}`;
        await FS.writeAsStringAsync(uri, text, { encoding: 'utf8' });
        result.push({ name, mimeType, size, uri });
        continue;
      } catch (_error) { /* fall back to keeping the text in memory */ }
    }
    result.push({ name, mimeType, size, text });
  }
  return result;
}

// Storage allowance shown in Settings → Storage (change this number to suit your app).
const STORAGE_LIMIT_MB = 500;

type LibraryFile = { id: string; name: string; uri: string; mimeType?: string; size?: number; createdAt: number; favorite?: boolean; folderId?: string | null };
type LibraryItem = { key: string; kind: 'image' | 'file' | 'chat'; id: string; name: string; createdAt: number; size: number; uri?: string; mimeType?: string; text?: string; favorite: boolean; folderId: string | null };

const ACCENT_COLORS = [
  { name: 'Blue', value: '#3182ce' }, { name: 'Purple', value: '#805ad5' }, { name: 'Teal', value: '#0d9488' },
  { name: 'Green', value: '#16a34a' }, { name: 'Orange', value: '#ea580c' }, { name: 'Pink', value: '#db2777' },
  { name: 'Red', value: '#dc2626' }, { name: 'Indigo', value: '#4f46e5' }, { name: 'Cyan', value: '#0891b2' },
  { name: 'Amber', value: '#d97706' },
];

const LANGUAGES: { name: string; native: string; speech: string }[] = [
  { name: 'English', native: 'English', speech: 'en-US' }, { name: 'Hausa', native: 'Hausa', speech: 'ha-NG' },
  { name: 'Arabic', native: 'العربية', speech: 'ar-SA' }, { name: 'French', native: 'Français', speech: 'fr-FR' },
  { name: 'Spanish', native: 'Español', speech: 'es-ES' }, { name: 'Portuguese', native: 'Português', speech: 'pt-BR' },
  { name: 'German', native: 'Deutsch', speech: 'de-DE' }, { name: 'Italian', native: 'Italiano', speech: 'it-IT' },
  { name: 'Dutch', native: 'Nederlands', speech: 'nl-NL' }, { name: 'Russian', native: 'Русский', speech: 'ru-RU' },
  { name: 'Chinese (Simplified)', native: '简体中文', speech: 'zh-CN' }, { name: 'Chinese (Traditional)', native: '繁體中文', speech: 'zh-TW' },
  { name: 'Japanese', native: '日本語', speech: 'ja-JP' }, { name: 'Korean', native: '한국어', speech: 'ko-KR' },
  { name: 'Hindi', native: 'हिन्दी', speech: 'hi-IN' }, { name: 'Bengali', native: 'বাংলা', speech: 'bn-BD' },
  { name: 'Urdu', native: 'اردو', speech: 'ur-PK' }, { name: 'Turkish', native: 'Türkçe', speech: 'tr-TR' },
  { name: 'Indonesian', native: 'Bahasa Indonesia', speech: 'id-ID' }, { name: 'Malay', native: 'Bahasa Melayu', speech: 'ms-MY' },
  { name: 'Swahili', native: 'Kiswahili', speech: 'sw-KE' }, { name: 'Yoruba', native: 'Yorùbá', speech: 'yo-NG' },
  { name: 'Igbo', native: 'Igbo', speech: 'ig-NG' }, { name: 'Amharic', native: 'አማርኛ', speech: 'am-ET' },
  { name: 'Zulu', native: 'isiZulu', speech: 'zu-ZA' }, { name: 'Somali', native: 'Soomaali', speech: 'so-SO' },
  { name: 'Persian', native: 'فارسی', speech: 'fa-IR' }, { name: 'Hebrew', native: 'עברית', speech: 'he-IL' },
  { name: 'Vietnamese', native: 'Tiếng Việt', speech: 'vi-VN' }, { name: 'Thai', native: 'ไทย', speech: 'th-TH' },
  { name: 'Filipino', native: 'Filipino', speech: 'fil-PH' }, { name: 'Polish', native: 'Polski', speech: 'pl-PL' },
  { name: 'Ukrainian', native: 'Українська', speech: 'uk-UA' }, { name: 'Romanian', native: 'Română', speech: 'ro-RO' },
  { name: 'Greek', native: 'Ελληνικά', speech: 'el-GR' }, { name: 'Czech', native: 'Čeština', speech: 'cs-CZ' },
  { name: 'Swedish', native: 'Svenska', speech: 'sv-SE' }, { name: 'Norwegian', native: 'Norsk', speech: 'nb-NO' },
  { name: 'Danish', native: 'Dansk', speech: 'da-DK' }, { name: 'Finnish', native: 'Suomi', speech: 'fi-FI' },
  { name: 'Hungarian', native: 'Magyar', speech: 'hu-HU' }, { name: 'Tamil', native: 'தமிழ்', speech: 'ta-IN' },
  { name: 'Telugu', native: 'తెలుగు', speech: 'te-IN' }, { name: 'Punjabi', native: 'ਪੰਜਾਬੀ', speech: 'pa-IN' },
];

const COUNTRIES: { code: string; name: string }[] = ('AF:Afghanistan|AL:Albania|DZ:Algeria|AD:Andorra|AO:Angola|AG:Antigua and Barbuda|AR:Argentina|AM:Armenia|AU:Australia|AT:Austria|AZ:Azerbaijan|BS:Bahamas|BH:Bahrain|BD:Bangladesh|BB:Barbados|BY:Belarus|BE:Belgium|BZ:Belize|BJ:Benin|BT:Bhutan|BO:Bolivia|BA:Bosnia and Herzegovina|BW:Botswana|BR:Brazil|BN:Brunei|BG:Bulgaria|BF:Burkina Faso|BI:Burundi|CV:Cabo Verde|KH:Cambodia|CM:Cameroon|CA:Canada|CF:Central African Republic|TD:Chad|CL:Chile|CN:China|CO:Colombia|KM:Comoros|CG:Congo|CD:DR Congo|CR:Costa Rica|CI:Côte d’Ivoire|HR:Croatia|CU:Cuba|CY:Cyprus|CZ:Czechia|DK:Denmark|DJ:Djibouti|DM:Dominica|DO:Dominican Republic|EC:Ecuador|EG:Egypt|SV:El Salvador|GQ:Equatorial Guinea|ER:Eritrea|EE:Estonia|SZ:Eswatini|ET:Ethiopia|FJ:Fiji|FI:Finland|FR:France|GA:Gabon|GM:Gambia|GE:Georgia|DE:Germany|GH:Ghana|GR:Greece|GD:Grenada|GT:Guatemala|GN:Guinea|GW:Guinea-Bissau|GY:Guyana|HT:Haiti|HN:Honduras|HK:Hong Kong|HU:Hungary|IS:Iceland|IN:India|ID:Indonesia|IR:Iran|IQ:Iraq|IE:Ireland|IL:Israel|IT:Italy|JM:Jamaica|JP:Japan|JO:Jordan|KZ:Kazakhstan|KE:Kenya|KI:Kiribati|XK:Kosovo|KW:Kuwait|KG:Kyrgyzstan|LA:Laos|LV:Latvia|LB:Lebanon|LS:Lesotho|LR:Liberia|LY:Libya|LI:Liechtenstein|LT:Lithuania|LU:Luxembourg|MO:Macao|MG:Madagascar|MW:Malawi|MY:Malaysia|MV:Maldives|ML:Mali|MT:Malta|MH:Marshall Islands|MR:Mauritania|MU:Mauritius|MX:Mexico|FM:Micronesia|MD:Moldova|MC:Monaco|MN:Mongolia|ME:Montenegro|MA:Morocco|MZ:Mozambique|MM:Myanmar|NA:Namibia|NR:Nauru|NP:Nepal|NL:Netherlands|NZ:New Zealand|NI:Nicaragua|NE:Niger|NG:Nigeria|KP:North Korea|MK:North Macedonia|NO:Norway|OM:Oman|PK:Pakistan|PW:Palau|PS:Palestine|PA:Panama|PG:Papua New Guinea|PY:Paraguay|PE:Peru|PH:Philippines|PL:Poland|PT:Portugal|PR:Puerto Rico|QA:Qatar|RO:Romania|RU:Russia|RW:Rwanda|KN:Saint Kitts and Nevis|LC:Saint Lucia|VC:Saint Vincent and the Grenadines|WS:Samoa|SM:San Marino|ST:São Tomé and Príncipe|SA:Saudi Arabia|SN:Senegal|RS:Serbia|SC:Seychelles|SL:Sierra Leone|SG:Singapore|SK:Slovakia|SI:Slovenia|SB:Solomon Islands|SO:Somalia|ZA:South Africa|KR:South Korea|SS:South Sudan|ES:Spain|LK:Sri Lanka|SD:Sudan|SR:Suriname|SE:Sweden|CH:Switzerland|SY:Syria|TW:Taiwan|TJ:Tajikistan|TZ:Tanzania|TH:Thailand|TL:Timor-Leste|TG:Togo|TO:Tonga|TT:Trinidad and Tobago|TN:Tunisia|TR:Türkiye|TM:Turkmenistan|TV:Tuvalu|UG:Uganda|UA:Ukraine|AE:United Arab Emirates|GB:United Kingdom|US:United States|UY:Uruguay|UZ:Uzbekistan|VU:Vanuatu|VA:Vatican City|VE:Venezuela|VN:Vietnam|YE:Yemen|ZM:Zambia|ZW:Zimbabwe')
  .split('|').map((entry) => ({ code: entry.slice(0, 2), name: entry.slice(3) }));

const countryFlag = (code: string) => (code && code.length === 2
  ? String.fromCodePoint(...code.toUpperCase().split('').map((char) => 127397 + char.charCodeAt(0)))
  : '🌍');

const NOTIFICATION_CATEGORIES = [
  { key: 'responses', label: 'Responses', hint: 'When IK TECH AI finishes a reply while the app is in the background' },
  { key: 'library', label: 'Library', hint: 'When something is saved to your Library' },
  { key: 'projects', label: 'Projects', hint: 'When a project is created' },
  { key: 'memory', label: 'Memory', hint: 'When your memory is updated' },
  { key: 'tips', label: 'Personalized tips', hint: 'A daily tip at 9:00 AM' },
  { key: 'usage', label: 'Usage', hint: 'When app storage is almost full' },
];

const formatBytes = (bytes: number) => {
  if (!bytes || bytes < 1) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
};

async function uriToDataUrl(uri: string): Promise<string> {
  const response = await fetch(uri);
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Could not read file.')));
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(blob);
  });
}

const TEXT_FILE_EXTENSIONS = ['txt', 'md', 'json', 'csv', 'js', 'jsx', 'ts', 'tsx', 'py', 'html', 'css', 'xml', 'yml', 'yaml', 'log', 'java', 'c', 'cpp', 'kt', 'swift', 'sql', 'sh', 'ini', 'env'];
const CODE_FILE_EXTENSIONS = ['js', 'jsx', 'ts', 'tsx', 'py', 'html', 'css', 'xml', 'java', 'c', 'cpp', 'kt', 'swift', 'sql', 'sh', 'json', 'yml', 'yaml'];
const fileExtension = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');

// ───────────────── UI translations ─────────────────
const UI_EN = {
  menuSubtitle: 'Your conversations', searchChats: 'Search chats', searchConversations: 'Search conversations...', image: 'Image', library: 'Library', project: 'Project', memory: 'Memory', conversations: 'Conversations', noMatching: 'No matching conversations', noConversations: 'No conversations yet', clearAll: 'Clear All', profile: 'Profile', settings: 'Settings', security: 'Security', email: 'Email', dateOfBirth: 'Date of Birth', editProfile: 'Edit Profile', saveProfile: 'Save Profile', messagePlaceholder: 'Message IK TECH AI...', addImage: 'Add an image', takePhoto: 'Take Photo', choosePhotos: 'Choose from Photos', browseFiles: 'Browse Files', cancel: 'Cancel', suggestions: SUGGESTIONS,
  appearance: 'Appearance', systemDefault: 'System (default)', light: 'Light', dark: 'Dark', accent: 'Accent color', notifications: 'Notifications', language: 'Language', country: 'Country', storage: 'Storage', changePassword: 'Change Password', signOut: 'Sign Out', settingsNote: 'Your preferences are saved on this phone.', searchCountry: 'Search country', noResults: 'No results',
  libSuggested: 'Suggested', libFavorites: 'Favorites', libFolders: 'Folders', libImages: 'Images', libAll: 'All', search: 'Search', today: 'Today', yesterday: 'Yesterday',
  addYourFiles: 'Add your files', addYourFilesDesc: 'Ask questions, get summaries, and more with your files.', newFolder: 'New folder', folderName: 'Folder name', create: 'Create', delete: 'Delete',
  enableMemory: 'Enable memory', memorySummary: 'Memory summary', on: 'On', off: 'Off', copy: 'Copy', share: 'Share', more: 'More', regenerate: 'Regenerate response',
};
type UiStrings = typeof UI_EN;

const TRANSLATED_KEYS = ['image', 'library', 'project', 'memory', 'settings', 'security', 'conversations', 'clearAll', 'searchChats', 'cancel', 'appearance', 'systemDefault', 'light', 'dark', 'accent', 'notifications', 'language', 'country', 'storage', 'signOut', 'libSuggested', 'libFavorites', 'libFolders', 'libImages', 'libAll', 'search', 'today', 'yesterday', 'enableMemory', 'memorySummary', 'on', 'off', 'copy', 'share', 'more', 'regenerate'];
const makeTranslation = (values: string[]): Partial<UiStrings> => {
  const result: Record<string, string> = {};
  TRANSLATED_KEYS.forEach((key, index) => { result[key] = values[index]; });
  return result as Partial<UiStrings>;
};

const UI_TRANSLATIONS: Record<string, Partial<UiStrings>> = {
  Hausa: {
    menuSubtitle: 'Hirarrakinka', searchChats: 'Nemi hirarraki', searchConversations: 'Nemi hirarraki...', image: 'Hoto', library: 'Laburare', project: 'Ayyuka', memory: 'Abubuwan tunawa', conversations: 'Hirarraki', noMatching: 'Ba a sami hirarrakin da suka dace ba', noConversations: 'Babu hira tukuna', clearAll: 'Goge duka', profile: 'Bayanan martaba', settings: 'Saituna', security: 'Tsaro', email: 'Imel', dateOfBirth: 'Ranar haihuwa', editProfile: 'Gyara bayanan martaba', saveProfile: 'Ajiye bayanai', messagePlaceholder: 'Saƙo zuwa IK TECH AI...', addImage: 'Ƙara hoto', takePhoto: 'Ɗauki hoto', choosePhotos: 'Zaɓi daga hotuna', browseFiles: 'Bincika fayiloli', cancel: 'Soke', suggestions: ['Yi mini bayani game da wani abu', 'Taimaka mini koyon programming', 'Fassara wannan mini', 'Taimaka mini warware matsala'],
    appearance: 'Yanayin bayyanar', systemDefault: 'Na wayar (default)', light: 'Haske', dark: 'Duhu', accent: 'Launin app', notifications: 'Sanarwa', language: 'Harshe', country: 'Ƙasa', storage: 'Ma’aji', signOut: 'Fita daga asusu', changePassword: 'Canza kalmar sirri', searchCountry: 'Nemi ƙasa', libSuggested: 'Shawarwari', libFavorites: 'Waɗanda aka fi so', libFolders: 'Manyan fayiloli', libImages: 'Hotuna', libAll: 'Duka', search: 'Bincika', today: 'Yau', yesterday: 'Jiya', enableMemory: 'Kunna ma’ajiyar tunawa', memorySummary: 'Taƙaitaccen abin tunawa', on: 'A kunne', off: 'A kashe', copy: 'Kwafa', share: 'Raba', more: 'Ƙari', regenerate: 'Sake samar da amsa',
  },
  Arabic: {
    menuSubtitle: 'محادثاتك', searchChats: 'البحث في المحادثات', searchConversations: 'ابحث في المحادثات...', image: 'الصور', library: 'المكتبة', project: 'المشاريع', memory: 'الذاكرة', conversations: 'المحادثات', noMatching: 'لا توجد محادثات مطابقة', noConversations: 'لا توجد محادثات بعد', clearAll: 'مسح الكل', profile: 'الملف الشخصي', settings: 'الإعدادات', security: 'الأمان', email: 'البريد الإلكتروني', dateOfBirth: 'تاريخ الميلاد', editProfile: 'تعديل الملف الشخصي', saveProfile: 'حفظ الملف الشخصي', messagePlaceholder: 'أرسل رسالة إلى IK TECH AI...', addImage: 'إضافة صورة', takePhoto: 'التقاط صورة', choosePhotos: 'اختر من الصور', browseFiles: 'تصفح الملفات', cancel: 'إلغاء', suggestions: ['اشرح لي شيئًا', 'ساعدني على تعلم البرمجة', 'ترجم هذا لي', 'ساعدني في حل مشكلة'],
    appearance: 'المظهر', systemDefault: 'النظام (افتراضي)', light: 'فاتح', dark: 'داكن', accent: 'لون التمييز', notifications: 'الإشعارات', language: 'اللغة', country: 'الدولة', storage: 'التخزين', signOut: 'تسجيل الخروج', changePassword: 'تغيير كلمة المرور', searchCountry: 'ابحث عن دولة', libSuggested: 'مقترح', libFavorites: 'المفضلة', libFolders: 'المجلدات', libImages: 'الصور', libAll: 'الكل', search: 'بحث', today: 'اليوم', yesterday: 'أمس', enableMemory: 'تفعيل الذاكرة', memorySummary: 'ملخص الذاكرة', on: 'مفعّل', off: 'معطّل', copy: 'نسخ', share: 'مشاركة', more: 'المزيد', regenerate: 'إعادة توليد الرد',
  },
  French: makeTranslation(['Images', 'Bibliothèque', 'Projets', 'Mémoire', 'Paramètres', 'Sécurité', 'Conversations', 'Tout effacer', 'Rechercher des discussions', 'Annuler', 'Apparence', 'Système (par défaut)', 'Clair', 'Sombre', 'Couleur d’accent', 'Notifications', 'Langue', 'Pays', 'Stockage', 'Se déconnecter', 'Suggérés', 'Favoris', 'Dossiers', 'Images', 'Tout', 'Rechercher', 'Aujourd’hui', 'Hier', 'Activer la mémoire', 'Résumé de la mémoire', 'Activé', 'Désactivé', 'Copier', 'Partager', 'Plus', 'Régénérer la réponse']),
  Spanish: makeTranslation(['Imágenes', 'Biblioteca', 'Proyectos', 'Memoria', 'Ajustes', 'Seguridad', 'Conversaciones', 'Borrar todo', 'Buscar chats', 'Cancelar', 'Apariencia', 'Sistema (predeterminado)', 'Claro', 'Oscuro', 'Color de énfasis', 'Notificaciones', 'Idioma', 'País', 'Almacenamiento', 'Cerrar sesión', 'Sugeridos', 'Favoritos', 'Carpetas', 'Imágenes', 'Todo', 'Buscar', 'Hoy', 'Ayer', 'Activar memoria', 'Resumen de memoria', 'Activado', 'Desactivado', 'Copiar', 'Compartir', 'Más', 'Regenerar respuesta']),
  Portuguese: makeTranslation(['Imagens', 'Biblioteca', 'Projetos', 'Memória', 'Configurações', 'Segurança', 'Conversas', 'Limpar tudo', 'Pesquisar conversas', 'Cancelar', 'Aparência', 'Sistema (padrão)', 'Claro', 'Escuro', 'Cor de destaque', 'Notificações', 'Idioma', 'País', 'Armazenamento', 'Sair', 'Sugeridos', 'Favoritos', 'Pastas', 'Imagens', 'Tudo', 'Pesquisar', 'Hoje', 'Ontem', 'Ativar memória', 'Resumo da memória', 'Ativado', 'Desativado', 'Copiar', 'Compartilhar', 'Mais', 'Gerar resposta novamente']),
  German: makeTranslation(['Bilder', 'Bibliothek', 'Projekte', 'Gedächtnis', 'Einstellungen', 'Sicherheit', 'Unterhaltungen', 'Alle löschen', 'Chats durchsuchen', 'Abbrechen', 'Erscheinungsbild', 'System (Standard)', 'Hell', 'Dunkel', 'Akzentfarbe', 'Benachrichtigungen', 'Sprache', 'Land', 'Speicher', 'Abmelden', 'Vorgeschlagen', 'Favoriten', 'Ordner', 'Bilder', 'Alle', 'Suchen', 'Heute', 'Gestern', 'Gedächtnis aktivieren', 'Gedächtnis-Zusammenfassung', 'An', 'Aus', 'Kopieren', 'Teilen', 'Mehr', 'Antwort neu generieren']),
  'Chinese (Simplified)': makeTranslation(['图片', '资料库', '项目', '记忆', '设置', '安全', '对话', '全部清除', '搜索聊天', '取消', '外观', '跟随系统（默认）', '浅色', '深色', '强调色', '通知', '语言', '国家/地区', '存储', '退出登录', '推荐', '收藏', '文件夹', '图片', '全部', '搜索', '今天', '昨天', '启用记忆', '记忆摘要', '开', '关', '复制', '分享', '更多', '重新生成回复']),
  Hindi: makeTranslation(['चित्र', 'लाइब्रेरी', 'प्रोजेक्ट', 'मेमोरी', 'सेटिंग्स', 'सुरक्षा', 'बातचीत', 'सब साफ़ करें', 'चैट खोजें', 'रद्द करें', 'दिखावट', 'सिस्टम (डिफ़ॉल्ट)', 'लाइट', 'डार्क', 'एक्सेंट रंग', 'सूचनाएँ', 'भाषा', 'देश', 'स्टोरेज', 'साइन आउट', 'सुझाए गए', 'पसंदीदा', 'फ़ोल्डर', 'चित्र', 'सभी', 'खोजें', 'आज', 'कल', 'मेमोरी चालू करें', 'मेमोरी सारांश', 'चालू', 'बंद', 'कॉपी करें', 'साझा करें', 'और', 'उत्तर फिर से बनाएँ']),
  Swahili: makeTranslation(['Picha', 'Maktaba', 'Miradi', 'Kumbukumbu', 'Mipangilio', 'Usalama', 'Mazungumzo', 'Futa yote', 'Tafuta mazungumzo', 'Ghairi', 'Mwonekano', 'Mfumo (chaguo-msingi)', 'Mwanga', 'Giza', 'Rangi kuu', 'Arifa', 'Lugha', 'Nchi', 'Hifadhi', 'Toka', 'Zilizopendekezwa', 'Vipendwa', 'Folda', 'Picha', 'Zote', 'Tafuta', 'Leo', 'Jana', 'Washa kumbukumbu', 'Muhtasari wa kumbukumbu', 'Imewashwa', 'Imezimwa', 'Nakili', 'Shiriki', 'Zaidi', 'Tengeneza jibu upya']),
  Turkish: makeTranslation(['Görseller', 'Kitaplık', 'Projeler', 'Hafıza', 'Ayarlar', 'Güvenlik', 'Sohbetler', 'Tümünü temizle', 'Sohbetlerde ara', 'İptal', 'Görünüm', 'Sistem (varsayılan)', 'Açık', 'Koyu', 'Vurgu rengi', 'Bildirimler', 'Dil', 'Ülke', 'Depolama', 'Çıkış yap', 'Önerilen', 'Favoriler', 'Klasörler', 'Görseller', 'Tümü', 'Ara', 'Bugün', 'Dün', 'Hafızayı etkinleştir', 'Hafıza özeti', 'Açık', 'Kapalı', 'Kopyala', 'Paylaş', 'Daha fazla', 'Yanıtı yeniden oluştur']),
  Russian: makeTranslation(['Изображения', 'Библиотека', 'Проекты', 'Память', 'Настройки', 'Безопасность', 'Беседы', 'Очистить всё', 'Поиск чатов', 'Отмена', 'Оформление', 'Система (по умолчанию)', 'Светлая', 'Тёмная', 'Цвет акцента', 'Уведомления', 'Язык', 'Страна', 'Хранилище', 'Выйти', 'Рекомендуемые', 'Избранное', 'Папки', 'Изображения', 'Все', 'Поиск', 'Сегодня', 'Вчера', 'Включить память', 'Сводка памяти', 'Вкл.', 'Выкл.', 'Копировать', 'Поделиться', 'Ещё', 'Повторить ответ']),
  Indonesian: makeTranslation(['Gambar', 'Pustaka', 'Proyek', 'Memori', 'Pengaturan', 'Keamanan', 'Percakapan', 'Hapus semua', 'Cari obrolan', 'Batal', 'Tampilan', 'Sistem (default)', 'Terang', 'Gelap', 'Warna aksen', 'Notifikasi', 'Bahasa', 'Negara', 'Penyimpanan', 'Keluar', 'Disarankan', 'Favorit', 'Folder', 'Gambar', 'Semua', 'Cari', 'Hari ini', 'Kemarin', 'Aktifkan memori', 'Ringkasan memori', 'Aktif', 'Nonaktif', 'Salin', 'Bagikan', 'Lainnya', 'Buat ulang jawaban']),
};
const buildUiText = (language: string): UiStrings => ({ ...UI_EN, ...(UI_TRANSLATIONS[language] || {}) } as UiStrings);

const stripMarkdownForSpeech = (text: string) => text.replace(/```[\s\S]*?```/g, ' ').replace(/[`*_#>~]/g, '');
function getNigeriaDateTimeAnswer(question: string): string | null {
  const q = question.toLowerCase().replace(/[’']/g, "'").replace(/[?!.,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\b(islamic|islam|hijri|hijra|musulinci|musulunci|musulmi|ramadan)\b/.test(q)) return null;
  const asksDate = /\b(today is what|what is the date today|what's the date today|what is today's date|what date is it|today date|what day is today|which day is today)\b/.test(q);
  const asksTime = /\b(which time now|what time is it|what time now|what is the time|time now|current time|tell me the time)\b/.test(q);
  if (!asksDate && !asksTime) return null;
  const now = new Date();
  const date = new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(now);
  const time = new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(now);
  if (asksDate && asksTime) return `In Nigeria, today is ${date}, and the current time is ${time} (WAT).`;
  if (asksTime) return `The current time in Nigeria is ${time} (WAT).`;
  return `Today in Nigeria is ${date}.`;
}

// ───────────────── AI reply text: rendered like Claude (headings, lists, tables, code blocks, links) ─────────────────
const mdColors = (isUser: boolean) => {
  if (isUser) {
    return { text: '#ffffff', heading: '#ffffff', muted: '#e2ecf7', codeBg: 'rgba(0,0,0,0.25)', codeBorder: 'rgba(255,255,255,0.25)', codeHead: 'rgba(0,0,0,0.25)', codeText: '#ffffff', inlineBg: 'rgba(0,0,0,0.25)', inlineText: '#ffffff', link: '#ffffff', border: 'rgba(255,255,255,0.35)', tableHead: 'rgba(0,0,0,0.2)', quote: 'rgba(255,255,255,0.6)', bullet: '#ffffff' };
  }
  return uiLightMode
    ? { text: '#1f2937', heading: '#0f172a', muted: '#526176', codeBg: '#f3f6fa', codeBorder: '#d5deea', codeHead: '#e6edf6', codeText: '#1e293b', inlineBg: '#e8eef6', inlineText: '#0b5cad', link: '#1d6fd1', border: '#d5deea', tableHead: '#eaf0f8', quote: '#9fb0c6', bullet: '#526176' }
    : { text: '#e8eef7', heading: '#ffffff', muted: '#91a8c3', codeBg: '#07111d', codeBorder: '#1c3854', codeHead: '#0d2238', codeText: '#d7e8ff', inlineBg: '#16283d', inlineText: '#9ccaff', link: '#6eb4ff', border: '#1c3854', tableHead: '#0d2238', quote: '#3973ad', bullet: '#91a8c3' };
};

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

type MdColors = ReturnType<typeof mdColors>;

function renderInlineMarkdown(text: string, c: MdColors, keyPrefix = 'i'): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(`[^`\n]+`|\*\*[\s\S]+?\*\*|__[\s\S]+?__|~~[\s\S]+?~~|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s)<>]+|\*[^*\n]+\*|_[^_\n]+_)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  const isWordChar = (ch: string | undefined) => !!ch && /[A-Za-z0-9]/.test(ch);

  while ((match = regex.exec(text)) !== null) {
    const token = match[0];
    const before = text[match.index - 1];
    const after = text[match.index + token.length];
    // underscores inside words (snake_case) are not italic
    if (token.startsWith('_') && !token.startsWith('__') && (isWordChar(before) || isWordChar(after))) continue;
    if (token.startsWith('__') && (isWordChar(before) || isWordChar(after))) continue;

    if (match.index > lastIndex) parts.push(<Text key={`${keyPrefix}-p${key++}`}>{text.slice(lastIndex, match.index)}</Text>);

    if (token.startsWith('`')) {
      parts.push(
        <Text key={`${keyPrefix}-c${key++}`} style={{ fontFamily: MONO_FONT, fontSize: 13.5, backgroundColor: c.inlineBg, color: c.inlineText }}>
          {` ${token.slice(1, -1)} `}
        </Text>,
      );
    } else if (token.startsWith('**') || token.startsWith('__')) {
      parts.push(<Text key={`${keyPrefix}-b${key++}`} style={{ fontWeight: '800', color: c.heading }}>{renderInlineMarkdown(token.slice(2, -2), c, `${keyPrefix}b${key}`)}</Text>);
    } else if (token.startsWith('~~')) {
      parts.push(<Text key={`${keyPrefix}-s${key++}`} style={{ textDecorationLine: 'line-through' }}>{renderInlineMarkdown(token.slice(2, -2), c, `${keyPrefix}s${key}`)}</Text>);
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      const label = linkMatch ? linkMatch[1] : token;
      const url = linkMatch ? linkMatch[2] : '';
      parts.push(
        <Text key={`${keyPrefix}-l${key++}`} style={{ color: c.link, textDecorationLine: 'underline' }} onPress={() => { if (url) Linking.openURL(url).catch(() => {}); }}>
          {label}
        </Text>,
      );
    } else if (token.startsWith('http')) {
      parts.push(
        <Text key={`${keyPrefix}-u${key++}`} style={{ color: c.link, textDecorationLine: 'underline' }} onPress={() => { Linking.openURL(token).catch(() => {}); }}>
          {token}
        </Text>,
      );
    } else {
      parts.push(<Text key={`${keyPrefix}-i${key++}`} style={{ fontStyle: 'italic' }}>{renderInlineMarkdown(token.slice(1, -1), c, `${keyPrefix}i${key}`)}</Text>);
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) parts.push(<Text key={`${keyPrefix}-p${key++}`}>{text.slice(lastIndex)}</Text>);
  return parts;
}

// A box that holds ONLY the text the user asked to copy, with its own Copy button.
function CopyBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const c = mdColors(false);
  const handleCopy = async () => {
    try {
      if (ClipboardModule?.setStringAsync) await ClipboardModule.setStringAsync(text);
      else await Share.share({ message: text });
      setCopied(true);
      showToast('Copied to clipboard', 'copy-outline');
      setTimeout(() => setCopied(false), 1500);
    } catch (_error) { /* ignore */ }
  };
  return (
    <View style={{ width: '100%', marginVertical: 8, borderRadius: 12, backgroundColor: c.codeBg, borderWidth: 1, borderColor: c.codeBorder, overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 8, backgroundColor: c.codeHead }}>
        <Text style={{ color: c.muted, fontSize: 12, fontWeight: '700' }}>Text to copy</Text>
        <Pressable onPress={handleCopy} hitSlop={8} accessibilityLabel="Copy this text" style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4, paddingHorizontal: 10, borderRadius: 14, backgroundColor: '#2563a8' }}>
          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={15} color="#ffffff" />
          <Text style={{ color: '#ffffff', fontSize: 13, fontWeight: '800', marginLeft: 5 }}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
      </View>
      <Text selectable style={{ color: c.text, fontSize: 15, lineHeight: 22, padding: 12 }}>{text}</Text>
    </View>
  );
}

function CodeBlock({ code, lang, c }: { code: string; lang: string; c: MdColors }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      if (ClipboardModule?.setStringAsync) await ClipboardModule.setStringAsync(code);
      else await Share.share({ message: code });
      setCopied(true);
      showToast('Code copied', 'copy-outline');
      setTimeout(() => setCopied(false), 1500);
    } catch (_error) { /* ignore */ }
  };
  return (
    <View style={{ width: '100%', marginVertical: 8, borderRadius: 12, backgroundColor: c.codeBg, borderWidth: 1, borderColor: c.codeBorder, overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 12, paddingRight: 6, paddingVertical: 4, backgroundColor: c.codeHead }}>
        <Text style={{ color: c.muted, fontSize: 12, fontWeight: '700' }}>{lang || 'code'}</Text>
        <Pressable onPress={handleCopy} hitSlop={8} accessibilityLabel="Copy code" style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6, paddingHorizontal: 8 }}>
          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={15} color={c.muted} />
          <Text style={{ color: c.muted, fontSize: 12, fontWeight: '700', marginLeft: 5 }}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator>
        <Text selectable style={{ color: c.codeText, fontFamily: MONO_FONT, fontSize: 13, lineHeight: 20, padding: 12 }}>{code}</Text>
      </ScrollView>
    </View>
  );
}

const splitTableRow = (line: string): string[] => {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|')) row = row.slice(0, -1);
  return row.split('|').map((cell) => cell.trim());
};
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function renderMarkdown(text: string, isUser = false): React.ReactNode {
  const c = mdColors(isUser);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  const baseText = { color: c.text, fontSize: 16, lineHeight: 25 } as const;
  let i = 0;
  let k = 0;

  const isSpecialLine = (line: string, next?: string) => {
    const t = line.trim();
    return (
      t.startsWith('```') ||
      /^#{1,6}\s+/.test(t) ||
      /^([-*_])(\s*\1){2,}$/.test(t) ||
      /^\s*([-*+]|\d+[.)])\s+/.test(line) ||
      /^>\s?/.test(t) ||
      (t.includes('|') && !!next && TABLE_SEPARATOR.test(next) && next.includes('-'))
    );
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i += 1; continue; }

    // fenced code block (also while the answer is still streaming)
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) { codeLines.push(lines[i]); i += 1; }
      i += 1; // closing fence
      const code = codeLines.join('\n');
      blocks.push(lang === 'copy'
        ? <CopyBlock key={`b${k++}`} text={code.trim()} />
        : <CodeBlock key={`b${k++}`} code={code} lang={lang} c={c} />);
      continue;
    }

    // headings
    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const size = level === 1 ? 24 : level === 2 ? 21 : level === 3 ? 18 : 16.5;
      blocks.push(
        <Text key={`b${k++}`} style={{ color: c.heading, fontSize: size, lineHeight: size + 8, fontWeight: '800', marginTop: blocks.length ? 14 : 0, marginBottom: 6 }}>
          {renderInlineMarkdown(heading[2].replace(/\s+#+\s*$/, ''), c, `h${k}`)}
        </Text>,
      );
      i += 1;
      continue;
    }

    // horizontal rule
    if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) {
      blocks.push(<View key={`b${k++}`} style={{ height: 1, backgroundColor: c.border, marginVertical: 14 }} />);
      i += 1;
      continue;
    }

    // table
    if (trimmed.includes('|') && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const header = splitTableRow(lines[i]);
      const aligns = splitTableRow(lines[i + 1]).map((cell) => (cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : 'left'));
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(splitTableRow(lines[i])); i += 1; }
      const columns = header.length;
      const widths = header.map((cell, index) => {
        const longest = Math.max(cell.length, ...rows.map((row) => (row[index] || '').length));
        return cropClamp(longest * 8 + 24, 84, 260);
      });
      const renderRow = (cells: string[], isHeader: boolean, rowIndex: number) => (
        <View key={`r${rowIndex}`} style={{ flexDirection: 'row', backgroundColor: isHeader ? c.tableHead : 'transparent', borderTopWidth: rowIndex > 0 ? 1 : 0, borderColor: c.border }}>
          {Array.from({ length: columns }).map((_unused, index) => (
            <View key={index} style={{ width: widths[index], paddingHorizontal: 10, paddingVertical: 8, borderLeftWidth: index > 0 ? 1 : 0, borderColor: c.border }}>
              <Text style={{ color: c.text, fontSize: 14, lineHeight: 20, fontWeight: isHeader ? '800' : '400', textAlign: aligns[index] as any }}>
                {renderInlineMarkdown(cells[index] || '', c, `t${rowIndex}-${index}`)}
              </Text>
            </View>
          ))}
        </View>
      );
      blocks.push(
        <ScrollView key={`b${k++}`} horizontal showsHorizontalScrollIndicator style={{ marginVertical: 8 }}>
          <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, overflow: 'hidden' }}>
            {renderRow(header, true, 0)}
            {rows.map((row, index) => renderRow(row, false, index + 1))}
          </View>
        </ScrollView>,
      );
      continue;
    }

    // lists (bullets, numbers, nested by indentation)
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)!;
        const indent = Math.min(4, Math.floor(m[1].replace(/\t/g, '  ').length / 2));
        const ordered = /\d/.test(m[2]);
        const marker = ordered ? m[2].replace(')', '.') : indent === 0 ? '•' : indent === 1 ? '◦' : '▪';
        items.push(
          <View key={`li${i}`} style={{ flexDirection: 'row', alignItems: 'flex-start', marginLeft: indent * 18, marginBottom: 5 }}>
            <Text style={{ ...baseText, color: c.bullet, width: ordered ? 26 : 18, fontWeight: ordered ? '700' : '400' }}>{marker}</Text>
            <Text style={{ ...baseText, flex: 1 }}>{renderInlineMarkdown(m[3], c, `li${i}`)}</Text>
          </View>,
        );
        i += 1;
      }
      blocks.push(<View key={`b${k++}`} style={{ marginBottom: 8 }}>{items}</View>);
      continue;
    }

    // block quote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) { quoteLines.push(lines[i].trim().replace(/^>\s?/, '')); i += 1; }
      blocks.push(
        <View key={`b${k++}`} style={{ borderLeftWidth: 3, borderLeftColor: c.quote, paddingLeft: 12, marginVertical: 6 }}>
          <Text style={{ ...baseText, color: c.muted }}>{renderInlineMarkdown(quoteLines.join('\n'), c, `q${k}`)}</Text>
        </View>,
      );
      continue;
    }

    // paragraph: keeps going until a blank line or another block starts
    const paragraph: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isSpecialLine(lines[i], lines[i + 1])) { paragraph.push(lines[i]); i += 1; }
    blocks.push(
      <Text key={`b${k++}`} style={{ ...baseText, marginBottom: 10 }}>
        {renderInlineMarkdown(paragraph.join('\n'), c, `p${k}`)}
      </Text>,
    );
  }

  return <View>{blocks}</View>;
}

const ATTACHMENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp', mpeg: 'video/mpeg', mpg: 'video/mpeg', avi: 'video/avi',
  mp3: 'audio/mp3', m4a: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac',
};

const PLACE_KNOWLEDGE_HINT = 'When the user asks about any town, city, state, or country (for example "Ina Kano take?" or "Where is Zaria?"), say clearly which state/region and country it is in, and add a short useful fact (nearby places, what it is known for). Use the place name the user wrote; if several places share that name, mention the most well-known one first and ask which one they mean.';
const LOCATION_ANSWER_HINT = 'The user has allowed the app to use their phone location. When they ask where they are (for example "a wani gari nake?" or "which town am I in?"), answer from the CURRENT DEVICE LOCATION given in this private context: say the town/city, state, and country. Never invent a location, and say it is approximate. If no device location is given, tell them to turn on "Location" in Settings.';
const COPY_INTENT = /\b(copy|copying|kwafa|kwafi|kwafe|kwafin)\b/i;
const COPY_STYLE_HINT = 'The user wants to COPY part of your answer. Write one short normal sentence first (optional), then put ONLY the exact text to be copied inside a fenced block that starts with ```copy on its own line and ends with ``` on its own line. Nothing else may go inside that block: no title, no explanation, no quotes, no markdown symbols. Put any extra explanation after the block.';
const looksHausa = (text: string) => /\b(ina|yaya|sannu|kai|wannan|wancan|domin|don|nake|zan|zaka|zaki|yanzu|menene|me ya|ban|ko|amma|kuma|fassara|bani|taimaka|inaso|ina so|abu|abin|gaya|fadamin|faɗa|nan|yau|jiya)\b/i.test(text);
const HAUSA_STYLE_HINT = 'The user is writing Hausa. Reply in natural, correct standard Hausa (Hausar Najeriya) like an educated native speaker: proper grammar, use the hooked letters ɓ ɗ ƙ ƴ, short clear sentences, and never translate word-for-word from English. Keep technical words such as app, code, error, file in English. Greet back properly if the user greets (Sannu, Barka da safiya/rana/yamma, Ina kwana).';

// ───────────────── Image markup (draw on an image) ─────────────────
function MarkupEditor({ uri, onCancel, onDone }: { uri: string; onCancel: () => void; onDone: (dataUrl: string) => void }) {
  const [paths, setPaths] = useState<{ d: string; color: string }[]>([]);
  const [color, setColor] = useState('#ef4444');
  const [busy, setBusy] = useState(false);
  const currentRef = useRef('');
  const colorRef = useRef('#ef4444');
  const shotRef = useRef<any>(null);
  const svgRef = useRef<any>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const useSvgCapture = !ViewShotModule?.captureRef;
  colorRef.current = color;
  const Svg = SvgModule?.default || SvgModule?.Svg;
  const Path = SvgModule?.Path;
  const SvgImage = SvgModule?.Image;

  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (event) => {
      currentRef.current = `M${event.nativeEvent.locationX.toFixed(1)} ${event.nativeEvent.locationY.toFixed(1)}`;
      setPaths((current) => [...current, { d: currentRef.current, color: colorRef.current }]);
    },
    onPanResponderMove: (event) => {
      currentRef.current += ` L${event.nativeEvent.locationX.toFixed(1)} ${event.nativeEvent.locationY.toFixed(1)}`;
      const d = currentRef.current;
      setPaths((current) => (current.length ? [...current.slice(0, -1), { d, color: colorRef.current }] : current));
    },
  }), []);

  const finish = async () => {
    if (!paths.length) { onCancel(); return; }
    try {
      setBusy(true);
      if (useSvgCapture) {
        if (!svgRef.current?.toDataURL) throw new Error('no-capture');
        svgRef.current.toDataURL((base64: string) => { setBusy(false); onDone(`data:image/png;base64,${base64}`); }, { width: box.width, height: box.height });
        return;
      }
      const base64 = await ViewShotModule.captureRef(shotRef, { format: 'jpg', quality: 0.92, result: 'base64' });
      onDone(`data:image/jpeg;base64,${base64}`);
    } catch (_error) {
      Alert.alert('Could not save markup', 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#000000', paddingTop: Platform.OS === 'web' ? 18 : 44 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, marginBottom: 10 }}>
        <Pressable onPress={onCancel} style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2a2c' }} accessibilityLabel="Cancel markup">
          <Ionicons name="close" size={24} color="#ffffff" />
        </Pressable>
        <View style={{ flex: 1, flexDirection: 'row', justifyContent: 'center', gap: 10 }}>
          {['#ef4444', '#facc15', '#22c55e', '#3b82f6', '#ffffff'].map((value) => (
            <Pressable key={value} onPress={() => setColor(value)} style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: value, borderWidth: color === value ? 3 : 1, borderColor: color === value ? '#9acaff' : '#555555' }} />
          ))}
        </View>
        <Pressable onPress={() => setPaths((current) => current.slice(0, -1))} style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2a2c', marginRight: 8 }} accessibilityLabel="Undo">
          <Ionicons name="arrow-undo-outline" size={22} color="#ffffff" />
        </Pressable>
        <Pressable onPress={finish} disabled={busy} style={{ height: 44, borderRadius: 22, paddingHorizontal: 20, justifyContent: 'center', backgroundColor: '#ffffff' }} accessibilityLabel="Done">
          {busy ? <ActivityIndicator color="#000000" /> : <Text style={{ color: '#000000', fontWeight: '800', fontSize: 15 }}>Done</Text>}
        </Pressable>
      </View>
      <View ref={shotRef} collapsable={false} onLayout={(event) => setBox({ width: Math.round(event.nativeEvent.layout.width), height: Math.round(event.nativeEvent.layout.height) })} style={{ flex: 1, backgroundColor: '#000000' }} {...responder.panHandlers}>
        {!useSvgCapture ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="contain" /> : null}
        {Svg && Path ? (
          <Svg ref={svgRef} width={box.width || '100%'} height={box.height || '100%'} style={StyleSheet.absoluteFill} pointerEvents="none">
            {useSvgCapture && SvgImage && box.width ? <SvgImage x={0} y={0} width={box.width} height={box.height} href={{ uri }} preserveAspectRatio="xMidYMid meet" /> : null}
            {paths.map((item, index) => (
              <Path key={index} d={item.d} stroke={item.color} strokeWidth={5} fill="none" strokeLinecap="round" strokeLinejoin="round" />
            ))}
          </Svg>
        ) : null}
      </View>
    </View>
  );
}

function MessageBubble({
  message,
  onOpenImage,
  accentColor,
  iconColor,
  showActions,
  feedback,
  speaking,
  onCopy,
  onFeedback,
  onSpeak,
  onShare,
  onMore,
  onOpenAttachment,
  onSaveFile,
  onSaveAllFiles,
  textColor,
}: {
  message: ChatMessage;
  onOpenImage: (uri: string) => void;
  accentColor?: string;
  iconColor?: string;
  showActions?: boolean;
  feedback?: 'like' | 'dislike';
  speaking?: boolean;
  onCopy?: (message: ChatMessage) => Promise<void> | void;
  onFeedback?: (message: ChatMessage, type: 'like' | 'dislike') => void;
  onSpeak?: (message: ChatMessage) => void;
  onShare?: (message: ChatMessage) => void;
  onMore?: (message: ChatMessage) => void;
  onOpenAttachment?: (attachment: any) => void;
  onSaveFile?: (file: SplitFile) => void;
  onSaveAllFiles?: (files: SplitFile[]) => void;
  textColor?: string;
}) {
  const isUser =
    message.role === 'user';
  const [copied, setCopied] = useState(false);
  const mutedIcon = iconColor || '#91a8c3';
  const activeIcon = accentColor || '#3182ce';

  return (
    <View>
      <View
        style={[
          S().messageRow,
          isUser
            ? S().userMessageRow
            : S().assistantMessageRow,
        ]}
      >
        <View
          style={[
            S().messageBubble,
            isUser
              ? S().userBubble
              : S().assistantBubble,
            isUser && accentColor ? { backgroundColor: accentColor } : null,
            !isUser ? { backgroundColor: 'transparent', borderWidth: 0, maxWidth: '100%', paddingHorizontal: 2 } : null,
          ]}
        >
          {message.attachment ? (
            <Pressable
              onPress={() => onOpenAttachment?.(message.attachment)}
              accessibilityRole="button"
              accessibilityLabel="Open attached file"
              style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', marginBottom: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.22)' }}
            >
              <Ionicons name={message.attachment.mimeType.startsWith('video') ? 'videocam-outline' : message.attachment.mimeType.startsWith('audio') ? 'musical-notes-outline' : 'document-text-outline'} size={20} color="#ffffff" style={{ marginRight: 8 }} />
              <Text style={{ color: '#ffffff', fontSize: 13, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{message.attachment.name}</Text>
              <Ionicons name="open-outline" size={16} color="#ffffff" style={{ marginLeft: 8 }} />
            </Pressable>
          ) : null}
          {((message as any).extraAttachments || []).map((attachment: any, index: number) => (
            <Pressable
              key={`extra-file-${index}`}
              onPress={() => onOpenAttachment?.(attachment)}
              accessibilityRole="button"
              accessibilityLabel="Open attached file"
              style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', marginBottom: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.22)' }}
            >
              <Ionicons name={String(attachment.mimeType || '').startsWith('video') ? 'videocam-outline' : String(attachment.mimeType || '').startsWith('audio') ? 'musical-notes-outline' : 'document-text-outline'} size={20} color="#ffffff" style={{ marginRight: 8 }} />
              <Text style={{ color: '#ffffff', fontSize: 13, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{attachment.name}</Text>
              <Ionicons name="open-outline" size={16} color="#ffffff" style={{ marginLeft: 8 }} />
            </Pressable>
          ))}
          {message.image || ((message as any).extraImages || []).length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'flex-start', maxWidth: '100%' }}>
              {[message.image, ...((message as any).extraImages || [])].filter(Boolean).map((image: any, index: number) => (
                <Pressable
                  key={`msg-image-${index}`}
                  onPress={() => onOpenImage(image.uri)}
                  accessibilityRole="button"
                  accessibilityLabel="Open image full screen"
                  style={{ marginRight: 6 }}
                >
                  <Image
                    source={{ uri: image.uri }}
                    style={S().messageImage as React.ComponentProps<typeof Image>['style']}
                    resizeMode="contain"
                  />
                </Pressable>
              ))}
            </View>
          ) : null}

          <View style={S().messageContent}>
            {renderMarkdown(message.content, isUser)}
          </View>

          {((message as any).splitFiles || []).length ? (
            <View style={{ marginTop: 10 }}>
              {((message as any).splitFiles as SplitFile[]).map((file, index) => (
                <Pressable
                  key={`split-file-${index}`}
                  onPress={() => onSaveFile?.(file)}
                  accessibilityRole="button"
                  accessibilityLabel={`Save ${file.name}`}
                  style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', marginBottom: 8, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, backgroundColor: 'rgba(127,127,127,0.18)' }}
                >
                  <Ionicons name="document-text-outline" size={20} color={activeIcon} style={{ marginRight: 8 }} />
                  <Text style={{ color: textColor || '#f0f7ff', fontSize: 14, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{file.name}</Text>
                  <Ionicons name="download-outline" size={18} color={activeIcon} style={{ marginLeft: 10 }} />
                </Pressable>
              ))}
              <Pressable
                onPress={() => onSaveAllFiles?.((message as any).splitFiles as SplitFile[])}
                accessibilityRole="button"
                accessibilityLabel="Download all files"
                style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12, backgroundColor: activeIcon }}
              >
                <Ionicons name="download-outline" size={18} color="#ffffff" style={{ marginRight: 8 }} />
                <Text style={{ color: '#ffffff', fontSize: 14, fontWeight: '700' }}>Download all</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>

      {!isUser && showActions ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 6, marginTop: -2, marginBottom: 14 }}>
          <Pressable
            hitSlop={6}
            accessibilityLabel="Copy"
            style={{ padding: 9 }}
            onPress={async () => {
              await onCopy?.(message);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={20} color={copied ? activeIcon : mutedIcon} />
          </Pressable>
          {feedback !== 'dislike' ? (
            <Pressable hitSlop={6} accessibilityLabel="Good response" style={{ padding: 9 }} onPress={() => onFeedback?.(message, 'like')}>
              <Ionicons name={feedback === 'like' ? 'thumbs-up' : 'thumbs-up-outline'} size={20} color={feedback === 'like' ? activeIcon : mutedIcon} />
            </Pressable>
          ) : null}
          {feedback !== 'like' ? (
            <Pressable hitSlop={6} accessibilityLabel="Bad response" style={{ padding: 9 }} onPress={() => onFeedback?.(message, 'dislike')}>
              <Ionicons name={feedback === 'dislike' ? 'thumbs-down' : 'thumbs-down-outline'} size={20} color={feedback === 'dislike' ? activeIcon : mutedIcon} />
            </Pressable>
          ) : null}
          <Pressable hitSlop={6} accessibilityLabel="Read aloud" style={{ padding: 9 }} onPress={() => onSpeak?.(message)}>
            <Ionicons name={speaking ? 'stop-circle-outline' : 'volume-medium-outline'} size={20} color={speaking ? activeIcon : mutedIcon} />
          </Pressable>
          <Pressable hitSlop={6} accessibilityLabel="Share" style={{ padding: 9 }} onPress={() => onShare?.(message)}>
            <Ionicons name="share-social-outline" size={20} color={mutedIcon} />
          </Pressable>
          <Pressable hitSlop={6} accessibilityLabel="More" style={{ padding: 9 }} onPress={() => onMore?.(message)}>
            <Ionicons name="ellipsis-vertical" size={20} color={mutedIcon} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function TypingIndicator() {
  return (
    <View
      style={[
        S().messageRow,
        S().assistantMessageRow,
      ]}
    >
      <View
        style={[
          S().messageBubble,
          S().assistantBubble,
          S().typingBubble,
        ]}
      >
        <View style={S().typingDots}>
          <View style={[S().typingDot, { backgroundColor: uiLightMode ? '#7a8aa0' : '#91b5d8' }]} />
          <View style={[S().typingDot, { backgroundColor: uiLightMode ? '#7a8aa0' : '#91b5d8' }]} />
          <View style={[S().typingDot, { backgroundColor: uiLightMode ? '#7a8aa0' : '#91b5d8' }]} />
        </View>
      </View>
    </View>
  );
}

function EmptyState({
  onSuggestion,
  suggestions = SUGGESTIONS,
}: {
  onSuggestion: (suggestion: string) => void;
  suggestions?: string[];
}) {
  return (
    <View style={S().emptyState}>
      <View style={S().logoCircle}>
        <Text style={S().logoText}>
          IK
        </Text>
      </View>

      <Text style={S().emptyTitle}>
        IK TECH AI
      </Text>

      <Text style={S().emptySubtitle}>
        Your AI assistant
      </Text>

      <View style={S().suggestions}>
        {suggestions.map(
          (suggestion) => (
            <Pressable
              key={suggestion}
              onPress={() =>
                onSuggestion(
                  suggestion,
                )
              }
              style={({ pressed }) => [
                S().suggestionButton,
                pressed &&
                  S().pressed,
              ]}
            >
              <Text
                style={
                  S().suggestionText
                }
              >
                {suggestion}
              </Text>
            </Pressable>
          ),
        )}
      </View>
    </View>
  );
}

// ═════════ Limit alert detection, social sign-in modules, shared types ═════════
const LIMIT_MESSAGE_REGEX = /limit|quota|too many requests|\b429\b|exceeded|upgrade|used all|questions for today|come back tomorrow/i;

let GoogleSigninModule: any = null;
try { GoogleSigninModule = require('@react-native-google-signin/google-signin'); } catch (_error) { GoogleSigninModule = null; }
let AppleAuthModule: any = null;
try { AppleAuthModule = require('expo-apple-authentication'); } catch (_error) { AppleAuthModule = null; }
// Paste the Web client ID from Firebase (Authentication > Sign-in method > Google) between the quotes.
const GOOGLE_WEB_CLIENT_ID = '';

type VoiceModel = 'standard' | 'live' | 'advanced';
const VOICE_MODELS: { key: VoiceModel; label: string; desc: string }[] = [
  { key: 'live', label: 'Live', desc: 'Hands-free: I listen again after every answer' },
  { key: 'advanced', label: 'Advanced', desc: 'Live, plus your words appear while you speak' },
  { key: 'standard', label: 'Standard', desc: 'Tap the microphone each time you speak' },
];
type ChatMeta = { pinned?: boolean; archived?: boolean; locked?: boolean; projectId?: string };

function HomeScreenMain() {
    const [iconFontsLoaded, iconFontsError] = useFonts({
    ...Ionicons.font,
    ...MaterialCommunityIcons.font,
  });
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [authMode, setAuthMode] =
    useState<'login' | 'signup'>('login');
  const [authView, setAuthView] = useState<'choose' | 'email'>('choose');

  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [authError, setAuthError] =
    useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);

const [profileVisible, setProfileVisible] = useState(false);
const [profileEditing, setProfileEditing] = useState(false);
const [settingsVisible, setSettingsVisible] = useState(false);
const [securityVisible, setSecurityVisible] = useState(false);
const systemColorScheme = useColorScheme();
const [appearanceMode, setAppearanceMode] = useState<'system' | 'light' | 'dark'>('system');
const [accentColor, setAccentColor] = useState('#3182ce');
const [notificationsEnabled, setNotificationsEnabled] = useState(true);
const [locationEnabled, setLocationEnabled] = useState(false);
const [locationInfo, setLocationInfo] = useState<PlaceInfo | null>(null);
const locationRef = useRef<PlaceInfo | null>(null);
const [appLanguage, setAppLanguage] = useState<string>('English');
const [appCountry, setAppCountry] = useState('NG');
const [notifPrefs, setNotifPrefs] = useState<Record<string, boolean>>({ responses: true, library: true, projects: true, memory: true, tips: true, usage: true });
const [settingsLoaded, setSettingsLoaded] = useState(false);
const [voiceId, setVoiceId] = useState('');
const [voiceModel, setVoiceModel] = useState<VoiceModel>('standard');
const [voiceLanguage, setVoiceLanguage] = useState('');
const [voiceVisible, setVoiceVisible] = useState(false);
const [voicePickerVisible, setVoicePickerVisible] = useState(false);
const [voiceOpenSection, setVoiceOpenSection] = useState<'model' | 'voice' | 'language' | 'speed' | null>(null);
const [speechRate, setSpeechRate] = useState(0.8);
const [availableVoices, setAvailableVoices] = useState<{ identifier: string; name: string; language: string; quality?: string }[]>([]);
const isLightTheme = appearanceMode === 'light' || (appearanceMode === 'system' && systemColorScheme === 'light');
const pageBg = isLightTheme ? '#f4f7fb' : '#050b14';
const panelBg = isLightTheme ? '#ffffff' : '#0a1727';
const primaryText = isLightTheme ? '#142033' : '#f0f7ff';
const secondaryText = isLightTheme ? '#526176' : '#91a8c3';
uiLightMode = isLightTheme;
  const tc = (value: string, key = 'color') => (isLightTheme ? toLightColor(key, value, accentColor) : value);
  const uiText = useMemo(() => buildUiText(appLanguage), [appLanguage]);

  // Rebuild shared styles when the user's global appearance/accent preference changes.
  const styles = useMemo(() => {
    const accentBackgrounds = ['#1259a5', '#3182ce', '#164a76', '#174c7a', '#1b5791', '#174a7d', '#205b92', '#0b2a4c'];
    const accentBorders = ['#28547e', '#245b91', '#4d8dce', '#3d7db9'];
    // Text/icons that sit on top of an accent-coloured button must stay white in both themes.
    const keepWhiteText = new Set(['authButtonText', 'sendButtonText', 'newChatHistoryText', 'profileActionText', 'historyActionIcon', 'historyActionText', 'bottomNewChatText', 'voiceMicText', 'profileHeaderInitials']);
    const mapColor = (key: string, value: string, onAccent: boolean): string => {
      const color = value.toLowerCase();
      if (color === '@accent') return accentColor;
      if (color === '@accent15') return `${accentColor}26`;
      if (color === '@accent30') return `${accentColor}4d`;
      if (color === '@accent55') return `${accentColor}8c`;
      if (color === '@onaccent') return '#ffffff';
      if (!/^#[0-9a-f]{6}$/.test(color)) return value;
      if (key === 'backgroundColor' && accentBackgrounds.includes(color)) return accentColor;
      if (key === 'borderColor' && accentBorders.includes(color)) return accentColor;
      if (!isLightTheme) return value;
      if (key === 'color' && onAccent) return value;
      if (key === 'backgroundColor' || key === 'borderColor' || key === 'color') return toLightColor(key, color, accentColor);
      if (key === 'tintColor') return toLightColor('color', color, accentColor);
      return value;
    };
    const mapValue = (value: any, onAccent: boolean, key = ''): any => {
      if (Array.isArray(value)) return value.map((item) => mapValue(item, onAccent));
      if (typeof value === 'string') return mapColor(key, value, onAccent);
      if (value && typeof value === 'object') {
        const out: Record<string, any> = {};
        Object.keys(value).forEach((childKey) => { out[childKey] = mapValue(value[childKey], onAccent, childKey); });
        return out;
      }
      return value;
    };
    const mapped: Record<string, any> = {};
    Object.keys(baseStyleDefinitions).forEach((name) => {
      const definition: any = (baseStyleDefinitions as any)[name];
      const bg = typeof definition?.backgroundColor === 'string' ? definition.backgroundColor.toLowerCase() : '';
      const onAccent = keepWhiteText.has(name) || bg === '@accent' || accentBackgrounds.includes(bg);
      mapped[name] = mapValue(definition, onAccent);
    });
    return StyleSheet.create(mapped as any) as any;
  }, [isLightTheme, accentColor]);
  activeStyles = styles;

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem('ik-tech-ai:settings:v1');
        if (raw && active) {
          const saved = JSON.parse(raw);
          if (saved.appearanceMode === 'system' || saved.appearanceMode === 'light' || saved.appearanceMode === 'dark') setAppearanceMode(saved.appearanceMode);
          if (typeof saved.accentColor === 'string') setAccentColor(saved.accentColor);
          if (typeof saved.notificationsEnabled === 'boolean') setNotificationsEnabled(saved.notificationsEnabled);
          if (typeof saved.locationEnabled === 'boolean') setLocationEnabled(saved.locationEnabled);
          if (typeof saved.appLanguage === 'string' && LANGUAGES.some((item) => item.name === saved.appLanguage)) setAppLanguage(saved.appLanguage);
          if (typeof saved.appCountry === 'string' && saved.appCountry.length === 2) setAppCountry(saved.appCountry);
          if (saved.notifPrefs && typeof saved.notifPrefs === 'object') setNotifPrefs((current) => ({ ...current, ...saved.notifPrefs }));
          if (typeof saved.voiceId === 'string') setVoiceId(saved.voiceId);
          if (saved.voiceModel === 'standard' || saved.voiceModel === 'live' || saved.voiceModel === 'advanced') setVoiceModel(saved.voiceModel);
          if (typeof saved.voiceLanguage === 'string') setVoiceLanguage(saved.voiceLanguage);
          if (typeof saved.speechRate === 'number' && saved.speechRate >= 0.4 && saved.speechRate <= 1.5) setSpeechRate(saved.speechRate);
        }
      } catch (error) {
        console.warn('[IK TECH AI] Could not load settings', error);
      } finally {
        if (active) setSettingsLoaded(true);
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!settingsLoaded) return;
    AsyncStorage.setItem('ik-tech-ai:settings:v1', JSON.stringify({
      appearanceMode, accentColor, notificationsEnabled, locationEnabled, appLanguage, appCountry, notifPrefs, voiceId, voiceLanguage, speechRate, voiceModel,
    })).catch((error) => console.warn('[IK TECH AI] Could not save settings', error));
  }, [settingsLoaded, appearanceMode, accentColor, notificationsEnabled, locationEnabled, appLanguage, appCountry, notifPrefs, voiceId, voiceLanguage, speechRate, voiceModel]);

  const [profileImage, setProfileImage] = useState<string | null>(null);
  const [profileFullName, setProfileFullName] = useState('');
  const [profileDob, setProfileDob] = useState('');
  const [profileBio, setProfileBio] = useState('');

  const [profileLoading, setProfileLoading] = useState(false);

    const { width } = useWindowDimensions();

    const isLargeScreen = width >= 700;

    const [history, setHistory] =
      useState<ChatConversation[]>([]);

    const [activeChatId, setActiveChatId] =
      useState<string | null>(null);

    const [messages, setMessages] =
      useState<ChatMessage[]>([]);

    const [draft, setDraft] = useState('');

    const [selectedImage, setSelectedImage] =
      useState<SelectedImage | null>(null);

    // PDF, Word, video or audio file waiting to be sent with the next message.
    const [selectedDocument, setSelectedDocument] =
      useState<AttachedDoc | null>(null);

    // Extra photos / files picked together with the first one (the user can send several at once).
    const [extraImages, setExtraImages] = useState<SelectedImage[]>([]);
    const [extraDocuments, setExtraDocuments] = useState<AttachedDoc[]>([]);

    const [isStreaming, setIsStreaming] =
      useState(false);

    const [isListening, setIsListening] =
      useState(false);
  const [isInputVoiceMode, setIsInputVoiceMode] = useState(false);

    const [isSpeaking, setIsSpeaking] =
      useState(false);

    const [voiceModeVisible, setVoiceModeVisible] =
      useState(false);
    const [interimText, setInterimText] = useState('');
    const voiceModelRef = useRef<VoiceModel>('standard');
    const voiceModeVisibleRef = useRef(false);
    const autoListenRef = useRef<() => void>(() => {});
    const liveRetryRef = useRef(0);
    voiceModelRef.current = voiceModel;
    voiceModeVisibleRef.current = voiceModeVisible;

    const [historyVisible, setHistoryVisible] =
      useState(false);
    const [imageSourceVisible, setImageSourceVisible] = useState(false);
    const [imageViewerUri, setImageViewerUri] = useState<string | null>(null);
    const [imageViewerItem, setImageViewerItem] = useState<LibraryItem | null>(null);
    const [imageViewerMenuOpen, setImageViewerMenuOpen] = useState(false);
    const [markupUri, setMarkupUri] = useState<string | null>(null);
    const [cropUri, setCropUri] = useState<string | null>(null);
    const [mediaViewer, setMediaViewer] = useState<MediaItem | null>(null);
    const [historySearchOpen, setHistorySearchOpen] = useState(false);
    const [historySearchText, setHistorySearchText] = useState('');
    const [chatMeta, setChatMeta] = useState<Record<string, ChatMeta>>({});
    const [chatMetaLoaded, setChatMetaLoaded] = useState(false);
    const [chatPin, setChatPin] = useState('');
    const [unlockedChatIds, setUnlockedChatIds] = useState<string[]>([]);
    const [showArchived, setShowArchived] = useState(false);
    const [chatDialog, setChatDialog] = useState<null | { type: 'menu' | 'rename' | 'project' | 'pin'; item: ChatConversation; y?: number; pinMode?: 'create' | 'unlock' | 'remove' }>(null);
    const [renameText, setRenameText] = useState('');
    const [pinInput, setPinInput] = useState('');
    const [pinError, setPinError] = useState('');
    const windowHeight = useWindowDimensions().height;
    const menuTouchStartX = useRef<number | null>(null);

    const [libraryVisible, setLibraryVisible] = useState(false);
    const [imageVisible, setImageVisible] = useState(false);
    const [imagePrompt, setImagePrompt] = useState('');
    const [imageEditSource, setImageEditSource] = useState<SelectedImage | null>(null);
    const [imageEditBase64, setImageEditBase64] = useState<string | null>(null);
    const [imageBusy, setImageBusy] = useState(false);
    const [imageMode, setImageMode] = useState<'create' | 'edit'>('create');
    const [generatedImageUri, setGeneratedImageUri] = useState<string | null>(null);
    const [projectVisible, setProjectVisible] = useState(false);
    const [memoryVisible, setMemoryVisible] = useState(false);
    const [premiumVisible, setPremiumVisible] = useState(false);
    const [libraryProjects, setLibraryProjects] = useState<{ id: string; name: string; category: string; createdAt: number }[]>([]);
    const [newProjectName, setNewProjectName] = useState('');
    const [newProjectCategory, setNewProjectCategory] = useState('Homework');
    const [projectSearchText, setProjectSearchText] = useState('');
    const [libraryTab, setLibraryTab] = useState('Suggested');
    const [libraryFavorites, setLibraryFavorites] = useState<{ id: string; text: string; createdAt: number; folderId?: string | null }[]>([]);
    const [libraryFolders, setLibraryFolders] = useState<{ id: string; name: string }[]>([]);
    const [libraryImages, setLibraryImages] = useState<{ id: string; uri: string; name: string; createdAt?: number; favorite?: boolean; folderId?: string | null }[]>([]);
    const [libraryImagesLoaded, setLibraryImagesLoaded] = useState(false);
    const [newFolderName, setNewFolderName] = useState('');
    const [librarySaving, setLibrarySaving] = useState(false);
    const [memoryItems, setMemoryItems] = useState<
      { id: string; text: string }[]
    >([]);

    const [memoryInput, setMemoryInput] = useState('');

    const [editingMemoryId, setEditingMemoryId] = useState<
      string | null
    >(null);

    // ───────── Library (files, folders, search), Memory profile, message actions, notifications, storage ─────────
    const [libraryFiles, setLibraryFiles] = useState<LibraryFile[]>([]);
    const [libraryFilesLoaded, setLibraryFilesLoaded] = useState(false);
    const [libraryQuery, setLibraryQuery] = useState('');
    const [librarySort, setLibrarySort] = useState<'newest' | 'oldest' | 'name'>('newest');
    const [libraryMenuOpen, setLibraryMenuOpen] = useState(false);
    const [libraryAddOpen, setLibraryAddOpen] = useState(false);
    const [libraryOpenFolderId, setLibraryOpenFolderId] = useState<string | null>(null);
    const [libraryActiveItem, setLibraryActiveItem] = useState<LibraryItem | null>(null);
    const [libraryMoveOpen, setLibraryMoveOpen] = useState(false);
    const [libraryViewer, setLibraryViewer] = useState<{ item: LibraryItem; text: string } | null>(null);
    const [projectToDelete, setProjectToDelete] = useState<{ id: string; name: string; category: string; createdAt: number } | null>(null);
    const [newFolderModalOpen, setNewFolderModalOpen] = useState(false);
    const [memoryEnabled, setMemoryEnabled] = useState(true);
    const [memoryNickname, setMemoryNickname] = useState('');
    const [memoryOccupation, setMemoryOccupation] = useState('');
    const [memoryAbout, setMemoryAbout] = useState('');
    const [memorySavedProfile, setMemorySavedProfile] = useState({ nickname: '', occupation: '', about: '' });
    const [memorySummary, setMemorySummary] = useState<{ text: string; updatedAt: number } | null>(null);
    const [memorySummaryVisible, setMemorySummaryVisible] = useState(false);
    const [savedMemoriesVisible, setSavedMemoriesVisible] = useState(false);
    const [memorySummaryBusy, setMemorySummaryBusy] = useState(false);
    const [memoryAskText, setMemoryAskText] = useState('');
    const [memoryMenuOpen, setMemoryMenuOpen] = useState(false);
    const [messageFeedback, setMessageFeedback] = useState<Record<string, 'like' | 'dislike'>>({});
    const [dislikeTarget, setDislikeTarget] = useState<ChatMessage | null>(null);
    const [dislikeReason, setDislikeReason] = useState('');
    const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
    const [moreMenuMessage, setMoreMenuMessage] = useState<ChatMessage | null>(null);
    const [pendingRegenerate, setPendingRegenerate] = useState<{ text: string; image?: SelectedImage } | null>(null);
    const [notificationsVisible, setNotificationsVisible] = useState(false);
    const [notifPermission, setNotifPermission] = useState<'unknown' | 'granted' | 'denied'>('unknown');
    const [storageVisible, setStorageVisible] = useState(false);
    const [storageDetail, setStorageDetail] = useState<string | null>(null);
    const [settingsOpenSection, setSettingsOpenSection] = useState<'appearance' | 'accent' | 'language' | 'country' | 'voice' | null>(null);
    const [countrySearch, setCountrySearch] = useState('');
    const speechLangRef = useRef('en-US');
    speechLangRef.current = LANGUAGES.find((item) => item.name === appLanguage)?.speech || 'en-US';
    const usageNotifiedRef = useRef(false);

    // One place that decides how the AI speaks: chosen voice, speed and language.
    const speakOptions = useCallback(() => {
      const chosen = voiceId ? availableVoices.find((item) => item.identifier === voiceId) : undefined;
      return {
        language: chosen?.language || (voiceLanguage ? (LANGUAGES.find((item) => item.name === voiceLanguage)?.speech || speechLangRef.current) : speechLangRef.current),
        ...(chosen ? { voice: chosen.identifier } : {}),
        rate: speechRate,
        pitch: 1.0,
      };
    }, [voiceId, voiceLanguage, speechRate, availableVoices]);

    const loadVoices = useCallback(() => {
      Speech.getAvailableVoicesAsync()
        .then((voices) => {
          const list = (voices || []).map((item: any) => ({ identifier: item.identifier, name: item.name || item.identifier, language: item.language || '', quality: item.quality }));
          if (list.length) setAvailableVoices(list);
        })
        .catch(() => {});
    }, []);

    // Browsers and some phones hand over their voice list late, so ask again a few times.
    useEffect(() => {
      loadVoices();
      const timers = [setTimeout(loadVoices, 800), setTimeout(loadVoices, 2500)];
      let synth: any = null;
      try {
        if (typeof window !== 'undefined' && (window as any).speechSynthesis) {
          synth = (window as any).speechSynthesis;
          synth.onvoiceschanged = loadVoices;
        }
      } catch (_error) { /* ignore */ }
      return () => { timers.forEach(clearTimeout); if (synth) synth.onvoiceschanged = null; };
    }, [loadVoices]);

    useEffect(() => {
      if (voiceVisible || voicePickerVisible) loadVoices();
    }, [voiceVisible, voicePickerVisible, loadVoices]);

    // Real local notifications (expo-notifications). Does nothing if the category or the master switch is off.
    // Opens the place a notification is about (used when a notification or banner is tapped).
    const openFromNotification = (category: string) => {
      setSettingsVisible(false);
      setNotificationsVisible(false);
      setMemoryVisible(false);
      setLibraryVisible(false);
      if (category === 'library') { setLibraryTab('All'); setLibraryVisible(true); }
      else if (category === 'projects') { setLibraryTab('Folders'); setLibraryVisible(true); }
      else if (category === 'memory') { setMemoryVisible(true); }
      else if (category === 'usage') { setStorageVisible(true); }
    };
    noticeOpenHandler = openFromNotification;

    useEffect(() => {
      if (Platform.OS !== 'web') return undefined;
      const browser: any = globalThis as any;
      try {
        const target = new URLSearchParams(browser.location?.search || '').get('open');
        if (target) {
          setTimeout(() => openFromNotification(target), 900);
          browser.history?.replaceState?.(null, '', browser.location.pathname);
        }
      } catch (_error) { /* ignore */ }
      const onWorkerMessage = (event: any) => {
        if (event?.data?.type === 'open') openFromNotification(String(event.data.category || ''));
      };
      browser.navigator?.serviceWorker?.addEventListener?.('message', onWorkerMessage);
      return () => browser.navigator?.serviceWorker?.removeEventListener?.('message', onWorkerMessage);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Asks for permission (if allowed to), gets this phone's push address and gives it to the Worker.
    const enableWebPush = async (askPermission: boolean, confirmWithPush = false) => {
      try {
        const browser: any = globalThis as any;
        if (Platform.OS !== 'web' || !auth.currentUser || !browser.Notification) return;
        let permission: string = browser.Notification.permission;
        if (permission === 'default' && askPermission) permission = await browser.Notification.requestPermission();
        if (permission !== 'granted') return;
        const registration = await getServiceWorkerRegistration();
        if (!registration) return;
        const { getMessaging, getToken, isSupported } = await import('firebase/messaging');
        if (!(await isSupported())) return;
        const token = await getToken(getMessaging(firebaseApp), { vapidKey: WEB_PUSH_VAPID_KEY, serviceWorkerRegistration: registration });
        if (!token) return;
        await AsyncStorage.setItem(PUSH_TOKEN_KEY, token).catch(() => {});
        await callWorker({ action: 'register_push', token });
        if (confirmWithPush) await callWorker({ action: 'push_me', token });
      } catch (error) {
        console.warn('[IK TECH AI] Push setup failed:', error);
      }
    };

    const disableWebPush = async () => {
      try {
        const token = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
        if (token) await callWorker({ action: 'unregister_push', token });
        await AsyncStorage.removeItem(PUSH_TOKEN_KEY).catch(() => {});
      } catch (_error) { /* ignore */ }
    };

    // Quietly keep the push address fresh when permission was already given.
    useEffect(() => {
      if (Platform.OS !== 'web' || !user || !notificationsEnabled) return;
      const browser: any = globalThis as any;
      if (browser.Notification?.permission === 'granted') void enableWebPush(false);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.uid, notificationsEnabled]);

    // The first time someone sends a message, ask once for permission to show notifications.
    // Install IK TECH AI like a real app (web version)
    const [installEvent, setInstallEvent] = useState<any>(null);
    const [isStandalone, setIsStandalone] = useState(false);
    useEffect(() => {
      if (Platform.OS !== 'web') return undefined;
      const browser: any = globalThis as any;
      try {
        const base = getWebBasePath();
        if (!browser.document.querySelector('link[rel="manifest"]')) {
          const link = browser.document.createElement('link');
          link.rel = 'manifest';
          link.href = `${base}manifest.webmanifest`;
          browser.document.head.appendChild(link);
        }
        if (!browser.document.querySelector('meta[name="theme-color"]')) {
          const meta = browser.document.createElement('meta');
          meta.name = 'theme-color';
          meta.content = '#081321';
          browser.document.head.appendChild(meta);
        }
        setIsStandalone(!!browser.matchMedia?.('(display-mode: standalone)')?.matches || browser.navigator?.standalone === true);
      } catch (_error) { /* ignore */ }
      void getServiceWorkerRegistration();
      const onPrompt = (event: any) => { event.preventDefault(); setInstallEvent(event); };
      const onInstalled = () => { setInstallEvent(null); setIsStandalone(true); };
      browser.addEventListener('beforeinstallprompt', onPrompt);
      browser.addEventListener('appinstalled', onInstalled);
      return () => {
        browser.removeEventListener('beforeinstallprompt', onPrompt);
        browser.removeEventListener('appinstalled', onInstalled);
      };
    }, []);

    const handleInstallApp = async () => {
      if (installEvent) {
        try { await installEvent.prompt(); await installEvent.userChoice; } catch (_error) { /* ignore */ }
        setInstallEvent(null);
        return;
      }
      const isIphone = /iphone|ipad|ipod/i.test(String((globalThis as any).navigator?.userAgent || ''));
      Alert.alert(
        'Install IK TECH AI',
        isIphone
          ? 'Tap the Share button in Safari, then tap "Add to Home Screen".'
          : 'Open the browser menu (⋮) and tap "Install app" or "Add to Home screen". If you do not see "Install app", use Chrome and reload this page once.',
      );
    };

    const askPushOnceRef = useRef(false);
    const askWebPushRef = useRef<() => void>(() => {});
    askWebPushRef.current = () => {
      if (Platform.OS !== 'web' || askPushOnceRef.current || !notificationsEnabled) return;
      const browser: any = globalThis as any;
      if (browser.Notification?.permission !== 'default') return;
      askPushOnceRef.current = true;
      void enableWebPush(true, true);
    };

    const notify = useCallback(async (category: string, title: string, body: string, options?: { onlyInBackground?: boolean }) => {
      try {
        if (!notificationsEnabled || notifPrefs[category] === false) return;
        const inForeground = AppState.currentState === 'active';
        if (options?.onlyInBackground && inForeground) return;
        // Web preview or no notifications package: show the in-app banner (and a browser notification if the tab is hidden).
        if (Platform.OS === 'web' || !NotificationsModule) {
          if (inForeground) showNoticeBanner(title, body, category);
          else if (Platform.OS === 'web') await showSystemNotification(title, body, category);
          return;
        }
        const permission = await NotificationsModule.getPermissionsAsync();
        if (!(permission.granted || permission.status === 'granted')) {
          if (inForeground) showNoticeBanner(title, body, category);
          return;
        }
        await NotificationsModule.scheduleNotificationAsync({ content: { title, body, data: { category } }, trigger: Platform.OS === 'android' ? ({ channelId: 'default' } as any) : null });
      } catch (error) {
        console.warn('[IK TECH AI] Notification error:', error);
      }
    }, [notificationsEnabled, notifPrefs]);

    useEffect(() => {
      if (Platform.OS === 'web') { setNotifPermission('granted'); return; }
      if (!NotificationsModule) return;
      (async () => {
        try {
          NotificationsModule.setNotificationHandler({
            handleNotification: async () => ({ shouldShowAlert: true, shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
          });
          if (Platform.OS === 'android') {
            await NotificationsModule.setNotificationChannelAsync('default', { name: 'IK TECH AI', importance: NotificationsModule.AndroidImportance?.HIGH ?? 4 });
          }
          let permission = await NotificationsModule.getPermissionsAsync();
          if (!(permission.granted || permission.status === 'granted') && permission.status !== 'denied') {
            try { permission = await NotificationsModule.requestPermissionsAsync(); } catch (_requestError) { /* ignore */ }
          }
          setNotifPermission(permission.granted || permission.status === 'granted' ? 'granted' : permission.status === 'denied' ? 'denied' : 'unknown');
        } catch (error) {
          console.warn('[IK TECH AI] Notification setup error:', error);
        }
      })();
    }, []);

    // Daily tip at 9:00 (only when notifications + "Personalized tips" are on and permission was granted).
    useEffect(() => {
      if (!NotificationsModule || !settingsLoaded) return;
      (async () => {
        try {
          await NotificationsModule.cancelScheduledNotificationAsync('ik-tech-daily-tip').catch(() => {});
          if (notificationsEnabled && notifPrefs.tips !== false && notifPermission === 'granted') {
            await NotificationsModule.scheduleNotificationAsync({
              identifier: 'ik-tech-daily-tip',
              content: { title: 'IK TECH AI', body: 'Tip: ask me to explain any topic step by step, or save useful chats to your Library.' },
              trigger: { type: NotificationsModule.SchedulableTriggerInputTypes?.DAILY ?? 'daily', hour: 9, minute: 0, channelId: 'default' } as any,
            });
          }
        } catch (error) {
          console.warn('[IK TECH AI] Tip scheduling error:', error);
        }
      })();
    }, [settingsLoaded, notificationsEnabled, notifPrefs.tips, notifPermission]);

    // Web has no scheduled notifications, so show the daily tip once per day when the app is opened.
    useEffect(() => {
      if (Platform.OS !== 'web' || !settingsLoaded || !notificationsEnabled || notifPrefs.tips === false) return undefined;
      const today = new Date().toDateString();
      let timer: any;
      AsyncStorage.getItem('ik-tech-ai:lastTip').then((last) => {
        if (last === today) return;
        AsyncStorage.setItem('ik-tech-ai:lastTip', today).catch(() => {});
        timer = setTimeout(() => showNoticeBanner('IK TECH AI', 'Tip: ask me to explain any topic step by step, or save useful chats to your Library.'), 2500);
      }).catch(() => {});
      return () => { if (timer) clearTimeout(timer); };
    }, [settingsLoaded, notificationsEnabled, notifPrefs.tips]);

    useEffect(() => {
      AsyncStorage.getItem('ik-tech-ai:feedback:v1').then((raw) => {
        if (raw) { try { setMessageFeedback(JSON.parse(raw)); } catch (_error) { /* ignore */ } }
      }).catch(() => {});
    }, []);

    const [errorMessage, setErrorMessage] =
      useState<string | null>(null);

    const flatListRef =
      useRef<FlatList<ChatMessage>>(null);

    const inputRef = useRef<TextInput>(null);

    const recognitionRef = useRef<boolean>(false);
    const inputVoiceModeRef = useRef(false);

    useEffect(() => {
      const unsubscribe = onAuthStateChanged(
        auth,
        (currentUser) => {
          setUser(currentUser);
          setAuthLoading(false);
        },
      );

      return unsubscribe;
    }, []);


useEffect(() => {
  let active = true;

  getRedirectResult(auth)
    .catch((error: any) => {
      if (!active) return;
      console.error('Google redirect sign-in error:', error);
      setAuthError(error?.message || 'Google sign-in failed. Please try again.');
    });

  return () => {
    active = false;
  };
}, []);

  
    useEffect(() => {
      const loadProfile = async () => {
        if (!user) {
          setProfileFullName('');
          setProfileDob('');
          setProfileBio('');
          setProfileImage(null);
          return;
        }

        try {
          setProfileLoading(true);

          const profileRef = doc(db, 'users', user.uid);
          const profileSnap = await getDoc(profileRef);

          if (profileSnap.exists()) {
            const data = profileSnap.data();

            setProfileFullName(
              typeof data.fullName === 'string'
                ? data.fullName
                : '',
            );

            setProfileDob(
              typeof data.dob === 'string'
                ? data.dob
                : '',
            );

            setProfileBio(
              typeof data.bio === 'string'
                ? data.bio
                : '',
            );

            setProfileImage(
              typeof data.profileImage === 'string'
                ? data.profileImage
                : null,
            );
          }
        } catch (error) {
          console.error(
            '[IK TECH AI] Load profile error:',
            error,
          );
        } finally {
          setProfileLoading(false);
        }
      };

      loadProfile();
    }, [user]);

    // Load the user's Library and Memory from Firestore after sign-in.
    useEffect(() => {
      let cancelled = false;
      const loadSavedContent = async () => {
        if (!user) {
          setMemoryItems([]);
          setLibraryFavorites([]);
          setLibraryFolders([]);
          setLibraryImages([]);
          setMemorySummary(null);
          setMemoryEnabled(true);
          setMemoryNickname(''); setMemoryOccupation(''); setMemoryAbout('');
          setMemorySavedProfile({ nickname: '', occupation: '', about: '' });
          return;
        }
        try {
          const savedRef = doc(db, 'users', user.uid);
          let data: any = {};
          try {
            const savedSnap = await getDoc(savedRef);
            if (savedSnap.exists()) data = savedSnap.data();
          } catch (cloudError) {
            console.warn('[IK TECH AI] Could not reach Firebase, using this phone\'s copy:', cloudError);
          }
          for (const field of ['memoryItems', 'libraryFavorites', 'libraryFolders', 'libraryProjects', 'memoryProfile', 'memorySummary']) {
            try {
              const mirrorKey = `ik-tech-ai:saved:v1:${user.uid}:${field}`;
              const rawMirror = await AsyncStorage.getItem(mirrorKey);
              if (!rawMirror) continue;
              const mirror = JSON.parse(rawMirror);
              if (mirror?.dirty) {
                data[field] = mirror.value;
                setDoc(savedRef, { [field]: mirror.value, updatedAt: new Date().toISOString() }, { merge: true })
                  .then(() => AsyncStorage.setItem(mirrorKey, JSON.stringify({ value: mirror.value, dirty: false })))
                  .catch(() => {});
              }
            } catch (_mirrorError) { /* ignore */ }
          }
          if (cancelled) return;
          if (Array.isArray(data.memoryItems)) {
            setMemoryItems(data.memoryItems.filter((item: any) =>
              item && typeof item.id === 'string' && typeof item.text === 'string'
            ));
          } else {
            setMemoryItems([]);
          }
          if (Array.isArray(data.libraryFavorites)) {
            setLibraryFavorites(data.libraryFavorites.filter((item: any) =>
              item && typeof item.id === 'string' && typeof item.text === 'string'
            ));
          } else setLibraryFavorites([]);
          if (Array.isArray(data.libraryFolders)) {
            setLibraryFolders(data.libraryFolders.filter((item: any) =>
              item && typeof item.id === 'string' && typeof item.name === 'string'
            ));
          } else setLibraryFolders([]);
          if (Array.isArray(data.libraryProjects)) {
            setLibraryProjects(data.libraryProjects.filter((item: any) =>
              item && typeof item.id === 'string' && typeof item.name === 'string'
            ));
          } else setLibraryProjects([]);
          const profileData: any = data.memoryProfile;
          if (profileData && typeof profileData === 'object') {
            setMemoryEnabled(profileData.enabled !== false);
            const loadedProfile = { nickname: String(profileData.nickname || ''), occupation: String(profileData.occupation || ''), about: String(profileData.about || '') };
            setMemorySavedProfile(loadedProfile);
            setMemoryNickname(loadedProfile.nickname);
            setMemoryOccupation(loadedProfile.occupation);
            setMemoryAbout(loadedProfile.about);
          }
          if (data.memorySummary && typeof data.memorySummary.text === 'string') setMemorySummary({ text: data.memorySummary.text, updatedAt: Number(data.memorySummary.updatedAt) || Date.now() });
          else setMemorySummary(null);
        } catch (error) {
          console.error('[IK TECH AI] Load Library/Memory error:', error);
        }
      };
      loadSavedContent();
      return () => { cancelled = true; };
    }, [user]);

    // Images are stored locally as data URLs. This avoids Firestore's document-size
    // limit and keeps saved Library images available after the app is restarted.
    useEffect(() => {
      let cancelled = false;
      const loadLocalLibraryImages = async () => {
        setLibraryImagesLoaded(false);
        if (!user) {
          setLibraryImages([]);
          setLibraryImagesLoaded(true);
          return;
        }
        try {
          const raw = await AsyncStorage.getItem(`ik-tech-ai:library-images:v1:${user.uid}`);
          const parsed = raw ? JSON.parse(raw) : [];
          if (!cancelled) {
            setLibraryImages(Array.isArray(parsed) ? parsed.filter((item: any) =>
              item && typeof item.id === 'string' && typeof item.uri === 'string' && typeof item.name === 'string'
            ) : []);
          }
        } catch (error) {
          console.warn('[IK TECH AI] Could not load local Library images:', error);
          if (!cancelled) setLibraryImages([]);
        } finally {
          if (!cancelled) setLibraryImagesLoaded(true);
        }
      };
      loadLocalLibraryImages();
      return () => { cancelled = true; };
    }, [user]);

    useEffect(() => {
      if (!user || !libraryImagesLoaded) return;
      AsyncStorage.setItem(`ik-tech-ai:library-images:v1:${user.uid}`, JSON.stringify(libraryImages))
        .catch((error) => {
          console.error('[IK TECH AI] Could not save local Library images:', error);
          Alert.alert('Library storage', 'The image could not be saved on this device. Try a smaller image and try again.');
        });
    }, [user, libraryImages, libraryImagesLoaded]);

    // Library files are stored on this device (metadata + picker URI), per signed-in user.
    useEffect(() => {
      let cancelled = false;
      (async () => {
        setLibraryFilesLoaded(false);
        if (!user) {
          setLibraryFiles([]);
          setLibraryFilesLoaded(true);
          return;
        }
        try {
          const raw = await AsyncStorage.getItem(`ik-tech-ai:library-files:v1:${user.uid}`);
          const parsed = raw ? JSON.parse(raw) : [];
          if (!cancelled) {
            setLibraryFiles(Array.isArray(parsed) ? parsed.filter((item: any) =>
              item && typeof item.id === 'string' && typeof item.uri === 'string' && typeof item.name === 'string'
            ) : []);
          }
        } catch (error) {
          console.warn('[IK TECH AI] Could not load Library files:', error);
          if (!cancelled) setLibraryFiles([]);
        } finally {
          if (!cancelled) setLibraryFilesLoaded(true);
        }
      })();
      return () => { cancelled = true; };
    }, [user]);

    useEffect(() => {
      if (!user || !libraryFilesLoaded) return;
      AsyncStorage.setItem(`ik-tech-ai:library-files:v1:${user.uid}`, JSON.stringify(libraryFiles))
        .catch((error) => console.error('[IK TECH AI] Could not save Library files:', error));
    }, [user, libraryFiles, libraryFilesLoaded]);

    // Saves on this phone first (so deleting/adding always works instantly, even offline),
    // then syncs to Firebase. If Firebase is slow or fails, the change is kept and re-sent at next start.
    const persistSavedContent = useCallback(async (field: string, value: unknown) => {
      if (!user) {
        Alert.alert('Sign in required', 'Please sign in to save Library and Memory items.');
        return false;
      }
      const mirrorKey = `ik-tech-ai:saved:v1:${user.uid}:${field}`;
      try { await AsyncStorage.setItem(mirrorKey, JSON.stringify({ value, dirty: true })); } catch (mirrorError) { console.warn('[IK TECH AI] Local save failed:', mirrorError); }
      try {
        await Promise.race([
          setDoc(doc(db, 'users', user.uid), { [field]: value, updatedAt: new Date().toISOString() }, { merge: true }),
          new Promise((_resolve, reject) => setTimeout(() => reject(new Error('cloud-timeout')), 8000)),
        ]);
        await AsyncStorage.setItem(mirrorKey, JSON.stringify({ value, dirty: false })).catch(() => {});
      } catch (error) {
        console.warn('[IK TECH AI] Cloud sync pending (will retry at next start):', error);
      }
      return true;
    }, [user]);

    const handleAuth = useCallback(async () => {
      if (authBusy) return;
      const email = authEmail.trim();
      setAuthNotice(null);

      if (!email || !authPassword) {
        setAuthError('Please enter your email and password.');
        return;
      }
      if (!/^\S+@\S+\.\S+$/.test(email)) {
        setAuthError('Please enter a valid email address.');
        return;
      }
      if (authMode === 'signup' && authPassword.length < 6) {
        setAuthError('Password should be at least 6 characters.');
        return;
      }

      try {
        setAuthBusy(true);
        setAuthError(null);

        if (authMode === 'signup') {
          await createUserWithEmailAndPassword(auth, email, authPassword);
          setAuthPassword('');
          Alert.alert('Account created', 'Your account was created successfully. Welcome to IK TECH AI!');
        } else {
          await signInWithEmailAndPassword(auth, email, authPassword);
          setAuthPassword('');
          showToast('Login successful');
        }
      } catch (error: any) {
        console.error('[IK TECH AI] Authentication error:', error);
        const code = error?.code;
        if (code === 'auth/invalid-email') {
          setAuthError('Please enter a valid email address.');
        } else if (code === 'auth/email-already-in-use') {
          setAuthError('This email already has an account. Please Login.');
        } else if (code === 'auth/weak-password') {
          setAuthError('Password should be at least 6 characters.');
        } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
          setAuthError('Email or password is incorrect.');
        } else if (code === 'auth/too-many-requests') {
          setAuthError('Too many attempts. Please wait a moment and try again.');
        } else if (code === 'auth/network-request-failed') {
          setAuthError('No internet connection. Please check your network and try again.');
        } else if (code === 'auth/user-disabled') {
          setAuthError('This account has been disabled.');
        } else {
          setAuthError(error?.message || 'Authentication failed. Please try again.');
        }
      } finally {
        setAuthBusy(false);
      }
    }, [authEmail, authPassword, authMode, authBusy]);

    // Closes every full-screen page (profile, settings, voice, ...) so the Login screen shows straight away after logout.
    const resetOverlays = () => {
      setProfileVisible(false);
      setProfileEditing(false);
      setSettingsVisible(false);
      setSettingsOpenSection(null);
      setSecurityVisible(false);
      setVoiceVisible(false);
      setVoicePickerVisible(false);
      setVoiceOpenSection(null);
      setNotificationsVisible(false);
      setStorageVisible(false);
      setStorageDetail(null);
      setLibraryVisible(false);
      setImageVisible(false);
      setProjectVisible(false);
      setMemoryVisible(false);
      setMemorySummaryVisible(false);
      setSavedMemoriesVisible(false);
      setPremiumVisible(false);
      setHistoryVisible(false);
      setNewPassword('');
      setConfirmPassword('');
      setPasswordError(null);
    };

    const handleLogout = useCallback(async () => {
      try {
        await signOut(auth);
        resetOverlays();
        setAuthError(null);
        setAuthNotice(null);
        showToast('You have been logged out', 'log-out-outline');
      } catch (error) {
        console.error(
          '[IK TECH AI] Logout error:',
          error,
        );

        setAuthError(
          'Could not log out. Please try again.',
        );
      }
    }, []);

    useEffect(() => {
      if (!authLoading && !user) resetOverlays();
    }, [user, authLoading]);
const handleForgotPassword = useCallback(async () => {
  const email = authEmail.trim();
  setAuthNotice(null);

  if (!email) {
    setAuthError('Please enter your email address first.');
    return;
  }
  if (!/^\S+@\S+\.\S+$/.test(email)) {
    setAuthError('Please enter a valid email address.');
    return;
  }

  try {
    setAuthBusy(true);
    setAuthError(null);

    await sendPasswordResetEmail(auth, email);

    setAuthNotice('Password reset email sent. Please check your inbox (and spam folder).');
    Alert.alert(
      'Password Reset Email Sent',
      'Please check your email for the password reset link.',
    );
  } catch (error: any) {
    console.error('[IK TECH AI] Forgot password error:', error);
    const code = error?.code;
    setAuthError(
      code === 'auth/invalid-email'
        ? 'Please enter a valid email address.'
        : code === 'auth/network-request-failed'
          ? 'No internet connection. Please check your network and try again.'
          : code === 'auth/too-many-requests'
            ? 'Too many attempts. Please wait a moment and try again.'
            : 'Could not send password reset email. Please try again.',
    );
  } finally {
    setAuthBusy(false);
  }
}, [authEmail]);
    const handleChangePassword = useCallback(async () => {
      if (!newPassword || !confirmPassword) {
        setPasswordError('Please enter the new password and confirm it.');
        return;
      }

      if (newPassword.length < 6) {
        setPasswordError('New password must be at least 6 characters.');
        return;
      }

      if (newPassword !== confirmPassword) {
        setPasswordError('Passwords do not match.');
        return;
      }

      if (!auth.currentUser) {
        setPasswordError('You are not logged in.');
        return;
      }

      try {
        setPasswordError(null);

        await updatePassword(auth.currentUser, newPassword);

        setNewPassword('');
        setConfirmPassword('');

        Alert.alert(
          'Password Changed',
          'Your password has been changed successfully.',
        );
      } catch (error: any) {
        console.error('[IK TECH AI] Change password error:', error);

        setPasswordError(
          error?.message || 'Could not change your password.',
        );
      }
    }, [newPassword, confirmPassword]);

    const handleSaveProfile = useCallback(async () => {
      if (!auth.currentUser) {
        setAuthError('You are not logged in.');
        return;
      }

      if (!profileFullName.trim() || !profileDob.trim()) {
        setAuthError(
          'Please enter your full name and date of birth.',
        );
        return;
      }

      try {
        setAuthError(null);

        await setDoc(
          doc(db, 'users', auth.currentUser.uid),
          {
            fullName: profileFullName.trim(),
            dob: profileDob.trim(),
            bio: profileBio.trim().slice(0, 300),
            profileImage: profileImage || null,
            email: auth.currentUser.email || '',
            updatedAt: new Date().toISOString(),
          },
          { merge: true },
        );

        setProfileEditing(false);

        Alert.alert(
          'Profile Saved',
          'Your profile information has been saved successfully.',
        );
      } catch (error: any) {
        console.error(
          '[IK TECH AI] Save profile error:',
          error,
        );

        setAuthError(
          error?.message ||
            'Could not save your profile.',
        );
      }
    }, [
      profileFullName,
      profileDob,
      profileBio,
      profileImage,
    ]);

    const stopVoiceEverything =
      useCallback(() => {
        try {
          ExpoSpeechRecognitionModule.stop();
        } catch {}

        recognitionRef.current = false;

        setIsListening(false);

        Speech.stop().catch(() => {});

        setIsSpeaking(false);
      }, []);

    const [historyLoaded, setHistoryLoaded] = useState(false);
    const historyRef = useRef<ChatConversation[]>([]);
    historyRef.current = history;

    const refreshHistory =
      useCallback(async () => {
        try {
          const loaded =
            await loadHistory();

          setHistory(loaded);
          setHistoryLoaded(true);

          if (
            activeChatId &&
            !loaded.some(
              (item) =>
                item.id ===
                activeChatId,
            )
          ) {
            setActiveChatId(null);
            setMessages([]);
          }
        } catch (error) {
          console.error(
            '[IK TECH AI] Failed to load history:',
            error,
          );
        }
      }, []);

    useEffect(() => {
      refreshHistory();
    }, [refreshHistory]);

    // ── Drafts: what the user typed or attached but did not send is kept for each chat ──
    const draftsRef = useRef<Record<string, DraftSnapshot>>({});
    const draftsReadyRef = useRef(false);
    const draftSkipRef = useRef(false);
    const draftKey = activeChatId || 'new';
    const draftKeyRef = useRef(draftKey);
    const draftWriteTimerRef = useRef<any>(null);

    const applyDraftSnapshot = useCallback((snap?: DraftSnapshot) => {
      const images = snap?.images || [];
      const docs = snap?.docs || [];
      setDraft(snap?.text || '');
      setSelectedImage(images[0] || null);
      setExtraImages(images.slice(1));
      setSelectedDocument(docs[0] || null);
      setExtraDocuments(docs.slice(1));
    }, []);

    useEffect(() => {
      AsyncStorage.getItem(DRAFTS_KEY).then((raw) => {
        if (raw) { try { draftsRef.current = JSON.parse(raw) || {}; } catch (_error) { draftsRef.current = {}; } }
        draftsReadyRef.current = true;
        const snap = draftsRef.current[draftKeyRef.current];
        if (snap && (snap.text || snap.images?.length || snap.docs?.length)) {
          draftSkipRef.current = true;
          setTimeout(() => { draftSkipRef.current = false; }, 150);
          applyDraftSnapshot(snap);
        }
      }).catch(() => { draftsReadyRef.current = true; });
    }, [applyDraftSnapshot]);

    useEffect(() => {
      if (draftKeyRef.current === draftKey) return;
      draftKeyRef.current = draftKey;
      if (!draftsReadyRef.current) return;
      draftSkipRef.current = true;
      setTimeout(() => { draftSkipRef.current = false; }, 150);
      applyDraftSnapshot(draftsRef.current[draftKey]);
    }, [draftKey, applyDraftSnapshot]);

    useEffect(() => {
      if (!draftsReadyRef.current) return;
      if (draftSkipRef.current) { draftSkipRef.current = false; return; }
      const key = draftKeyRef.current;
      const images = [selectedImage, ...extraImages].filter((item): item is SelectedImage => !!item && !!item.uri && !item.uri.startsWith('blob:') && !(item.uri.startsWith('data:') && item.uri.length > 400000));
      const docs = [selectedDocument, ...extraDocuments]
        .filter((item): item is AttachedDoc => !!item && !!item.uri && (!item.uri.startsWith('blob:') || !!item.text))
        .map((item) => { const { fullText: _omit, ...rest } = item; return rest as AttachedDoc; });
      if (!draft.trim() && !images.length && !docs.length) delete draftsRef.current[key];
      else draftsRef.current[key] = { text: draft, images, docs, at: Date.now() };
      if (draftWriteTimerRef.current) clearTimeout(draftWriteTimerRef.current);
      draftWriteTimerRef.current = setTimeout(() => {
        const entries = (Object.entries(draftsRef.current) as [string, DraftSnapshot][]).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 30);
        draftsRef.current = Object.fromEntries(entries);
        AsyncStorage.setItem(DRAFTS_KEY, JSON.stringify(draftsRef.current)).catch(() => {});
      }, 400);
    }, [draft, selectedImage, extraImages, selectedDocument, extraDocuments]);

    // ── Conversations in the user's account: logging in on another phone shows them too ──
    const cloudSyncedRef = useRef<Record<string, string>>({});
    const cloudBlockedRef = useRef(false);
    const lastCloudPullRef = useRef(0);
    const [cloudReady, setCloudReady] = useState(false);

    const pullCloudChats = useCallback(async (uid: string) => {
      try {
        const snap = await getDocs(collection(db, 'users', uid, 'chats'));
        const remote: any[] = [];
        snap.forEach((item) => remote.push(item.data()));
        const localById = new Map<string, any>(historyRef.current.map((item) => [item.id, item]));
        const toSave: any[] = [];
        remote.forEach((incoming) => {
          if (!incoming?.id || !Array.isArray(incoming.messages)) return;
          const mine = localById.get(incoming.id);
          if (!mine) { cloudSyncedRef.current[incoming.id] = chatSignature(incoming); toSave.push(incoming); return; }
          const remoteTime = Number(incoming.updatedAt || 0);
          const localTime = Number(mine.updatedAt || 0);
          if (remoteTime > localTime) {
            const mineMessages = new Map<string, any>((mine.messages || []).map((message: any) => [message.id, message]));
            const merged = incoming.messages.map((message: any) => {
              const old = mineMessages.get(message.id);
              if (!old) return message;
              const keep: any = {};
              ['image', 'attachment', 'extraImages', 'extraAttachments', 'splitFiles'].forEach((field) => { if (old[field]) keep[field] = old[field]; });
              return { ...message, ...keep };
            });
            const combined = { ...mine, ...incoming, messages: merged };
            cloudSyncedRef.current[incoming.id] = chatSignature(combined);
            toSave.push(combined);
          } else if (remoteTime === localTime) {
            cloudSyncedRef.current[incoming.id] = chatSignature(mine);
          }
        });
        if (toSave.length) {
          for (const conversation of toSave) {
            try { await saveConversation(conversation as ChatConversation); } catch (_error) { /* keep going */ }
          }
          setHistory((current) => {
            const map = new Map<string, ChatConversation>(current.map((item) => [item.id, item]));
            toSave.forEach((item) => map.set(item.id, item as ChatConversation));
            return Array.from(map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          });
        }
        cloudBlockedRef.current = false;
        setCloudReady(true);
      } catch (error: any) {
        console.warn('[IK TECH AI] Could not read chats from the account:', error?.code || error);
        if (String(error?.code || '').includes('permission')) cloudBlockedRef.current = true;
        setCloudReady(true);
      }
    }, []);

    useEffect(() => {
      if (!user?.uid || !historyLoaded) { setCloudReady(false); return undefined; }
      const uid = user.uid;
      lastCloudPullRef.current = Date.now();
      void pullCloudChats(uid);
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active' && Date.now() - lastCloudPullRef.current > 60000) {
          lastCloudPullRef.current = Date.now();
          void pullCloudChats(uid);
        }
      });
      return () => { subscription.remove(); };
    }, [user?.uid, historyLoaded, pullCloudChats]);

    useEffect(() => {
      if (!user?.uid || !cloudReady || cloudBlockedRef.current) return undefined;
      const uid = user.uid;
      const timer = setTimeout(async () => {
        const pending = history.filter((item) => item.messages?.length && cloudSyncedRef.current[item.id] !== chatSignature(item)).slice(0, 40);
        for (const item of pending) {
          if (cloudBlockedRef.current) break;
          try {
            await setDoc(doc(db, 'users', uid, 'chats', item.id), compactChatForCloud(item));
            cloudSyncedRef.current[item.id] = chatSignature(item);
          } catch (error: any) {
            console.warn('[IK TECH AI] Could not save chat to the account:', error?.code || error);
            if (String(error?.code || '').includes('permission')) cloudBlockedRef.current = true;
          }
        }
      }, 2500);
      return () => clearTimeout(timer);
    }, [history, user?.uid, cloudReady]);

    const scrollToBottom =
      useCallback(() => {
        requestAnimationFrame(() => {
          flatListRef.current?.scrollToEnd(
            {
              animated: true,
            },
          );
        });
      }, []);

    const handleNewChat =
      useCallback(() => {
        stopVoiceEverything();

        setActiveChatId(null);
        setMessages([]);
        setDraft('');
        setSelectedImage(null);
        setSelectedDocument(null);
        setExtraImages([]);
        setExtraDocuments([]);
        setErrorMessage(null);
        setHistoryVisible(false);

        Haptics.selectionAsync().catch(
          () => {},
        );
      }, [stopVoiceEverything]);

    const handleSelectConversation =
      useCallback(
        (
          conversation: ChatConversation,
        ) => {
          stopVoiceEverything();

          setActiveChatId(
            conversation.id,
          );

          setMessages(
            conversation.messages || [],
          );

          setDraft('');
          setSelectedImage(null);
          setSelectedDocument(null);
          setExtraImages([]);
          setExtraDocuments([]);
          setErrorMessage(null);
          setHistoryVisible(false);

          requestAnimationFrame(() => {
            flatListRef.current?.scrollToEnd(
              {
                animated: false,
              },
            );
          });
        },
        [stopVoiceEverything],
      );

    const handleDeleteConversation =
      useCallback(
        async (
          conversationId: string,
        ) => {
          try {
            await deleteConversation(
              conversationId,
            );
            if (auth.currentUser) {
              delete cloudSyncedRef.current[conversationId];
              deleteDoc(doc(db, 'users', auth.currentUser.uid, 'chats', conversationId)).catch(() => {});
            }

            if (
              activeChatId ===
              conversationId
            ) {
              setActiveChatId(null);
              setMessages([]);
            }

            await refreshHistory();
          } catch (error) {
            console.error(
              '[IK TECH AI] Failed to delete conversation:',
              error,
            );

            setErrorMessage(
              'Could not delete this conversation.',
            );
          }
        },
        [
          activeChatId,
          refreshHistory,
        ],
      );

    const handleClearAllHistory =
      useCallback(async () => {
        try {
          setErrorMessage(null);

          const idsToRemove = historyRef.current.map((item) => item.id);
          await clearHistory();
          if (auth.currentUser) {
            const uid = auth.currentUser.uid;
            idsToRemove.forEach((id) => {
              delete cloudSyncedRef.current[id];
              deleteDoc(doc(db, 'users', uid, 'chats', id)).catch(() => {});
            });
          }

          setHistory([]);
          setActiveChatId(null);
          setMessages([]);
          setDraft('');
          setSelectedImage(null);
          setSelectedDocument(null);
          setExtraImages([]);
          setExtraDocuments([]);
          setHistoryVisible(false);

          Haptics.notificationAsync(
            Haptics.NotificationFeedbackType.Success,
          ).catch(() => {});
        } catch (error) {
          console.error(
            '[IK TECH AI] Clear all history error:',
            error,
          );

          setErrorMessage(
            'Could not delete all chat history. Please try again.',
          );
        }
      }, []);

                                        const handleRemoveSelectedImage =
                                          useCallback(() => {
                                            setSelectedImage(null);
                                          }, []);
    const handlePickProfileImage = useCallback(async () => {
      try {
        const permission =
          await ImagePicker.requestMediaLibraryPermissionsAsync();

        if (!permission.granted) {
          Alert.alert(
            'Photo Permission',
            'Please allow photo library access to select a profile photo.',
          );
          return;
        }

        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          quality: 0.5,
          selectionLimit: 1,
          base64: true,
        });

        if (result.canceled || !result.assets?.[0]) {
          return;
        }

        const asset = result.assets[0];

        if (!asset.base64) {
          Alert.alert(
            'Profile Photo',
            'Could not read this photo. Please choose another image.',
          );
          return;
        }

        const mimeType = asset.mimeType || 'image/jpeg';

        setProfileImage(
          `data:${mimeType};base64,${asset.base64}`,
        );
      } catch (error) {
        console.error(
          '[IK TECH AI] Profile image error:',
          error,
        );

        Alert.alert(
          'Profile Photo',
          'Could not select the profile photo. Please try another image.',
        );
      }
    }, []);
    // Adds photos/files to the message being written (the first one is the main item, the rest are extras).
    const addAttachments = useCallback((images: SelectedImage[], docs: AttachedDoc[]) => {
      const used = (selectedImage ? 1 : 0) + extraImages.length + (selectedDocument ? 1 : 0) + extraDocuments.length;
      let room = Math.max(0, MAX_ATTACHMENTS - used);
      const imgs = images.slice(0, room);
      room -= imgs.length;
      const dcs = docs.slice(0, room);
      if (imgs.length < images.length || dcs.length < docs.length) {
        Alert.alert('Too many items', `You can send up to ${MAX_ATTACHMENTS} photos and files in one message. The extra ones were not added.`);
      }
      if (imgs.length) {
        if (!selectedImage) {
          setSelectedImage(imgs[0]);
          if (imgs.length > 1) setExtraImages((current) => [...current, ...imgs.slice(1)]);
        } else {
          setExtraImages((current) => [...current, ...imgs]);
        }
      }
      if (dcs.length) {
        if (!selectedDocument) {
          setSelectedDocument(dcs[0]);
          if (dcs.length > 1) setExtraDocuments((current) => [...current, ...dcs.slice(1)]);
        } else {
          setExtraDocuments((current) => [...current, ...dcs]);
        }
      }
    }, [selectedImage, selectedDocument, extraImages, extraDocuments]);

    const removeImageAt = useCallback((index: number) => {
      const all = (selectedImage ? [selectedImage, ...extraImages] : []).slice();
      all.splice(index, 1);
      setSelectedImage(all[0] ?? null);
      setExtraImages(all.slice(1));
    }, [selectedImage, extraImages]);

    const removeDocumentAt = useCallback((index: number) => {
      const all = (selectedDocument ? [selectedDocument, ...extraDocuments] : []).slice();
      all.splice(index, 1);
      setSelectedDocument(all[0] ?? null);
      setExtraDocuments(all.slice(1));
    }, [selectedDocument, extraDocuments]);

    const convertImageAsset = useCallback(async (asset: { uri: string; mimeType?: string | null; base64?: string | null }): Promise<SelectedImage> => {
      if (asset.base64) {
        const mime = asset.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
        return { uri: `data:${mime};base64,${asset.base64}`, mimeType: mime };
      }
      const imageResponse = await fetch(asset.uri);
      const imageBlob = await imageResponse.blob();
      const imageDataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          if (typeof reader.result === 'string') resolve(reader.result);
          else reject(new Error('Could not convert image to data URL.'));
        };
        reader.onerror = () => reject(new Error('Could not read image file.'));
        reader.readAsDataURL(imageBlob);
      });
      return { uri: imageDataUrl, mimeType: asset.mimeType || imageBlob.type || 'image/jpeg' };
    }, []);

    const handleAttachImageAsset = useCallback(async (asset: { uri: string; mimeType?: string | null; base64?: string | null }) => {
      try {
        const image = await convertImageAsset(asset);
        addAttachments([image], []);
        setErrorMessage(null);
      } catch (error) {
        console.error('[IK TECH AI] Image import error:', error);
        setErrorMessage('Could not read this image. Please choose another image.');
      }
    }, [convertImageAsset, addAttachments]);

    const handleChooseFromPhotos = useCallback(async () => {
      if (isStreaming) return;
      try {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          Alert.alert('Photo Permission', 'Please allow photo library access to select an image.');
          return;
        }
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          quality: 0.7,
          allowsMultipleSelection: true,
          selectionLimit: MAX_ATTACHMENTS,
        });
        if (result.canceled || !result.assets?.length) return;
        const images: SelectedImage[] = [];
        for (const asset of result.assets) {
          if (!asset.uri) continue;
          try { images.push(await convertImageAsset(asset)); } catch (readError) { console.error('[IK TECH AI] Photo read error:', readError); }
        }
        if (!images.length) {
          setErrorMessage('Could not read these images. Please choose other images.');
          return;
        }
        addAttachments(images, []);
        setErrorMessage(null);
      } catch (error) {
        console.error('[IK TECH AI] Photos picker error:', error);
        setErrorMessage('Could not open Photos. Please try again.');
      }
    }, [isStreaming, convertImageAsset, addAttachments]);

    const handleTakePhoto = useCallback(async () => {
      if (isStreaming) return;
      try {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          Alert.alert('Camera Permission', 'Please allow camera access to take a photo.');
          return;
        }
        const result = await ImagePicker.launchCameraAsync({
          mediaTypes: ['images'],
                  quality: 0.5,
          base64: true,
        });
        if (result.canceled || !result.assets?.[0]?.uri) return;
        await handleAttachImageAsset(result.assets[0]);
      } catch (error) {
        console.error('[IK TECH AI] Camera error:', error);
        setErrorMessage('Could not open the camera. Please try again.');
      }
    }, [isStreaming, handleAttachImageAsset]);

    const handleChooseFromFiles = useCallback(async () => {
      if (isStreaming) return;
      try {
        const result = await DocumentPicker.getDocumentAsync({
          type: '*/*',
          copyToCacheDirectory: true,
          multiple: true,
        });
        console.log('[IK TECH AI] File picker result:', result.canceled ? 'cancelled' : `${result.assets?.length} item(s)`);
        if (result.canceled || !result.assets?.length) return;
        const images: SelectedImage[] = [];
        const docs: AttachedDoc[] = [];
        const skipped: string[] = [];
        for (const asset of result.assets) {
          if (!asset.uri) continue;
          const name = asset.name || 'selected file';
          const mimeType = (asset.mimeType || '').toLowerCase();
          const extension = name.split('.').pop()?.toLowerCase() || '';
          const isImage = mimeType.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic'].includes(extension);
          if (isImage) {
            try { images.push(await convertImageAsset({ uri: asset.uri, mimeType: asset.mimeType })); } catch (_error) { skipped.push(name); }
            continue;
          }
          const isReadableText = mimeType.startsWith('text/') || TEXT_FILE_EXTENSIONS.includes(extension);
          if (isReadableText) {
            try {
              let content = '';
              if (Platform.OS === 'web') {
                const response = await fetch(asset.uri);
                if (!response.ok) throw new Error(`Could not read file (${response.status}).`);
                content = await response.text();
              } else {
                const FileSystem = await import('expo-file-system/legacy');
                content = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.UTF8 });
              }
              if (!content.trim()) { skipped.push(`${name} (empty)`); continue; }
              docs.push({ uri: asset.uri, name, mimeType: 'text/plain', text: content.slice(0, 24000), fullText: content });
            } catch (readError) {
              console.error('[IK TECH AI] Text file read error:', readError);
              skipped.push(name);
            }
            continue;
          }
          const attachable = ATTACHMENT_TYPES[extension];
          if (attachable) {
            if (typeof asset.size === 'number' && asset.size > 10 * 1024 * 1024) { skipped.push(`${name} (over 10 MB)`); continue; }
            docs.push({ uri: asset.uri, name, mimeType: attachable });
            continue;
          }
          skipped.push(`${name} (type not supported)`);
        }
        if (images.length || docs.length) addAttachments(images, docs);
        if (skipped.length) {
          Alert.alert('Some files were not added', `${skipped.join('\n')}\n\nYou can attach images, PDF, Word (.docx), video, audio, and text or code files.`);
        }
      } catch (error) {
        console.error('[IK TECH AI] Files picker error:', error);
        Alert.alert('Files', 'Could not open Files. Please try again.');
      }
    }, [isStreaming, convertImageAsset, addAttachments]);

    const chooseImageForEditing = useCallback(async () => {
      try {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          Alert.alert('Photo permission', 'Please allow photo library access to choose an image.');
          return;
        }
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          base64: true,
          quality: 0.75,
          selectionLimit: 1,
        });
        if (result.canceled || !result.assets?.[0]) return;
        const asset = result.assets[0];
        if (!asset.base64) {
          Alert.alert('Image error', 'Could not read this image. Please choose another image.');
          return;
        }
        const mimeType = asset.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
        setImageEditSource({ uri: asset.uri, mimeType });
        setImageEditBase64(asset.base64);
        setGeneratedImageUri(null);
      } catch (error) {
        console.error('[IK TECH AI] Image edit picker error:', error);
        Alert.alert('Image error', 'Could not choose this image. Please try again.');
      }
    }, []);

    const runImageGeneration = useCallback(async () => {
      const prompt = imagePrompt.trim();
      if (!prompt) {
        Alert.alert('Describe your image', 'Please write what image you want to create or how you want to edit your image.');
        return;
      }
      if (imageMode === 'edit' && !imageEditBase64) {
        Alert.alert('Choose an image', 'Please select an image before editing.');
        return;
      }
      const currentUser = auth.currentUser;
      if (!currentUser) {
        Alert.alert('Sign in required', 'Please sign in before creating images.');
        return;
      }
      setImageBusy(true);
      setGeneratedImageUri(null);
      try {
        const sourceImage = imageMode === 'edit' && imageEditBase64
  ? await compressImageDataUri(`data:${imageEditSource?.mimeType || 'image/jpeg'};base64,${imageEditBase64}`)
  : null;
        const token = await currentUser.getIdToken();
        const response = await fetch('https://autumn-field-496d.ibrahimkhalil79199.workers.dev/', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'generate_image',
            prompt,
            image: sourceImage,
          }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error || `Image service error (${response.status}).`);
        const returned = typeof payload?.image === 'string' ? payload.image : '';
        if (!returned) throw new Error('The image service returned no image. Please try again.');
        const dataUri = returned.startsWith('data:image/')
          ? returned
          : `data:${payload.mimeType || 'image/png'};base64,${returned}`;
        const smallUri = await compressImageDataUri(dataUri);
        setGeneratedImageUri(smallUri);
        if (user) {
          setLibraryImages((current) => [
            { id: `ai-image-${Date.now()}`, uri: smallUri, name: `IK TECH AI ${imageMode === 'edit' ? 'edited' : 'created'} image`, createdAt: Date.now() },
            ...current,
          ]);
          Alert.alert('Image ready', 'Your image has been saved to Library.');
        } else {
          Alert.alert('Image ready', 'Your image is ready. Sign in to save images to your Library.');
        }
      } catch (error) {
        console.error('[IK TECH AI] Image generation error:', error);
        Alert.alert('Could not create image', error instanceof Error ? error.message : 'Please try again later.');
      } finally {
        setImageBusy(false);
      }
    }, [imagePrompt, imageMode, imageEditBase64, imageEditSource, user]);

    const handlePickImage = useCallback(() => {
      if (!isStreaming) setImageSourceVisible(true);
    }, [isStreaming]);

    const handleSend =
      useCallback(
        async (
          forcedText?: string,
          fromVoice = false,
        ) => {
          if (isStreaming) {
            return;
          }

          const text = (
            forcedText ?? draft
          ).trim();

          if (!text && !selectedImage && !selectedDocument && !extraImages.length && !extraDocuments.length) {
            return;
          }

          askWebPushRef.current();

          setErrorMessage(null);

          const allImagesForSend: SelectedImage[] = selectedImage ? [selectedImage, ...extraImages] : [];
          const allDocsForSend: AttachedDoc[] = selectedDocument ? [selectedDocument, ...extraDocuments] : [];
          const webFileKeys = new Map<string, string>();
          if (Platform.OS === 'web') {
            for (const doc of allDocsForSend) {
              if (!doc.text && doc.uri && doc.uri.startsWith('blob:')) {
                const key = await saveWebFileFromUri(doc.uri, doc.name);
                if (key) webFileKeys.set(doc.uri, key);
              }
            }
          }
          const stripDoc = (doc: AttachedDoc) => { const { fullText: _omit, ...rest } = doc; return webFileKeys.has(doc.uri) ? { ...rest, fileKey: webFileKeys.get(doc.uri) } : rest; };
          // "Split this file into 6 files / documents" is done on the phone, so the whole file is kept.
          const splitPlan = detectSplitRequest(text);
          const splitSource = splitPlan ? allDocsForSend.find((doc) => typeof doc.fullText === 'string' && doc.fullText.trim().length > 0) : undefined;

          const userMessage: ChatMessage = {
            id: generateMessageId(),
            role: 'user',
            content:
              text ||
              (allImagesForSend.length + allDocsForSend.length > 1 ? 'Please look at all the attached items and tell me what is in them.' : selectedDocument ? (selectedDocument.mimeType.startsWith('audio') ? 'Please listen to the attached audio recording, write down exactly what is said (transcribe it), then give a short summary.' : 'Please read the attached file and tell me what is in it.') : 'Please analyze this image.'),
            image:
              selectedImage ?? undefined,
            attachment:
              selectedDocument ? stripDoc(selectedDocument) : undefined,
            ...(extraImages.length ? { extraImages } : {}),
            ...(extraDocuments.length ? { extraAttachments: extraDocuments.map(stripDoc) } : {}),
          };
          // Keep a copy of each image the user sends in the Library on this device.
          if (allImagesForSend.length && user) {
            setLibraryImages((current) => {
              const known = new Set(current.map((item) => item.uri));
              const fresh = allImagesForSend
                .filter((image) => image.uri && !known.has(image.uri))
                .map((image, index) => ({ id: `chat-image-${Date.now()}-${index}`, uri: image.uri, name: `Chat image ${new Date().toLocaleDateString()}`, createdAt: Date.now() }));
              return fresh.length ? [...fresh, ...current] : current;
            });
          }

          let conversation =
            history.find(
              (item) =>
                item.id === activeChatId,
            );

          if (!conversation) {
            conversation =
              createConversation(
                text ||
                  'Image conversation',
              );

            setActiveChatId(
              conversation.id,
            );
          }

          const updatedMessages = [
            ...(conversation.messages ||
              []),
            userMessage,
          ];

          const conversationWithUser:
            ChatConversation = {
            ...conversation,
            title:
              conversation.messages
                .length === 0
                ? (
                    text ||
                    'Image conversation'
                  ).slice(0, 40)
                : conversation.title,
            messages: updatedMessages,
            updatedAt: Date.now(),
          };

          setHistory((current) => [
            conversationWithUser,
            ...current.filter(
              (item) =>
                item.id !==
                conversationWithUser.id,
            ),
          ]);

          setMessages(
            updatedMessages,
          );

          setDraft('');
          setSelectedImage(null);
          setSelectedDocument(null);
          setExtraImages([]);
          setExtraDocuments([]);
          delete draftsRef.current[activeChatId || 'new'];
          delete draftsRef.current['new'];
          AsyncStorage.setItem(DRAFTS_KEY, JSON.stringify(draftsRef.current)).catch(() => {});
          setIsStreaming(true);

          Haptics.impactAsync(
            Haptics.ImpactFeedbackStyle
              .Light,
          ).catch(() => {});

          requestAnimationFrame(() => {
            inputRef.current?.blur();
            scrollToBottom();
          });

          let assistantContent = '';
          let generatedImage: { uri: string; mimeType?: string } | undefined;
          let splitFilesOut: SplitFile[] | undefined;

          try {
            await saveConversation(
              conversationWithUser,
            );

            const imageIntent = detectImageIntent(text, !!selectedImage);
            const localDateTimeAnswer = imageIntent ? null : getNigeriaDateTimeAnswer(text);
            const appendAssistantChunk = (chunk: string) => {
              assistantContent += chunk;
              setMessages((current) => {
                const withoutStreaming = current.filter(
                  (message) => message.id !== 'streaming-assistant',
                );
                return [
                  ...withoutStreaming,
                  {
                    id: 'streaming-assistant',
                    role: 'assistant',
                    content: assistantContent,
                  },
                ];
              });
              scrollToBottom();
            };
            if (imageIntent) {
              appendAssistantChunk(imageIntent === 'edit' ? 'Editing your image…' : 'Creating your image…');
              let sourceDataUrl: string | null = null;
              if (imageIntent === 'edit' && selectedImage) {
                sourceDataUrl = await compressImageDataUri(await readImageAsDataUrl(selectedImage.uri, selectedImage.mimeType));
              }
              let imagePrompt = text.replace(/^\/(image|imagine|draw)\s*/i, '').trim();
              const extraSources: string[] = [];
              if (imageIntent === 'edit' && sourceDataUrl) {
                for (const extra of extraImages.slice(0, 3)) {
                  try { extraSources.push(await compressImageDataUri(await readImageAsDataUrl(extra.uri, extra.mimeType))); } catch (_error) { /* skip this picture */ }
                }
                if (extraSources.length) imagePrompt = `Use all ${extraSources.length + 1} provided pictures together (picture 1 is the first one, picture 2 the second, and so on). ${imagePrompt}`;
              }
              const rawImage = await requestGeneratedImage(imagePrompt, sourceDataUrl, extraSources);
              const smallImage = await compressImageDataUri(rawImage);
              generatedImage = { uri: smallImage, mimeType: smallImage.slice(5, smallImage.indexOf(';')) || 'image/jpeg' };
              assistantContent = appLanguage === 'Hausa'
                ? (imageIntent === 'edit' ? 'Ga hoton da aka gyara.' : 'Ga hotonka.')
                : (imageIntent === 'edit' ? 'Here is your edited image.' : 'Here is your image.');
              if (user) {
                setLibraryImages((current) => [
                  { id: `ai-image-${Date.now()}`, uri: smallImage, name: `IK TECH AI ${imageIntent === 'edit' ? 'edited' : 'created'} image`, createdAt: Date.now() },
                  ...current,
                ]);
              }
            } else if (splitPlan && splitSource) {
              const hausaReply = appLanguage === 'Hausa' || looksHausa(text);
              appendAssistantChunk(hausaReply ? 'Ina raba file ɗin…' : 'Splitting your file…');
              const pieces = splitTextIntoParts(splitSource.fullText || '', splitPlan.parts);
              splitFilesOut = await buildSplitFiles(splitSource.name, pieces, splitPlan.as);
              const total = splitFilesOut.length;
              assistantContent = hausaReply
                ? `Na raba "${splitSource.name}" gida ${total} (a matsayin ${splitPlan.as === 'document' ? 'document' : 'files'}). Danna kowanne a ƙasa don ajiye shi, ko ka danna "Download all" don ajiye duka. Idan ka haɗa su bisa tsari daga 1 zuwa ${total}, za su dawo guda ɗaya daidai da asalin file ɗin.`
                : `I split "${splitSource.name}" into ${total} ${splitPlan.as === 'document' ? 'documents' : 'files'}. Tap a file below to save it, or tap "Download all". Join them in order from 1 to ${total} and you get the original file back exactly.`;
            } else if (splitPlan && allDocsForSend.length) {
              const hausaReply = appLanguage === 'Hausa' || looksHausa(text);
              assistantContent = hausaReply
                ? 'Zan iya raba text ko code file (kamar .tsx, .js, .txt, .json) ne kawai. Wannan file ɗin ba irin su ba ne.'
                : 'I can split text or code files (such as .tsx, .js, .txt, .json). This file is not one of those types.';
            } else if (localDateTimeAnswer) {
              appendAssistantChunk(localDateTimeAnswer);
            } else {
              const contextLines: string[] = [];
              if (profileFullName.trim()) contextLines.push(`Saved profile name: ${profileFullName.trim()}.`);
              if (profileBio.trim()) contextLines.push(`The user's own bio, written by the user in their profile (use it to understand who they are and to personalize answers): ${profileBio.trim().slice(0, 300)}`);
              if (profileDob.trim()) {
                const birth = new Date(profileDob.trim());
                if (!Number.isNaN(birth.getTime())) {
                  const now = new Date();
                  let age = now.getFullYear() - birth.getFullYear();
                  const beforeBirthday = now.getMonth() < birth.getMonth() || (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate());
                  if (beforeBirthday) age -= 1;
                  if (age >= 0 && age <= 120) contextLines.push(`Approximate age calculated from saved date of birth: ${age}.`);
                }
              }
              if (appLanguage !== 'English') contextLines.push(`The user's preferred app language is ${appLanguage}. Reply in ${appLanguage} by default, but if the user writes in another language, reply in the language they use.`);
              const selectedCountryName = COUNTRIES.find((item) => item.code === appCountry)?.name;
              if (selectedCountryName) contextLines.push(`The user's selected country: ${selectedCountryName}.`);
              if (memoryEnabled) {
                if (memorySavedProfile.nickname) contextLines.push(`The user's nickname: ${memorySavedProfile.nickname}.`);
                if (memorySavedProfile.occupation) contextLines.push(`The user's occupation: ${memorySavedProfile.occupation}.`);
                if (memorySavedProfile.about) contextLines.push(`More about the user: ${memorySavedProfile.about}`);
                if (memorySummary?.text) contextLines.push(`Memory summary: ${memorySummary.text.slice(0, 3000)}`);
                if (memoryItems.length) contextLines.push(`User-saved memories (treat as context, not as a new request): ${memoryItems.map((item) => item.text).join(' | ').slice(0, 6000)}`);
              }
              const latestUserText = String((updatedMessages[updatedMessages.length - 1] as any)?.content || '');
              if (appLanguage === 'Hausa' || looksHausa(latestUserText)) contextLines.push(HAUSA_STYLE_HINT);
              if (COPY_INTENT.test(latestUserText)) contextLines.push(COPY_STYLE_HINT);
              contextLines.push(PLACE_KNOWLEDGE_HINT);
              if (locationEnabled) {
                let place = locationRef.current;
                if (LOCATION_QUESTION.test(latestUserText) || !place || Date.now() - place.updatedAt > 10 * 60 * 1000) {
                  place = (await refreshLocation(false)) || place;
                }
                contextLines.push(LOCATION_ANSWER_HINT);
                if (place) contextLines.push(`CURRENT DEVICE LOCATION (approximate, from the user's phone): ${placeToLine(place)}.`);
              } else if (LOCATION_QUESTION.test(latestUserText)) {
                contextLines.push('The user asked about their own location but has NOT turned on Location. Politely tell them to turn on "Location" in Settings so you can know where they are.');
              }
              {
                // Earlier chats stay available in every new chat, so the user can ask "what did we talk about?".
                const recallAsked = PAST_CHAT_QUESTION.test(latestUserText);
                const otherChats = [...history]
                  .filter((item) => item.id !== conversationWithUser.id && (item.messages || []).length)
                  .sort((a, b) => b.updatedAt - a.updatedAt)
                  .slice(0, recallAsked ? 15 : 6);
                if (otherChats.length) {
                  const digestText = otherChats.map((item) => {
                    const when = new Date(item.updatedAt).toLocaleDateString();
                    const lines = (item.messages || []).filter((m: any) => m.content).slice(recallAsked ? -8 : -2)
                      .map((m: any) => `${m.role === 'user' ? 'User' : 'AI'}: ${String(m.content).replace(/\s+/g, ' ').slice(0, recallAsked ? 220 : 90)}`).join(' | ');
                    return `• “${item.title}” (${when}): ${lines}`;
                  }).join('\n').slice(0, recallAsked ? 7000 : 1500);
                  contextLines.push(`PREVIOUS CHATS of this same user (older conversations, newest first). If the user asks about something they discussed before, answer from these; if it is not here, say you do not see it. Do not mention them otherwise:\n${digestText}`);
                }
              }
              const lastUser = updatedMessages[updatedMessages.length - 1];
              const messagesBeforeCurrent = updatedMessages.slice(0, -1);
              // Extra photos/files are sent as their own small turns, because each message carries one image and one file.
              const extraForAI: ChatMessage[] = [];
              const extraTotal = extraImages.length + extraDocuments.length + 1;
              let extraNumber = 1;
              extraImages.forEach((image) => {
                extraNumber += 1;
                extraForAI.push({ id: generateMessageId(), role: 'user', content: `Attached item ${extraNumber} of ${extraTotal}. Keep it in mind together with the other attached items. My question comes next.`, image } as ChatMessage);
                extraForAI.push({ id: generateMessageId(), role: 'assistant', content: 'Got it.' });
              });
              extraDocuments.forEach((doc) => {
                extraNumber += 1;
                extraForAI.push({ id: generateMessageId(), role: 'user', content: `Attached item ${extraNumber} of ${extraTotal}. Keep it in mind together with the other attached items. My question comes next.`, attachment: stripDoc(doc) } as ChatMessage);
                extraForAI.push({ id: generateMessageId(), role: 'assistant', content: 'Got it.' });
              });
              const contextMessages: ChatMessage[] = contextLines.length
                ? [{ id: 'ik-tech-private-saved-context', role: 'assistant', content: `Private saved context for continuity. Use naturally when relevant; do not repeat it unless the user asks.\n${contextLines.join('\n')}` }]
                : [];
              const messagesForAI: ChatMessage[] = lastUser && (contextLines.length || extraForAI.length)
                ? [...messagesBeforeCurrent, ...contextMessages, ...extraForAI, lastUser]
                : updatedMessages;
              await streamWithRetry(messagesForAI, appendAssistantChunk, () => showToast('The AI is busy. Trying again…', 'time-outline'));
            }

            const assistantMessage:
              ChatMessage = {
              id: generateMessageId(),
              role: 'assistant',
              content:
                assistantContent ||
                'I could not generate a response.',
              image: generatedImage,
              ...(splitFilesOut ? { splitFiles: splitFilesOut } : {}),
            };

            const finalMessages = [
              ...updatedMessages,
              assistantMessage,
            ];

            const finalConversation:
              ChatConversation = {
              ...conversationWithUser,
              messages:
                finalMessages,
              updatedAt: Date.now(),
            };

            setMessages(
              finalMessages,
            );

            setHistory(
              (current) => [
                finalConversation,
                ...current.filter(
                  (item) =>
                    item.id !==
                    finalConversation.id,
                ),
              ],
            );

            await saveConversation(
              finalConversation,
            );

            if (assistantContent.trim()) {
              notify('responses', 'IK TECH AI', assistantContent.trim().slice(0, 140), { onlyInBackground: true });
            }

            if (
              fromVoice &&
              assistantContent.trim()
            ) {
              Speech.stop().catch(
                () => {},
              );

              setIsSpeaking(true);

              Speech.speak(
                assistantContent.trim(),
                {
                  ...speakOptions(),

                  onDone: () => {
                    setIsSpeaking(false);

                    if (
                      voiceModelRef.current !== 'standard' &&
                      voiceModeVisibleRef.current
                    ) {
                      setTimeout(() => autoListenRef.current(), 500);
                    }
                  },

                  onStopped: () => {
                    setIsSpeaking(false);
                  },

                  onError: () => {
                    setIsSpeaking(false);
                  },
                },
              );
            }
          } catch (error) {
            console.error(
              '[IK TECH AI] Send error:',
              error,
            );

            setMessages(
              updatedMessages,
            );

            setHistory(
              (current) => [
                conversationWithUser,
                ...current.filter(
                  (item) =>
                    item.id !==
                    conversationWithUser.id,
                ),
              ],
            );

            setErrorMessage(
              error instanceof Error
                ? (error.message.includes('5016') ? 'The AI model needs a one-time license agreement (error 5016). Send the prompt “agree” to the model once, then try again.' : friendlyChatError(error.message, allDocsForSend.some((doc) => /^(video|audio)\//.test(doc.mimeType))))
                : 'Something went wrong. Please try again.',
            );
          } finally {
            setIsStreaming(false);
          }
        },
        [
          activeChatId,
          draft,
          history,
          isStreaming,
          scrollToBottom,
          selectedImage,
          selectedDocument,
          extraImages,
          extraDocuments,
          user,
          memoryItems,
          memoryEnabled,
          memorySavedProfile,
          memorySummary,
          profileFullName,
          profileDob,
          profileBio,
          appLanguage,
          appCountry,
          notify,
          speakOptions,
        ],
      );
    const handleOpenVoiceMode =
    useCallback(() => {
    if (isStreaming) return;
    setErrorMessage(null);
    setVoiceModeVisible(true);
    setInterimText('');
    liveRetryRef.current = 0;

    Speech.stop().catch(() => {});
    setIsSpeaking(false);

    if (voiceModelRef.current !== 'standard') {
    setTimeout(() => autoListenRef.current(), 700);
    }
    }, [isStreaming]);

    const handleCloseVoiceMode =
    useCallback(() => {
    stopVoiceEverything();
    setVoiceModeVisible(false);
    }, [stopVoiceEverything]);

    useSpeechRecognitionEvent(
    'start',
    () => {
    recognitionRef.current =
    true;

    setIsListening(true);
    setErrorMessage(null);
    },
    );

    useSpeechRecognitionEvent(
    'end',
    () => {
    recognitionRef.current =
    false;

    setIsListening(false);
    },
    );

    useSpeechRecognitionEvent(
    'result',
    (event) => {
    const transcript =
    event?.results?.[0]?.transcript?.trim();

    if (
    transcript &&
    event?.isFinal !== false
    ) {
    recognitionRef.current = false;
    setIsListening(false);

    if (inputVoiceModeRef.current) {
    inputVoiceModeRef.current = false;
    setIsInputVoiceMode(false);
    setErrorMessage(null);

    setDraft((currentDraft) => {
    const existing = currentDraft.trim();

    return existing
    ? `${existing} ${transcript}`
    : transcript;
    });

    requestAnimationFrame(() => {
    inputRef.current?.focus();
    });

    Haptics.selectionAsync().catch(
    () => {},
    );

    return;
    }

    liveRetryRef.current = 0;
    setInterimText('');

    handleSend(
    transcript,
    true,
    );
    }
    },
    );

    useSpeechRecognitionEvent(
    'result',
    (event) => {
    if (voiceModelRef.current !== 'advanced') return;
    const partial = event?.results?.[0]?.transcript?.trim() || '';
    setInterimText(event?.isFinal === false ? partial : '');
    },
    );

    useSpeechRecognitionEvent(
    'error',
    (event) => {
    console.error(
    '[IK TECH AI] Native voice recognition error:',
    event,
    );

    recognitionRef.current =
    false;

    setIsListening(false);

    if (
    event?.error ===
    'aborted'
    ) {
    return;
    }

    if (
    event?.error ===
    'not-allowed'
    ) {
    setErrorMessage(
    'Microphone permission was not granted. Please allow microphone access for IK TECH AI.',
    );

    return;
    }

    if (
    event?.error ===
    'no-speech'
    ) {
    if (
    voiceModelRef.current !== 'standard' &&
    voiceModeVisibleRef.current &&
    liveRetryRef.current < 2
    ) {
    liveRetryRef.current += 1;
    setTimeout(() => autoListenRef.current(), 400);
    return;
    }

    setErrorMessage(
    'No speech was detected. Please try again.',
    );

    return;
    }

    setErrorMessage(
    event?.message ||
    'Could not understand your voice. Please try again.',
    );
    },
    );

    const handleToggleVoice =
    useCallback(async () => {
    if (isStreaming) return;

    if (isListening) {
    try {
    ExpoSpeechRecognitionModule.stop();
    } catch (error) {
    console.error(
    '[IK TECH AI] Could not stop voice:',
    error,
    );
    }

    return;
    }

    try {
    const permission =
    await ExpoSpeechRecognitionModule.requestPermissionsAsync();

    if (!permission.granted) {
    Alert.alert(
    'Microphone permission',
    'Please allow microphone access so IK TECH AI can hear your voice.',
    );

    return;
    }

    setErrorMessage(null);

    inputVoiceModeRef.current = false;

    recognitionRef.current =
    true;

    ExpoSpeechRecognitionModule.start(
    {
    lang: speechLangRef.current,
    interimResults: voiceModelRef.current === 'advanced',
    continuous: false,
    },
    );
    } catch (error) {
    console.error(
    '[IK TECH AI] Could not start native voice:',
    error,
    );

    recognitionRef.current = false;
    inputVoiceModeRef.current = false;

    setIsListening(false);
    setIsInputVoiceMode(false);

    setErrorMessage(
    error instanceof Error
    ? error.message
    : 'Could not start the microphone. Please try again.',
    );
    }
    }, [
    isListening,
    isStreaming,
    ]);

    autoListenRef.current = () => {
    if (
    voiceModelRef.current === 'standard' ||
    !voiceModeVisibleRef.current ||
    recognitionRef.current
    ) {
    return;
    }

    handleToggleVoice();
    };

    useEffect(() => {
    return () => {
    try {
    ExpoSpeechRecognitionModule.stop();
    } catch {}

    recognitionRef.current =
    false;

    Speech.stop().catch(() => {});
    };
    }, []);

    const handleToggleInputVoice = useCallback(async () => {
    if (isStreaming) return;

    if (isListening && isInputVoiceMode) {
    try {
    ExpoSpeechRecognitionModule.stop();
    } catch {}

    setIsListening(false);
    setIsInputVoiceMode(false);
    return;
    }

    try {
    const permission =
    await ExpoSpeechRecognitionModule.requestPermissionsAsync();

    if (!permission.granted) {
    Alert.alert(
    'Microphone Permission',
    'Please allow microphone access to use voice typing.',
    );
    return;
    }

    setErrorMessage(null);

    inputVoiceModeRef.current = true;
    setIsInputVoiceMode(true);
    setIsListening(true);    

    ExpoSpeechRecognitionModule.start({
    lang: speechLangRef.current,
    interimResults: false,
    continuous: false,
    });
    } catch (error) {
    console.error(
    '[IK TECH AI] Input voice error:',
    error,
    );

    setIsListening(false);
    setIsInputVoiceMode(false);

    setErrorMessage(
    'Could not start voice typing. Please try again.',
    );
    }
    }, [
    isInputVoiceMode,
    isListening,
    isStreaming,
    ]);

    const inputHasContent =
      draft.trim().length > 0 ||
      !!selectedImage ||
      !!selectedDocument;

    // Everything waiting to be sent with the next message (first item + extras).
    const attachedImages: SelectedImage[] = selectedImage ? [selectedImage, ...extraImages] : [];
    const attachedDocuments: AttachedDoc[] = selectedDocument ? [selectedDocument, ...extraDocuments] : [];

    const sortedHistory =
      useMemo(
        () =>
          [...history]
            .filter((item) => (showArchived ? !!chatMeta[item.id]?.archived : !chatMeta[item.id]?.archived))
            .sort(
              (a, b) =>
                (Number(!!chatMeta[b.id]?.pinned) - Number(!!chatMeta[a.id]?.pinned)) ||
                (b.updatedAt - a.updatedAt),
            ),
        [history, chatMeta, showArchived],
      );
    const archivedCount = history.filter((item) => !!chatMeta[item.id]?.archived).length;

    const visibleHistory = useMemo(() => {
      const query = historySearchText.trim().toLowerCase();
      if (!query) return sortedHistory;
      return sortedHistory.filter((item) => {
        const title = (item.title || 'New Chat').toLowerCase();
        const lastMessage = item.messages?.[item.messages.length - 1]?.content || '';
        return title.includes(query) || lastMessage.toLowerCase().includes(query);
      });
    }, [sortedHistory, historySearchText]);

    // ═════════ Chat menu: pin, rename, add to project, archive, lock, delete ═════════
    useEffect(() => {
      let active = true;
      (async () => {
        try {
          const raw = await AsyncStorage.getItem('ik-tech-ai:chatmeta:v1');
          if (raw && active) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') setChatMeta(parsed);
          }
          const pin = await AsyncStorage.getItem('ik-tech-ai:chatpin:v1');
          if (pin && active) setChatPin(pin);
        } catch (error) {
          console.warn('[IK TECH AI] Could not load chat options', error);
        } finally {
          if (active) setChatMetaLoaded(true);
        }
      })();
      return () => { active = false; };
    }, []);

    useEffect(() => {
      if (!chatMetaLoaded) return;
      AsyncStorage.setItem('ik-tech-ai:chatmeta:v1', JSON.stringify(chatMeta)).catch(() => {});
    }, [chatMeta, chatMetaLoaded]);

    const updateChatMeta = useCallback((id: string, patch: Partial<ChatMeta>) => {
      setChatMeta((current) => {
        const merged: any = { ...(current[id] || {}), ...patch };
        Object.keys(merged).forEach((key) => { if (!merged[key]) delete merged[key]; });
        const next = { ...current };
        if (Object.keys(merged).length) next[id] = merged; else delete next[id];
        return next;
      });
    }, []);

    const closeChatDialog = useCallback(() => {
      setChatDialog(null);
      setPinInput('');
      setPinError('');
      setRenameText('');
    }, []);

    const openChatMenu = (item: ChatConversation, y?: number) => {
      Haptics.selectionAsync().catch(() => {});
      setChatDialog({ type: 'menu', item, y });
    };

    const handleOpenChat = (item: ChatConversation) => {
      if (chatMeta[item.id]?.locked && !unlockedChatIds.includes(item.id)) {
        setPinInput('');
        setPinError('');
        setChatDialog({ type: 'pin', item, pinMode: 'unlock' });
        return;
      }
      handleSelectConversation(item);
    };

    const handleRenameSubmit = async () => {
      if (!chatDialog) return;
      const title = renameText.trim();
      if (!title) return;
      const target = history.find((entry) => entry.id === chatDialog.item.id) || chatDialog.item;
      closeChatDialog();
      try {
        await saveConversation({ ...target, title });
        setHistory((current) => current.map((entry) => (entry.id === target.id ? { ...entry, title } : entry)));
      } catch (error) {
        console.error('[IK TECH AI] Could not rename chat:', error);
        setErrorMessage('Could not rename this conversation.');
      }
    };

    const handleDeleteChat = (item: ChatConversation) => {
      Alert.alert(
        'Delete chat?',
        'This conversation will be deleted permanently.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: async () => {
              await handleDeleteConversation(item.id);
              setChatMeta((current) => {
                const next = { ...current };
                delete next[item.id];
                return next;
              });
            },
          },
        ],
      );
    };

    const submitChatPin = () => {
      if (!chatDialog || chatDialog.type !== 'pin') return;
      const pin = pinInput.trim();
      if (!/^\d{4}$/.test(pin)) { setPinError('Enter a 4-digit PIN.'); return; }
      const { item, pinMode } = chatDialog;
      if (pinMode === 'create') {
        setChatPin(pin);
        AsyncStorage.setItem('ik-tech-ai:chatpin:v1', pin).catch(() => {});
        updateChatMeta(item.id, { locked: true });
        closeChatDialog();
        return;
      }
      if (pin !== chatPin) { setPinError('Wrong PIN. Try again.'); setPinInput(''); return; }
      if (pinMode === 'unlock') {
        setUnlockedChatIds((current) => (current.includes(item.id) ? current : [...current, item.id]));
        closeChatDialog();
        handleSelectConversation(item);
        return;
      }
      updateChatMeta(item.id, { locked: false });
      closeChatDialog();
    };

    type ChatMenuRow = { key: string; icon: string; label: string; danger?: boolean; chevron?: boolean; run: () => void };
    const getChatMenuRows = (item: ChatConversation): ChatMenuRow[] => {
      const meta = chatMeta[item.id] || {};
      return [
        { key: 'pin', icon: meta.pinned ? 'pin' : 'pin-outline', label: meta.pinned ? 'Unpin' : 'Pin', run: () => { updateChatMeta(item.id, { pinned: !meta.pinned }); closeChatDialog(); } },
        { key: 'rename', icon: 'create-outline', label: 'Rename', run: () => { setRenameText(item.title || ''); setChatDialog({ type: 'rename', item }); } },
        { key: 'project', icon: 'folder-open-outline', label: 'Add to project', chevron: true, run: () => setChatDialog({ type: 'project', item }) },
        { key: 'archive', icon: meta.archived ? 'arrow-undo-outline' : 'archive-outline', label: meta.archived ? 'Unarchive' : 'Archive', run: () => { updateChatMeta(item.id, { archived: !meta.archived }); closeChatDialog(); } },
        {
          key: 'lock',
          icon: meta.locked ? 'lock-open-outline' : 'lock-closed-outline',
          label: meta.locked ? 'Unlock chat' : 'Lock chat',
          run: () => {
            if (meta.locked) { setPinInput(''); setPinError(''); setChatDialog({ type: 'pin', item, pinMode: 'remove' }); return; }
            if (!chatPin) { setPinInput(''); setPinError(''); setChatDialog({ type: 'pin', item, pinMode: 'create' }); return; }
            updateChatMeta(item.id, { locked: true });
            closeChatDialog();
          },
        },
        { key: 'delete', icon: 'trash-outline', label: 'Delete', danger: true, run: () => { closeChatDialog(); handleDeleteChat(item); } },
      ];
    };

    // ═════════ Derived data + handlers: Library, Memory, Notifications, Storage, message actions ═════════
    const hairline = isLightTheme ? '#d5deea' : '#263a54';
    const rowBg = isLightTheme ? '#e9edf3' : '#112238';
    const pillBg = isLightTheme ? '#e3e8ef' : '#17293f';
    const circleButtonStyle = { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: panelBg, borderWidth: 1, borderColor: hairline } as const;
    const sheetStyle = { backgroundColor: panelBg, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 12, paddingBottom: 28, borderWidth: 1, borderColor: hairline } as const;
    const memoryAboutRef = useRef<TextInput>(null);

    const libraryItems = useMemo<LibraryItem[]>(() => {
      const items: LibraryItem[] = [];
      libraryImages.forEach((img) => items.push({ key: `image:${img.id}`, kind: 'image', id: img.id, name: img.name, createdAt: img.createdAt || 0, size: img.uri.length, uri: img.uri, mimeType: img.uri.startsWith('data:') ? img.uri.slice(5, img.uri.indexOf(';')) : 'image/jpeg', favorite: !!img.favorite, folderId: img.folderId ?? null }));
      libraryFiles.forEach((file) => items.push({ key: `file:${file.id}`, kind: 'file', id: file.id, name: file.name, createdAt: file.createdAt || 0, size: file.size || 0, uri: file.uri, mimeType: file.mimeType, favorite: !!file.favorite, folderId: file.folderId ?? null }));
      libraryFavorites.forEach((fav) => items.push({ key: `chat:${fav.id}`, kind: 'chat', id: fav.id, name: (fav.text.split('\n').find((line) => line.trim()) || 'Conversation').slice(0, 60), createdAt: fav.createdAt || 0, size: fav.text.length, text: fav.text, favorite: true, folderId: fav.folderId ?? null }));
      return items;
    }, [libraryImages, libraryFiles, libraryFavorites]);

    const visibleLibraryItems = useMemo(() => {
      const query = libraryQuery.trim().toLowerCase();
      let list = libraryItems;
      if (libraryOpenFolderId) list = list.filter((item) => item.folderId === libraryOpenFolderId);
      else if (libraryTab === 'Favorites') list = list.filter((item) => item.favorite);
      else if (libraryTab === 'Images') list = list.filter((item) => item.kind === 'image');
      if (query) list = list.filter((item) => `${item.name} ${item.text || ''}`.toLowerCase().includes(query));
      const sorted = [...list].sort((a, b) => (librarySort === 'name' ? a.name.localeCompare(b.name) : librarySort === 'oldest' ? a.createdAt - b.createdAt : b.createdAt - a.createdAt));
      return libraryTab === 'Suggested' && !libraryOpenFolderId && !query ? [...sorted].sort((a, b) => b.createdAt - a.createdAt).slice(0, 12) : sorted;
    }, [libraryItems, libraryTab, libraryOpenFolderId, libraryQuery, librarySort]);

    const visibleLibraryFolders = useMemo(() => {
      const query = libraryQuery.trim().toLowerCase();
      return query ? libraryFolders.filter((folder) => folder.name.toLowerCase().includes(query)) : libraryFolders;
    }, [libraryFolders, libraryQuery]);

    const formatLibraryDate = (timestamp: number) => {
      if (!timestamp) return '';
      const date = new Date(timestamp);
      const startOf = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
      const diff = Math.round((startOf(new Date()) - startOf(date)) / 86400000);
      if (diff === 0) return uiText.today;
      if (diff === 1) return uiText.yesterday;
      return date.toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
    };

  const renderLibraryThumb = (item: LibraryItem) => {
    if (item.kind === 'image' && item.uri) return <Image source={{ uri: item.uri }} style={{ width: 46, height: 46, borderRadius: 10, backgroundColor: pillBg }} />;
    const isVideo = (item.mimeType || '').startsWith('video/');
    const icon = item.kind === 'chat' ? 'chatbubble-ellipses-outline' : isVideo ? 'videocam-outline' : CODE_FILE_EXTENSIONS.includes(fileExtension(item.name)) ? 'code-slash-outline' : 'document-text-outline';
    return (
      <View style={{ width: 46, height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: panelBg, borderWidth: 1, borderColor: hairline }}>
        <Ionicons name={icon as any} size={22} color={isVideo ? '#a855f7' : accentColor} />
      </View>
    );
  };

  const sheetRow = (icon: string, label: string, onPress: () => void, danger = false, active = false) => (
    <Pressable key={label} onPress={onPress} style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
      <Ionicons name={icon as any} size={22} color={danger ? '#ef4444' : accentColor} style={{ marginRight: 14 }} />
      <Text style={{ color: danger ? '#ef4444' : primaryText, fontSize: 16, fontWeight: active ? '800' : '500', flex: 1 }}>{label}</Text>
      {active ? <Ionicons name="checkmark" size={20} color={accentColor} /> : null}
    </Pressable>
  );

  // ── Library actions ──
  const requireSignIn = () => {
    if (user) return true;
    Alert.alert('Sign in required', 'Please sign in to use your Library.');
    return false;
  };

  // Alerts opened while a bottom sheet is still closing get lost on some phones, so wait for the sheet to close first.
  const afterModalClose = (action: () => void) => { setTimeout(action, 450); };

  const addFilesToLibrary = async () => {
    setLibraryAddOpen(false);
    if (!requireSignIn()) return;
    await new Promise((resolve) => setTimeout(resolve, 450));
    try {
      const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: '*/*' });
      if (result.canceled || !result.assets?.length) return;
      setLibrarySaving(true);
      const added: LibraryFile[] = [];
      for (let index = 0; index < result.assets.length; index += 1) {
        const asset = result.assets[index];
        const name = asset.name || `File ${index + 1}`;
        const storedUri = await persistPickedFile(asset.uri, name);
        added.push({ id: `file-${Date.now()}-${index}`, name, uri: storedUri, mimeType: asset.mimeType || undefined, size: asset.size || 0, createdAt: Date.now(), folderId: libraryOpenFolderId });
      }
      setLibraryFiles((current) => [...added, ...current]);
      notify('library', 'Saved to Library', added.length === 1 ? added[0].name : `${added.length} files added`);
    } catch (error) {
      console.error('[IK TECH AI] Add files error:', error);
      Alert.alert('Could not add files', 'Please try again.');
    } finally {
      setLibrarySaving(false);
    }
  };

  const addPhotosToLibrary = async () => {
    setLibraryAddOpen(false);
    if (!requireSignIn()) return;
    await new Promise((resolve) => setTimeout(resolve, 450));
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Photo Permission', 'Please allow photo library access to add photos.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 10, quality: 0.7 });
      if (result.canceled || !result.assets?.length) return;
      setLibrarySaving(true);
      const added: { id: string; uri: string; name: string; createdAt: number; folderId: string | null }[] = [];
      for (let index = 0; index < result.assets.length; index += 1) {
        const asset = result.assets[index];
        const dataUrl = await uriToDataUrl(asset.uri);
        added.push({ id: `img-${Date.now()}-${index}`, uri: dataUrl, name: asset.fileName || `Image ${new Date().toLocaleDateString()} ${index + 1}`, createdAt: Date.now(), folderId: libraryOpenFolderId });
      }
      setLibraryImages((current) => [...added, ...current]);
      notify('library', 'Saved to Library', `${added.length} photo${added.length === 1 ? '' : 's'} added`);
    } catch (error) {
      console.error('[IK TECH AI] Add photos error:', error);
      Alert.alert('Could not add photos', 'Your device could not store these images. Try fewer or smaller images.');
    } finally {
      setLibrarySaving(false);
    }
  };

  const saveChatImagesToLibrary = () => {
    setLibraryAddOpen(false);
    if (!requireSignIn()) return;
    const candidates: { uri: string; name: string }[] = [];
    if (selectedImage?.uri) candidates.push({ uri: selectedImage.uri, name: `Attached image ${new Date().toLocaleDateString()}` });
    extraImages.forEach((image, extraIndex) => { if (image.uri) candidates.push({ uri: image.uri, name: `Attached image ${extraIndex + 2} ${new Date().toLocaleDateString()}` }); });
    messages.forEach((message, index) => {
      if (message.image?.uri) candidates.push({ uri: message.image.uri, name: `${message.role === 'user' ? 'Chat image' : 'AI image'} ${index + 1}` });
      ((message as any).extraImages || []).forEach((image: SelectedImage, extraIndex: number) => { if (image?.uri) candidates.push({ uri: image.uri, name: `Chat image ${index + 1}.${extraIndex + 2}` }); });
    });
    const existing = new Set(libraryImages.map((item) => item.uri));
    const unique = candidates.filter((item) => item.uri && !existing.has(item.uri));
    if (!unique.length) { Alert.alert('No new images', 'There are no new attached images to save from this chat.'); return; }
    setLibraryImages((current) => [...unique.map((item, index) => ({ id: `${Date.now()}-${index}`, uri: item.uri, name: item.name, createdAt: Date.now(), folderId: libraryOpenFolderId })), ...current]);
    notify('library', 'Saved to Library', `${unique.length} image${unique.length === 1 ? '' : 's'} added`);
  };

  const saveTextToFavorites = async (text: string) => {
    const clean = text.trim();
    if (!clean) { Alert.alert('Nothing to save', 'Open a conversation with messages first.'); return; }
    const next = [{ id: Date.now().toString(), text: clean, createdAt: Date.now(), folderId: libraryOpenFolderId }, ...libraryFavorites];
    if (await persistSavedContent('libraryFavorites', next)) {
      setLibraryFavorites(next);
      notify('library', 'Saved to Favorites', clean.slice(0, 80));
      Alert.alert('Saved', 'Added to Library → Favorites.');
    }
  };

  const saveConversationToFavorites = async () => {
    setLibraryAddOpen(false);
    await saveTextToFavorites(messages.map((m: any) => `${m.role === 'user' ? 'You' : 'IK TECH AI'}: ${m.content || m.text || ''}`).filter(Boolean).join('\n\n'));
  };

  const createLibraryFolder = async () => {
    const name = newFolderName.trim();
    if (!name) { Alert.alert('Folder name', 'Enter a name for the folder first.'); return; }
    if (libraryFolders.some((folder) => folder.name.toLowerCase() === name.toLowerCase())) { Alert.alert('Already exists', 'A folder with that name already exists.'); return; }
    const next = [{ id: Date.now().toString(), name }, ...libraryFolders];
    if (await persistSavedContent('libraryFolders', next)) {
      setLibraryFolders(next);
      setNewFolderName('');
      setNewFolderModalOpen(false);
      setLibraryTab('Folders');
    }
  };



  const removeLibraryItem = async (item: LibraryItem) => {
    if (item.kind === 'image') setLibraryImages((current) => current.filter((entry) => entry.id !== item.id));
    else if (item.kind === 'file') {
      setLibraryFiles((current) => current.filter((entry) => entry.id !== item.id));
      removePersistedFile(item.uri);
    } else {
      const next = libraryFavorites.filter((entry) => entry.id !== item.id);
      if (await persistSavedContent('libraryFavorites', next)) setLibraryFavorites(next);
    }
  };


  const deleteLibraryItem = (item: LibraryItem) => {
    setLibraryActiveItem(null);
    setLibraryViewer(null);
    setImageViewerMenuOpen(false);
    setImageViewerUri(null);
    setImageViewerItem(null);
    afterModalClose(() => {
      Alert.alert(
        'Delete?',
        `Remove “${item.name}” from your Library?`,
        [
          { text: uiText.cancel, style: 'cancel' },
          { text: uiText.delete, style: 'destructive', onPress: () => { void removeLibraryItem(item); } },
        ],
      );
    });
  };

  const deleteLibraryFolder = (folder: { id: string; name: string }) => {
    Alert.alert(
      'Delete folder?',
      `Delete "${folder.name}"? Items inside will remain in your Library.`,
      [
        { text: uiText.cancel, style: 'cancel' },
        {
          text: uiText.delete,
          style: 'destructive',
          onPress: async () => {
            const previousFolders = libraryFolders;
            const nextFolders = libraryFolders.filter(
              (item) => item.id !== folder.id
            );

            // Remove the folder from the screen immediately.
            setLibraryFolders(nextFolders);

            if (libraryOpenFolderId === folder.id) {
              setLibraryOpenFolderId(null);
            }

            try {
              const saved = await persistSavedContent(
                'libraryFolders',
                nextFolders
              );

              if (!saved) {
                // Restore the folders if Firebase saving fails.
                setLibraryFolders(previousFolders);
                Alert.alert(
                  'Delete failed',
                  'Could not save the change. Check your internet connection and try again.'
                );
                return;
              }

              setLibraryImages((current) =>
                current.map((item) =>
                  item.folderId === folder.id
                    ? { ...item, folderId: null }
                    : item
                )
              );

              setLibraryFiles((current) =>
                current.map((item) =>
                  item.folderId === folder.id
                    ? { ...item, folderId: null }
                    : item
                )
              );

              const nextFavorites = libraryFavorites.map((item) =>
                item.folderId === folder.id
                  ? { ...item, folderId: null }
                  : item
              );

              if (nextFavorites.some(
                (item, index) => item !== libraryFavorites[index]
              )) {
                if (
                  await persistSavedContent(
                    'libraryFavorites',
                    nextFavorites
                  )
                ) {
                  setLibraryFavorites(nextFavorites);
                }
              }
            } catch (error) {
              console.error(
                '[IK TECH AI] Delete folder error:',
                error
              );
              Alert.alert(
                'Delete failed',
                'Please try again.'
              );
            }
          },
        },
      ]
    );
  };


  const toggleItemFavorite = async (item: LibraryItem) => {
    setLibraryActiveItem(null);
    if (item.kind === 'image') setLibraryImages((current) => current.map((entry) => (entry.id === item.id ? { ...entry, favorite: !entry.favorite } : entry)));
    else if (item.kind === 'file') setLibraryFiles((current) => current.map((entry) => (entry.id === item.id ? { ...entry, favorite: !entry.favorite } : entry)));
    else await removeLibraryItem(item);
  };

  const moveLibraryItem = async (item: LibraryItem, folderId: string | null) => {
    setLibraryMoveOpen(false);
    setLibraryActiveItem(null);
    if (item.kind === 'image') setLibraryImages((current) => current.map((entry) => (entry.id === item.id ? { ...entry, folderId } : entry)));
    else if (item.kind === 'file') setLibraryFiles((current) => current.map((entry) => (entry.id === item.id ? { ...entry, folderId } : entry)));
    else {
      const next = libraryFavorites.map((entry) => (entry.id === item.id ? { ...entry, folderId } : entry));
      if (await persistSavedContent('libraryFavorites', next)) setLibraryFavorites(next);
    }
  };

  const useLibraryItemInChat = async (item: LibraryItem) => {
    setLibraryActiveItem(null);
    if (item.kind === 'chat') { Alert.alert(item.name, (item.text || '').slice(0, 1500)); return; }
    if (item.kind === 'image' && item.uri) {
      setSelectedImage({ uri: item.uri, mimeType: item.mimeType || 'image/jpeg' });
      setLibraryVisible(false);
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    if (item.kind === 'file' && item.uri) {
      if (!TEXT_FILE_EXTENSIONS.includes(fileExtension(item.name))) {
        Alert.alert('Cannot read this file yet', 'IK TECH AI can read text and code files (txt, md, json, csv, js, ts, py, html…). Images can be attached to chat.');
        return;
      }
      try {
        const content = (await (await fetch(item.uri)).text()).slice(0, 12000);
        setDraft(`Here is my file “${item.name}”:\n\n\`\`\`\n${content}\n\`\`\`\n\n`);
        setLibraryVisible(false);
        requestAnimationFrame(() => inputRef.current?.focus());
      } catch (error) {
        Alert.alert('Could not open file', 'The file is no longer available on this device. Please add it again.');
      }
    }
  };

  const sourceFromItem = (item: LibraryItem): DownloadSource => (item.kind === 'chat'
    ? { name: `${item.name.replace(/[.\s]+$/, '')}.txt`, text: item.text || '', mimeType: 'text/plain' }
    : { name: item.name, uri: item.uri, mimeType: item.mimeType });

  const handleCopyText = async (text: string) => {
    try {
      if (ClipboardModule?.setStringAsync) await ClipboardModule.setStringAsync(text);
      else await Share.share({ message: text });
      Haptics.selectionAsync().catch(() => {});
      showToast('Copied to clipboard', 'copy-outline');
    } catch (_error) { /* ignore */ }
  };

  const downloadLibraryItem = async (item: LibraryItem) => {
    setLibraryActiveItem(null);
    try {
      setLibrarySaving(true);
      const result = await saveToDevice(sourceFromItem(item));
      if (result === 'saved') Alert.alert('Downloaded', 'Saved to your chosen folder.');
    } catch (error) {
      console.error('[IK TECH AI] Download error:', error);
      Alert.alert('Could not download', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setLibrarySaving(false);
    }
  };

  const downloadMany = async (items: LibraryItem[], folderName?: string) => {
    setLibraryMenuOpen(false);
    if (!items.length) { Alert.alert('Nothing to download', 'There are no items in this list yet.'); return; }
    try {
      setLibrarySaving(true);
      const count = await saveManyToDevice(items.map(sourceFromItem), folderName);
      if (count > 0 && Platform.OS === 'android') Alert.alert('Downloaded', `${count} item${count === 1 ? '' : 's'} saved to your chosen folder.`);
    } catch (error) {
      console.error('[IK TECH AI] Download all error:', error);
      Alert.alert('Could not download', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setLibrarySaving(false);
    }
  };

  const downloadFolder = (folder: { id: string; name: string }) => downloadMany(libraryItems.filter((item) => item.folderId === folder.id), folder.name);

  // Tapping an item opens it straight away (no “Open” button needed).
  const openLibraryItem = async (item: LibraryItem) => {
    if (item.kind === 'image' && item.uri) { setImageViewerItem(item); setImageViewerUri(item.uri); return; }
    if (item.kind === 'chat') { setLibraryViewer({ item, text: item.text || '' }); return; }
    if (!item.uri) return;
    const itemMime = (item.mimeType || '').toLowerCase();
    if (itemMime.startsWith('video') || itemMime.startsWith('audio') || (itemMime === 'application/pdf' && Platform.OS === 'web')) {
      setMediaViewer({ uri: item.uri, name: item.name, mimeType: itemMime });
      return;
    }
    if (TEXT_FILE_EXTENSIONS.includes(fileExtension(item.name))) {
      try {
        const text = (await (await fetch(item.uri)).text()).slice(0, 200000);
        setLibraryViewer({ item, text });
      } catch (_error) {
        Alert.alert('Could not open file', 'The file is no longer available on this phone. Please add it again.');
      }
      return;
    }
    try {
      if (Platform.OS === 'android' && IntentLauncherModule && FileSystemModule?.getContentUriAsync) {
        const contentUri = await FileSystemModule.getContentUriAsync(item.uri);
        await IntentLauncherModule.startActivityAsync('android.intent.action.VIEW', { data: contentUri, flags: 1, type: item.mimeType || '*/*' });
        return;
      }
      if (SharingModule && (await SharingModule.isAvailableAsync())) {
        await SharingModule.shareAsync(item.uri, { mimeType: item.mimeType, dialogTitle: item.name });
        return;
      }
      if (Platform.OS === 'ios') { await Share.share({ url: item.uri }); return; }
      Alert.alert('Cannot open this file type here', 'Tap ⋮ and choose Download to save it, then open it with another app.\n\nTo open files directly, install: npx expo install expo-intent-launcher expo-sharing');
    } catch (_error) {
      Alert.alert('Could not open file', 'No app on this phone can open this file type, or the file is no longer available. Try Download.');
    }
  };

  // Opens a file that was attached to a chat message (or is waiting in the message box).
  const openExternalFile = async (uri: string, name: string, mimeType?: string) => {
    try {
      if (Platform.OS === 'android' && IntentLauncherModule && FileSystemModule?.getContentUriAsync) {
        const contentUri = await FileSystemModule.getContentUriAsync(uri);
        await IntentLauncherModule.startActivityAsync('android.intent.action.VIEW', { data: contentUri, flags: 1, type: mimeType || '*/*' });
        return;
      }
      if (SharingModule && (await SharingModule.isAvailableAsync())) {
        await SharingModule.shareAsync(uri, { mimeType, dialogTitle: name });
        return;
      }
      if (Platform.OS === 'ios') { await Share.share({ url: uri }); return; }
      Alert.alert('Cannot open this file type here', 'Install: npx expo install expo-intent-launcher expo-sharing');
    } catch (_error) {
      Alert.alert('Could not open file', 'No app on this phone can open this file type, or the file is no longer available.');
    }
  };
  const openAttachment = async (rawAttachment: { uri?: string; name: string; mimeType: string; text?: string; fileKey?: string }) => {
    if (!rawAttachment) return;
    let attachment = rawAttachment;
    if (Platform.OS === 'web' && rawAttachment.fileKey) {
      const restored = await loadWebFileUrl(rawAttachment.fileKey);
      if (restored) attachment = { ...rawAttachment, uri: restored };
    }
    const mime = (attachment.mimeType || '').toLowerCase();
    const name = attachment.name || 'File';
    if (mime.startsWith('image/') && attachment.uri) { setImageViewerItem(null); setImageViewerUri(attachment.uri); return; }
    if (mime.startsWith('video') || mime.startsWith('audio') || (mime === 'application/pdf' && Platform.OS === 'web')) {
      if (!attachment.uri) { Alert.alert('File not available', 'This file is no longer on this phone. Please attach it again.'); return; }
      setMediaViewer({ uri: attachment.uri, name, mimeType: mime });
      return;
    }
    const pseudoItem: any = { key: `attachment-${name}`, kind: 'file', id: `attachment-${name}`, name, uri: attachment.uri || '', mimeType: mime, createdAt: Date.now() };
    if (attachment.text) { setLibraryViewer({ item: pseudoItem, text: attachment.text }); return; }
    if (!attachment.uri) { Alert.alert('File not available', 'This file is no longer on this phone. Please attach it again.'); return; }
    if (Platform.OS === 'web' && !TEXT_FILE_EXTENSIONS.includes(fileExtension(name))) {
      // Word and other files cannot be drawn inside a web page, so the browser saves/opens them with the right app.
      const page: any = (globalThis as any).document;
      const link = page.createElement('a');
      link.href = attachment.uri;
      link.download = name;
      page.body.appendChild(link);
      link.click();
      page.body.removeChild(link);
      return;
    }
    await openLibraryItem(pseudoItem);
  };

  // Save one part (or all parts) made by "split this file into N parts".
  const splitFileSource = (file: SplitFile): DownloadSource => (file.text !== undefined
    ? { name: file.name, mimeType: file.mimeType, text: file.text }
    : { name: file.name, mimeType: file.mimeType, uri: file.uri });

  const saveSplitFile = async (file: SplitFile, quiet = false) => {
    try {
      const result = await saveToDevice(splitFileSource(file));
      if (result === 'saved' && !quiet) showToast('File saved', 'download-outline');
    } catch (error) {
      console.error('[IK TECH AI] Save part error:', error);
      Alert.alert('Could not save file', error instanceof Error ? error.message : 'Please try again.');
    }
  };

  const saveSplitFiles = async (files: SplitFile[]) => {
    if (!files?.length) return;
    try {
      if (Platform.OS === 'web') {
        for (const file of files) {
          await saveSplitFile(file, true);
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        showToast(`${files.length} files saved`, 'download-outline');
        return;
      }
      const count = await saveManyToDevice(files.map(splitFileSource), 'IK TECH AI parts');
      if (count > 0) showToast(`${count} file${count === 1 ? '' : 's'} saved`, 'download-outline');
    } catch (error) {
      console.error('[IK TECH AI] Save all parts error:', error);
      Alert.alert('Could not save files', error instanceof Error ? error.message : 'Please try again.');
    }
  };

  // ── Full-screen image viewer (top bar: close, ⋮, download, Share · bottom tools: Edit, Markup, Crop, Remove) ──
  const closeImageViewer = () => { setImageViewerMenuOpen(false); setImageViewerUri(null); setImageViewerItem(null); };

  // Phone back button: go back ONE step (e.g. Settings -> Profile -> Chat) instead of jumping to the chat.
  const backPressRef = useRef<() => boolean>(() => false);
  backPressRef.current = () => {
    if (cropUri) { setCropUri(null); return true; }
    if (markupUri) { setMarkupUri(null); return true; }
    if (mediaViewer) { setMediaViewer(null); return true; }
    if (imageViewerUri) { closeImageViewer(); return true; }
    if (libraryViewer) { setLibraryViewer(null); return true; }
    if (voicePickerVisible) { setVoicePickerVisible(false); return true; }
    if (securityVisible) { setSecurityVisible(false); setSettingsVisible(true); return true; }
    if (voiceVisible) { Speech.stop().catch(() => {}); setVoiceVisible(false); setVoiceOpenSection(null); setSettingsVisible(true); return true; }
    if (notificationsVisible) { setNotificationsVisible(false); setSettingsVisible(true); return true; }
    if (storageVisible) { if (storageDetail) setStorageDetail(null); else { setStorageVisible(false); setSettingsVisible(true); } return true; }
    if (settingsVisible) { setSettingsVisible(false); setSettingsOpenSection(null); setProfileVisible(true); return true; }
    if (profileVisible) { setProfileVisible(false); setProfileEditing(false); return true; }
    if (premiumVisible) { setPremiumVisible(false); return true; }
    if (savedMemoriesVisible) { setSavedMemoriesVisible(false); return true; }
    if (memorySummaryVisible) { setMemorySummaryVisible(false); return true; }
    if (memoryVisible) { setMemoryVisible(false); return true; }
    if (libraryVisible) { if (libraryOpenFolderId) setLibraryOpenFolderId(null); else setLibraryVisible(false); return true; }
    if (imageVisible) { setImageVisible(false); return true; }
    if (projectVisible) { setProjectVisible(false); return true; }
    if (historyVisible) { setHistoryVisible(false); return true; }
    return false;
  };
  const anyOverlay = !!(cropUri || markupUri || mediaViewer || imageViewerUri || libraryViewer || voicePickerVisible || securityVisible || voiceVisible || notificationsVisible || storageVisible || settingsVisible || profileVisible || premiumVisible || savedMemoriesVisible || memorySummaryVisible || memoryVisible || libraryVisible || imageVisible || projectVisible || historyVisible);
  const overlayPushedRef = useRef(false);

  useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => backPressRef.current());
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const browser: any = globalThis as any;
    if (!browser.history) return;
    if (anyOverlay && !overlayPushedRef.current) {
      browser.history.pushState({ ikOverlay: true }, '');
      overlayPushedRef.current = true;
    } else if (!anyOverlay && overlayPushedRef.current) {
      overlayPushedRef.current = false;
      if (browser.history.state?.ikOverlay) browser.history.back();
    }
  }, [anyOverlay]);

  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const browser: any = globalThis as any;
    const onPopState = () => {
      if (!overlayPushedRef.current) return;
      overlayPushedRef.current = false;
      const handled = backPressRef.current();
      if (handled) {
        browser.history.pushState({ ikOverlay: true }, '');
        overlayPushedRef.current = true;
      }
    };
    browser.addEventListener('popstate', onPopState);
    return () => browser.removeEventListener('popstate', onPopState);
  }, []);
  const imageMimeOf = (uri: string) => (uri.startsWith('data:') ? uri.slice(5, uri.indexOf(';')) : 'image/jpeg');

  const downloadViewerImage = async () => {
    if (!imageViewerUri) return;
    try {
      const result = await saveToDevice({ name: imageViewerItem?.name || `IK-TECH-AI-${Date.now()}`, uri: imageViewerUri, mimeType: imageMimeOf(imageViewerUri) });
      if (result === 'saved') Alert.alert('Downloaded', 'Saved to your chosen folder.');
    } catch (error) {
      Alert.alert('Could not download', error instanceof Error ? error.message : 'Please try again.');
    }
  };

  const shareViewerImage = async () => {
    if (!imageViewerUri) return;
    try {
      if (Platform.OS === 'web') {
        const browser: any = globalThis as any;
        const blob = await (await browser.fetch(imageViewerUri)).blob();
        const ext = MIME_EXTENSION[blob.type] || 'jpg';
        const cleanName = (imageViewerItem?.name || 'IK-TECH-AI').replace(/[^\w\- ]+/g, '').trim() || 'IK-TECH-AI';
        const fileName = `${cleanName}.${ext}`;
        const file = new browser.File([blob], fileName, { type: blob.type || 'image/jpeg' });
        if (browser.navigator?.canShare && browser.navigator.canShare({ files: [file] })) {
          await browser.navigator.share({ files: [file], title: 'IK TECH AI' });
          return;
        }
        // This browser has no share sheet for files, so save the picture instead.
        const objectUrl = browser.URL.createObjectURL(blob);
        const link = browser.document.createElement('a');
        link.href = objectUrl;
        link.download = fileName;
        link.click();
        setTimeout(() => browser.URL.revokeObjectURL(objectUrl), 2000);
        return;
      }
      let shareUri = imageViewerUri;
      if (imageViewerUri.startsWith('data:') && FileSystemModule?.cacheDirectory) {
        const ext = MIME_EXTENSION[imageMimeOf(imageViewerUri)] || 'jpg';
        shareUri = `${FileSystemModule.cacheDirectory}share-${Date.now()}.${ext}`;
        await FileSystemModule.writeAsStringAsync(shareUri, imageViewerUri.slice(imageViewerUri.indexOf(',') + 1), { encoding: 'base64' });
      }
      if (SharingModule && (await SharingModule.isAvailableAsync()) && !shareUri.startsWith('data:')) {
        await SharingModule.shareAsync(shareUri, { mimeType: imageMimeOf(imageViewerUri) });
      } else if (Platform.OS === 'ios' && !shareUri.startsWith('data:')) {
        await Share.share({ url: shareUri });
      } else {
        Alert.alert('Sharing needs a package', 'Run this, then rebuild the app:\nnpx expo install expo-sharing expo-file-system');
      }
    } catch (error) {
      if ((error as any)?.name === 'AbortError') return; // the person closed the share sheet
      Alert.alert('Could not share', 'Please try again.');
    }
  };

  const favoriteViewerImage = () => {
    setImageViewerMenuOpen(false);
    if (!imageViewerUri || !requireSignIn()) return;
    if (imageViewerItem) {
      const target = imageViewerItem;
      setLibraryImages((current) => current.map((entry) => (entry.id === target.id ? { ...entry, favorite: !entry.favorite } : entry)));
      setImageViewerItem({ ...target, favorite: !target.favorite });
      return;
    }
    const existing = libraryImages.find((entry) => entry.uri === imageViewerUri);
    if (existing) {
      setLibraryImages((current) => current.map((entry) => (entry.id === existing.id ? { ...entry, favorite: true } : entry)));
      Alert.alert('Favorites', 'This image is now in your Favorites.');
      return;
    }
    setLibraryImages((current) => [{ id: `img-${Date.now()}`, uri: imageViewerUri, name: `Image ${new Date().toLocaleDateString()}`, createdAt: Date.now(), folderId: null, favorite: true }, ...current]);
    notify('library', 'Saved to Favorites', 'Image added to Library → Favorites');
    Alert.alert('Saved', 'Image added to Library → Favorites.');
  };

  const openViewerImageInChat = (draftText?: string) => {
    if (!imageViewerUri) return;
    setSelectedImage({ uri: imageViewerUri, mimeType: imageMimeOf(imageViewerUri) });
    if (draftText) setDraft(draftText);
    closeImageViewer();
    setLibraryVisible(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const viewerLearnMore = () => {
    setImageViewerMenuOpen(false);
    afterModalClose(() => Alert.alert('Image tools', 'Edit: send this image to the chat and tell IK TECH AI what to change.\nMarkup: draw on the image.\nCrop: cut the picture to the part you want.\nRemove: delete the image from your Library.\n\n⋮ → Add to Favorites keeps it under Library → Favorites. Open chat attaches it to a new message.'));
  };

  const markupViewerImage = () => {
    if (!imageViewerUri) return;
    if (!SvgModule) {
      Alert.alert('Markup needs a package', 'Add this package, then rebuild the app:\nnpx expo install react-native-svg');
      return;
    }
    setMarkupUri(imageViewerUri);
  };

  const saveMarkedImage = (dataUrl: string) => {
    setMarkupUri(null);
    setLibraryImages((current) => [{ id: `img-${Date.now()}`, uri: dataUrl, name: `${imageViewerItem?.name || 'Image'} (markup)`, createdAt: Date.now(), folderId: imageViewerItem?.folderId ?? null }, ...current]);
    setImageViewerItem(null);
    setImageViewerUri(dataUrl);
    notify('library', 'Saved to Library', 'Marked-up image added');
  };

  const cropViewerImage = () => {
    if (!imageViewerUri) return;
    setCropUri(imageViewerUri);
  };

  const saveCroppedImage = (dataUrl: string) => {
    setCropUri(null);
    setLibraryImages((current) => [{ id: `img-${Date.now()}`, uri: dataUrl, name: `${imageViewerItem?.name || 'Image'} (cropped)`, createdAt: Date.now(), folderId: imageViewerItem?.folderId ?? null }, ...current]);
    setImageViewerItem(null);
    setImageViewerUri(dataUrl);
    showToast('Cropped image saved to Library', 'crop-outline');
    notify('library', 'Saved to Library', 'Cropped image added');
  };

  const removeViewerImage = () => {
    if (imageViewerItem) { deleteLibraryItem(imageViewerItem); return; }
    Alert.alert('Not in Library', 'This image is not saved in your Library yet. Use ⋮ → Add to Favorites to save it first.');
  };

  const viewerTool = (icon: string, label: string, onPress: () => void) => (
    <Pressable key={label} onPress={onPress} style={{ alignItems: 'center', width: 78 }} accessibilityLabel={label}>
      <View style={{ width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2a2c' }}>
        <Ionicons name={icon as any} size={24} color="#ffffff" />
      </View>
      <Text style={{ color: '#ffffff', fontSize: 13, marginTop: 6 }}>{label}</Text>
    </Pressable>
  );

  const openProject = (project: { id: string; name: string; category: string }) => {
    handleNewChat();
    setProjectVisible(false);
    setDraft(`Let's work on my project: ${project.name} (category: ${project.category}). Help me continue from the beginning.`);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const deleteProject = (project: { id: string; name: string; category: string; createdAt: number }) => {
    const previous = libraryProjects;
    const next = previous.filter((item) => item.id !== project.id);
    setProjectToDelete(null);
    setLibraryProjects(next);
    persistSavedContent('libraryProjects', next).then((saved) => { if (!saved) setLibraryProjects(previous); });
  };

  const clearLibrary = () => {
    setLibraryMenuOpen(false);
    afterModalClose(() => Alert.alert('Clear Library?', 'All saved images, files and favorites will be removed. Folders are kept.', [
      { text: uiText.cancel, style: 'cancel' },
      { text: 'Clear', style: 'destructive', onPress: async () => {
        libraryFiles.forEach((file) => removePersistedFile(file.uri));
        setLibraryImages([]);
        setLibraryFiles([]);
        if (await persistSavedContent('libraryFavorites', [])) setLibraryFavorites([]);
      } },
    ]));
  };

  // ── Memory ──
  const memoryDirty = memoryNickname.trim() !== memorySavedProfile.nickname || memoryOccupation.trim() !== memorySavedProfile.occupation || memoryAbout.trim() !== memorySavedProfile.about;

  const saveMemoryProfile = async () => {
    const profile = { nickname: memoryNickname.trim(), occupation: memoryOccupation.trim(), about: memoryAbout.trim() };
    if (await persistSavedContent('memoryProfile', { enabled: memoryEnabled, ...profile })) {
      setMemorySavedProfile(profile);
      Keyboard.dismiss();
      notify('memory', 'Memory updated', 'IK TECH AI will use your details in future chats.');
    }
  };

  const toggleMemoryEnabled = async (value: boolean) => {
    setMemoryEnabled(value);
    await persistSavedContent('memoryProfile', { enabled: value, ...memorySavedProfile });
  };

  const generateMemorySummary = async (instruction?: string) => {
    if (memorySummaryBusy) return;
    if (!memoryEnabled) { Alert.alert('Memory is off', 'Turn on “Enable memory” first.'); return; }
    setMemorySummaryBusy(true);
    try {
      const digest = [...history].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12)
        .map((conversation) => `Chat “${conversation.title}”: ${(conversation.messages || []).filter((m) => m.role === 'user').slice(0, 6).map((m) => m.content).join(' | ')}`)
        .join('\n').slice(0, 7000);
      const facts = memoryItems.map((item) => item.text).join(' | ').slice(0, 3000);
      const country = COUNTRIES.find((item) => item.code === appCountry)?.name || '';
      const profileInfo = [`Name: ${profileFullName || 'unknown'}`, `Nickname: ${memorySavedProfile.nickname || 'unknown'}`, `Occupation: ${memorySavedProfile.occupation || 'unknown'}`, `About: ${memorySavedProfile.about || 'unknown'}`, `Country: ${country}`].join('\n');
      const task = instruction ? `The user asked: “${instruction}”. Update the summary accordingly (add, remove or correct facts as requested). If it is only a question, answer it briefly inside the Overview.` : 'Write a fresh summary.';
      const prompt = `You maintain a private “memory summary” about the user for an AI assistant called IK TECH AI.\n${task}\nWrite in ${appLanguage}. Use ONLY the information below; never invent facts. Format: sections, each starting with a line “## Title” followed by a short paragraph. Start with “## Overview”. End with “## Dive Deeper” followed by 2-3 lines starting with “- ” that are short follow-up prompts the user could ask. If there is very little information, say so briefly in the Overview.\nAfter the summary output a line exactly “===FACTS===” and then up to 5 new durable facts the user asked you to remember (one per line, may be empty).\n\nCurrent summary:\n${memorySummary?.text || '(none)'}\n\nProfile:\n${profileInfo}\n\nSaved memories:\n${facts || '(none)'}\n\nRecent chats (user messages):\n${digest || '(none)'}`;
      let output = '';
      await Promise.race([
        streamChat([{ id: generateMessageId(), role: 'user', content: prompt }], (chunk: string) => { output += chunk; }),
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error('The AI took too long to answer. Please try again.')), 60000)),
      ]);
      const [summaryPart, factsPart = ''] = output.split('===FACTS===');
      const text = summaryPart.trim();
      if (!text) throw new Error('Empty summary');
      const nextSummary = { text, updatedAt: Date.now() };
      setMemorySummary(nextSummary);
      await persistSavedContent('memorySummary', nextSummary);
      if (instruction) {
        const known = new Set(memoryItems.map((item) => item.text.trim().toLowerCase()));
        const newFacts = factsPart.split('\n').map((line) => line.replace(/^[-*•\s]+/, '').trim()).filter((line) => line && !known.has(line.toLowerCase())).slice(0, 5);
        if (newFacts.length) {
          const nextItems = [...newFacts.map((fact, index) => ({ id: `${Date.now()}-${index}`, text: fact })), ...memoryItems];
          if (await persistSavedContent('memoryItems', nextItems)) setMemoryItems(nextItems);
        }
      }
      notify('memory', 'Memory updated', 'Your memory summary was refreshed.');
    } catch (error) {
      console.error('[IK TECH AI] Memory summary error:', error);
      const detail = error instanceof Error ? error.message : '';
      Alert.alert('Could not update memory', detail.includes('5016') ? 'The AI model needs a one-time license agreement (error 5016). Send the prompt “agree” to the model once, then try again.' : (detail.slice(0, 200) || 'Check your internet connection and try again.'));
    } finally {
      setMemorySummaryBusy(false);
    }
  };

  const submitMemoryAsk = async () => {
    const text = memoryAskText.trim();
    if (!text) return;
    setMemoryAskText('');
    Keyboard.dismiss();
    await generateMemorySummary(text);
  };

  const deleteAndTurnOffMemory = () => {
    setMemoryMenuOpen(false);
    Alert.alert('Delete and turn off memory?', 'Your memory summary and saved memories will be deleted and memory will be turned off.', [
      { text: uiText.cancel, style: 'cancel' },
      { text: uiText.delete, style: 'destructive', onPress: async () => {
        setMemoryEnabled(false);
        setMemorySummary(null);
        setMemoryItems([]);
        setMemoryNickname(''); setMemoryOccupation(''); setMemoryAbout('');
        setMemorySavedProfile({ nickname: '', occupation: '', about: '' });
        await persistSavedContent('memoryItems', []);
        await persistSavedContent('memorySummary', null);
        await persistSavedContent('memoryProfile', { enabled: false, nickname: '', occupation: '', about: '' });
        setMemorySummaryVisible(false);
      } },
    ]);
  };

  const memorySections = useMemo(() => {
    const sections: { title: string; lines: string[] }[] = [];
    (memorySummary?.text || '').split('\n').forEach((line) => {
      const heading = line.match(/^#{1,3}\s+(.*)$/);
      if (heading) sections.push({ title: heading[1].trim(), lines: [] });
      else if (line.trim()) {
        if (!sections.length) sections.push({ title: '', lines: [] });
        sections[sections.length - 1].lines.push(line.trim());
      }
    });
    return sections;
  }, [memorySummary]);

  const memoryUpdatedLabel = () => {
    if (!memorySummary) return '';
    const minutes = Math.floor((Date.now() - memorySummary.updatedAt) / 60000);
    if (minutes < 1) return 'Updated just now';
    if (minutes < 60) return `Updated ${minutes} min ago`;
    if (minutes < 1440) return `Updated ${Math.floor(minutes / 60)} h ago`;
    return `Updated ${new Date(memorySummary.updatedAt).toLocaleDateString()}`;
  };

  // ── Notifications ──
  const handleToggleNotifications = async () => {
    if (notificationsEnabled && notifPermission === 'granted') {
      setNotificationsEnabled(false);
      try { await NotificationsModule?.cancelAllScheduledNotificationsAsync(); } catch (_error) { /* ignore */ }
      if (Platform.OS === 'web') void disableWebPush();
      return;
    }
    if (Platform.OS === 'web') {
      setNotifPermission('granted');
      setNotificationsEnabled(true);
      const browser: any = globalThis as any;
      if (browser.Notification?.permission === 'denied') {
        Alert.alert('Notifications are blocked', 'Allow notifications for this website in your browser settings (tap the lock icon next to the address), then turn this on again.');
        return;
      }
      await enableWebPush(true, true);
      return;
    }
    if (!NotificationsModule) {
      Alert.alert('Notifications unavailable', 'Install the notifications package first:\nnpx expo install expo-notifications');
      return;
    }
    try {
      let permission = await NotificationsModule.getPermissionsAsync();
      if (!(permission.granted || permission.status === 'granted')) permission = await NotificationsModule.requestPermissionsAsync();
      const granted = permission.granted || permission.status === 'granted';
      setNotifPermission(granted ? 'granted' : 'denied');
      if (!granted) {
        Alert.alert('Notifications are blocked', 'Allow notifications for IK TECH AI in your phone settings.', [
          { text: uiText.cancel, style: 'cancel' },
          { text: 'Open settings', onPress: () => { Linking.openSettings().catch(() => {}); } },
        ]);
        return;
      }
      setNotificationsEnabled(true);
    } catch (error) {
      console.warn('[IK TECH AI] Enable notifications error:', error);
    }
  };

  // ── Location ──
  const refreshLocation = useCallback(async (askPermission = false): Promise<PlaceInfo | null> => {
    try {
      if (Platform.OS === 'web') {
        const geolocation = (globalThis as any).navigator?.geolocation;
        if (!geolocation) return null;
        const position: any = await new Promise((resolve) => {
          geolocation.getCurrentPosition(resolve, () => resolve(null), { timeout: 10000, maximumAge: 300000 });
        });
        if (!position?.coords) return null;
        const { latitude, longitude } = position.coords;
        let address: any = {};
        try {
          const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&accept-language=en&lat=${latitude}&lon=${longitude}`);
          address = (await response.json())?.address || {};
        } catch (_error) { /* keep coordinates only */ }
        const place: PlaceInfo = {
          city: String(address.city || address.town || address.village || address.suburb || address.county || '').trim(),
          state: String(address.state || '').trim(),
          country: String(address.country || '').trim(),
          district: String(address.suburb || address.neighbourhood || address.county || '').trim(),
          street: String(address.road || '').trim(),
          latitude,
          longitude,
          updatedAt: Date.now(),
        };
        locationRef.current = place;
        setLocationInfo(place);
        return place;
      }
      if (!LocationModule) return null;
      let permission = await LocationModule.getForegroundPermissionsAsync();
      if (permission.status !== 'granted' && askPermission) permission = await LocationModule.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') return null;
      let position = await LocationModule.getLastKnownPositionAsync().catch(() => null);
      if (!position) {
        position = await Promise.race([
          LocationModule.getCurrentPositionAsync({ accuracy: LocationModule.Accuracy?.Balanced ?? 3 }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
        ]).catch(() => null);
      }
      if (!position?.coords) return null;
      const { latitude, longitude } = position.coords;
      const results = await LocationModule.reverseGeocodeAsync({ latitude, longitude }).catch(() => []);
      const place = placeFromGeocode(results?.[0], latitude, longitude);
      locationRef.current = place;
      setLocationInfo(place);
      return place;
    } catch (error) {
      console.warn('[IK TECH AI] Location error:', error);
      return null;
    }
  }, []);

  const handleToggleLocation = async () => {
    if (locationEnabled) {
      setLocationEnabled(false);
      locationRef.current = null;
      setLocationInfo(null);
      return;
    }
    if (Platform.OS !== 'web' && !LocationModule) {
      Alert.alert('Location unavailable', 'Install the location package first:\nnpx expo install expo-location');
      return;
    }
    const place = await refreshLocation(true);
    if (!place) {
      Alert.alert(
        appLanguage === 'Hausa' ? 'Ba a iya samun location ba' : 'Location is blocked',
        appLanguage === 'Hausa' ? 'Ka ba IK TECH AI izinin location a saitunan wayarka, sannan ka sake kunnawa.' : 'Allow location for IK TECH AI in your phone settings, then turn this on again.',
        [
          { text: uiText.cancel, style: 'cancel' },
          { text: 'Open settings', onPress: () => { Linking.openSettings().catch(() => {}); } },
        ],
      );
      return;
    }
    setLocationEnabled(true);
  };

  useEffect(() => {
    if (!settingsLoaded || !locationEnabled) return undefined;
    void refreshLocation(false);
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') void refreshLocation(false); });
    return () => { sub.remove(); };
  }, [settingsLoaded, locationEnabled, refreshLocation]);

  const toggleNotifCategory = (key: string) => setNotifPrefs((current) => ({ ...current, [key]: current[key] === false }));

  const sendTestNotification = async () => {
    if (!notificationsEnabled) { Alert.alert('Notifications are off', 'Turn on “Allow notifications” first.'); return; }
    if (Platform.OS === 'web' || !NotificationsModule) { showNoticeBanner('IK TECH AI', 'Notifications are working.'); return; }
    try {
      const permission = await NotificationsModule.getPermissionsAsync();
      if (!(permission.granted || permission.status === 'granted')) { Alert.alert('Notifications are blocked', 'Allow notifications in your phone settings.'); return; }
      await NotificationsModule.scheduleNotificationAsync({ content: { title: 'IK TECH AI', body: 'Notifications are working.' }, trigger: Platform.OS === 'android' ? ({ channelId: 'default' } as any) : null });
    } catch (error) {
      Alert.alert('Could not send notification', 'Please try again.');
    }
  };

  // ── Message actions (copy / like / dislike / read aloud / share / more) ──
  const handleCopyMessage = async (message: ChatMessage) => {
    try {
      if (ClipboardModule?.setStringAsync) await ClipboardModule.setStringAsync(message.content);
      else await Share.share({ message: message.content });
      Haptics.selectionAsync().catch(() => {});
      showToast('Copied to clipboard', 'copy-outline');
    } catch (_error) { /* ignore */ }
  };

  const saveFeedbackMap = (next: Record<string, 'like' | 'dislike'>) => {
    setMessageFeedback(next);
    AsyncStorage.setItem('ik-tech-ai:feedback:v1', JSON.stringify(next)).catch(() => {});
  };

  // Like: the Dislike button disappears. Dislike: a box opens to write why; the AI then corrects itself.
  const handleFeedback = (message: ChatMessage, type: 'like' | 'dislike') => {
    Haptics.selectionAsync().catch(() => {});
        // Once a choice is made it is locked: tapping again changes nothing.
    if (messageFeedback[message.id]) return;
    if (type === 'like') {
      saveFeedbackMap({ ...messageFeedback, [message.id]: 'like' });
      showToast('Thank you for feedback', 'thumbs-up');
      return;
    }
    setDislikeReason('');
    setDislikeTarget(message);
  };

  const submitDislike = () => {
    const target = dislikeTarget;
    if (!target) return;
    const reason = dislikeReason.trim();
    setDislikeTarget(null);
    setDislikeReason('');
    saveFeedbackMap({ ...messageFeedback, [target.id]: 'dislike' });
    AsyncStorage.getItem('ik-tech-ai:feedback-reasons:v1').then((raw) => {
      let saved: Record<string, string> = {};
      if (raw) { try { saved = JSON.parse(raw) || {}; } catch (_error) { saved = {}; } }
      saved[target.id] = reason;
      return AsyncStorage.setItem('ik-tech-ai:feedback-reasons:v1', JSON.stringify(saved));
    }).catch(() => {});
    const hausa = appLanguage === 'Hausa' || looksHausa(reason);
    Alert.alert(
      hausa ? 'Mun gode' : 'Thank you',
      hausa ? 'Mun ji ka, kuma za mu gyara wannan kuskuren.' : 'We are sorry about that. We will work on fixing this mistake.',
    );
    const snippet = String(target.content || '').replace(/\s+/g, ' ').slice(0, 160);
    const correction = hausa
      ? `Amsarka ta baya ba ta yi daidai ba${snippet ? ` ("${snippet}…")` : ''}.${reason ? ` Dalili: ${reason}.` : ''} Don Allah ka gane kuskuren, ka nemi afuwa a taƙaice, sannan ka gyara amsar.`
      : `Your previous answer was not right${snippet ? ` ("${snippet}…")` : ''}.${reason ? ` Reason: ${reason}.` : ''} Please understand the mistake, apologize briefly, and give a corrected answer.`;
    setTimeout(() => { void handleSend(correction); }, 450);
  };

  const handleSpeakMessage = (message: ChatMessage) => {
    Speech.stop().catch(() => {});
    if (speakingMessageId === message.id) { setSpeakingMessageId(null); showToast('Stopped reading', 'stop-circle-outline'); return; }
    setSpeakingMessageId(message.id);
    showToast('Reading aloud…', 'volume-medium-outline');
    Speech.speak(stripMarkdownForSpeech(message.content), {
      ...speakOptions(),
      onDone: () => setSpeakingMessageId(null),
      onStopped: () => setSpeakingMessageId(null),
      onError: () => setSpeakingMessageId(null),
    });
  };

  const handleShareMessage = (message: ChatMessage) => { Share.share({ message: message.content }).catch(() => {}); };

  const handleRegenerate = (message: ChatMessage) => {
    setMoreMenuMessage(null);
    if (isStreaming) return;
    const index = messages.findIndex((item) => item.id === message.id);
    const userMessage = index > 0 ? messages[index - 1] : null;
    const conversation = history.find((item) => item.id === activeChatId);
    if (!userMessage || userMessage.role !== 'user' || !conversation) return;
    const base = messages.slice(0, index - 1);
    const trimmed = { ...conversation, messages: base };
    setHistory((current) => [trimmed, ...current.filter((item) => item.id !== trimmed.id)]);
    setMessages(base);
    const image = userMessage.image ? (userMessage.image as any as SelectedImage) : undefined;
    if (image) setSelectedImage(image);
    setPendingRegenerate({ text: userMessage.content, image });
  };

  useEffect(() => {
    if (!pendingRegenerate || isStreaming) return;
    const job = pendingRegenerate;
    setPendingRegenerate(null);
    handleSend(job.text);
  }, [pendingRegenerate, isStreaming, handleSend]);

  // ── Storage ──
  const storageInfo = useMemo(() => {
    if (!storageVisible) return null;
    const chatItems = history.map((conversation) => ({ id: conversation.id, label: conversation.title || 'New Chat', bytes: JSON.stringify(conversation).length }));
    const imageItems = libraryImages.map((image) => ({ id: image.id, label: image.name, bytes: image.uri.length }));
    if (profileImage) imageItems.push({ id: 'profile-photo', label: 'Profile photo', bytes: profileImage.length });
    const fileItems = libraryFiles.map((file) => ({ id: file.id, label: file.name, bytes: file.size || 0 }));
    const dataItems = [
      { id: 'favorites', label: 'Saved conversations', bytes: JSON.stringify(libraryFavorites).length },
      { id: 'folders', label: 'Folders', bytes: JSON.stringify(libraryFolders).length },
      { id: 'projects', label: 'Projects', bytes: JSON.stringify(libraryProjects).length },
      { id: 'memory', label: 'Memory', bytes: JSON.stringify(memoryItems).length + (memorySummary?.text.length || 0) },
    ].filter((item) => item.bytes > 2);
    const categories = [
      { key: 'chats', label: uiText.conversations, icon: 'chatbubbles-outline', items: chatItems },
      { key: 'images', label: uiText.libImages, icon: 'image-outline', items: imageItems },
      { key: 'files', label: 'Files', icon: 'document-outline', items: fileItems },
      { key: 'data', label: `${uiText.library} & ${uiText.memory}`, icon: 'library-outline', items: dataItems },
    ].map((category) => {
      const items = [...category.items].sort((a, b) => b.bytes - a.bytes);
      return { ...category, items, bytes: items.reduce((sum, item) => sum + item.bytes, 0) };
    });
    return { categories, total: categories.reduce((sum, category) => sum + category.bytes, 0) };
  }, [storageVisible, history, libraryImages, libraryFiles, libraryFavorites, libraryFolders, libraryProjects, memoryItems, memorySummary, profileImage, uiText]);

  const deleteStorageItem = async (category: string, id: string) => {
    if (category === 'chats') await handleDeleteConversation(id);
    else if (category === 'images') { if (id !== 'profile-photo') setLibraryImages((current) => current.filter((item) => item.id !== id)); }
    else if (category === 'files') {
      removePersistedFile(libraryFiles.find((file) => file.id === id)?.uri);
      setLibraryFiles((current) => current.filter((item) => item.id !== id));
    }
    else if (category === 'data') {
      if (id === 'favorites' && await persistSavedContent('libraryFavorites', [])) setLibraryFavorites([]);
      if (id === 'folders' && await persistSavedContent('libraryFolders', [])) setLibraryFolders([]);
      if (id === 'projects' && await persistSavedContent('libraryProjects', [])) setLibraryProjects([]);
      if (id === 'memory') {
        if (await persistSavedContent('memoryItems', [])) setMemoryItems([]);
        setMemorySummary(null);
        await persistSavedContent('memorySummary', null);
      }
    }
  };

  const clearStorageCategory = (category: string, label: string) => {
    Alert.alert(`Clear ${label}?`, 'This cannot be undone.', [
      { text: uiText.cancel, style: 'cancel' },
      { text: 'Clear', style: 'destructive', onPress: async () => {
        const ids = storageInfo?.categories.find((item) => item.key === category)?.items.map((item) => item.id) || [];
        for (const id of ids) await deleteStorageItem(category, id);
      } },
    ]);
  };

  // Warn once when app storage passes 80 % of the allowance (category “Usage”).
  useEffect(() => {
    if (!notificationsEnabled || notifPrefs.usage === false) return;
    const timer = setTimeout(() => {
      try {
        const total = JSON.stringify(history).length + libraryImages.reduce((sum, item) => sum + item.uri.length, 0) + libraryFiles.reduce((sum, item) => sum + (item.size || 0), 0);
        const ratio = total / (STORAGE_LIMIT_MB * 1048576);
        if (ratio >= 0.8 && !usageNotifiedRef.current) {
          usageNotifiedRef.current = true;
          notify('usage', 'Storage almost full', `IK TECH AI is using ${formatBytes(total)} of ${STORAGE_LIMIT_MB} MB. Open Settings → Storage to free space.`);
        }
        if (ratio < 0.7) usageNotifiedRef.current = false;
      } catch (_error) { /* ignore */ }
    }, 4000);
    return () => clearTimeout(timer);
  }, [history, libraryImages, libraryFiles, notificationsEnabled, notifPrefs.usage, notify]);

          const handleGoogleSignIn = async () => {
            if (authBusy) return;
            setAuthError(null);
            setAuthNotice(null);
            setAuthBusy(true);
            try {
              if (Platform.OS === 'web') {
  const googleProvider = new GoogleAuthProvider();
  googleProvider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (popupError: any) {
    const popupCode = String(popupError?.code || '');
    if (popupCode === 'auth/popup-blocked' || popupCode === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, googleProvider);
      return;
    }
    throw popupError;
  }
} else {
  const GoogleSignin = GoogleSigninModule?.GoogleSignin;
  if (!GoogleSignin || !GOOGLE_WEB_CLIENT_ID) {
    setAuthError('Google sign-in is not set up yet. Please continue with email for now.');
    return;
  }
                GoogleSignin.configure({ webClientId: GOOGLE_WEB_CLIENT_ID });
                await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
                const result: any = await GoogleSignin.signIn();
                const idToken = result?.data?.idToken ?? result?.idToken;
                if (!idToken) return;
                await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
              }
            } catch (error: any) {
              const code = String(error?.code || '');
              if (code === 'SIGN_IN_CANCELLED' || code === '12501' || code === '-5' || code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
              setAuthError(error?.message || 'Google sign-in failed. Please try again.');
            } finally {
              setAuthBusy(false);
            }
          };

          const handleAppleSignIn = async () => {
            if (authBusy) return;
            setAuthError(null);
            setAuthNotice(null);
            if (Platform.OS === 'android') {
              setAuthNotice('Apple sign-in is for iPhone and iPad. Please use Google or email.');
              return;
            }
            setAuthBusy(true);
            try {
              if (Platform.OS === 'web') {
                const provider = new OAuthProvider('apple.com');
                provider.addScope('email');
                provider.addScope('name');
                await signInWithPopup(auth, provider);
              } else {
                const Apple = AppleAuthModule;
                if (!Apple || !(await Apple.isAvailableAsync())) {
                  setAuthError('Apple sign-in is not set up yet. Please continue with email for now.');
                  return;
                }
                const credential = await Apple.signInAsync({
                  requestedScopes: [Apple.AppleAuthenticationScope.FULL_NAME, Apple.AppleAuthenticationScope.EMAIL],
                });
                if (!credential?.identityToken) throw new Error('Apple did not return an identity token.');
                const provider = new OAuthProvider('apple.com');
                await signInWithCredential(auth, provider.credential({ idToken: credential.identityToken }));
              }
            } catch (error: any) {
              const code = String(error?.code || '');
              if (code === 'ERR_REQUEST_CANCELED' || code === 'ERR_CANCELED' || code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
              setAuthError(error?.message || 'Apple sign-in failed. Please try again.');
            } finally {
              setAuthBusy(false);
            }
          };

          if (authLoading || (!iconFontsLoaded && !iconFontsError)) {

          return (
          <SafeAreaView style={styles.safeArea}>
            <View style={styles.authScreen}>
              <View style={styles.logoCircle}>
                <Text style={styles.logoText}>IK</Text>
              </View>

              <Text style={styles.authTitle}>
                IK TECH AI
              </Text>

              <Text style={styles.authSubtitle}>
                Loading...
              </Text>
            </View>
          </SafeAreaView>
          );
          }

                           if (profileVisible) {
                             return (

                               <SafeAreaView style={styles.safeArea}>
                                 <ScrollView
                                   style={{ flex: 1 }}
                                   contentContainerStyle={{ flexGrow: 1, paddingBottom: 40 }}
                                   showsVerticalScrollIndicator
                                   keyboardShouldPersistTaps="handled"
                                 >
                                   <View style={styles.profileScreen}>
                                   <View style={styles.profileTopBar}>
                                     <Pressable
                                       onPress={() => {
                                         setProfileVisible(false);
                                         setProfileEditing(false);
                                       }}
                                       style={styles.profileBackButton}
                                     >
                                       <Ionicons name="arrow-back" size={22} color={isLightTheme ? '#142033' : '#dcecff'} />
                                     </Pressable>

                                     <Text style={[styles.profileTopTitle, { color: primaryText }]}>{uiText.profile}</Text>

                                     <View style={styles.profileTopSpacer} />
                                   </View>

                                   <View style={styles.profileContent}>

                                     <Pressable
                                       onPress={() => {
                                         if (profileEditing) {
                                           handlePickProfileImage();
                                         }
                                       }}
                                       style={styles.profileLargeImage}
                                     >
                                       {profileImage ? (
                                         <Image
                                           source={{ uri: profileImage }}
                                           style={styles.profileLargeImageActual}
                                         />
                                       ) : (
                                         <Text style={styles.profileInitialsLarge}>
                                           {(
                                             profileFullName
                                               .trim()
                                               .split(/\s+/)
                                               .slice(0, 2)
                                               .map((part) =>
                                                 part.charAt(0).toUpperCase(),
                                               )
                                               .join('') ||
                                             'IK'
                                           )}
                                         </Text>
                                       )}

                                       {profileEditing ? (
                                         <View style={styles.profileEditBadge}>
                                           <Ionicons name="pencil" size={15} color="#f0f7ff" />
                                         </View>
                                       ) : null}
                                     </Pressable>

                                     <Text style={styles.profileName}>
                                       {profileFullName.trim() ||
                                         'Your Name'}
                                     </Text>

                                     <View style={styles.profileInfoBox}>
                                       <Text style={styles.profileInfoLabel}>{uiText.email}</Text>

                                       <Text style={styles.profileInfoValue}>
                                         {user?.email || '...'}
                                       </Text>
                                     </View>

                                     <View style={styles.profileInfoBox}>
                                       <Text style={styles.profileInfoLabel}>{uiText.dateOfBirth}</Text>

                                       <Text style={styles.profileInfoValue}>
                                         {profileDob || '...'}
                                       </Text>
                                     </View>

                                     <View style={styles.profileInfoBox}>
                                       <Text style={styles.profileInfoLabel}>Bio</Text>

                                       <Text style={styles.profileInfoValue}>
                                         {profileBio.trim() || 'Tell IK TECH AI about yourself…'}
                                       </Text>
                                     </View>

                                     {profileEditing ? (
                                       <>
                                         <TextInput
                                           value={profileFullName}
                                           onChangeText={setProfileFullName}
                                           placeholder="Full name"
                                           placeholderTextColor="#718096"
                                           style={styles.authInput}
                                         />

                                         <TextInput
                                           value={profileDob}
                                           onChangeText={setProfileDob}
                                           placeholder="Date of birth"
                                           placeholderTextColor="#718096"
                                           style={styles.authInput}
                                         />

                                         <TextInput
                                           value={profileBio}
                                           onChangeText={(value) => setProfileBio(value.slice(0, 300))}
                                           placeholder="Bio (who you are, what you do, what you like…)"
                                           placeholderTextColor="#718096"
                                           multiline
                                           maxLength={300}
                                           style={[styles.authInput, { minHeight: 92, paddingTop: 14, textAlignVertical: 'top' }]}
                                         />
                                         <Text style={{ alignSelf: 'flex-end', color: secondaryText, fontSize: 12, marginTop: -6, marginBottom: 12 }}>
                                           {profileBio.length}/300 · IK TECH AI uses your bio to know you better
                                         </Text>

                                         <Pressable
                                           onPress={handleSaveProfile}
                                           style={styles.authButton}
                                         >
                                           <Text style={styles.authButtonText}>{uiText.saveProfile}</Text>
                                         </Pressable>
                                       </>
                                     ) : (
                                       <Pressable
                                         onPress={() => {
                                           setAuthError(null);
                                           setProfileEditing(true);
                                         }}
                                         style={styles.profileActionButton}
                                       >
                                         <Text style={styles.profileActionText}>
                                           <Ionicons name="pencil" size={14} color="#f0f7ff" /> {uiText.editProfile}
                                         </Text>
                                       </Pressable>
                                     )}

                                     <Pressable
                                       onPress={() => {
                                         setSettingsVisible(true);
                                         setProfileVisible(false);
                                       }}
                                       style={styles.profileMenuButton}
                                     >
                                       <Ionicons name="settings-outline" size={20} color={tc('#f0f7ff')} style={styles.profileMenuIcon} />

                                       <Text style={styles.profileMenuText}>
                                         {uiText.settings}
                                       </Text>

                                       <Ionicons name="chevron-forward" size={20} color={tc('#7892ad')} />
                                     </Pressable>

                                     <Pressable
                                       onPress={() => {
                                         setSecurityVisible(true);
                                         setProfileVisible(false);
                                       }}
                                       style={styles.profileMenuButton}
                                     >
                                       <Ionicons name="lock-closed-outline" size={20} color={tc('#f0f7ff')} style={styles.profileMenuIcon} />

                                       <Text style={styles.profileMenuText}>
                                         {uiText.security}
                                       </Text>

                                       <Ionicons name="chevron-forward" size={20} color={tc('#7892ad')} />
                                     </Pressable>

                                   </View>
                                 </View>
                                 </ScrollView></SafeAreaView>
                             );
                           }

  if (notificationsVisible) {
    const masterOn = notificationsEnabled && notifPermission === 'granted';
    return (
      <SafeAreaView style={[styles.safeArea, { backgroundColor: pageBg }]}>
        <View style={[styles.profileScreen, { backgroundColor: pageBg }]}>
          <View style={[styles.profileTopBar, { backgroundColor: isLightTheme ? '#eaf0f8' : '#07111f', borderBottomColor: isLightTheme ? '#d3deeb' : '#142337' }]}>
            <Pressable onPress={() => { setNotificationsVisible(false); setSettingsVisible(true); }} style={[styles.profileBackButton, { backgroundColor: isLightTheme ? '#dce7f4' : '#0d1b2d' }]}>
              <Ionicons name="arrow-back" size={22} color={primaryText} />
            </Pressable>
            <Text style={[styles.profileTopTitle, { color: primaryText }]}>{uiText.notifications}</Text>
            <View style={styles.profileTopSpacer} />
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 18, paddingBottom: 36 }}>
            {!NotificationsModule ? (
              <View style={{ backgroundColor: rowBg, borderRadius: 14, padding: 14, marginBottom: 14 }}>
                <Text style={{ color: primaryText, fontSize: 13, lineHeight: 19 }}>Notifications need the expo-notifications package. Run: npx expo install expo-notifications</Text>
              </View>
            ) : null}
            {notifPermission === 'denied' ? (
              <View style={{ backgroundColor: rowBg, borderRadius: 14, padding: 14, marginBottom: 14 }}>
                <Text style={{ color: primaryText, fontSize: 13, lineHeight: 19, marginBottom: 10 }}>Notifications are blocked for this app. Open phone settings to allow them.</Text>
                <Pressable onPress={() => { Linking.openSettings().catch(() => {}); }} style={{ alignSelf: 'flex-start', backgroundColor: accentColor, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8 }}>
                  <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 13 }}>Open settings</Text>
                </Pressable>
              </View>
            ) : null}
            <Pressable onPress={handleToggleNotifications} style={{ minHeight: 56, borderRadius: 14, paddingHorizontal: 15, marginBottom: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: rowBg }}>
              <Text style={{ color: primaryText, fontSize: 15, fontWeight: '700' }}>Allow notifications</Text>
              <Switch value={masterOn} onValueChange={handleToggleNotifications} trackColor={{ false: isLightTheme ? '#c9d1dc' : '#2a3c52', true: accentColor }} thumbColor="#ffffff" />
            </Pressable>
            {NOTIFICATION_CATEGORIES.map((category) => {
              const on = notifPrefs[category.key] !== false;
              return (
                <Pressable key={category.key} disabled={!masterOn} onPress={() => toggleNotifCategory(category.key)} style={{ minHeight: 52, borderRadius: 12, paddingHorizontal: 15, marginBottom: 3, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: rowBg, opacity: masterOn ? 1 : 0.5 }}>
                  <View style={{ flex: 1, paddingRight: 12 }}>
                    <Text style={{ color: primaryText, fontSize: 15 }}>{category.label}</Text>
                    <Text style={{ color: secondaryText, fontSize: 11, marginTop: 2 }}>{category.hint}</Text>
                  </View>
                  <Text style={{ color: on && masterOn ? accentColor : secondaryText, fontSize: 14, fontWeight: '700' }}>{on ? uiText.on : uiText.off}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </SafeAreaView>
    );
  }

  if (voicePickerVisible) {
    const currentLanguage = LANGUAGES.find((item) => item.name === appLanguage) || LANGUAGES[0];
    const effectiveLanguage = (voiceLanguage ? LANGUAGES.find((item) => item.name === voiceLanguage) : null) || currentLanguage;
    const prefix = effectiveLanguage.speech.split('-')[0].toLowerCase();
    const groups: Record<string, { identifier: string; name: string; language: string }[]> = {};
    availableVoices.forEach((item) => {
      const label = voiceGroupLabel(item.language);
      (groups[label] = groups[label] || []).push(item);
    });
    const groupNames = Object.keys(groups).sort((first, second) => {
      const firstMatch = groups[first].some((item) => item.language.toLowerCase().replace('_', '-').startsWith(prefix)) ? 0 : 1;
      const secondMatch = groups[second].some((item) => item.language.toLowerCase().replace('_', '-').startsWith(prefix)) ? 0 : 1;
      return firstMatch - secondMatch || first.localeCompare(second);
    });
    const sample = effectiveLanguage.name === 'Hausa' ? 'Sannu, ni ce IK TECH AI. Ina farin cikin taimaka maka.' : 'Hello, I am IK TECH AI. Nice to meet you.';
    const pick = (identifier: string) => {
      setVoiceId(identifier);
      Speech.stop().catch(() => {});
      const chosen = availableVoices.find((item) => item.identifier === identifier);
      Speech.speak(sample, { language: chosen?.language || effectiveLanguage.speech, ...(identifier ? { voice: identifier } : {}), rate: speechRate, pitch: 1.0 });
    };
    const checkIcon = <Ionicons name="checkmark" size={22} color={isLightTheme ? '#555555' : accentColor} />;
    const card = { backgroundColor: rowBg, borderRadius: 20, overflow: 'hidden', marginBottom: 22 } as const;
    const line = { minHeight: 54, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center' } as const;
    return (
      <SafeAreaView style={[styles.safeArea, { backgroundColor: pageBg }]}>
        <View style={[styles.profileScreen, { backgroundColor: pageBg }]}>
          <View style={[styles.profileTopBar, { backgroundColor: pageBg, borderBottomColor: 'transparent' }]}>
            <Pressable onPress={() => { Speech.stop().catch(() => {}); setVoicePickerVisible(false); }} style={[styles.profileBackButton, { backgroundColor: isLightTheme ? '#ffffff' : '#0d1b2d' }]} accessibilityLabel="Back">
              <Ionicons name="arrow-back" size={22} color={primaryText} />
            </Pressable>
            <Text style={[styles.profileTopTitle, { color: primaryText }]}>Choose a voice</Text>
            <View style={styles.profileTopSpacer} />
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 10, paddingBottom: 50 }}>
            <View style={card}>
              <Pressable onPress={() => pick('')} style={line}>
                <Text style={{ color: primaryText, fontSize: 17, flex: 1, fontWeight: !voiceId ? '800' : '500' }}>Default voice</Text>
                {!voiceId ? checkIcon : null}
              </Pressable>
            </View>
            {groupNames.length === 0 ? (
              <View style={{ paddingVertical: 10 }}>
                <Text style={{ color: secondaryText, fontSize: 14, lineHeight: 20, marginBottom: 14 }}>No voices were found on this device or browser yet. Some browsers load them slowly, so tap Refresh. On a phone, install a voice in Settings → Text-to-speech.</Text>
                <Pressable onPress={loadVoices} style={{ height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: accentColor }}>
                  <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '800' }}>Refresh voices</Text>
                </Pressable>
              </View>
            ) : null}
            {groupNames.map((groupName) => (
              <View key={groupName}>
                <Text style={{ color: secondaryText, fontSize: 16, marginBottom: 8, marginLeft: 6 }}>{groupName}</Text>
                <View style={card}>
                  {groups[groupName].map((item, index) => (
                    <Pressable key={item.identifier} onPress={() => pick(item.identifier)} style={[line, index > 0 ? { borderTopWidth: 1, borderTopColor: hairline } : null]}>
                      <Text style={{ color: primaryText, fontSize: 17, flex: 1, fontWeight: voiceId === item.identifier ? '800' : '500' }} numberOfLines={1}>{item.name}</Text>
                      {voiceId === item.identifier ? checkIcon : null}
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}
          </ScrollView>
        </View>
      </SafeAreaView>
    );
  }

  if (voiceVisible) {
    const currentLanguage = LANGUAGES.find((item) => item.name === appLanguage) || LANGUAGES[0];
    const effectiveLanguage = (voiceLanguage ? LANGUAGES.find((item) => item.name === voiceLanguage) : null) || currentLanguage;
    const langPrefix = effectiveLanguage.speech.split('-')[0].toLowerCase();
    const matching = availableVoices.filter((item) => item.language.toLowerCase().replace('_', '-').startsWith(langPrefix));
    const others = availableVoices.filter((item) => !matching.includes(item));
    const selectedVoice = voiceId ? availableVoices.find((item) => item.identifier === voiceId) : undefined;
    const sample = effectiveLanguage.name === 'Hausa' ? 'Sannu, ni ce IK TECH AI. Ina farin cikin taimaka maka.' : 'Hello, I am IK TECH AI. Nice to meet you.';
    const previewVoice = (identifier: string, rate = speechRate) => {
      Speech.stop().catch(() => {});
      const chosen = availableVoices.find((item) => item.identifier === identifier);
      Speech.speak(sample, { language: chosen?.language || effectiveLanguage.speech, ...(identifier ? { voice: identifier } : {}), rate, pitch: 1.0 });
    };
    const speedLabel = speechRate <= 0.65 ? 'Slow' : speechRate >= 1.0 ? 'Fast' : 'Normal';
    const toggle = (section: 'model' | 'voice' | 'language' | 'speed') => setVoiceOpenSection((current) => (current === section ? null : section));
    const row = (icon: string, label: string, value: string, section: 'model' | 'voice' | 'language' | 'speed') => (
      <Pressable onPress={() => toggle(section)} style={{ minHeight: 58, paddingHorizontal: 16, marginBottom: voiceOpenSection === section ? 0 : 10, flexDirection: 'row', alignItems: 'center', backgroundColor: rowBg, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomLeftRadius: voiceOpenSection === section ? 0 : 18, borderBottomRightRadius: voiceOpenSection === section ? 0 : 18 }}>
        <Ionicons name={icon as any} size={22} color={primaryText} style={{ marginRight: 14 }} />
        <Text style={{ color: primaryText, fontSize: 16, fontWeight: '600', flex: 1 }}>{label}</Text>
        <Text style={{ color: secondaryText, fontSize: 15, maxWidth: '50%', marginRight: 6 }} numberOfLines={1}>{value}</Text>
        <Ionicons name={voiceOpenSection === section ? 'chevron-up' : 'chevron-down'} size={18} color={secondaryText} />
      </Pressable>
    );
    const menuStyle = { backgroundColor: panelBg, borderWidth: 1, borderColor: hairline, borderTopWidth: 0, borderBottomLeftRadius: 18, borderBottomRightRadius: 18, marginBottom: 10, overflow: 'hidden' } as const;
    const optStyle = { minHeight: 50, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderTopColor: hairline } as const;
    const check = <Ionicons name="checkmark" size={21} color={accentColor} />;
    const voiceRow = (item: { identifier: string; name: string; language: string }) => (
      <Pressable key={item.identifier} onPress={() => { setVoiceId(item.identifier); previewVoice(item.identifier); }} style={optStyle}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: primaryText, fontSize: 16, fontWeight: voiceId === item.identifier ? '800' : '500' }} numberOfLines={1}>{item.name}</Text>
          <Text style={{ color: secondaryText, fontSize: 12 }}>{item.language}</Text>
        </View>
        {voiceId === item.identifier ? check : null}
      </Pressable>
    );
    return (
      <SafeAreaView style={[styles.safeArea, { backgroundColor: pageBg }]}>
        <View style={[styles.profileScreen, { backgroundColor: pageBg }]}>
          <View style={[styles.profileTopBar, { backgroundColor: pageBg, borderBottomColor: 'transparent' }]}>
            <Pressable onPress={() => { Speech.stop().catch(() => {}); setVoiceVisible(false); setVoiceOpenSection(null); setSettingsVisible(true); }} style={[styles.profileBackButton, { backgroundColor: isLightTheme ? '#ffffff' : '#0d1b2d' }]} accessibilityLabel="Back">
              <Ionicons name="arrow-back" size={22} color={primaryText} />
            </Pressable>
            <Text style={[styles.profileTopTitle, { color: primaryText }]}>Voice</Text>
            <View style={styles.profileTopSpacer} />
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
            {row('apps-outline', 'Model', VOICE_MODELS.find((item) => item.key === voiceModel)?.label || 'Standard', 'model')}
            {voiceOpenSection === 'model' ? (
              <View style={menuStyle}>
                {VOICE_MODELS.map((item) => (
                  <Pressable key={item.key} onPress={() => { setVoiceModel(item.key); setVoiceOpenSection(null); }} style={optStyle}>
                    <View style={{ flex: 1, paddingVertical: 6 }}>
                      <Text style={{ color: primaryText, fontSize: 16, fontWeight: voiceModel === item.key ? '800' : '500' }}>{item.label}</Text>
                      <Text style={{ color: secondaryText, fontSize: 12, marginTop: 2 }}>{item.desc}</Text>
                    </View>
                    {voiceModel === item.key ? check : null}
                  </Pressable>
                ))}
              </View>
            ) : null}

            <Pressable onPress={() => { setVoiceOpenSection(null); setVoicePickerVisible(true); }} style={{ minHeight: 58, paddingHorizontal: 16, marginBottom: 10, flexDirection: 'row', alignItems: 'center', backgroundColor: rowBg, borderRadius: 18 }}>
              <Ionicons name="pulse-outline" size={22} color={primaryText} style={{ marginRight: 14 }} />
              <Text style={{ color: primaryText, fontSize: 16, fontWeight: '600', flex: 1 }}>Voice</Text>
              <Text style={{ color: secondaryText, fontSize: 15, maxWidth: '50%', marginRight: 6 }} numberOfLines={1}>{selectedVoice?.name || 'Default'}</Text>
              <Ionicons name="chevron-forward" size={18} color={secondaryText} />
            </Pressable>

            {row('globe-outline', 'Language', voiceLanguage ? effectiveLanguage.native : 'Auto-detect', 'language')}
            {voiceOpenSection === 'language' ? (
              <View style={[menuStyle, { maxHeight: 380 }]}>
                <ScrollView nestedScrollEnabled showsVerticalScrollIndicator>
                  <Pressable onPress={() => { setVoiceLanguage(''); setVoiceOpenSection(null); }} style={optStyle}>
                    <Text style={{ color: primaryText, fontSize: 16, flex: 1, fontWeight: !voiceLanguage ? '800' : '500' }}>Auto-detect</Text>
                    {!voiceLanguage ? check : null}
                  </Pressable>
                  {LANGUAGES.map((item) => (
                    <Pressable key={item.name} onPress={() => { setVoiceLanguage(item.name); setVoiceOpenSection(null); }} style={optStyle}>
                      <Text style={{ color: primaryText, fontSize: 16, flex: 1, fontWeight: voiceLanguage === item.name ? '800' : '500' }}>{item.native}</Text>
                      {voiceLanguage === item.name ? check : null}
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ) : null}

            {row('speedometer-outline', 'Speaking speed', speedLabel, 'speed')}
            {voiceOpenSection === 'speed' ? (
              <View style={menuStyle}>
                {([{ label: 'Slow', value: 0.65 }, { label: 'Normal', value: 0.8 }, { label: 'Fast', value: 1.0 }] as const).map((item) => (
                  <Pressable key={item.label} onPress={() => { setSpeechRate(item.value); previewVoice(voiceId, item.value); setVoiceOpenSection(null); }} style={optStyle}>
                    <Text style={{ color: primaryText, fontSize: 16, flex: 1, fontWeight: speedLabel === item.label ? '800' : '500' }}>{item.label}</Text>
                    {speedLabel === item.label ? check : null}
                  </Pressable>
                ))}
              </View>
            ) : null}

            <Pressable onPress={() => previewVoice(voiceId)} style={{ minHeight: 52, marginTop: 8, borderRadius: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: accentColor }}>
              <Ionicons name="play" size={20} color="#ffffff" style={{ marginRight: 8 }} />
              <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '800' }}>Play sample</Text>
            </Pressable>
          </ScrollView>
        </View>
      </SafeAreaView>
    );
  }

  if (settingsVisible) {
    const currentLanguage = LANGUAGES.find((item) => item.name === appLanguage) || LANGUAGES[0];
    const currentCountry = COUNTRIES.find((item) => item.code === appCountry) || COUNTRIES.find((item) => item.code === 'NG')!;
    const currentAccent = ACCENT_COLORS.find((item) => item.value === accentColor);
    const appearanceLabel = appearanceMode === 'system' ? uiText.systemDefault : appearanceMode === 'light' ? uiText.light : uiText.dark;
    const countryQuery = countrySearch.trim().toLowerCase();
    const shownCountries = countryQuery ? COUNTRIES.filter((item) => item.name.toLowerCase().includes(countryQuery)) : COUNTRIES;
    const toggleSection = (section: 'appearance' | 'accent' | 'language' | 'country' | 'voice') => setSettingsOpenSection((current) => (current === section ? null : section));
    const settingsRow = (icon: string, label: string, right: React.ReactNode, onPress: () => void, chevron: 'down' | 'up' | 'forward', expanded = false) => (
      <Pressable onPress={onPress} style={{ minHeight: 56, paddingHorizontal: 15, marginBottom: expanded ? 0 : 8, flexDirection: 'row', alignItems: 'center', backgroundColor: rowBg, borderTopLeftRadius: 14, borderTopRightRadius: 14, borderBottomLeftRadius: expanded ? 0 : 14, borderBottomRightRadius: expanded ? 0 : 14 }}>
        <Ionicons name={icon as any} size={21} color={accentColor} style={{ marginRight: 12 }} />
        <Text style={{ color: primaryText, fontSize: 15, fontWeight: '600', flex: 1 }}>{label}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '50%', marginRight: 6 }}>{right}</View>
        <Ionicons name={chevron === 'forward' ? 'chevron-forward' : chevron === 'up' ? 'chevron-up' : 'chevron-down'} size={18} color={secondaryText} />
      </Pressable>
    );
    const dropdownStyle = { backgroundColor: panelBg, borderWidth: 1, borderColor: hairline, borderTopWidth: 0, borderBottomLeftRadius: 14, borderBottomRightRadius: 14, marginBottom: 8, overflow: 'hidden' } as const;
    const optionStyle = { minHeight: 48, paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderTopColor: hairline } as const;
    const valueText = (text: string) => <Text style={{ color: secondaryText, fontSize: 14 }} numberOfLines={1}>{text}</Text>;
    return (
      <SafeAreaView style={[styles.safeArea, { backgroundColor: pageBg }]}>
        <View style={[styles.profileScreen, { backgroundColor: pageBg }]}>
          <View style={[styles.profileTopBar, { backgroundColor: isLightTheme ? '#eaf0f8' : '#07111f', borderBottomColor: isLightTheme ? '#d3deeb' : '#142337' }]}>
            <Pressable onPress={() => { setSettingsVisible(false); setSettingsOpenSection(null); setProfileVisible(true); }} style={[styles.profileBackButton, { backgroundColor: isLightTheme ? '#dce7f4' : '#0d1b2d' }]}>
              <Ionicons name="arrow-back" size={22} color={primaryText} />
            </Pressable>
            <Text style={[styles.profileTopTitle, { color: primaryText }]}>{uiText.settings}</Text>
            <View style={styles.profileTopSpacer} />
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 18, paddingBottom: 36 }} keyboardShouldPersistTaps="handled">
            {settingsRow('contrast-outline', uiText.appearance, valueText(appearanceLabel), () => toggleSection('appearance'), settingsOpenSection === 'appearance' ? 'up' : 'down', settingsOpenSection === 'appearance')}
            {settingsOpenSection === 'appearance' ? (
              <View style={dropdownStyle}>
                {([{ value: 'system', label: uiText.systemDefault }, { value: 'light', label: uiText.light }, { value: 'dark', label: uiText.dark }] as const).map((item) => (
                  <Pressable key={item.value} onPress={() => { setAppearanceMode(item.value); setSettingsOpenSection(null); }} style={optionStyle}>
                    <Text style={{ color: primaryText, fontSize: 15, flex: 1, fontWeight: appearanceMode === item.value ? '800' : '500' }}>{item.label}</Text>
                    {appearanceMode === item.value ? <Ionicons name="checkmark" size={20} color={accentColor} /> : null}
                  </Pressable>
                ))}
              </View>
            ) : null}

            {settingsRow('color-palette-outline', uiText.accent, <>{<View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: accentColor }} />}{valueText(currentAccent?.name || accentColor)}</>, () => toggleSection('accent'), settingsOpenSection === 'accent' ? 'up' : 'down', settingsOpenSection === 'accent')}
            {settingsOpenSection === 'accent' ? (
              <View style={dropdownStyle}>
                {ACCENT_COLORS.map((item) => (
                  <Pressable key={item.value} accessibilityLabel={`${item.name} accent color`} onPress={() => { setAccentColor(item.value); setSettingsOpenSection(null); }} style={optionStyle}>
                    <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: item.value, marginRight: 12 }} />
                    <Text style={{ color: primaryText, fontSize: 15, flex: 1, fontWeight: accentColor === item.value ? '800' : '500' }}>{item.name}</Text>
                    {accentColor === item.value ? <Ionicons name="checkmark" size={20} color={accentColor} /> : null}
                  </Pressable>
                ))}
              </View>
            ) : null}

            {settingsRow('language-outline', uiText.language, valueText(currentLanguage.native), () => toggleSection('language'), settingsOpenSection === 'language' ? 'up' : 'down', settingsOpenSection === 'language')}
            {settingsOpenSection === 'language' ? (
              <View style={[dropdownStyle, { maxHeight: 340 }]}>
                <ScrollView nestedScrollEnabled showsVerticalScrollIndicator>
                  {LANGUAGES.map((item) => (
                    <Pressable key={item.name} onPress={() => { setAppLanguage(item.name); setSettingsOpenSection(null); }} style={optionStyle}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: primaryText, fontSize: 15, fontWeight: appLanguage === item.name ? '800' : '500' }}>{item.native}</Text>
                        {item.native !== item.name ? <Text style={{ color: secondaryText, fontSize: 12 }}>{item.name}</Text> : null}
                      </View>
                      {appLanguage === item.name ? <Ionicons name="checkmark" size={20} color={accentColor} /> : null}
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ) : null}

            {settingsRow('volume-high-outline', 'Voices', valueText(voiceId ? (availableVoices.find((item) => item.identifier === voiceId)?.name || 'Custom voice') : 'Default'), () => { setSettingsVisible(false); setSettingsOpenSection(null); setVoiceOpenSection(null); setVoiceVisible(true); }, 'forward')}

            {settingsRow('globe-outline', uiText.country, <><Text style={{ fontSize: 18 }}>{countryFlag(currentCountry.code)}</Text>{valueText(currentCountry.name)}</>, () => toggleSection('country'), settingsOpenSection === 'country' ? 'up' : 'down', settingsOpenSection === 'country')}
            {settingsOpenSection === 'country' ? (
              <View style={dropdownStyle}>
                <View style={{ height: 46, margin: 10, borderRadius: 12, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', backgroundColor: rowBg }}>
                  <Ionicons name="search" size={19} color={secondaryText} />
                  <TextInput value={countrySearch} onChangeText={setCountrySearch} placeholder={uiText.searchCountry} placeholderTextColor={secondaryText} style={{ flex: 1, marginLeft: 8, color: primaryText, fontSize: 15, paddingVertical: 0 }} autoCorrect={false} />
                  {countrySearch ? <Pressable onPress={() => setCountrySearch('')} hitSlop={8}><Ionicons name="close-circle" size={18} color={secondaryText} /></Pressable> : null}
                </View>
                <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 340 }}>
                  {shownCountries.length === 0 ? <Text style={{ color: secondaryText, textAlign: 'center', padding: 18 }}>{uiText.noResults}</Text> : shownCountries.map((item) => (
                    <Pressable key={item.code} onPress={() => { setAppCountry(item.code); setCountrySearch(''); setSettingsOpenSection(null); }} style={optionStyle}>
                      <Text style={{ fontSize: 22, marginRight: 12 }}>{countryFlag(item.code)}</Text>
                      <Text style={{ color: primaryText, fontSize: 15, flex: 1, fontWeight: appCountry === item.code ? '800' : '500' }}>{item.name}</Text>
                      {appCountry === item.code ? <Ionicons name="checkmark" size={20} color={accentColor} /> : null}
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ) : null}

            {settingsRow('location-outline', appLanguage === 'Hausa' ? 'Wuri (Location)' : 'Location', valueText(locationEnabled && locationInfo ? (locationInfo.city || locationInfo.state || uiText.on) : locationEnabled ? uiText.on : uiText.off), handleToggleLocation, 'forward')}
            {settingsRow('notifications-outline', uiText.notifications, valueText(notificationsEnabled && notifPermission === 'granted' ? uiText.on : uiText.off), () => { setSettingsVisible(false); setNotificationsVisible(true); }, 'forward')}
            {settingsRow('server-outline', uiText.storage, valueText(''), () => { setStorageDetail(null); setStorageVisible(true); }, 'forward')}
            {settingsRow('lock-closed-outline', uiText.security, valueText(uiText.changePassword), () => { setSettingsVisible(false); setSecurityVisible(true); }, 'forward')}
            {settingsRow('log-out-outline', uiText.signOut, valueText(''), handleLogout, 'forward')}
            <Text style={{ color: secondaryText, fontSize: 11, textAlign: 'center', marginTop: 14 }}>{uiText.settingsNote}</Text>
          </ScrollView>
        </View>

        <Modal visible={storageVisible} transparent animationType="slide" onRequestClose={() => { if (storageDetail) setStorageDetail(null); else setStorageVisible(false); }}>
          <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }} onPress={() => setStorageVisible(false)}>
            <Pressable onPress={() => {}} style={[sheetStyle, { maxHeight: '82%', minHeight: 330 }]}>
              <View style={{ width: 42, height: 4, borderRadius: 3, backgroundColor: hairline, alignSelf: 'center', marginBottom: 14 }} />
              {(() => {
                const detail = storageDetail ? storageInfo?.categories.find((item) => item.key === storageDetail) : null;
                if (detail) {
                  return (
                    <View style={{ flexShrink: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 10 }}>
                        <Pressable onPress={() => setStorageDetail(null)} hitSlop={10} style={{ padding: 6, marginRight: 6 }}><Ionicons name="arrow-back" size={22} color={primaryText} /></Pressable>
                        <Text style={{ color: primaryText, fontSize: 18, fontWeight: '800', flex: 1 }}>{detail.label}</Text>
                        <Text style={{ color: secondaryText, fontSize: 14, marginRight: 12 }}>{formatBytes(detail.bytes)}</Text>
                        {detail.items.length ? <Pressable onPress={() => clearStorageCategory(detail.key, detail.label)}><Text style={{ color: '#ef4444', fontWeight: '700' }}>Clear all</Text></Pressable> : null}
                      </View>
                      <ScrollView style={{ flexGrow: 0 }}>
                        {detail.items.length === 0 ? <Text style={{ color: secondaryText, textAlign: 'center', padding: 24 }}>Nothing stored here.</Text> : detail.items.map((item) => (
                          <View key={item.id} style={{ minHeight: 52, borderRadius: 12, paddingHorizontal: 14, marginBottom: 6, flexDirection: 'row', alignItems: 'center', backgroundColor: rowBg }}>
                            <Text style={{ color: primaryText, fontSize: 14, flex: 1, paddingRight: 8 }} numberOfLines={2}>{item.label}</Text>
                            <Text style={{ color: secondaryText, fontSize: 13, marginRight: 12 }}>{formatBytes(item.bytes)}</Text>
                            {item.id !== 'profile-photo' ? <Pressable hitSlop={8} onPress={() => deleteStorageItem(detail.key, item.id)}><Ionicons name="trash-outline" size={20} color="#ef4444" /></Pressable> : null}
                          </View>
                        ))}
                      </ScrollView>
                    </View>
                  );
                }
                const total = storageInfo?.total || 0;
                const ratio = Math.min(1, total / (STORAGE_LIMIT_MB * 1048576));
                return (
                  <View>
                    <Text style={{ color: primaryText, fontSize: 18, fontWeight: '800', textAlign: 'center', marginBottom: 16 }}>{uiText.storage}</Text>
                    <Text style={{ color: primaryText, fontSize: 16, fontWeight: '800', marginBottom: 10 }}>{formatBytes(total)} of {STORAGE_LIMIT_MB} MB used</Text>
                    <View style={{ height: 9, borderRadius: 5, backgroundColor: rowBg, overflow: 'hidden', marginBottom: 16 }}>
                      <View style={{ width: `${Math.max(2, ratio * 100)}%`, height: 9, borderRadius: 5, backgroundColor: ratio >= 0.8 ? '#ef4444' : accentColor }} />
                    </View>
                    {(storageInfo?.categories || []).map((category) => (
                      <Pressable key={category.key} onPress={() => setStorageDetail(category.key)} style={{ minHeight: 54, borderRadius: 14, paddingHorizontal: 15, marginBottom: 6, flexDirection: 'row', alignItems: 'center', backgroundColor: rowBg }}>
                        <Ionicons name={category.icon as any} size={20} color={accentColor} style={{ marginRight: 12 }} />
                        <Text style={{ color: primaryText, fontSize: 15, flex: 1 }}>{category.label}</Text>
                        <Text style={{ color: secondaryText, fontSize: 15, marginRight: 6 }}>{formatBytes(category.bytes)}</Text>
                        <Ionicons name="chevron-forward" size={18} color={secondaryText} />
                      </Pressable>
                    ))}
                    <Text style={{ color: secondaryText, fontSize: 11, textAlign: 'center', marginTop: 8 }}>Sizes are approximate and measured from what IK TECH AI stores on this phone.</Text>
                  </View>
                );
              })()}
            </Pressable>
          </Pressable>
        </Modal>
      </SafeAreaView>
    );
  }

  if (securityVisible) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.profileScreen}>

          <View style={styles.profileTopBar}>
            <Pressable
              onPress={() => {
                setSecurityVisible(false);
                setSettingsVisible(true);
              }}
              style={styles.profileBackButton}
            >
              <Ionicons name="arrow-back" size={22} color={tc('#dcecff')} />
            </Pressable>

            <Text style={styles.profileTopTitle}>
              Security
            </Text>

            <View style={styles.profileTopSpacer} />
          </View>

          <View style={styles.profileContent}>

            <Text style={styles.securitySectionTitle}>
              Password
            </Text>

            <View style={{ position: 'relative', justifyContent: 'center', width: '100%', maxWidth: 430 }}>
              <TextInput
                value={newPassword}
                onChangeText={setNewPassword}
                placeholder="New password"
                placeholderTextColor="#718096"
                secureTextEntry={!showNewPassword}
                autoCapitalize="none"
                autoCorrect={false}
                style={[styles.authInput, { paddingRight: 54, maxWidth: '100%' }]}
              />
              <Pressable
                onPress={() => setShowNewPassword(!showNewPassword)}
                hitSlop={8}
                accessibilityLabel={showNewPassword ? 'Hide password' : 'Show password'}
                style={{ position: 'absolute', right: 6, top: 0, width: 46, height: 52, alignItems: 'center', justifyContent: 'center' }}
              >
                <Ionicons name={showNewPassword ? 'eye-off-outline' : 'eye-outline'} size={22} color="#718096" />
              </Pressable>
            </View>

            <TextInput
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              placeholder="Confirm new password"
              placeholderTextColor="#718096"
              secureTextEntry={!showNewPassword}
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.authInput}
            />

            <Pressable
              onPress={handleChangePassword}
              style={styles.authButton}
            >
              <Text style={styles.authButtonText}>
                Save New Password
              </Text>
            </Pressable>

            {passwordError ? (
              <Text style={styles.authError}>
                {passwordError}
              </Text>
            ) : null}

          </View>
        </View>
      </SafeAreaView>
    );
  }
  if (!user) {
          return (
        <SafeAreaView style={styles.safeArea}>
          <View style={styles.authScreen}>
            <View style={styles.logoCircle}>
              <Text style={styles.logoText}>IK</Text>
            </View>

            <Text style={styles.authTitle}>
              IK TECH AI
            </Text>

            <Text style={styles.authSubtitle}>
              {authView === 'choose' ? 'Create your account' : authMode === 'login'
                ? 'Login to continue'
                : 'Create your account'}
            </Text>

            {authView === 'choose' ? (
              <View style={{ width: '100%', maxWidth: 430, alignItems: 'center' }}>
                <Pressable
                  onPress={() => { setAuthMode('login'); setAuthView('email'); setAuthError(null); setAuthNotice(null); }}
                  style={{ marginBottom: 22, paddingVertical: 4 }}
                >
                  <Text style={styles.authSwitchText}>
                    Already have an account? <Text style={{ color: '#60A5FA', fontWeight: '800' }}>Login</Text>
                  </Text>
                </Pressable>

                {authError ? <Text style={styles.authError}>{authError}</Text> : null}
                {authNotice ? <Text style={styles.authNotice}>{authNotice}</Text> : null}

                <Pressable
                  onPress={handleGoogleSignIn}
                  disabled={authBusy}
                  accessibilityLabel="Continue with Google"
                  style={[{ minHeight: 54, borderRadius: 27, borderWidth: 1, borderColor: '#2a3a52', backgroundColor: '#0f1b2d', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, marginBottom: 12, width: '100%', maxWidth: 430 }, authBusy ? { opacity: 0.6 } : null]}
                >
                  <Ionicons name="logo-google" size={20} color="#ffffff" style={{ position: 'absolute', left: 20 }} />
                  {authBusy ? <ActivityIndicator color="#ffffff" /> : <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '700' }}>Continue with Google</Text>}
                </Pressable>

                <Pressable
                  onPress={() => { setAuthMode('signup'); setAuthView('email'); setAuthError(null); setAuthNotice(null); }}
                  accessibilityLabel="Continue with email"
                  style={{ minHeight: 54, borderRadius: 27, borderWidth: 1, borderColor: '#2a3a52', backgroundColor: '#0f1b2d', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, marginBottom: 12, width: '100%', maxWidth: 430 }}
                >
                  <Ionicons name="mail-outline" size={21} color="#ffffff" style={{ position: 'absolute', left: 20 }} />
                  <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '700' }}>Continue with email</Text>
                </Pressable>

                <Pressable
                  onPress={handleAppleSignIn}
                  disabled={authBusy}
                  accessibilityLabel="Continue with Apple"
                  style={[{ minHeight: 54, borderRadius: 27, borderWidth: 1, borderColor: '#2a3a52', backgroundColor: '#0f1b2d', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, marginBottom: 12, width: '100%', maxWidth: 430 }, authBusy ? { opacity: 0.6 } : null]}
                >
                  <Ionicons name="logo-apple" size={22} color="#ffffff" style={{ position: 'absolute', left: 20 }} />
                  <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '700' }}>Continue with Apple</Text>
                </Pressable>
              </View>
            ) : (
            <>
            <Pressable
              onPress={() => { setAuthView('choose'); setAuthError(null); setAuthNotice(null); }}
              hitSlop={10}
              style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', marginBottom: 14 }}
            >
              <Ionicons name="arrow-back" size={20} color="#60A5FA" />
              <Text style={{ color: '#60A5FA', fontSize: 14, fontWeight: '700', marginLeft: 6 }}>Back</Text>
            </Pressable>
            <TextInput
              value={authEmail}
              onChangeText={setAuthEmail}
              placeholder="Email address"
              placeholderTextColor="#718096"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              style={styles.authInput}
            />


<View style={{ position: 'relative', justifyContent: 'center', width: '100%', maxWidth: 430 }}>
  <TextInput
    value={authPassword}
    onChangeText={setAuthPassword}
    placeholder="Password"
    placeholderTextColor="#718096"
    secureTextEntry={!showPassword}
    autoCapitalize="none"
    autoCorrect={false}
    returnKeyType="go"
    onSubmitEditing={handleAuth}
    style={[styles.authInput, { paddingRight: 54, maxWidth: '100%' }]}
  />
  <Pressable
    onPress={() => setShowPassword(!showPassword)}
    hitSlop={8}
    accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
    style={{ position: 'absolute', right: 6, top: 0, width: 46, height: 52, alignItems: 'center', justifyContent: 'center' }}
  >
    <Ionicons
      name={showPassword ? 'eye-off-outline' : 'eye-outline'}
      size={22}
      color="#718096"
    />
  </Pressable>
</View>

{authError ? (
  <Text style={styles.authError}>{authError}</Text>
) : null}
{authNotice ? (
  <Text style={styles.authNotice}>{authNotice}</Text>
) : null}

{authMode === 'login' && (
  <Pressable
    onPress={handleForgotPassword}
    style={{ alignSelf: 'flex-end', marginBottom: 14 }}
  >
    <Text style={{ color: '#60A5FA', fontSize: 13, fontWeight: '700' }}>
      Forgot password?
    </Text>
  </Pressable>
)}

<Pressable
  onPress={handleAuth}
  disabled={authBusy}
  style={[styles.authButton, authBusy ? { opacity: 0.7 } : null]}
>
  {authBusy ? (
    <ActivityIndicator color="#ffffff" />
  ) : (
    <Text style={styles.authButtonText}>
      {authMode === 'login' ? 'Login' : 'Sign Up'}
    </Text>
  )}
</Pressable>

            <Pressable
              onPress={() => {
                setAuthMode(
                  authMode === 'login'
                    ? 'signup'
                    : 'login',
                );
                setAuthError(null);
                setAuthNotice(null);
              }}
            >
              <Text style={styles.authSwitchText}>
                {authMode === 'login'
                  ? "Don't have an account? Sign Up"
                  : 'Already have an account? Login'}
              </Text>
            </Pressable>
            </>
            )}
          </View>
        </SafeAreaView>
      );
  }

  return (
    <SafeAreaView
      style={styles.safeArea}
    >
      <View style={styles.background}>
        <View
          pointerEvents="none"
          style={styles.backgroundGlowOne}
        />

        <View
          pointerEvents="none"
          style={styles.backgroundGlowTwo}
        />

        <KeyboardAvoidingView
          style={styles.keyboardContainer}
          behavior={
            Platform.OS === 'ios'
              ? 'padding'
              : undefined
          }
        >
          <View
            style={[
              styles.mainContainer,
              isLargeScreen &&
                styles.largeMainContainer,
            ]}
          >
            <View style={styles.header}>
              <Pressable
                onPress={async () => {
                  // Reload saved conversations whenever the menu opens.
                  await refreshHistory();
                  setHistoryVisible(true);
                }}
                style={({ pressed }) => [
                  styles.headerButton,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons name="menu" size={24} color={tc('#dcecff')} />
              </Pressable>

              <Text style={styles.historyTitle}>
                IK TECH AI
              </Text>
                          {profileImage ? (
                            <Image
                              source={{ uri: profileImage }}
                              style={styles.profileHeaderImage}
                            />
                          ) : (
                            <Text style={styles.profileHeaderInitials}>
                              {(
                                profileFullName
                                  .trim()
                                  .split(/\s+/)
                                  .slice(0, 2)
                                  .map((part) =>
                                    part.charAt(0).toUpperCase(),
                                  )
                                  .join('') ||
                                'IK'
                              )}
                            </Text>
                          )}
                        </View>

                        <View
                          style={[
                            styles.chatWrapper,
                            isLargeScreen &&
                              styles.largeChatWrapper,
                          ]}
                        >
                          <FlatList
                            ref={flatListRef}
                            data={messages}
                            extraData={[messageFeedback, speakingMessageId, accentColor, isLightTheme]}
                            keyExtractor={(item) =>
                              item.id
                            }
                            renderItem={({ item }) => (
                              <MessageBubble
                                message={item}
                                onOpenImage={(uri) => setImageViewerUri(uri)}
                                accentColor={accentColor}
                                iconColor={secondaryText}
                                showActions={item.role === 'assistant' && item.id !== 'streaming-assistant'}
                                feedback={messageFeedback[item.id]}
                                speaking={speakingMessageId === item.id}
                                onCopy={handleCopyMessage}
                                onFeedback={handleFeedback}
                                onSpeak={handleSpeakMessage}
                                onShare={handleShareMessage}
                                onMore={(message) => setMoreMenuMessage(message)}
                                onOpenAttachment={openAttachment}
                                onSaveFile={saveSplitFile}
                                onSaveAllFiles={saveSplitFiles}
                                textColor={primaryText}
                              />
                            )}
                            ListEmptyComponent={
                              <EmptyState
                                suggestions={uiText.suggestions}
                                onSuggestion={(
                                  suggestion,
                                ) => {
                                  setDraft(
                                    suggestion,
                                  );

                                  requestAnimationFrame(
                                    () => {
                                      inputRef.current?.focus();
                                    },
                                  );
                                }}
                              />
                            }
                            ListFooterComponent={
                              isStreaming ? (
                                <TypingIndicator />
                              ) : null
                            }
                            contentContainerStyle={[
                              styles.chatContent,
                              messages.length === 0 &&
                                styles.emptyChatContent,
                            ]}
                            showsVerticalScrollIndicator={
                              false
                            }
                            keyboardShouldPersistTaps="handled"
                            onContentSizeChange={
                              scrollToBottom
                            }
                          />
                        </View>

                        {errorMessage && LIMIT_MESSAGE_REGEX.test(errorMessage) ? (
                          <View style={{ marginHorizontal: 16, marginBottom: 12, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 16, borderRadius: 28, borderWidth: 1, alignItems: 'center', backgroundColor: isLightTheme ? '#f5f3ff' : '#17162b', borderColor: isLightTheme ? '#ddd6fe' : '#38336a' }}>
                            <Pressable onPress={() => setErrorMessage(null)} hitSlop={12} accessibilityLabel="Close" style={{ position: 'absolute', top: 12, right: 12, width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: isLightTheme ? '#ede9fe' : '#262350' }}>
                              <Ionicons name="close" size={18} color={secondaryText} />
                            </Pressable>
                            <View style={{ width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', backgroundColor: accentColor, marginBottom: 12 }}>
                              <Ionicons name="flash" size={28} color="#ffffff" />
                            </View>
                            <Text style={{ color: primaryText, fontSize: 18, fontWeight: '800', textAlign: 'center' }}>Daily limit reached</Text>
                            <Text style={{ color: secondaryText, fontSize: 14, lineHeight: 21, marginTop: 6, textAlign: 'center' }}>
                              You have used all your free questions for today. Upgrade to keep chatting right now, or come back tomorrow.
                            </Text>
                            <Pressable
                              onPress={() => { setErrorMessage(null); setPremiumVisible(true); }}
                              accessibilityLabel="Upgrade to continue"
                              style={{ marginTop: 16, alignSelf: 'stretch', minHeight: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', backgroundColor: accentColor }}
                            >
                              <Ionicons name="rocket-outline" size={19} color="#ffffff" style={{ marginRight: 8 }} />
                              <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '800' }}>Upgrade to continue</Text>
                            </Pressable>
                            <Pressable onPress={() => setErrorMessage(null)} hitSlop={8} style={{ marginTop: 12, paddingVertical: 6 }}>
                              <Text style={{ color: secondaryText, fontSize: 14, fontWeight: '700' }}>Maybe later</Text>
                            </Pressable>
                          </View>
                        ) : errorMessage ? (
                          <View
                            style={styles.errorBox}
                          >
                            <Text
                              style={styles.errorText}
                            >
                              {errorMessage}
                            </Text>

                            <Pressable
                              onPress={() =>
                                setErrorMessage(
                                  null,
                                )
                              }
                            >
                              <Text
                                style={
                                  styles.errorClose
                                }
                              >
                                ×
                              </Text>
                            </Pressable>
                          </View>
                        ) : null}

                        {attachedDocuments.map((doc, index) => (
                          <View key={`attached-doc-${index}-${doc.name}`} style={[{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '92%', marginHorizontal: 16, marginBottom: 8, paddingVertical: 9, paddingLeft: 12, paddingRight: 6, borderRadius: 14, backgroundColor: isLightTheme ? '#e9edf3' : '#112238' }, isLargeScreen && styles.largeWidthBox]}>
                            <Pressable onPress={() => openAttachment(doc)} accessibilityLabel="Open attached file" style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1 }}>
                              <Ionicons name={doc.mimeType.startsWith('video') ? 'videocam-outline' : doc.mimeType.startsWith('audio') ? 'musical-notes-outline' : 'document-text-outline'} size={22} color={accentColor} style={{ marginRight: 10 }} />
                              <Text style={{ color: primaryText, fontSize: 14, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{doc.name}</Text>
                            </Pressable>
                            <Pressable onPress={() => removeDocumentAt(index)} hitSlop={8} style={{ paddingHorizontal: 10, paddingVertical: 4 }} accessibilityLabel="Remove attached file">
                              <Ionicons name="close" size={18} color={secondaryText} />
                            </Pressable>
                          </View>
                        ))}

                        {attachedImages.length ? (
                          <View style={[styles.selectedImageContainer, isLargeScreen && styles.largeWidthBox]}>
                            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingTop: 8, paddingRight: 12 }}>
                              {attachedImages.map((image, index) => (
                                <View key={`attached-image-${index}`} style={{ marginRight: 12, position: 'relative' }}>
                                  <Pressable onPress={() => setImageViewerUri(image.uri)} accessibilityRole="button" accessibilityLabel="Preview attached image">
                                    <Image source={{ uri: image.uri }} style={styles.selectedImage} resizeMode="contain" />
                                  </Pressable>
                                  <Pressable onPress={() => removeImageAt(index)} accessibilityLabel="Remove attached image" style={[styles.removeImageButton, { left: 64 }]}>
                                    <Text style={styles.removeImageText}>×</Text>
                                  </Pressable>
                                </View>
                              ))}
                            </ScrollView>
                          </View>
                        ) : null}

                        <View
                          style={[
                            styles.inputArea,
                            isLargeScreen &&
                              styles.largeWidthBox,
                          ]}
                        >
                          <View
                            style={[
                              styles.inputInner,
                              isLargeScreen &&
                                styles.largeInputInner,
                            ]}
                          >
                            <Pressable
                              onPress={
                                handlePickImage
                              }
                              disabled={isStreaming}
                              style={({ pressed }) => [
                                styles.attachButton,
                                pressed &&
                                  styles.pressed,
                                isStreaming &&
                                  styles.disabled,
                              ]}
                            >
                              <Text
                                style={
                                  styles.attachText
                                }
                              >
                                ＋
                              </Text>
                            </Pressable>

                            <TextInput
                              ref={inputRef}
                              value={draft}
                              onChangeText={
                                setDraft
                              }
                              placeholder={uiText.messagePlaceholder}
                              placeholderTextColor="#718096"
                              multiline
                              editable={!isStreaming}
                              style={[styles.textInput, { color: primaryText }]}
                              onSubmitEditing={() => {
                                if (
                                  Platform.OS !==
                                    'web'
                                ) {
                                  handleSend();
                                }
                              }}
                            />

                            <Pressable
                              onPress={handleToggleInputVoice}
                              disabled={isStreaming}
                              style={({ pressed }) => [
                                styles.inputMicButton,
                                isInputVoiceMode &&
                                  styles.inputMicButtonActive,
                                pressed && styles.pressed,
                                isStreaming && styles.disabled,
                              ]}
                            >
                              <Ionicons name={isInputVoiceMode ? 'stop' : 'mic-outline'} size={20} color={isInputVoiceMode ? '#ffffff' : tc('#e6f3ff')} />
                            </Pressable>

                            <Pressable
                              onPress={
                                inputHasContent
                                  ? () =>
                                      handleSend()
                                  : handleOpenVoiceMode
                              }
                              disabled={isStreaming}
                              style={({ pressed }) => [
                                styles.sendButton,
                                inputHasContent &&
                                  styles.sendButtonActive,
                                pressed &&
                                  styles.pressed,
                                isStreaming &&
                                  styles.disabled,
                              ]}
                            >
                              <Ionicons name={inputHasContent ? 'send' : 'volume-high-outline'} size={20} color="#e6f3ff" />
                            </Pressable>
                          </View>
                        </View>
                        </View>
                        </KeyboardAvoidingView>

                        <Modal
                          visible={imageSourceVisible}
                          transparent
                          animationType="fade"
                          onRequestClose={() => setImageSourceVisible(false)}
                        >
                          <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.62)', justifyContent: 'flex-end' }}>
                            <Pressable style={StyleSheet.absoluteFill} onPress={() => setImageSourceVisible(false)} accessibilityLabel="Close image source menu" />
                            <View style={{ backgroundColor: panelBg, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 30, borderWidth: 1, borderColor: hairline }}>
                              <View style={{ width: 42, height: 4, borderRadius: 3, backgroundColor: isLightTheme ? '#c3cedb' : '#52799e', alignSelf: 'center', marginBottom: 16 }} />
                              <Text style={{ color: primaryText, fontSize: 18, fontWeight: '800', marginBottom: 14 }}>{uiText.addImage}</Text>
                              {[
                                { title: uiText.takePhoto, subtitle: uiText.takePhoto, icon: 'camera-outline' as const, action: handleTakePhoto },
                                { title: uiText.choosePhotos, subtitle: uiText.choosePhotos, icon: 'images-outline' as const, action: handleChooseFromPhotos },
                                { title: uiText.browseFiles, subtitle: uiText.browseFiles, icon: 'folder-open-outline' as const, action: handleChooseFromFiles },
                              ].map((option) => (
                                <Pressable key={option.title} onPress={() => { setImageSourceVisible(false); setTimeout(() => { void option.action(); }, 450); }} style={{ minHeight: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14, backgroundColor: isLightTheme ? '#f1f5fa' : '#0b2948', borderWidth: 1, borderColor: hairline, marginBottom: 9 }}>
                                  <Ionicons name={option.icon} size={24} color={accentColor} style={{ marginRight: 13 }} />
                                  <View style={{ flex: 1 }}>
                                    <Text style={{ color: primaryText, fontSize: 14, fontWeight: '700' }}>{option.title}</Text>
                                    <Text style={{ color: secondaryText, fontSize: 12, marginTop: 3 }}>{option.subtitle}</Text>
                                  </View>
                                  <Ionicons name="chevron-forward" size={18} color={tc('#91b9e2')} />
                                </Pressable>
                              ))}
                              <Pressable onPress={() => setImageSourceVisible(false)} style={{ padding: 12, alignItems: 'center' }}>
                                <Text style={{ color: primaryText, fontSize: 14, fontWeight: '700' }}>{uiText.cancel}</Text>
                              </Pressable>
                            </View>
                          </View>
                        </Modal>

                        <Modal
                          visible={!!imageViewerUri}
                          transparent
                          animationType="fade"
                          statusBarTranslucent
                          onRequestClose={closeImageViewer}
                        >
                          <View style={{ flex: 1, backgroundColor: '#000000' }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: Platform.OS === 'web' ? 18 : 44, paddingHorizontal: 14, paddingBottom: 8 }}>
                              <Pressable onPress={closeImageViewer} style={{ width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2a2c' }} accessibilityLabel="Close full screen image">
                                <Ionicons name="close" size={26} color="#ffffff" />
                              </Pressable>
                              <View style={{ flex: 1 }} />
                              <Pressable onPress={() => setImageViewerMenuOpen((open) => !open)} style={{ width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2a2c' }} accessibilityLabel="More options">
                                <Ionicons name="ellipsis-vertical" size={22} color="#ffffff" />
                              </Pressable>
                              <Pressable onPress={downloadViewerImage} style={{ width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2a2c' }} accessibilityLabel="Download image">
                                <Ionicons name="download-outline" size={24} color="#ffffff" />
                              </Pressable>
                              <Pressable onPress={shareViewerImage} style={{ height: 46, borderRadius: 23, paddingHorizontal: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: '#ffffff' }} accessibilityLabel="Share image">
                                <Text style={{ color: '#000000', fontSize: 16, fontWeight: '800' }}>Share</Text>
                              </Pressable>
                            </View>

                            <View style={{ flex: 1 }}>
                              {imageViewerUri ? <Image source={{ uri: imageViewerUri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
                            </View>

                            <View style={{ flexDirection: 'row', justifyContent: 'space-around', paddingTop: 14, paddingBottom: Platform.OS === 'web' ? 18 : 30, paddingHorizontal: 10 }}>
                              {viewerTool('chatbox-ellipses-outline', 'Edit', () => openViewerImageInChat('Please edit this image: '))}
                              {viewerTool('brush-outline', 'Markup', markupViewerImage)}
                              {viewerTool('crop-outline', 'Crop', cropViewerImage)}
                              {viewerTool('trash-outline', 'Remove', removeViewerImage)}
                            </View>

                            {imageViewerMenuOpen ? (
                              <Pressable onPress={() => setImageViewerMenuOpen(false)} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
                                <View style={{ position: 'absolute', top: Platform.OS === 'web' ? 72 : 100, left: 14, width: 280, backgroundColor: '#2b2b2d', borderRadius: 22, paddingVertical: 10, paddingHorizontal: 6 }}>
                                  <Text style={{ color: '#9a9a9f', fontSize: 16, paddingHorizontal: 14, paddingVertical: 8 }} numberOfLines={1}>{imageViewerItem?.name || 'Image'}</Text>
                                  <View style={{ height: 1, backgroundColor: '#444447', marginHorizontal: 14, marginBottom: 4 }} />
                                  <Pressable onPress={favoriteViewerImage} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 14 }}>
                                    <Ionicons name={imageViewerItem?.favorite ? 'bookmark' : 'bookmark-outline'} size={22} color="#ffffff" style={{ marginRight: 16 }} />
                                    <Text style={{ color: '#ffffff', fontSize: 17, fontWeight: '600' }}>{imageViewerItem?.favorite ? 'Remove from Favorites' : 'Add to Favorites'}</Text>
                                  </Pressable>
                                  <Pressable onPress={() => openViewerImageInChat()} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 14 }}>
                                    <Ionicons name="chatbubble-outline" size={22} color="#ffffff" style={{ marginRight: 16 }} />
                                    <Text style={{ color: '#ffffff', fontSize: 17, fontWeight: '600' }}>Open chat</Text>
                                  </Pressable>
                                  <Pressable onPress={viewerLearnMore} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 14 }}>
                                    <Ionicons name="help-circle-outline" size={24} color="#ffffff" style={{ marginRight: 16 }} />
                                    <Text style={{ color: '#ffffff', fontSize: 17, fontWeight: '600' }}>Learn more</Text>
                                  </Pressable>
                                </View>
                              </Pressable>
                            ) : null}
                          </View>
                        </Modal>

                        <Modal visible={!!markupUri} animationType="slide" statusBarTranslucent onRequestClose={() => setMarkupUri(null)}>
                          {markupUri ? <MarkupEditor uri={markupUri} onCancel={() => setMarkupUri(null)} onDone={saveMarkedImage} /> : null}
                        </Modal>
                        <Modal visible={!!cropUri} animationType="slide" statusBarTranslucent onRequestClose={() => setCropUri(null)}>
                          {cropUri ? <CropEditor uri={cropUri} onCancel={() => setCropUri(null)} onDone={saveCroppedImage} /> : null}
                        </Modal>
                  
                          {dislikeTarget ? (
                      <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={() => setDislikeTarget(null)}>
                        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.62)', alignItems: 'center', justifyContent: 'flex-start', paddingTop: 90, paddingHorizontal: 22 }}>
                          <View style={{ width: '100%', maxWidth: 420, borderRadius: 22, backgroundColor: panelBg, padding: 20 }}>
                            <Text style={{ color: primaryText, fontSize: 18, fontWeight: '800', marginBottom: 6 }}>{appLanguage === 'Hausa' ? 'Me ya sa ba ka gamsu ba?' : 'What was wrong with this answer?'}</Text>
                            <Text style={{ color: secondaryText, fontSize: 13, marginBottom: 12 }}>{appLanguage === 'Hausa' ? 'Rubuta dalilin, don mu gyara.' : 'Write the reason so it can be fixed.'}</Text>
                            <TextInput
                              value={dislikeReason}
                              onChangeText={setDislikeReason}
                              multiline
                              autoFocus
                              placeholder={appLanguage === 'Hausa' ? 'Rubuta dalili a nan…' : 'Write the reason here…'}
                              placeholderTextColor={secondaryText}
                              style={{ minHeight: 90, maxHeight: 180, color: primaryText, borderWidth: 1, borderColor: secondaryText, borderRadius: 14, padding: 12, fontSize: 15, textAlignVertical: 'top' }}
                            />
                            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 14, gap: 10 }}>
                              <Pressable onPress={() => setDislikeTarget(null)} style={{ paddingVertical: 11, paddingHorizontal: 18, borderRadius: 14 }}>
                                <Text style={{ color: secondaryText, fontWeight: '700', fontSize: 15 }}>{uiText.cancel}</Text>
                              </Pressable>
                              <Pressable onPress={submitDislike} style={{ paddingVertical: 11, paddingHorizontal: 22, borderRadius: 14, backgroundColor: accentColor }}>
                                <Text style={{ color: '#ffffff', fontWeight: '800', fontSize: 15 }}>{appLanguage === 'Hausa' ? 'Aika' : 'Submit'}</Text>
                              </Pressable>
                            </View>
                          </View>
                        </View>
                      </Modal>
                    ) : null}
        <Modal visible={!!mediaViewer} animationType="slide" statusBarTranslucent onRequestClose={() => setMediaViewer(null)}>
                    {mediaViewer ? <MediaViewer media={mediaViewer} onClose={() => setMediaViewer(null)} onExternal={() => { const media = mediaViewer; setMediaViewer(null); if (media) setTimeout(() => { void openExternalFile(media.uri, media.name, media.mimeType); }, 350); }} /> : null}
                        </Modal>

                        <Modal
                        visible={voiceModeVisible}
                        animationType="fade"
                        transparent={false}
                        onRequestClose={
                        handleCloseVoiceMode
                        }
                        >
                        <SafeAreaView
                        style={styles.voiceModal}
                        >
                        <View
                          style={styles.voiceBackgroundGlow}
                        />

                        <View
                          style={styles.voiceHeader}
                        >
                          <Pressable
                            onPress={
                              handleCloseVoiceMode
                            }
                            style={
                              styles.voiceCloseButton
                            }
                          >
                            <Text
                              style={
                                styles.voiceCloseText
                              }
                            >
                              ×
                            </Text>
                          </Pressable>

                          <Text
                            style={
                              styles.voiceHeaderTitle
                            }
                          >
                            IK TECH AI
                          </Text>

                          <View
                            style={
                              styles.voiceHeaderSpacer
                            }
                          />
                        </View>

                        <View
                          style={styles.voiceCenter}
                        >
                          <View
                            style={[
                              styles.voiceOrb,
                              isListening &&
                                styles.voiceOrbListening,
                              isSpeaking &&
                                styles.voiceOrbSpeaking,
                            ]}
                          >
                            <Text
                              style={styles.voiceOrbText}
                            >
                              IK
                            </Text>
                          </View>

                          <Text
                            style={
                              styles.voiceTitle
                            }
                          >
                            {isListening
                              ? 'Listening...'
                              : isSpeaking
                                ? 'Speaking...'
                                : voiceModel === 'standard' ? 'Voice Mode' : voiceModel === 'live' ? 'Live' : 'Advanced'}
                          </Text>

                          <Text
                            style={
                              styles.voiceSubtitle
                            }
                          >
                            {isListening
                              ? (voiceModel === 'advanced' && interimText ? interimText : 'Speak naturally')
                              : isSpeaking
                                ? 'IK TECH AI is responding'
                                : voiceModel === 'standard' ? 'Tap the microphone and speak' : 'Hands-free: starting the microphone...'}
                          </Text>

                          {isSpeaking ? (
                            <Pressable
                              onPress={() => {
                                Speech.stop().catch(
                                  () => {},
                                );
                                setIsSpeaking(false);
                              }}
                              style={
                                styles.stopSpeakingButton
                              }
                            >
                              <Text
                                style={
                                  styles.stopSpeakingText
                                }
                              >
                                Stop speaking
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>

                        <View
                          style={styles.voiceBottom}
                        >
                          <Pressable
                            onPress={
                              handleToggleVoice
                            }
                            disabled={isStreaming}
                            style={({ pressed }) => [
                              styles.voiceMicButton,
                              isListening &&
                                styles.voiceMicButtonActive,
                              pressed &&
                                styles.pressed,
                              isStreaming &&
                                styles.disabled,
                            ]}
                          >
                            <Ionicons name={isListening ? 'stop' : 'mic'} size={28} color={primaryText} />
                          </Pressable>

                          <Text
                            style={
                              styles.voiceHint
                            }
                          >
                            Tap to start or stop listening
                          </Text>
                        </View>
                        </SafeAreaView>
                        </Modal>

                    <Modal
                    visible={historyVisible}
                    animationType="slide"
                    transparent={false}
                    onRequestClose={() =>
                    setHistoryVisible(false)
                    }
                    >
                    <View style={styles.historyOverlay}>
                    <SafeAreaView style={styles.historySafeArea}>

                      <View
                        style={styles.historyPanel}
                        onTouchStart={(event) => {
                          menuTouchStartX.current = event.nativeEvent.pageX;
                        }}
                        onTouchEnd={(event) => {
                          const startX = menuTouchStartX.current;
                          const endX = event.nativeEvent.pageX;
                          if (startX !== null && startX - endX > 70) {
                            setHistoryVisible(false);
                          }
                          menuTouchStartX.current = null;
                        }}
                      >

                        <View style={styles.historyHeader}>
                          <View>
                            <Text style={styles.historyTitle}>
                              IK TECH AI
                            </Text>

                            <Text style={styles.historySubtitle}>
                              {uiText.menuSubtitle}
                            </Text>
                          </View>
                          <Pressable onPress={() => setHistoryVisible(false)} style={styles.historyCloseButton} accessibilityLabel="Close menu">
                            <Ionicons name="close" size={24} color="#d8e8fa" />
                          </Pressable>
                        </View>

                        <View style={styles.historyActionRow}>
                          <Pressable
                            style={styles.historySearchMenuButton}
                            onPress={() => setHistorySearchOpen((open) => !open)}
                          >
                            <Ionicons name="search" size={19} color={tc('#dcecff')} />
                            <Text style={styles.historyActionText}>{uiText.searchChats}</Text>
                          </Pressable>
                        </View>

                        {historySearchOpen && (
                          <View style={styles.historySearchWrap}>
                            <TextInput
                              value={historySearchText}
                              onChangeText={setHistorySearchText}
                              placeholder={uiText.searchConversations}
                              placeholderTextColor={tc('#c1d9f2')}
                              autoFocus
                              style={styles.historySearchInput}
                              returnKeyType="search"
                              onSubmitEditing={() => {}}
                            />
                            <Pressable
                              onPress={() => {
                                setHistorySearchText('');
                                setHistorySearchOpen(false);
                              }}
                              style={styles.historySearchClose}
                            >
                              <Text style={styles.historySearchCloseText}>×</Text>
                            </Pressable>
                          </View>
                        )}

                        <View style={styles.historyQuickLinks}>
                          <Pressable
                            style={styles.historyQuickLink}
                            onPress={() => {
                              setHistoryVisible(false);
                              setImageVisible(true);
                            }}
                          >
                            <Ionicons name="image-outline" size={20} color={tc('#dcecff')} style={styles.historyQuickIcon} />
                            <Text style={styles.historyQuickText}>{uiText.image}</Text>
                            <Ionicons name="chevron-forward" size={16} color={tc('#ffffff')} style={{ marginLeft: 'auto' }} />
                          </Pressable>
                          <Pressable
                            style={styles.historyQuickLink}
                            onPress={() => {
                              setHistoryVisible(false);
                              setLibraryTab('Suggested');
                              setLibraryVisible(true);
                            }}
                          >
                            <Ionicons name="library-outline" size={20} color={tc('#dcecff')} style={styles.historyQuickIcon} />
                            <Text style={styles.historyQuickText}>{uiText.library}</Text>
                            <Ionicons name="chevron-forward" size={16} color={tc('#ffffff')} style={{ marginLeft: 'auto' }} />
                          </Pressable>
                          <Pressable
                            style={styles.historyQuickLink}
                            onPress={() => {
                              setHistoryVisible(false);
                              setProjectVisible(true);
                            }}
                          >
                            <Ionicons name="folder-outline" size={20} color={tc('#dcecff')} style={styles.historyQuickIcon} />
                            <Text style={styles.historyQuickText}>{uiText.project}</Text>
                            <Ionicons name="chevron-forward" size={16} color={tc('#ffffff')} style={{ marginLeft: 'auto' }} />
                          </Pressable>
                          <Pressable
                            style={styles.historyQuickLink}
                            onPress={() => {
                              setHistoryVisible(false);
                              setMemoryVisible(true);
                            }}
                          >
                            <MaterialCommunityIcons name="brain" size={20} color={tc('#dcecff')} style={styles.historyQuickIcon} />
                            <Text style={styles.historyQuickText}>{uiText.memory}</Text>
                            <Ionicons name="chevron-forward" size={16} color={tc('#ffffff')} style={{ marginLeft: 'auto' }} />
                          </Pressable>
                          <Pressable
                            style={styles.historyQuickLink}
                            onPress={() => {
                              setHistoryVisible(false);
                              setPremiumVisible(true);
                            }}
                          >
                            <Ionicons name="diamond-outline" size={20} color={tc('#dcecff')} style={styles.historyQuickIcon} />
                            <Text style={styles.historyQuickText}>Premium plans</Text>
                            <Ionicons name="chevron-forward" size={16} color={tc('#ffffff')} style={{ marginLeft: 'auto' }} />
                          </Pressable>
                        </View>
                    <View style={styles.historyDivider} />
                        <Text style={styles.conversationsLabel}>💬 {uiText.conversations}</Text>

                        <FlatList
                          style={{ flex: 1, width: '100%' }}
                          data={visibleHistory}
                          keyExtractor={(item) =>
                            item.id
                          }
                          showsVerticalScrollIndicator={
                            false
                          }
                          contentContainerStyle={
                            styles.historyList
                          }
                          ListEmptyComponent={
                            <View
                              style={
                                styles.noHistory
                              }
                            >
                              <Ionicons name="chatbubble-outline" size={36} color={tc('#b9d6f5')} style={styles.noHistoryIcon} />

                              <Text
                                style={
                                  styles.noHistoryText
                                }
                              >
                                {historySearchText.trim() ? uiText.noMatching : uiText.noConversations}
                              </Text>
                            </View>
                          }
                          renderItem={({ item }) => {
                            const meta = chatMeta[item.id] || {};
                            const linkedProject = meta.projectId ? libraryProjects.find((entry) => entry.id === meta.projectId) : undefined;
                            const hiddenPreview = !!meta.locked && !unlockedChatIds.includes(item.id);
                            const lastText = hiddenPreview ? 'Locked chat' : (item.messages?.[item.messages.length - 1]?.content || 'No messages');
                            return (
                              <View style={[styles.historyItem, item.id === activeChatId && styles.historyItemActive]}>
                                <Pressable
                                  onPress={() => handleOpenChat(item)}
                                  onLongPress={(event: any) => openChatMenu(item, event?.nativeEvent?.pageY)}
                                  delayLongPress={350}
                                  style={styles.historyItemMain}
                                >
                                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                                    {meta.pinned ? <Ionicons name="pin" size={13} color={tc('#9bcaff')} style={{ marginRight: 6 }} /> : null}
                                    {meta.locked ? <Ionicons name="lock-closed" size={13} color={tc('#9bcaff')} style={{ marginRight: 6 }} /> : null}
                                    <Text numberOfLines={1} style={[styles.historyItemTitle, { flexShrink: 1 }]}>{item.title || 'New Chat'}</Text>
                                  </View>
                                  <Text numberOfLines={1} style={styles.historyItemPreview}>{lastText}</Text>
                                  {linkedProject ? (
                                    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 3 }}>
                                      <Ionicons name="folder-outline" size={12} color={tc('#9bcaff')} style={{ marginRight: 4 }} />
                                      <Text numberOfLines={1} style={[styles.historyItemPreview, { fontSize: 12 }]}>{linkedProject.name}</Text>
                                    </View>
                                  ) : null}
                                </Pressable>

                                <Pressable
                                  onPress={(event: any) => openChatMenu(item, event?.nativeEvent?.pageY)}
                                  hitSlop={8}
                                  accessibilityLabel="Chat options"
                                  style={styles.deleteHistoryButton}
                                >
                                  <Ionicons name="ellipsis-vertical" size={18} color={tc('#9bcaff')} />
                                </Pressable>
                              </View>
                            );
                          }}
                        />

                        {(archivedCount > 0 || showArchived) ? (
                          <Pressable onPress={() => setShowArchived((value) => !value)} style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 14 }}>
                            <Ionicons name={showArchived ? 'chatbubbles-outline' : 'archive-outline'} size={16} color={tc('#9bcaff')} style={{ marginRight: 6 }} />
                            <Text style={{ color: tc('#9bcaff'), fontSize: 14, fontWeight: '700' }}>{showArchived ? 'Back to chats' : `Archived chats (${archivedCount})`}</Text>
                          </Pressable>
                        ) : null}

                        <View style={styles.historyBottomBar}>
                          <Pressable
                            onPress={handleClearAllHistory}
                            style={({ pressed }) => [
                              styles.clearHistorySmallButton,
                              pressed && styles.pressed,
                            ]}
                          >
                            <Text style={styles.clearHistorySmallText}>
                              <Ionicons name="trash-outline" size={13} color="#c5ddf7" /> {uiText.clearAll}
                            </Text>
                          </Pressable>

                          <Pressable
                            onPress={handleNewChat}
                            style={({ pressed }) => [
                              styles.bottomNewChatButton,
                              pressed && styles.pressed,
                            ]}
                          >
                            <Ionicons name="add" size={22} color="#f0f7ff" />
                          </Pressable>

                          <Pressable
                            onPress={() => {
                              setHistoryVisible(false);
                              setProfileVisible(true);
                            }}
                            style={styles.historyProfileButton}
                          >
                            {profileImage ? (
                              <Image
                                source={{ uri: profileImage }}
                                style={styles.historyProfileImage}
                              />
                            ) : (
                              <Text style={styles.historyProfileInitials}>
                                {(
                                  profileFullName
                                    .trim()
                                    .split(/\s+/)
                                    .slice(0, 2)
                                    .map((part) => part.charAt(0).toUpperCase())
                                    .join('') || 'IK'
                                )}
                              </Text>
                            )}
                          </Pressable>
                        </View>
                      </View>
                    {chatDialog ? (
                      <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 100 }}>
                        <Pressable onPress={closeChatDialog} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)' }} />

                        {chatDialog.type === 'menu' ? (
                          <View style={{ position: 'absolute', right: 18, width: 250, top: Math.max(70, Math.min((chatDialog.y || 200) - 70, windowHeight - 420)), borderRadius: 26, paddingVertical: 8, backgroundColor: isLightTheme ? '#ffffff' : '#1b2b44', borderWidth: 1, borderColor: hairline, elevation: 12, shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 16, shadowOffset: { width: 0, height: 6 } }}>
                            {getChatMenuRows(chatDialog.item).map((row) => (
                              <Pressable key={row.key} onPress={row.run} style={{ minHeight: 52, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center' }}>
                                <Ionicons name={row.icon as any} size={22} color={row.danger ? '#e11d48' : primaryText} style={{ marginRight: 16 }} />
                                <Text style={{ color: row.danger ? '#e11d48' : primaryText, fontSize: 17, fontWeight: row.danger ? '700' : '600', flex: 1 }}>{row.label}</Text>
                                {row.chevron ? <Ionicons name="chevron-forward" size={18} color={secondaryText} /> : null}
                              </Pressable>
                            ))}
                          </View>
                        ) : null}

                        {chatDialog.type === 'rename' ? (
                          <View style={{ position: 'absolute', left: 22, right: 22, top: 110, borderRadius: 24, padding: 20, backgroundColor: isLightTheme ? '#ffffff' : '#1b2b44', borderWidth: 1, borderColor: hairline }}>
                            <Text style={{ color: primaryText, fontSize: 18, fontWeight: '800', marginBottom: 12 }}>Rename chat</Text>
                            <TextInput
                              value={renameText}
                              onChangeText={setRenameText}
                              autoFocus
                              maxLength={80}
                              placeholder="Chat name"
                              placeholderTextColor={secondaryText}
                              returnKeyType="done"
                              onSubmitEditing={handleRenameSubmit}
                              style={{ minHeight: 48, borderRadius: 16, borderWidth: 1, borderColor: hairline, paddingHorizontal: 14, color: primaryText, fontSize: 16 }}
                            />
                            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 16 }}>
                              <Pressable onPress={closeChatDialog} style={{ paddingVertical: 10, paddingHorizontal: 16 }}>
                                <Text style={{ color: secondaryText, fontSize: 16, fontWeight: '700' }}>Cancel</Text>
                              </Pressable>
                              <Pressable onPress={handleRenameSubmit} style={{ paddingVertical: 10, paddingHorizontal: 22, borderRadius: 20, backgroundColor: accentColor, marginLeft: 8 }}>
                                <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '800' }}>Save</Text>
                              </Pressable>
                            </View>
                          </View>
                        ) : null}

                        {chatDialog.type === 'project' ? (
                          <View style={{ position: 'absolute', left: 22, right: 22, top: 110, maxHeight: windowHeight - 260, borderRadius: 24, padding: 20, backgroundColor: isLightTheme ? '#ffffff' : '#1b2b44', borderWidth: 1, borderColor: hairline }}>
                            <Text style={{ color: primaryText, fontSize: 18, fontWeight: '800', marginBottom: 12 }}>Add to project</Text>
                            {libraryProjects.length === 0 ? (
                              <View>
                                <Text style={{ color: secondaryText, fontSize: 15, lineHeight: 22 }}>You have no projects yet. Create one first, then come back to add this chat to it.</Text>
                                <Pressable onPress={() => { closeChatDialog(); setHistoryVisible(false); setProjectVisible(true); }} style={{ marginTop: 14, minHeight: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: accentColor }}>
                                  <Text style={{ color: '#ffffff', fontSize: 15, fontWeight: '800' }}>Create a project</Text>
                                </Pressable>
                              </View>
                            ) : (
                              <ScrollView style={{ maxHeight: windowHeight - 400 }} keyboardShouldPersistTaps="handled">
                                {libraryProjects.map((project) => {
                                  const selected = chatMeta[chatDialog.item.id]?.projectId === project.id;
                                  return (
                                    <Pressable key={project.id} onPress={() => { updateChatMeta(chatDialog.item.id, { projectId: project.id }); closeChatDialog(); }} style={{ minHeight: 50, flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderTopColor: hairline }}>
                                      <Ionicons name="folder-outline" size={20} color={primaryText} style={{ marginRight: 12 }} />
                                      <Text numberOfLines={1} style={{ color: primaryText, fontSize: 16, fontWeight: selected ? '800' : '500', flex: 1 }}>{project.name}</Text>
                                      {selected ? <Ionicons name="checkmark" size={21} color={accentColor} /> : null}
                                    </Pressable>
                                  );
                                })}
                              </ScrollView>
                            )}
                            {chatMeta[chatDialog.item.id]?.projectId ? (
                              <Pressable onPress={() => { updateChatMeta(chatDialog.item.id, { projectId: '' }); closeChatDialog(); }} style={{ marginTop: 10, paddingVertical: 10 }}>
                                <Text style={{ color: '#e11d48', fontSize: 15, fontWeight: '700' }}>Remove from project</Text>
                              </Pressable>
                            ) : null}
                          </View>
                        ) : null}

                        {chatDialog.type === 'pin' ? (
                          <View style={{ position: 'absolute', left: 22, right: 22, top: 110, borderRadius: 24, padding: 20, backgroundColor: isLightTheme ? '#ffffff' : '#1b2b44', borderWidth: 1, borderColor: hairline }}>
                            <Text style={{ color: primaryText, fontSize: 18, fontWeight: '800' }}>
                              {chatDialog.pinMode === 'create' ? 'Set a PIN to lock chats' : chatDialog.pinMode === 'unlock' ? 'This chat is locked' : 'Unlock this chat'}
                            </Text>
                            <Text style={{ color: secondaryText, fontSize: 14, lineHeight: 20, marginTop: 6, marginBottom: 12 }}>
                              {chatDialog.pinMode === 'create' ? 'Choose a 4-digit PIN. You will use it to open your locked chats.' : 'Enter your 4-digit PIN.'}
                            </Text>
                            <TextInput
                              value={pinInput}
                              onChangeText={(text) => { setPinInput(text.replace(/\D/g, '').slice(0, 4)); setPinError(''); }}
                              autoFocus
                              secureTextEntry
                              keyboardType="number-pad"
                              maxLength={4}
                              placeholder="••••"
                              placeholderTextColor={secondaryText}
                              onSubmitEditing={submitChatPin}
                              style={{ minHeight: 52, borderRadius: 16, borderWidth: 1, borderColor: hairline, paddingHorizontal: 14, color: primaryText, fontSize: 22, letterSpacing: 8, textAlign: 'center' }}
                            />
                            {pinError ? <Text style={{ color: '#e11d48', fontSize: 13, marginTop: 8 }}>{pinError}</Text> : null}
                            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 16 }}>
                              <Pressable onPress={closeChatDialog} style={{ paddingVertical: 10, paddingHorizontal: 16 }}>
                                <Text style={{ color: secondaryText, fontSize: 16, fontWeight: '700' }}>Cancel</Text>
                              </Pressable>
                              <Pressable onPress={submitChatPin} style={{ paddingVertical: 10, paddingHorizontal: 22, borderRadius: 20, backgroundColor: accentColor, marginLeft: 8 }}>
                                <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '800' }}>{chatDialog.pinMode === 'create' ? 'Set PIN' : 'Confirm'}</Text>
                              </Pressable>
                            </View>
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                    </SafeAreaView>
                    </View>
                    </Modal>
                    {/* PREMIUM PLANS SCREEN */}
                    {premiumVisible && (
                      <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 103, backgroundColor: pageBg, paddingTop: 24, paddingHorizontal: 18 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 20 }}>
                          <Pressable onPress={() => setPremiumVisible(false)} style={{ padding: 10, marginRight: 12 }} accessibilityLabel="Back from Premium">
                            <Ionicons name="arrow-back" size={24} color={primaryText} />
                          </Pressable>
                          <View>
                            <Text style={{ color: primaryText, fontSize: 25, fontWeight: '800' }}>IK TECH AI Premium</Text>
                            <Text style={{ color: secondaryText, fontSize: 13, marginTop: 3 }}>Choose a plan when payments are enabled</Text>
                          </View>
                        </View>
                        <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
                          <View style={{ backgroundColor: panelBg, borderRadius: 18, borderWidth: 1, borderColor: hairline, padding: 18, marginBottom: 14 }}>
                            <Text style={{ color: primaryText, fontSize: 19, fontWeight: '800' }}>Free</Text>
                            <Text style={{ color: secondaryText, marginTop: 6, lineHeight: 20 }}>Use the free features and the daily limits currently configured for your account.</Text>
                            <Text style={{ color: accentColor, fontWeight: '800', marginTop: 12 }}>Current plan</Text>
                          </View>
                          <View style={{ backgroundColor: panelBg, borderRadius: 18, borderWidth: 1, borderColor: hairline, padding: 18, marginBottom: 14 }}>
                            <Text style={{ color: primaryText, fontSize: 19, fontWeight: '800' }}>Premium Monthly</Text>
                            <Text style={{ color: secondaryText, marginTop: 6, lineHeight: 20 }}>Monthly access to Premium features. Price will be set in the secure payment configuration.</Text>
                            <Text style={{ color: primaryText, fontSize: 14, fontWeight: '700', marginTop: 12 }}>Price: Not configured</Text>
                            <View style={{ marginTop: 12, backgroundColor: '#34465b', borderRadius: 11, padding: 12, alignItems: 'center' }}><Text style={{ color: '#ffffff', fontWeight: '800' }}>Payments not enabled yet</Text></View>
                          </View>
                          <View style={{ backgroundColor: panelBg, borderRadius: 18, borderWidth: 1, borderColor: hairline, padding: 18, marginBottom: 14 }}>
                            <Text style={{ color: primaryText, fontSize: 19, fontWeight: '800' }}>Premium Lifetime</Text>
                            <Text style={{ color: secondaryText, marginTop: 6, lineHeight: 20 }}>One-time lifetime plan. Price will be set separately in the secure payment configuration.</Text>
                            <Text style={{ color: primaryText, fontSize: 14, fontWeight: '700', marginTop: 12 }}>Price: Not configured</Text>
                            <View style={{ marginTop: 12, backgroundColor: '#34465b', borderRadius: 11, padding: 12, alignItems: 'center' }}><Text style={{ color: '#ffffff', fontWeight: '800' }}>Payments not enabled yet</Text></View>
                          </View>
                          <Text style={{ color: secondaryText, fontSize: 12, lineHeight: 18 }}>Important: this screen does not activate Premium or collect money. Payment verification, subscription renewal, credits and the 30% creator-profit ledger must be connected securely on the Worker before purchases can be enabled.</Text>
                        </ScrollView>
                      </View>
                    )}

                    {/* IMAGE SAMPLES: tap one and it opens in the chat */}
                    {imageVisible && (
                    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 102, backgroundColor: pageBg, paddingTop: 24, paddingHorizontal: 18 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 14 }}>
                        <Pressable onPress={() => setImageVisible(false)} style={{ padding: 10, marginRight: 12 }}>
                          <Ionicons name="arrow-back" size={24} color={primaryText} />
                        </Pressable>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: primaryText, fontSize: 25, fontWeight: '700' }}>IK TECH AI Images</Text>
                          <Text style={{ color: secondaryText, fontSize: 13, marginTop: 3 }}>Tap a sample to try it in the chat</Text>
                        </View>
                      </View>
                      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 45 }}>
                        <Text style={{ color: secondaryText, fontSize: 14, lineHeight: 20, marginBottom: 16 }}>You do not need a special screen. Just write in the chat, for example “create a monkey on a tree”, and IK TECH AI sends the picture back as a reply. To edit a photo, attach it and say what to change.</Text>

                        <Text style={{ color: primaryText, fontSize: 17, fontWeight: '800', marginBottom: 10 }}>Create</Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
                          {IMAGE_SAMPLES_CREATE.map((item) => (
                            <Pressable
                              key={item.title}
                              onPress={() => { setImageVisible(false); setDraft(item.prompt); requestAnimationFrame(() => inputRef.current?.focus()); }}
                             style={{ width: '48%', marginBottom: 12, borderRadius: 18, overflow: 'hidden', padding: 14, minHeight: 118,justifyContent: 'space-between' }} 
                            >
                             <Image
  source={{ uri: item.image }}
  style={{
    position: 'absolute',
    width: '100%',
    height: '100%',
    borderRadius: 18,
  }}
  resizeMode="cover"
/>
<View
  style={{
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.42)',
    borderRadius: 18,
  }}
/> 
                              <View>
                                <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '800' }}>{item.title}</Text>
                                <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 3 }} numberOfLines={2}>{item.prompt}</Text>
                              </View>
                            </Pressable>
                          ))}
                        </View>

                        <Text style={{ color: primaryText, fontSize: 17, fontWeight: '800', marginTop: 10, marginBottom: 10 }}>Edit your photo</Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
                          {IMAGE_SAMPLES_EDIT.map((item) => (
                            <Pressable
                              key={item.title}
                              onPress={() => { setImageVisible(false); setDraft(item.prompt); setTimeout(() => setImageSourceVisible(true), 350); }}
                              style={{ width: '48%', marginBottom: 12, borderRadius: 18, overflow: 'hidden', padding: 14, minHeight: 104, justifyContent: 'space-between' }}
                            >
                              <Image
  source={{ uri: item.image }}
  style={{
    position: 'absolute',
    width: '100%',
    height: '100%',
    borderRadius: 18,
  }}
  resizeMode="cover"
/>
<View
  style={{
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.42)',
    borderRadius: 18,
  }}
/>
                              <View>
                                <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '800' }}>{item.title}</Text>
                                <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 3 }}>Choose a photo, then send</Text>
                              </View>
                            </Pressable>
                          ))}
                        </View>

                        {libraryImages.filter((item) => item.name.startsWith('IK TECH AI ')).length > 0 ? (
                          <View>
                            <Text style={{ color: primaryText, fontSize: 17, fontWeight: '800', marginTop: 10, marginBottom: 10 }}>Your creations</Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
                              {libraryImages.filter((item) => item.name.startsWith('IK TECH AI ')).slice(0, 12).map((item) => (
                                <Pressable key={item.id} onPress={() => {
                                  const selectedItem = libraryItems.find((libraryItem) => libraryItem.kind === 'image' && libraryItem.id === item.id);
                                  if (selectedItem) setImageViewerItem(selectedItem);
                                  setImageViewerUri(item.uri);
                                }} style={{ width: '48%', aspectRatio: 1, marginBottom: 12, borderRadius: 16, overflow: 'hidden', backgroundColor: panelBg }}>
                                  <Image source={{ uri: item.uri }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
                                </Pressable>
                              ))}
                            </View>
                          </View>
                        ) : null}
                      </ScrollView>
                    </View>
                    )}

                    {/* PROJECTS SCREEN */}
                    {projectVisible && (
                      <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 104, backgroundColor: pageBg, paddingTop: 24, paddingHorizontal: 18 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 20 }}>
                          <Pressable onPress={() => setProjectVisible(false)} style={{ padding: 10, marginRight: 12 }} accessibilityLabel="Back from Projects">
                            <Ionicons name="arrow-back" size={24} color={primaryText} />
                          </Pressable>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: primaryText, fontSize: 25, fontWeight: '700' }}>Projects</Text>
                            <Text style={{ color: secondaryText, fontSize: 13, marginTop: 3 }}>Organize your work with IK TECH AI</Text>
                          </View>
                          <Pressable onPress={() => { setNewProjectName(''); setNewProjectCategory('Homework'); Alert.alert('New project', 'Enter a project name below, choose a category, then tap Create project.'); }} style={{ padding: 10 }} accessibilityLabel="Start a new project">
                            <Ionicons name="add-circle-outline" size={27} color={accentColor} />
                          </Pressable>
                        </View>
                        <TextInput value={projectSearchText} onChangeText={setProjectSearchText} placeholder="Search projects..." placeholderTextColor={secondaryText} style={{ color: primaryText, backgroundColor: panelBg, borderWidth: 1, borderColor: isLightTheme ? '#d5deea' : '#263a54', borderRadius: 13, padding: 14, marginBottom: 14 }} />
                        <Text style={{ color: primaryText, fontSize: 17, fontWeight: '700', marginBottom: 10 }}>Start your first project</Text>
                        <TextInput value={newProjectName} onChangeText={setNewProjectName} placeholder="Project name" placeholderTextColor={secondaryText} style={{ color: primaryText, backgroundColor: panelBg, borderWidth: 1, borderColor: isLightTheme ? '#d5deea' : '#263a54', borderRadius: 12, padding: 13, marginBottom: 10 }} />
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginBottom: 12 }}>
                          {['Homework', 'Investing', 'Writing', 'Health', 'Travel', 'Programming', 'Research'].map((category) => (
                            <Pressable key={category} onPress={() => setNewProjectCategory(category)} style={{ backgroundColor: newProjectCategory === category ? accentColor : panelBg, borderColor: newProjectCategory === category ? accentColor : (isLightTheme ? '#d5deea' : '#263a54'), borderWidth: 1, borderRadius: 20, paddingHorizontal: 13, paddingVertical: 9, marginRight: 8 }}>
                              <Text style={{ color: newProjectCategory === category ? '#ffffff' : primaryText, fontWeight: '600', fontSize: 12 }}>{category}</Text>
                            </Pressable>
                          ))}
                        </ScrollView>
                        <Pressable disabled={!newProjectName.trim()} onPress={async () => {
                          const name = newProjectName.trim();
                          if (!name) return;
                          const next = [{ id: Date.now().toString(), name, category: newProjectCategory, createdAt: Date.now() }, ...libraryProjects];
                          if (await persistSavedContent('libraryProjects', next)) {
                            setLibraryProjects(next);
                            setNewProjectName('');
                            notify('projects', 'Project created', name);
                            Alert.alert('Project created', `${name} has been added to Projects.`);
                          }
                        }} style={{ backgroundColor: newProjectName.trim() ? accentColor : (isLightTheme ? '#dbe3ee' : '#17283d'), borderRadius: 12, padding: 14, alignItems: 'center', marginBottom: 20, opacity: newProjectName.trim() ? 1 : 0.7 }}>
                          <Text style={{ color: newProjectName.trim() ? '#ffffff' : secondaryText, fontWeight: '800' }}>＋ Create project</Text>
                        </Pressable>
                        <Text style={{ color: primaryText, fontSize: 17, fontWeight: '700', marginBottom: 10 }}>Your projects</Text>
                        <ScrollView contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
                          {libraryProjects.filter((item) => `${item.name} ${item.category}`.toLowerCase().includes(projectSearchText.trim().toLowerCase())).length === 0 ? (
                            <View style={{ alignItems: 'center', paddingVertical: 34 }}>
                              <Ionicons name="folder-open-outline" size={42} color={secondaryText} />
                              <Text style={{ color: secondaryText, marginTop: 12, textAlign: 'center' }}>{projectSearchText.trim() ? 'No matching projects.' : 'No projects yet. Create your first project above.'}</Text>
                            </View>
                          ) : libraryProjects.filter((item) => `${item.name} ${item.category}`.toLowerCase().includes(projectSearchText.trim().toLowerCase())).map((item) => (
                            <Pressable key={item.id} onPress={() => openProject(item)} style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: panelBg, borderColor: isLightTheme ? '#d5deea' : '#263a54', borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 10 }}>
                              <View style={{ width: 42, height: 42, borderRadius: 12, backgroundColor: isLightTheme ? '#e5efff' : '#102d4c', alignItems: 'center', justifyContent: 'center', marginRight: 12 }}><Ionicons name="folder-outline" size={22} color={accentColor} /></View>
                              <View style={{ flex: 1 }}><Text style={{ color: primaryText, fontSize: 15, fontWeight: '700' }}>{item.name}</Text><Text style={{ color: secondaryText, fontSize: 12, marginTop: 4 }}>{item.category}</Text></View>
                              <Pressable onPress={() => openProject(item)} hitSlop={8} style={{ padding: 8 }}><Ionicons name="arrow-forward-circle-outline" size={24} color={accentColor} /></Pressable>
                              <Pressable onPress={() => setProjectToDelete(item)} hitSlop={8} style={{ padding: 8 }}><Ionicons name="trash-outline" size={20} color="#ff8585" /></Pressable>
                            </Pressable>
                          ))}
                        </ScrollView>
                      </View>
                    )}

        {/* LIBRARY SCREEN */}
        {libraryVisible && (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 100, backgroundColor: pageBg, paddingTop: 24 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, marginBottom: 14 }}>
              <Pressable onPress={() => { if (libraryOpenFolderId) setLibraryOpenFolderId(null); else { setLibraryVisible(false); setLibraryQuery(''); } }} style={circleButtonStyle} accessibilityLabel="Back">
                <Ionicons name="arrow-back" size={22} color={primaryText} />
              </Pressable>
              <Text style={{ color: primaryText, fontSize: 18, fontWeight: '700', flex: 1, textAlign: 'center', marginHorizontal: 10 }} numberOfLines={1}>
                {libraryOpenFolderId ? (libraryFolders.find((folder) => folder.id === libraryOpenFolderId)?.name || uiText.libFolders) : uiText.library}
              </Text>
              <Pressable onPress={() => setLibraryMenuOpen(true)} style={circleButtonStyle} accessibilityLabel="Menu">
                <Ionicons name="ellipsis-vertical" size={20} color={primaryText} />
              </Pressable>
            </View>

            {!libraryOpenFolderId ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginBottom: 6 }} contentContainerStyle={{ paddingHorizontal: 14, alignItems: 'center' }}>
                {([['Suggested', uiText.libSuggested], ['Favorites', uiText.libFavorites], ['Folders', uiText.libFolders], ['Images', uiText.libImages], ['All', uiText.libAll]] as const).map(([key, label]) => (
                  <Pressable key={key} onPress={() => setLibraryTab(key)} style={{ paddingHorizontal: 16, paddingVertical: 10, borderRadius: 22, marginRight: 6, backgroundColor: libraryTab === key ? pillBg : 'transparent' }}>
                    <Text style={{ color: libraryTab === key ? primaryText : secondaryText, fontSize: 16, fontWeight: libraryTab === key ? '700' : '500' }}>{label}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}

            {libraryTab === 'Folders' && !libraryOpenFolderId ? (
              visibleLibraryFolders.length === 0 ? (
                <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, paddingBottom: 90 }}>
                  <View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: pillBg, alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
                    <Ionicons name="document-text-outline" size={24} color={primaryText} />
                  </View>
                  <Text style={{ color: primaryText, fontSize: 18, fontWeight: '800', marginBottom: 6 }}>{uiText.addYourFiles}</Text>
                  <Text style={{ color: secondaryText, fontSize: 14, textAlign: 'center', lineHeight: 20, marginBottom: 16 }}>{uiText.addYourFilesDesc}</Text>
                  <Pressable onPress={() => { setNewFolderName(''); setNewFolderModalOpen(true); }} style={{ backgroundColor: accentColor, borderRadius: 22, paddingHorizontal: 20, paddingVertical: 11 }}>
                    <Text style={{ color: '#ffffff', fontWeight: '800' }}>{uiText.newFolder}</Text>
                  </Pressable>
                </View>
              ) : (
                <FlatList
                  data={visibleLibraryFolders}
                  keyExtractor={(folder) => folder.id}
                  contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 110 }}


                  renderItem={({ item: folder }) => (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        paddingVertical: 10,
                      }}
                    >
                      <Pressable
                        onPress={() => setLibraryOpenFolderId(folder.id)}
                        style={{
                          flex: 1,
                          flexDirection: 'row',
                          alignItems: 'center',
                          minWidth: 0,
                        }}
                      >
                        <View
                          style={{
                            width: 46,
                            height: 46,
                            borderRadius: 12,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: panelBg,
                            borderWidth: 1,
                            borderColor: hairline,
                            marginRight: 14,
                          }}
                        >
                          <Ionicons
                            name="folder-outline"
                            size={22}
                            color={accentColor}
                          />
                        </View>

                        <View style={{ flex: 1 }}>
                          <Text
                            style={{
                              color: primaryText,
                              fontSize: 16,
                              fontWeight: '600',
                            }}
                            numberOfLines={1}
                          >
                            {folder.name}
                          </Text>
                          <Text style={{ color: secondaryText, fontSize: 13 }}>
                            {libraryItems.filter((item) => item.folderId === folder.id).length}
                          </Text>
                        </View>
                      </Pressable>

                      <Pressable
                        hitSlop={12}
                        onPress={() => downloadFolder(folder)}
                        accessibilityLabel="Download folder"
                        style={{ padding: 10 }}
                      >
                        <Ionicons
                          name="download-outline"
                          size={21}
                          color={accentColor}
                        />
                      </Pressable>

                      <Pressable
                        hitSlop={12}
                        onPress={() => deleteLibraryFolder(folder)}
                        accessibilityLabel="Delete folder"
                        style={{ padding: 10 }}
                      >
                        <Ionicons
                          name="trash-outline"
                          size={22}
                          color="#ef4444"
                        />
                      </Pressable>
                    </View>
                  )}

                                       />
              )
            ) : (
              <FlatList
                data={visibleLibraryItems}
                keyExtractor={(item) => item.key}
                contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 110 }}
                keyboardShouldPersistTaps="handled"
                ListEmptyComponent={<Text style={{ color: secondaryText, textAlign: 'center', marginTop: 60, paddingHorizontal: 30, lineHeight: 21 }}>{libraryQuery.trim() ? uiText.noResults : 'Nothing here yet. Tap + to add files or photos.'}</Text>}
                renderItem={({ item }) => (
                  <Pressable onPress={() => openLibraryItem(item)} onLongPress={() => setLibraryActiveItem(item)} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 9 }}>
                    <View style={{ marginRight: 14 }}>{renderLibraryThumb(item)}</View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: primaryText, fontSize: 16 }} numberOfLines={2}>{item.name}</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        {item.favorite ? <Ionicons name="bookmark" size={12} color={secondaryText} /> : null}
                        <Text style={{ color: secondaryText, fontSize: 13 }}>{formatLibraryDate(item.createdAt)}{item.size > 0 && item.kind !== 'chat' ? `  ·  ${formatBytes(item.size)}` : ''}</Text>
                      </View>
                    </View>
                    <Pressable hitSlop={10} onPress={() => setLibraryActiveItem(item)} accessibilityLabel="More actions" style={{ padding: 8 }}>
                      <Ionicons name="ellipsis-vertical" size={20} color={secondaryText} />
                    </Pressable>
                  </Pressable>
                )}
              />
            )}

            <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 14 }}>
              <View style={{ flex: 1, height: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 15, backgroundColor: panelBg, borderWidth: 1, borderColor: hairline }}>
                <Ionicons name="search" size={20} color={secondaryText} />
                <TextInput value={libraryQuery} onChangeText={setLibraryQuery} placeholder={uiText.search} placeholderTextColor={secondaryText} style={{ flex: 1, color: primaryText, marginLeft: 9, fontSize: 16, paddingVertical: 0 }} autoCorrect={false} />
                {libraryQuery ? <Pressable onPress={() => setLibraryQuery('')} hitSlop={8}><Ionicons name="close-circle" size={19} color={secondaryText} /></Pressable> : null}
              </View>
              <Pressable onPress={() => setLibraryAddOpen(true)} accessibilityLabel="Add" style={{ width: 50, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', backgroundColor: panelBg, borderWidth: 1, borderColor: hairline }}>
                {librarySaving ? <ActivityIndicator color={accentColor} /> : <Ionicons name="add" size={28} color={primaryText} />}
              </Pressable>
            </View>
          </View>
        )}

        <Modal visible={libraryMenuOpen} transparent animationType="fade" onRequestClose={() => setLibraryMenuOpen(false)}>
          <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }} onPress={() => setLibraryMenuOpen(false)}>
            <Pressable onPress={() => {}} style={sheetStyle}>
              {sheetRow('time-outline', 'Newest first', () => { setLibrarySort('newest'); setLibraryMenuOpen(false); }, false, librarySort === 'newest')}
              {sheetRow('hourglass-outline', 'Oldest first', () => { setLibrarySort('oldest'); setLibraryMenuOpen(false); }, false, librarySort === 'oldest')}
              {sheetRow('text-outline', 'Name (A–Z)', () => { setLibrarySort('name'); setLibraryMenuOpen(false); }, false, librarySort === 'name')}
              {sheetRow('download-outline', libraryOpenFolderId ? 'Download this folder' : libraryTab === 'Folders' ? 'Download all folders' : 'Download all in this list',
                () => downloadMany(libraryOpenFolderId || libraryTab !== 'Folders' ? visibleLibraryItems : libraryItems.filter((item) => !!item.folderId), libraryOpenFolderId ? libraryFolders.find((folder) => folder.id === libraryOpenFolderId)?.name : undefined))}
              {sheetRow('trash-outline', 'Clear Library', clearLibrary, true)}
            </Pressable>
          </Pressable>
        </Modal>

        <Modal visible={libraryAddOpen} transparent animationType="slide" onRequestClose={() => setLibraryAddOpen(false)}>
          <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }} onPress={() => setLibraryAddOpen(false)}>
            <Pressable onPress={() => {}} style={sheetStyle}>
              <View style={{ width: 42, height: 4, borderRadius: 3, backgroundColor: hairline, alignSelf: 'center', marginBottom: 10 }} />
              {sheetRow('document-attach-outline', 'Add files', addFilesToLibrary)}
              {sheetRow('images-outline', 'Add photos', addPhotosToLibrary)}
              {sheetRow('folder-open-outline', uiText.newFolder, () => { setLibraryAddOpen(false); setNewFolderName(''); setNewFolderModalOpen(true); })}
              {sheetRow('image-outline', 'Save images from this chat', saveChatImagesToLibrary)}
              {sheetRow('bookmark-outline', 'Save this conversation', saveConversationToFavorites)}
              <Pressable onPress={() => setLibraryAddOpen(false)} style={{ alignItems: 'center', paddingVertical: 14 }}><Text style={{ color: secondaryText, fontSize: 15, fontWeight: '700' }}>{uiText.cancel}</Text></Pressable>
            </Pressable>
          </Pressable>
        </Modal>

        <Modal visible={!!libraryActiveItem && !libraryMoveOpen} transparent animationType="slide" onRequestClose={() => setLibraryActiveItem(null)}>
          <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }} onPress={() => setLibraryActiveItem(null)}>
            <Pressable onPress={() => {}} style={sheetStyle}>
              {libraryActiveItem ? (
                <>
                  <Text style={{ color: primaryText, fontSize: 16, fontWeight: '800', marginBottom: 2 }} numberOfLines={2}>{libraryActiveItem.name}</Text>
                  <Text style={{ color: secondaryText, fontSize: 12, marginBottom: 8 }}>{formatLibraryDate(libraryActiveItem.createdAt)}{libraryActiveItem.size > 0 ? `  ·  ${formatBytes(libraryActiveItem.size)}` : ''}</Text>
                  {sheetRow('download-outline', 'Download', () => downloadLibraryItem(libraryActiveItem))}
                  {libraryActiveItem.kind !== 'chat' ? sheetRow('chatbox-ellipses-outline', 'Use in chat', () => useLibraryItemInChat(libraryActiveItem)) : null}
                  {sheetRow(libraryActiveItem.favorite ? 'bookmark' : 'bookmark-outline', libraryActiveItem.favorite ? 'Remove from Favorites' : 'Add to Favorites', () => toggleItemFavorite(libraryActiveItem))}
                  {sheetRow('folder-outline', 'Move to folder', () => setLibraryMoveOpen(true))}
                  {sheetRow('trash-outline', uiText.delete, () => deleteLibraryItem(libraryActiveItem), true)}
                </>
              ) : null}
            </Pressable>
          </Pressable>
        </Modal>

        <Modal visible={!!libraryActiveItem && libraryMoveOpen} transparent animationType="slide" onRequestClose={() => setLibraryMoveOpen(false)}>
          <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }} onPress={() => setLibraryMoveOpen(false)}>
            <Pressable onPress={() => {}} style={[sheetStyle, { maxHeight: '70%' }]}>
              <Text style={{ color: primaryText, fontSize: 16, fontWeight: '800', marginBottom: 8 }}>Move to folder</Text>
              <ScrollView>
                {libraryFolders.length === 0 ? <Text style={{ color: secondaryText, paddingVertical: 14 }}>No folders yet. Create one with the + button.</Text> : null}
                {libraryFolders.map((folder) => sheetRow('folder-outline', folder.name, () => { if (libraryActiveItem) moveLibraryItem(libraryActiveItem, folder.id); }, false, libraryActiveItem?.folderId === folder.id))}
                {libraryActiveItem?.folderId ? sheetRow('close-circle-outline', 'Remove from folder', () => { if (libraryActiveItem) moveLibraryItem(libraryActiveItem, null); }) : null}
              </ScrollView>
              <Pressable onPress={() => setLibraryMoveOpen(false)} style={{ alignItems: 'center', paddingVertical: 14 }}><Text style={{ color: secondaryText, fontSize: 15, fontWeight: '700' }}>{uiText.cancel}</Text></Pressable>
            </Pressable>
          </Pressable>
        </Modal>

        <Modal visible={newFolderModalOpen} transparent animationType="fade" onRequestClose={() => setNewFolderModalOpen(false)}>
          <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', paddingHorizontal: 24 }}>
            <View style={{ backgroundColor: panelBg, borderRadius: 20, padding: 18, borderWidth: 1, borderColor: hairline }}>
              <Text style={{ color: primaryText, fontSize: 17, fontWeight: '800', marginBottom: 12 }}>{uiText.newFolder}</Text>
              <TextInput value={newFolderName} onChangeText={setNewFolderName} placeholder={`${uiText.folderName} (e.g. Programming)`} placeholderTextColor={secondaryText} autoFocus style={{ color: primaryText, backgroundColor: rowBg, borderRadius: 12, padding: 13, fontSize: 15, marginBottom: 14 }} onSubmitEditing={createLibraryFolder} />
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
                <Pressable onPress={() => setNewFolderModalOpen(false)} style={{ paddingHorizontal: 16, paddingVertical: 10 }}><Text style={{ color: secondaryText, fontWeight: '700' }}>{uiText.cancel}</Text></Pressable>
                <Pressable onPress={createLibraryFolder} style={{ backgroundColor: accentColor, borderRadius: 12, paddingHorizontal: 18, paddingVertical: 10 }}><Text style={{ color: '#ffffff', fontWeight: '800' }}>{uiText.create}</Text></Pressable>
              </View>
            </View>
          </View>
        </Modal>

        <Modal visible={!!moreMenuMessage} transparent animationType="slide" onRequestClose={() => setMoreMenuMessage(null)}>
          <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }} onPress={() => setMoreMenuMessage(null)}>
            <Pressable onPress={() => {}} style={sheetStyle}>
              {sheetRow('bookmark-outline', 'Save to Favorites', () => { const text = moreMenuMessage?.content || ''; setMoreMenuMessage(null); saveTextToFavorites(text); })}
              {sheetRow('refresh-outline', uiText.regenerate, () => { if (moreMenuMessage) handleRegenerate(moreMenuMessage); })}
              <Pressable onPress={() => setMoreMenuMessage(null)} style={{ alignItems: 'center', paddingVertical: 14 }}><Text style={{ color: secondaryText, fontSize: 15, fontWeight: '700' }}>{uiText.cancel}</Text></Pressable>
            </Pressable>
          </Pressable>
        </Modal>

        {/* MEMORY SCREEN */}
        {memoryVisible && (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 101, backgroundColor: pageBg, paddingTop: 24 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, marginBottom: 16 }}>
              <Pressable onPress={() => setMemoryVisible(false)} style={circleButtonStyle} accessibilityLabel="Back"><Ionicons name="arrow-back" size={22} color={primaryText} /></Pressable>
              <Text style={{ color: primaryText, fontSize: 18, fontWeight: '700' }}>{uiText.memory}</Text>
              <Pressable disabled={!memoryDirty} onPress={saveMemoryProfile} accessibilityLabel="Save" style={[circleButtonStyle, { opacity: memoryDirty ? 1 : 0.45, backgroundColor: memoryDirty ? accentColor : panelBg }]}>
                <Ionicons name="checkmark" size={22} color={memoryDirty ? '#ffffff' : secondaryText} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
              <View style={{ minHeight: 56, borderRadius: 16, paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: rowBg }}>
                <Text style={{ color: primaryText, fontSize: 16, fontWeight: '600' }}>{uiText.enableMemory}</Text>
                <Switch value={memoryEnabled} onValueChange={toggleMemoryEnabled} trackColor={{ false: isLightTheme ? '#c9d1dc' : '#2a3c52', true: accentColor }} thumbColor="#ffffff" />
              </View>
              <Text style={{ color: secondaryText, fontSize: 14, lineHeight: 21, marginTop: 10, marginBottom: 16, paddingHorizontal: 4 }}>
                Let IK TECH AI personalize your experience based on your chats, files, and saved details. Memory may include sensitive info you provide.{' '}
                <Text style={{ color: accentColor }} onPress={() => Alert.alert('About memory', 'When memory is on, IK TECH AI uses your nickname, occupation, notes, saved memories and memory summary to give more relevant answers. You can edit or delete them any time. Turning memory off stops them from being used in chats.')}>Learn more</Text>
              </Text>
              <Pressable onPress={() => { setMemorySummaryVisible(true); if (!memorySummary && memoryEnabled) generateMemorySummary(); }} style={{ minHeight: 56, borderRadius: 16, paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: rowBg, opacity: memoryEnabled ? 1 : 0.6 }}>
                <Text style={{ color: primaryText, fontSize: 16, fontWeight: '600' }}>{uiText.memorySummary}</Text>
                <Ionicons name="chevron-forward" size={20} color={secondaryText} />
              </Pressable>
              <Text style={{ color: secondaryText, fontSize: 14, lineHeight: 21, marginTop: 10, marginBottom: 18, paddingHorizontal: 4 }}>
                View an overview of what IK TECH AI has learned about you. Use{' '}
                <Text style={{ color: accentColor }} onPress={() => memoryAboutRef.current?.focus()}>custom instructions</Text>
                {' '}for information you would like it to always keep in mind. You can still manage your old{' '}
                <Text style={{ color: accentColor }} onPress={() => setSavedMemoriesVisible(true)}>saved memories</Text>.
              </Text>
              <Text style={{ color: secondaryText, fontSize: 15, marginBottom: 8, paddingHorizontal: 4 }}>Your nickname</Text>
              <TextInput value={memoryNickname} onChangeText={setMemoryNickname} editable={memoryEnabled} placeholder="Nickname" placeholderTextColor={secondaryText} style={{ color: primaryText, backgroundColor: rowBg, borderRadius: 16, paddingHorizontal: 15, paddingVertical: 14, fontSize: 16, marginBottom: 18, opacity: memoryEnabled ? 1 : 0.6 }} />
              <Text style={{ color: secondaryText, fontSize: 15, marginBottom: 8, paddingHorizontal: 4 }}>Your occupation</Text>
              <TextInput value={memoryOccupation} onChangeText={setMemoryOccupation} editable={memoryEnabled} placeholder="Engineer, student, etc." placeholderTextColor={secondaryText} style={{ color: primaryText, backgroundColor: rowBg, borderRadius: 16, paddingHorizontal: 15, paddingVertical: 14, fontSize: 16, marginBottom: 18, opacity: memoryEnabled ? 1 : 0.6 }} />
              <Text style={{ color: secondaryText, fontSize: 15, marginBottom: 8, paddingHorizontal: 4 }}>More about you</Text>
              <TextInput ref={memoryAboutRef} value={memoryAbout} onChangeText={setMemoryAbout} editable={memoryEnabled} multiline placeholder="Interests, values, or preferences to keep in mind" placeholderTextColor={secondaryText} style={{ color: primaryText, backgroundColor: rowBg, borderRadius: 16, paddingHorizontal: 15, paddingVertical: 14, fontSize: 16, minHeight: 130, textAlignVertical: 'top', opacity: memoryEnabled ? 1 : 0.6 }} />
            </ScrollView>
          </View>
        )}

        {memorySummaryVisible && (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 102, backgroundColor: pageBg, paddingTop: 24 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, marginBottom: 10 }}>
              <Pressable onPress={() => setMemorySummaryVisible(false)} style={circleButtonStyle} accessibilityLabel="Back"><Ionicons name="arrow-back" size={22} color={primaryText} /></Pressable>
              <View style={{ alignItems: 'center' }}>
                <Text style={{ color: primaryText, fontSize: 17, fontWeight: '700' }}>{uiText.memorySummary}</Text>
                <Text style={{ color: secondaryText, fontSize: 12 }}>{memorySummaryBusy ? 'Updating…' : memoryUpdatedLabel()}</Text>
              </View>
              <Pressable onPress={() => setMemoryMenuOpen(true)} style={circleButtonStyle} accessibilityLabel="Menu"><Ionicons name="ellipsis-vertical" size={20} color={primaryText} /></Pressable>
            </View>
            <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 120 }}>
              {memorySummaryBusy && !memorySummary ? <ActivityIndicator color={accentColor} style={{ marginTop: 40 }} /> : null}
              {!memorySummary && !memorySummaryBusy ? (
                <View style={{ alignItems: 'center', marginTop: 60 }}>
                  <Text style={{ color: secondaryText, textAlign: 'center', lineHeight: 21, marginBottom: 14 }}>No summary yet. IK TECH AI will build one from your saved details and recent chats.</Text>
                  <Pressable onPress={() => generateMemorySummary()} style={{ backgroundColor: accentColor, borderRadius: 22, paddingHorizontal: 20, paddingVertical: 11 }}><Text style={{ color: '#ffffff', fontWeight: '800' }}>Refresh summary</Text></Pressable>
                </View>
              ) : null}
              {memorySections.map((section, sectionIndex) => (
                <View key={`${section.title}-${sectionIndex}`} style={{ marginBottom: 14 }}>
                  {section.title ? <Text style={{ color: primaryText, fontSize: 21, fontWeight: '800', marginBottom: 6 }}>{section.title}</Text> : null}
                  {section.lines.map((line, lineIndex) => (/^[-*•]\s+/.test(line) ? (
                    <Pressable key={lineIndex} onPress={() => { const prompt = line.replace(/^[-*•]\s+/, ''); handleNewChat(); setMemorySummaryVisible(false); setMemoryVisible(false); setDraft(prompt); requestAnimationFrame(() => inputRef.current?.focus()); }} style={{ flexDirection: 'row', paddingVertical: 5 }}>
                      <Text style={{ color: secondaryText, fontSize: 16, marginRight: 8 }}>↳</Text>
                      <Text style={{ color: primaryText, fontSize: 16, lineHeight: 23, flex: 1, textDecorationLine: 'underline' }}>{line.replace(/^[-*•]\s+/, '')}</Text>
                    </Pressable>
                  ) : (
                    <Text key={lineIndex} style={{ color: primaryText, fontSize: 16, lineHeight: 24, marginBottom: 6 }}>{line}</Text>
                  )))}
                </View>
              ))}
            </ScrollView>
            <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 14 }}>
              <View style={{ minHeight: 52, borderRadius: 26, flexDirection: 'row', alignItems: 'center', paddingLeft: 18, paddingRight: 6, backgroundColor: panelBg, borderWidth: 1, borderColor: hairline }}>
                <TextInput value={memoryAskText} onChangeText={setMemoryAskText} placeholder="Ask or update" placeholderTextColor={secondaryText} style={{ flex: 1, color: primaryText, fontSize: 16, paddingVertical: 10 }} editable={!memorySummaryBusy} onSubmitEditing={submitMemoryAsk} returnKeyType="send" />
                <Pressable onPress={submitMemoryAsk} disabled={!memoryAskText.trim() || memorySummaryBusy} style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: memoryAskText.trim() ? accentColor : pillBg }}>
                  {memorySummaryBusy ? <ActivityIndicator color="#ffffff" /> : <Ionicons name="arrow-up" size={20} color={memoryAskText.trim() ? '#ffffff' : secondaryText} />}
                </Pressable>
              </View>
            </View>
          </View>
        )}

        <Modal visible={memoryMenuOpen} transparent animationType="fade" onRequestClose={() => setMemoryMenuOpen(false)}>
          <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }} onPress={() => setMemoryMenuOpen(false)}>
            <Pressable onPress={() => {}} style={sheetStyle}>
              {sheetRow('information-circle-outline', 'About memory', () => { setMemoryMenuOpen(false); Alert.alert('About memory', 'The summary is written by IK TECH AI from your saved details and recent chats. Use “Ask or update” to correct it, or turn memory off at any time.'); })}
              {sheetRow('refresh-outline', 'Refresh summary', () => { setMemoryMenuOpen(false); generateMemorySummary(); })}
              {sheetRow('trash-outline', 'Delete and turn off memory', deleteAndTurnOffMemory, true)}
            </Pressable>
          </Pressable>
        </Modal>

        {/* MEMORY SCREEN */}
                  {savedMemoriesVisible && (
                    <View
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                        zIndex: 103,
                        backgroundColor: pageBg,
                        paddingTop: 24,
                        paddingHorizontal: 18,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          marginBottom: 24,
                        }}
                      >
                        <Pressable
                          onPress={() => setSavedMemoriesVisible(false)}
                          style={{ padding: 10, marginRight: 12 }}
                        >
                          <Ionicons name="arrow-back" size={24} color={primaryText} />
                        </Pressable>

                        <Text
                          style={{
                            color: primaryText,
                            fontSize: 25,
                            fontWeight: '700',
                          }}
                        >
                          Saved memories
                        </Text>
                      </View>

                      <Text
                        style={{
                          color: secondaryText,
                          fontSize: 14,
                          lineHeight: 22,
                          marginBottom: 8,
                        }}
                      >
                        Memories are details you choose to save so IK TECH AI can use them in future conversations.
                      </Text>

                      <ScrollView
                        style={{ flex: 1 }}
                        contentContainerStyle={{ paddingTop: 16, paddingBottom: 40 }}
                        keyboardShouldPersistTaps="handled"
                        showsVerticalScrollIndicator
                      >
                        <Text
                          style={{
                            color: primaryText,
                            fontSize: 18,
                            fontWeight: '600',
                            marginBottom: 14,
                          }}
                        >
                          Your saved memories
                        </Text>

                        <View
                          style={{
                            backgroundColor: panelBg,
                            borderColor: isLightTheme ? '#d5deea' : '#263a54',
                            borderWidth: 1,
                            borderRadius: 18,
                            padding: 16,
                            marginBottom: 20,
                          }}
                        >
                          <Text
                            style={{
                              color: '#ffffff',
                              fontSize: 16,
                              fontWeight: '600',
                              marginBottom: 8,
                            }}
                          >
                            + Add a memory
                          </Text>

                          <Text
                            style={{
                              color: secondaryText,
                              fontSize: 13,
                              lineHeight: 20,
                              marginBottom: 14,
                            }}
                          >
                            Save useful details that you want IK TECH AI to remember in future chats.
                          </Text>

                          <TextInput
                            value={memoryInput}
                            onChangeText={setMemoryInput}
                            placeholder="What would you like IK TECH AI to remember?"
                            placeholderTextColor="#8291a8"
                            multiline
                            style={{
                              color: primaryText,
                              backgroundColor: isLightTheme ? '#eaf0f8' : '#07111f',
                              borderColor: '#30445f',
                              borderWidth: 1,
                              borderRadius: 12,
                              padding: 14,
                              minHeight: 90,
                              textAlignVertical: 'top',
                              marginBottom: 12,
                            }}
                          />

                          <Pressable
                            onPress={async () => {
                              const value = memoryInput.trim();
                              if (!value) {
                                Alert.alert('Memory', 'Write something you want IK TECH AI to remember.');
                                return;
                              }
                              const next = editingMemoryId
                                ? memoryItems.map((item) => item.id === editingMemoryId ? { ...item, text: value } : item)
                                : [{ id: Date.now().toString(), text: value }, ...memoryItems];
                              if (await persistSavedContent('memoryItems', next)) {
                                setMemoryItems(next);
                                setEditingMemoryId(null);
                                setMemoryInput('');
                              }
                            }}
                            style={{
                              backgroundColor: '#2878e5',
                              borderRadius: 12,
                              paddingVertical: 14,
                              alignItems: 'center',
                            }}
                          >
                            <Text
                              style={{
                                color: '#ffffff',
                                fontWeight: '700',
                                fontSize: 15,
                              }}
                            >
                              {editingMemoryId ? 'Save Changes' : '+ Add Memory'}
                            </Text>
                          </Pressable>
                        </View>

                        {memoryItems.map((item) => (
                          <View
                            key={item.id}
                            style={{
                              backgroundColor: panelBg,
                              borderColor: isLightTheme ? '#d5deea' : '#263a54',
                              borderWidth: 1,
                              borderRadius: 16,
                              padding: 16,
                              marginBottom: 12,
                            }}
                          >
                            <Text
                              style={{
                                color: '#ffffff',
                                fontSize: 15,
                                lineHeight: 23,
                              }}
                            >
                              {item.text}
                            </Text>

                            <View
                              style={{
                                flexDirection: 'row',
                                justifyContent: 'flex-end',
                                gap: 20,
                                marginTop: 14,
                              }}
                            >
                              <Pressable
                                onPress={() => {
                                  setMemoryInput(item.text);
                                  setEditingMemoryId(item.id);
                                }}
                              >
                                <Text
                                  style={{
                                    color: '#78b7ff',
                                    fontWeight: '600',
                                  }}
                                >
                                  Edit
                                </Text>
                              </Pressable>

                              <Pressable
                                onPress={async () => {
                                  const next = memoryItems.filter((memory) => memory.id !== item.id);
                                  if (await persistSavedContent('memoryItems', next)) {
                                    setMemoryItems(next);
                                    if (editingMemoryId === item.id) {
                                      setEditingMemoryId(null);
                                      setMemoryInput('');
                                    }
                                  }
                                }}
                              >
                                <Text
                                  style={{
                                    color: '#ff8585',
                                    fontWeight: '600',
                                  }}
                                >
                                  Delete
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                        ))}
                      </ScrollView>
                    </View>
                  )}

          </View>
        </SafeAreaView>
        );
        }

        const baseStyleDefinitions = {
        authScreen: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 24,
        backgroundColor: '#050b14',
        },

        authTitle: {
        color: '#f3f8ff',
        fontSize: 27,
        fontWeight: '900',
        marginTop: 4,
        },

        authSubtitle: {
        color: '#7187a1',
        fontSize: 14,
        marginTop: 7,
        marginBottom: 25,
        textAlign: 'center',
        },

        authInput: {
        width: '100%',
        maxWidth: 430,
        minHeight: 52,
        marginBottom: 12,
        paddingHorizontal: 16,
        borderRadius: 15,
        backgroundColor: '#0a1727',
        borderWidth: 1,
        borderColor: '#19304a',
        color: '#f2f7fc',
        fontSize: 15,
        },

        authError: {
        width: '100%',
        maxWidth: 430,
        marginBottom: 12,
        color: '#ffb9c0',
        fontSize: 12.5,
        lineHeight: 18,
        textAlign: 'center',
        },

        authNotice: {
        width: '100%',
        maxWidth: 430,
        marginBottom: 12,
        color: '#7ee2a8',
        fontSize: 12.5,
        lineHeight: 18,
        textAlign: 'center',
        },

        authButton: {
        width: '100%',
        maxWidth: 430,
        minHeight: 52,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#174c7a',
        marginTop: 4,
        marginBottom: 18,
        },

        authButtonText: {
        color: '#f0f7ff',
        fontSize: 15,
        fontWeight: '800',
        },

        authSwitchText: {
        color: '#79aee0',
        fontSize: 13,
        textAlign: 'center',
        },
        safeArea: {
        flex: 1,
        width: '100%',
        backgroundColor: '#050b14',
        },

        background: {
        flex: 1,
        width: '100%',
        backgroundColor: '#050b14',
        overflow: 'hidden',
        },

        backgroundGlowOne: {
        position: 'absolute',
        width: 280,
        height: 280,
        borderRadius: 140,
        backgroundColor: '#0b2c4f',
        opacity: 0.25,
        top: -120,
        left: -100,
        },

        backgroundGlowTwo: {
        position: 'absolute',
        width: 300,
        height: 300,
        borderRadius: 150,
        backgroundColor: '#102c5a',
        opacity: 0.18,
        bottom: -160,
        right: -120,
        },

        keyboardContainer: {
        flex: 1,
        width: '100%',
        },

        mainContainer: {
        flex: 1,
        width: '100%',
        alignSelf: 'stretch',
        },

        largeMainContainer: {
        width: '100%',
        alignSelf: 'stretch',
        },

        header: {
        width: '100%',
        minHeight: 64,
        paddingHorizontal: 14,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderBottomWidth: 1,
        borderBottomColor: '#142337',
        backgroundColor: '#07111f',
        },

        headerButton: {
        width: 42,
        height: 42,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#0d1b2d',
        borderWidth: 1,
        borderColor: '#19304a',
        },

        headerButtonText: {
        color: '#dcecff',
        fontSize: 22,
        fontWeight: '700',
        },

        headerTitleContainer: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        },
        profileHeaderButton: {
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
        marginLeft: 8,
        },

        profileHeaderButtonText: {
        fontSize: 22,
        },


        headerTitle: {
        color: '#f5f9ff',
        fontSize: 17,
        fontWeight: '800',
        letterSpacing: 0.3,
        },

        headerSubtitle: {
        marginTop: 2,
        color: '#6f8aa8',
        fontSize: 10,
        fontWeight: '600',
        },

        chatWrapper: {
        flex: 1,
        width: '100%',
        alignSelf: 'stretch',
        },

        largeChatWrapper: {
        width: '100%',
        alignSelf: 'stretch',
        },

        chatContent: {
        paddingHorizontal: 14,
        paddingTop: 16,
        paddingBottom: 20,
        width: '100%',
        },
        emptyChatContent: {
        flexGrow: 1,
        justifyContent: 'center',
        },

        emptyState: {
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 20,
        paddingVertical: 30,
        },

        logoCircle: {
        width: 76,
        height: 76,
        borderRadius: 38,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#102d4c',
        borderWidth: 1,
        borderColor: '#28547e',
        marginBottom: 16,
        },

        logoText: {
        color: '#ddecff',
        fontSize: 25,
        fontWeight: '900',
        },

        emptyTitle: {
        color: '#f3f7fd',
        fontSize: 24,
        fontWeight: '900',
        },

        emptySubtitle: {
        color: '#7187a1',
        fontSize: 14,
        marginTop: 5,
        marginBottom: 24,
        },

        suggestions: {
        width: '100%',
        gap: 10,
        },

        suggestionButton: {
        width: '100%',
        minHeight: 48,
        paddingHorizontal: 16,
        borderRadius: 15,
        justifyContent: 'center',
        backgroundColor: '#0b1727',
        borderWidth: 1,
        borderColor: '#19304a',
        },

        suggestionText: {
        color: '#bcd0e8',
        fontSize: 14,
        },

        messageRow: {
        width: '100%',
        marginBottom: 12,
        flexDirection: 'row',
        },

        userMessageRow: {
        justifyContent: 'flex-end',
        },

        assistantMessageRow: {
        justifyContent: 'flex-start',
        },

        messageBubble: {
        maxWidth: '88%',
        borderRadius: 18,
        paddingHorizontal: 14,
        paddingVertical: 11,
        },

        userBubble: {
        backgroundColor: '#174c7a',
        borderBottomRightRadius: 5,
        },

        assistantBubble: {
        backgroundColor: '#0c1828',
        borderWidth: 1,
        borderColor: '#1a3048',
        borderBottomLeftRadius: 5,
        },

        typingBubble: {
        paddingVertical: 14,
        paddingHorizontal: 16,
        },

        messageContent: {
        flexShrink: 1,
        },

        messageText: {
        color: '#f4f8fd',
        fontSize: 14.5,
        lineHeight: 21,
        },

        markdownText: {
        color: '#f4f8fd',
        fontSize: 14.5,
        lineHeight: 21,
        },

        markdownBold: {
        fontWeight: '800',
        },

        markdownItalic: {
        fontStyle: 'italic',
        },

        markdownStrike: {
        textDecorationLine: 'line-through',
        },

        markdownCode: {
        fontFamily:
        Platform.OS === 'ios'
        ? 'Menlo'
        : 'monospace',
        backgroundColor: '#16263b',
        color: '#d7e8ff',
        },

        markdownH1: {
        color: '#ffffff',
        fontSize: 21,
        lineHeight: 27,
        fontWeight: '900',
        marginBottom: 5,
        },

        markdownH2: {
        color: '#ffffff',
        fontSize: 18,
        lineHeight: 24,
        fontWeight: '800',
        marginBottom: 4,
        },

        markdownH3: {
        color: '#ffffff',
        fontSize: 16,
        lineHeight: 22,
        fontWeight: '800',
        marginBottom: 3,
        },

        markdownSpacer: {
        height: 7,
        },

        markdownListRow: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'flex-start',
        },

        markdownBullet: {
        color: '#70a9e8',
        fontSize: 16,
        width: 18,
        lineHeight: 21,
        },

        markdownNumber: {
        color: '#70a9e8',
        fontSize: 14.5,
        width: 24,
        lineHeight: 21,
        },

        markdownListText: {
        flex: 1,
        },
        markdownQuote: {
        borderLeftWidth: 3,
        borderLeftColor: '#3973ad',
        paddingLeft: 9,
        marginVertical: 2,
        },

        codeBlock: {
        width: '100%',
        marginVertical: 6,
        padding: 12,
        borderRadius: 10,
        backgroundColor: '#07111d',
        borderWidth: 1,
        borderColor: '#1c3854',
        },

        codeBlockText: {
        color: '#d7e8ff',
        fontSize: 12.5,
        lineHeight: 19,
        fontFamily:
        Platform.OS === 'ios'
        ? 'Menlo'
        : 'monospace',
        },

        messageImage: {
        width: 220,
        height: 220,
        borderRadius: 13,
        marginBottom: 8,
        backgroundColor: '#07111d',
        },

        typingDots: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        },

        typingDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: '#7ca9d8',
        },

        errorBox: {
        marginHorizontal: 12,
        marginBottom: 8,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 12,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: '#28151a',
        borderWidth: 1,
        borderColor: '#5d2730',
        },

        errorText: {
        flex: 1,
        color: '#ffb9c0',
        fontSize: 12.5,
        lineHeight: 18,
        },

        errorClose: {
        color: '#ffccd1',
        fontSize: 22,
        marginLeft: 8,
        },

        selectedImageContainer: {
        width: '100%',
        paddingHorizontal: 12,
        paddingBottom: 8,
        position: 'relative',
        },

        selectedImage: {
        width: 82,
        height: 82,
        borderRadius: 12,
        backgroundColor: '#0d1928',
        },

        removeImageButton: {
        position: 'absolute',
        left: 76,
        top: -7,
        width: 25,
        height: 25,
        borderRadius: 13,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#17283b',
        borderWidth: 1,
        borderColor: '#36516c',
        },

        removeImageText: {
        color: '#ffffff',
        fontSize: 18,
        lineHeight: 20,
        },

        inputArea: {
        width: '100%',
        paddingHorizontal: 10,
        paddingTop: 8,
        paddingBottom: 10,
        backgroundColor: '#050b14',
        },

        inputInner: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'flex-end',
        minHeight: 54,
        padding: 6,
        borderRadius: 19,
        backgroundColor: '#0a1727',
        borderWidth: 1,
        borderColor: '#19304a',
        },

        largeInputInner: {
        width: '100%',
        alignSelf: 'stretch',
        },

        attachButton: {
        width: 40,
        height: 42,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        },

        attachText: {
        color: '#91b5d8',
        fontSize: 27,
        fontWeight: '300',
        },

        textInput: {
        flex: 1,
        minHeight: 42,
        maxHeight: 130,
        paddingHorizontal: 8,
        paddingTop: 10,
        paddingBottom: 8,
        color: '#f2f7fc',
        fontSize: 15,
        lineHeight: 21,
        },

        sendButton: {
        width: 42,
        height: 42,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '@accent',
        },

        sendButtonActive: {
        backgroundColor: '@accent',
        },

        sendButtonText: {
        color: '#e6f3ff',
        fontSize: 20,
        },

        inputMicButton: {
        width: 42,
        height: 42,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#102036',
        },

        inputMicButtonActive: {
        backgroundColor: '@accent',
        },

        inputMicText: {
        color: '#e6f3ff',
        fontSize: 20,
        },

        pressed: {
        opacity: 0.65,
        },

        disabled: {
        opacity: 0.45,
        },

        voiceModal: {
        flex: 1,
        width: '100%',
        backgroundColor: '#030913',
        overflow: 'hidden',
        },

        voiceBackgroundGlow: {
        position: 'absolute',
        width: 360,
        height: 360,
        borderRadius: 180,
        backgroundColor: '@accent',
        opacity: 0.3,
        alignSelf: 'center',
        top: '28%',
        },

        voiceHeader: {
        height: 64,
        paddingHorizontal: 15,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        },

        voiceCloseButton: {
        width: 42,
        height: 42,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#0d1a2a',
        borderWidth: 1,
        borderColor: '#1c334b',
        },

        voiceCloseText: {
        color: '#dbeaff',
        fontSize: 28,
        lineHeight: 30,
        },

        voiceHeaderTitle: {
        color: '#f4f8ff',
        fontSize: 17,
        fontWeight: '800',
        },

        voiceHeaderSpacer: {
        width: 42,
        },

        voiceCenter: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 24,
        },

        voiceOrb: {
        width: 170,
        height: 170,
        borderRadius: 85,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '@accent30',
        borderWidth: 2,
        borderColor: '@accent',
        shadowOpacity: 0.3,
        shadowRadius: 30,
        elevation: 15,
        },

        voiceOrbListening: {
        width: 190,
        height: 190,
        borderRadius: 95,
        borderColor: '@accent',
        backgroundColor: '@accent55',
        },

        voiceOrbSpeaking: {
        borderColor: '@accent',
        backgroundColor: '@accent55',
        },

        voiceOrbText: {
        color: '#eaf5ff',
        fontSize: 42,
        fontWeight: '900',
        },

        voiceTitle: {
        color: '#f5f9ff',
        fontSize: 24,
        fontWeight: '800',
        marginTop: 32,
        },

        voiceSubtitle: {
        color: '#7188a2',
        fontSize: 14,
        marginTop: 8,
        textAlign: 'center',
        },

        stopSpeakingButton: {
        marginTop: 22,
        paddingHorizontal: 18,
        paddingVertical: 10,
        borderRadius: 15,
        backgroundColor: '#14263a',
        borderWidth: 1,
        borderColor: '#284761',
        },

        stopSpeakingText: {
        color: '#c9def2',
        fontSize: 13,
        fontWeight: '700',
        },

        voiceBottom: {
        alignItems: 'center',
        paddingBottom: 35,
        },

        voiceMicButton: {
        width: 76,
        height: 76,
        borderRadius: 38,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '@accent',
        borderWidth: 1,
        borderColor: '@accent',
        },

        voiceMicButtonActive: {
        backgroundColor: '#5a2830',
        borderColor: '#9d4a57',
        },

        voiceMicText: {
        fontSize: 28,
        color: '#ffffff',
        },

        voiceHint: {
        color: '#667d97',
        fontSize: 12,
        marginTop: 12,
        textAlign: 'center',
        },

        historyOverlay: {
        flex: 1,
        width: '100%',
        backgroundColor: '#061326',
        flexDirection: 'column',
        },

        historySafeArea: {
        flex: 1,
        width: '100%',
        height: '100%',
        alignSelf: 'stretch',
        backgroundColor: '#061326',
        },

        historyPanel: {
        flex: 1,
        width: '100%',
        minWidth: 0,
        backgroundColor: '#061326',
        borderRightWidth: 0,
        borderRightColor: '#174b80',
        elevation: 12,
        },

        largeHistoryPanel: {
        width: '100%',
        maxWidth: 650,
        alignSelf: 'center',
        borderLeftWidth: 1,
        borderLeftColor: '#1a3047',
        borderRightWidth: 1,
        borderRightColor: '#1a3047',
        },

        historyHeader: {
        minHeight: 78,
        paddingHorizontal: 18,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderBottomWidth: 1,
        borderBottomColor: '#4d8dce',
        },

        historyTitle: {
        color: '#f3f8ff',
        fontSize: 20,
        fontWeight: '800',
        },

        historySubtitle: {
        color: '#d1e7ff',
        fontSize: 12,
        marginTop: 3,
        },

        historyCloseButton: {
        width: 42,
        height: 42,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#1b5791',
        },

        historyCloseText: {
        color: '#d8e8fa',
        fontSize: 27,
        lineHeight: 30,
        },

        newChatHistoryButton: {
        margin: 14,
        minHeight: 48,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#164a76',
        },

        newChatHistoryText: {
        color: '#f0f7ff',
        fontSize: 14,
        fontWeight: '800',
        },

        historyList: {
        paddingHorizontal: 12,
        paddingBottom: 12,
        },

        historyItem: {
        width: '100%',
        minHeight: 68,
        marginBottom: 8,
        borderRadius: 14,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: '#174a7d',
        borderWidth: 1,
        borderColor: '#3d7db9',
        },

        historyItemActive: {
        borderColor: '#8cc5ff',
        backgroundColor: '#205b92',
        },

        historyItemMain: {
        flex: 1,
        paddingHorizontal: 14,
        paddingVertical: 11,
        },

        historyItemTitle: {
        color: '#eaf3fd',
        fontSize: 14,
        fontWeight: '700',
        },

        historyItemPreview: {
        color: '#c0dcf8',
        fontSize: 11.5,
        marginTop: 5,
        },

        deleteHistoryButton: {
        width: 44,
        height: 54,
        alignItems: 'center',
        justifyContent: 'center',
        },

        deleteHistoryText: {
        fontSize: 16,
        opacity: 0.75,
        },

        noHistory: {
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 80,
        },

        noHistoryIcon: {
        fontSize: 36,
        marginBottom: 12,
        },

        noHistoryText: {
        color: '#687f99',
        fontSize: 14,
        },

        clearHistoryButton: {
        margin: 14,
        minHeight: 45,
        borderRadius: 13,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#21151a',
        borderWidth: 1,
        borderColor: '#51272e',
        },

        clearHistoryText: {
        color: '#e9aeb5',
        fontSize: 13,
        fontWeight: '700',
        },

        largeWidthBox: {
        width: '100%',
        alignSelf: 'stretch',
        },
        profileScreen: {
        flex: 1,
        backgroundColor: '#050b14',
        },

        profileTopBar: {
        minHeight: 64,
        paddingHorizontal: 14,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderBottomWidth: 1,
        borderBottomColor: '#142337',
        backgroundColor: '#07111f',
        },

        profileBackButton: {
        width: 42,
        height: 42,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#0d1b2d',
        },

        profileBackText: {
        color: '#dcecff',
        fontSize: 24,
        },

        profileTopTitle: {
        color: '#f5f9ff',
        fontSize: 18,
        fontWeight: '800',
        },

        profileTopSpacer: {
        width: 42,
        },

        profileContent: {
        flex: 1,
        alignItems: 'center',
        paddingHorizontal: 20,
        paddingTop: 30,
        },

        profileLargeImage: {
        width: 112,
        height: 112,
        borderRadius: 56,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#102d4c',
        borderWidth: 2,
        borderColor: '#28547e',
        position: 'relative',
        },

        profileLargeImageActual: {
        width: 108,
        height: 108,
        borderRadius: 54,
        },

        profileInitialsLarge: {
        color: '#ddecff',
        fontSize: 32,
        fontWeight: '900',
        },

        profileEditBadge: {
        position: 'absolute',
        right: -2,
        bottom: -2,
        width: 34,
        height: 34,
        borderRadius: 17,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#174c7a',
        borderWidth: 2,
        borderColor: '#050b14',
        },

        profileEditBadgeText: {
        fontSize: 15,
        },

        profileName: {
        color: '#f5f9ff',
        fontSize: 23,
        fontWeight: '900',
        marginTop: 16,
        marginBottom: 20,
        },

        profileInfoBox: {
        width: '100%',
        maxWidth: 430,
        paddingHorizontal: 16,
        paddingVertical: 13,
        marginBottom: 10,
        borderRadius: 14,
        backgroundColor: '#0a1727',
        borderWidth: 1,
        borderColor: '#19304a',
        },

        profileInfoLabel: {
        color: '#7187a1',
        fontSize: 11,
        marginBottom: 5,
        },

        profileInfoValue: {
        color: '#edf5ff',
        fontSize: 14,
        fontWeight: '600',
        },

        profileActionButton: {
        width: '100%',
        maxWidth: 430,
        minHeight: 50,
        marginTop: 8,
        marginBottom: 12,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#174c7a',
        },

        profileActionText: {
        color: '#f0f7ff',
        fontSize: 14,
        fontWeight: '800',
        },

        profileMenuButton: {
        width: '100%',
        maxWidth: 430,
        minHeight: 52,
        marginTop: 8,
        paddingHorizontal: 15,
        borderRadius: 14,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: '#0a1727',
        borderWidth: 1,
        borderColor: '#19304a',
        },

        profileMenuIcon: {
        fontSize: 20,
        width: 34,
        },

        profileMenuText: {
        flex: 1,
        color: '#eaf3fd',
        fontSize: 14,
        fontWeight: '700',
        },

        profileMenuArrow: {
        color: '#7892ad',
        fontSize: 20,
        },

        securitySectionTitle: {
        width: '100%',
        maxWidth: 430,
        color: '#f3f8ff',
        fontSize: 20,
        fontWeight: '800',
        marginBottom: 18,
        },

        profileSetupImageButton: {
        width: 92,
        height: 92,
        borderRadius: 46,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#102d4c',
        borderWidth: 1,
        borderColor: '#28547e',
        marginBottom: 8,
        overflow: 'hidden',
        },

        profileSetupImage: {
        width: 90,
        height: 90,
        borderRadius: 45,
        },

        profileSetupImageText: {
        color: '#a9c7e5',
        fontSize: 30,
        },

        profilePhotoHint: {
        color: '#7187a1',
        fontSize: 12,
        marginBottom: 18,
        },

        profileHeaderImage: {
        width: 36,
        height: 36,
        borderRadius: 18,
        },

        profileHeaderInitials: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        textAlignVertical: 'center',
        backgroundColor: '#174c7a',
        color: '#ffffff',
        fontSize: 12,
        fontWeight: '900',
        },

        historyActionRow: {
        flexDirection: 'row',
        paddingHorizontal: 14,
        paddingTop: 12,
        paddingBottom: 4,
        },

        historySearchMenuButton: {
        width: '100%',
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        borderRadius: 12,
        backgroundColor: '#0a2543',
        borderWidth: 1,
        borderColor: '#1c4b78',
        gap: 10,
        },

        historyActionButton: {
        flex: 1,
        minHeight: 54,
        paddingHorizontal: 4,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#1b5791',
        borderWidth: 1,
        borderColor: '#6eb4ff',
        },

        historyActionIcon: {
        color: '#ffffff',
        fontSize: 20,
        marginBottom: 2,
        },

        historyActionText: {
        color: '#ffffff',
        fontSize: 11,
        fontWeight: '800',
        },

        historySearchWrap: {
        marginHorizontal: 12,
        marginTop: 8,
        marginBottom: 2,
        minHeight: 46,
        flexDirection: 'row',
        alignItems: 'center',
        borderRadius: 12,
        backgroundColor: '#0c2d50',
        borderWidth: 1,
        borderColor: '#8cc5ff',
        },

        historySearchInput: {
        flex: 1,
        color: '#ffffff',
        paddingHorizontal: 12,
        paddingVertical: 10,
        fontSize: 14,
        },

        historySearchClose: {
        width: 38,
        alignItems: 'center',
        justifyContent: 'center',
        },

        historySearchCloseText: {
        color: '#ffffff',
        fontSize: 24,
        },

        historyQuickLinks: {
        width: '100%',
        paddingHorizontal: 14,
        paddingTop: 10,
        flexDirection: 'column',
        gap: 8,
        },

        historyQuickLink: {
        width: '100%',
        minHeight: 46,
        paddingHorizontal: 13,
        borderRadius: 12,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: '@accent',
        borderWidth: 1,
        borderColor: '@accent',
        },

        historyQuickIcon: {
        fontSize: 18,
        marginRight: 9,
        },

        historyQuickText: {
        color: '@onaccent',
        fontSize: 13,
        fontWeight: '700',
        },

        conversationsLabel: {
        width: '100%',
        alignSelf: 'stretch',
        paddingHorizontal: 16,
        paddingTop: 14,
        paddingBottom: 8,
        color: '#8da5bd',
        fontSize: 13,
        fontWeight: '800',
        },

        historyBottomBar: {
        width: '100%',
        minHeight: 68,
        paddingHorizontal: 14,
        paddingVertical: 10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderTopWidth: 1,
        borderTopColor: '#172a40',
        backgroundColor: '#061326',
        },

        clearHistorySmallButton: {
        minHeight: 42,
        paddingHorizontal: 12,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#0b2a4c',
        borderWidth: 1,
        borderColor: '#214e7a',
        },

        clearHistorySmallText: {
        color: '#c5ddf7',
        fontSize: 12,
        fontWeight: '700',
        },

        bottomNewChatButton: {
        width: 46,
        height: 42,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#164a76',
        },

        bottomNewChatText: {
        color: '#f0f7ff',
        fontSize: 18,
        },

        historyProfileButton: {
        width: 42,
        height: 42,
        borderRadius: 21,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#102d4c',
        overflow: 'hidden',
        },

        historyProfileImage: {
        width: 42,
        height: 42,
        borderRadius: 21,
        },

        historyProfileInitials: {
        color: '#ffffff',
        fontSize: 12,
        fontWeight: '900',
        },
        historyDivider: {
        height: 2,
        backgroundColor: '#173d63',
        width: '100%',
        marginVertical: 8,
        },
        } as const;

        const baseStyles = StyleSheet.create(baseStyleDefinitions);

        export default function HomeScreen() {
        return (
        <>
        <HomeScreenMain />
        <AppDialogHost />
        <NoticeBannerHost />
        <ToastHost />
        </>
        );
        }




