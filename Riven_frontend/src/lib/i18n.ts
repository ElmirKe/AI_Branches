import { useSyncExternalStore } from "react";

/**
 * Языки интерфейса. Выбранный язык хранится в браузере (localStorage) и
 * отправляется на сервер: ИИ отвечает на нём, пока пользователь сам не попросит другой.
 */
export type Lang = "ru" | "en";
export const LANGS: { id: Lang; label: string }[] = [
  { id: "ru", label: "Русский" },
  { id: "en", label: "English" },
];

const KEY = "riven.lang";

function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "ru" || saved === "en") return saved;
  } catch {
    /* хранилище недоступно */
  }
  return "ru";
}

let current: Lang = initial();
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang) {
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* не страшно: язык просто не запомнится */
  }
  document.documentElement.lang = lang;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Текущий язык; компонент перерисуется при смене языка. */
export function useLang(): Lang {
  return useSyncExternalStore(subscribe, getLang, getLang);
}

/** Склонение: русские три формы или английские две. */
export function countWord(n: number, lang: Lang, ru: [string, string, string], en: [string, string]): string {
  if (lang === "en") return `${n} ${n === 1 ? en[0] : en[1]}`;
  const m10 = n % 10;
  const m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? ru[0] : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? ru[1] : ru[2];
  return `${n} ${w}`;
}

const ru = {
  newChat: "Новый чат",
  newChatBtn: "+ Новый чат",
  empty: "пусто",
  messages: (n: number) => countWord(n, "ru", ["сообщение", "сообщения", "сообщений"], ["", ""]),
  saving: "Сохраняем…",
  saveError: "Не удалось сохранить, повторяем…",
  saved: "Сохранено",
  signOut: "Выйти",
  settings: "Настройки",
  close: "Закрыть",
  account: "Аккаунт",
  loggedInAs: "Вы вошли как",
  localMode: "Вход не настроен: чаты хранятся только в этой вкладке.",
  appearance: "Тема",
  light: "Светлая",
  dark: "Тёмная",
  layout: "Расположение веток",
  horizontal: "Горизонтально",
  vertical: "Вертикально",
  horizontalHint: "Дерево растёт слева направо",
  verticalHint: "Дерево растёт сверху вниз",
  language: "Язык",
  languageHint: "Интерфейс и ответы ИИ. ИИ отвечает на этом языке, пока вы сами не попросите другой.",
  you: "Вы",
  assistant: "Ассистент",
  merge: "Объединение",
  typing: "Печатает…",
  expandList: (n: number) => `Разложить (${n})`,
  collapse: "Свернуть",
  mergedCount: (n: number) => `Объединены (${n})`,
  mainBranch: "Основная",
  family: "Семья",
  merged: "Объединённые",
  modelSees: (n: number) =>
    `ИИ видит только эту ветку: ${countWord(n, "ru", ["сообщение", "сообщения", "сообщений"], ["", ""])} от начала.`,
  forcedTitle: "У этой карточки уже есть продолжение. Напишите сообщение, и оно начнёт новую ветку",
  forcedNote: "У карточки уже есть продолжение, сообщение начнёт новую ветку",
  newBranchNote: "Новая ветка от этой карточки",
  branch: "Новая ветка",
  branchSend: "Создать ветку",
  combine: "Объединить",
  send: "Отправить",
  branchPlaceholder: "Сообщение новой ветки…",
  continuePlaceholder: "Продолжить ветку…",
  backToTree: "К дереву",
  chats: "Чаты",
  mergeHint: (b: string, avail: number, chosen: number) =>
    `Отметьте на холсте ветки, которые объедините с «${b}»: можно ${avail}, выбрано ${chosen}`,
  mergeBtn: (n: number) => (n > 0 ? `Объединить ${countWord(n + 1, "ru", ["ветку", "ветки", "веток"], ["", ""])}` : "Объединить"),
  cancel: "Отмена",
  startTitle: "Начните разговор",
  startText: "Любой ответ можно продолжить или начать от него новую ветку. Так вы исследуете несколько направлений одного вопроса и не теряете нить.",
  startPlaceholder: "Напишите вопрос…",
  ideasCap: "Например",
  ideas: [
    "Как спланировать запуск нового продукта?",
    "Объясни инфляцию и что на неё влияет",
    "Помоги выбрать специальность в университете",
  ],
  examples: "Примеры вопросов",
  welcomeBack: "С возвращением",
  createAccount: "Создать аккаунт",
  signInSub: "Войдите, чтобы продолжить ваши чаты.",
  signUpSub: "Чтобы ваши чаты сохранялись между устройствами.",
  start: "Начать",
  canvasHint: "Нажмите на карточку, чтобы открыть её ветку. ИИ видит только путь от первого сообщения до неё.",
  treeDirection: "Направление дерева",
  loadingChats: "Загружаем ваши чаты…",
  loading: "Загрузка…",
  // вход
  authSub: "Чаты-деревья с ветками. Войдите, чтобы ваши чаты сохранялись.",
  email: "Почта",
  password: "Пароль",
  wait: "Подождите…",
  signIn: "Войти",
  signUp: "Зарегистрироваться",
  toSignUp: "Нет аккаунта? Зарегистрироваться",
  toSignIn: "Уже есть аккаунт? Войти",
  checkMail: "Мы отправили письмо со ссылкой. Подтвердите почту и затем войдите.",
  errBadLogin: "Неверная почта или пароль.",
  errExists: "Эта почта уже зарегистрирована. Войдите.",
  errShort: "Пароль слишком короткий: нужно минимум 6 символов.",
  errNotConfirmed: "Почта не подтверждена: откройте письмо для подтверждения и перейдите по ссылке.",
  errRate: "Слишком много попыток. Подождите минуту и повторите.",
  errEmail: "Проверьте адрес почты.",
  errNetwork: "Нет связи с сервером. Проверьте интернет.",
  errSignIn: "Не удалось выполнить вход.",
  // ответы
  errTimeout: "Сервер не ответил за 60 секунд.",
  errConnect: (_url: string) => "Не удалось связаться с сервером. Попробуйте ещё раз через минуту.",
  errStatus: (code: number) => `Сервер ответил ошибкой ${code}.`,
  errEmpty: "Сервер вернул пустой ответ.",
  errReply: "Не удалось получить ответ.",
  mergeText: (names: string) => `Объединены ветки: ${names}.`,
  mergeBranch: "Объединение",
  imageMsg: "Картинка",
  imageNote: "(к сообщению была приложена картинка)",
  attach: "Прикрепить картинку",
  removeImage: "Убрать картинку",
  openImage: "Открыть картинку",
  imgType: "Можно прикреплять только картинки.",
  imgSize: "Картинка больше 20 МБ.",
  imgMax: "Не больше 3 картинок в одном сообщении.",
  imgDecode: "Не получилось открыть картинку. Попробуйте JPG или PNG, например сделайте скриншот.",
  imgLoading: "Картинка обрабатывается…",
  rename: "Переименовать",
  delete: "Удалить",
  deleteAsk: "Удалить чат насовсем?",
  chatActions: "Действия с чатом",
  chatName: "Название чата",
  google: "Войти через Google",
  code: "код",
  copy: "Копировать",
  copied: "Скопировано",
  resizePanel: "Потяните, чтобы изменить ширину. Двойной щелчок — обычная ширина",
  splitQuestion: (n: number, item: string) =>
    `Давай подробно разберём пункт ${n}: «${item}». Расскажи, какие здесь есть варианты, что важно учесть и с чего начать.`,
  or: "или по почте",
};

type Dict = typeof ru;

const en: Dict = {
  newChat: "New chat",
  newChatBtn: "+ New chat",
  empty: "empty",
  messages: (n) => countWord(n, "en", ["", "", ""], ["message", "messages"]),
  saving: "Saving…",
  saveError: "Couldn't save, retrying…",
  saved: "Saved",
  signOut: "Sign out",
  settings: "Settings",
  close: "Close",
  account: "Account",
  loggedInAs: "Signed in as",
  localMode: "Sign-in is not set up: chats live only in this tab.",
  appearance: "Theme",
  light: "Light",
  dark: "Dark",
  layout: "Branch layout",
  horizontal: "Horizontal",
  vertical: "Vertical",
  horizontalHint: "The tree grows left to right",
  verticalHint: "The tree grows top to bottom",
  language: "Language",
  languageHint: "Interface and AI replies. The AI answers in this language until you ask it for another one.",
  you: "You",
  assistant: "Assistant",
  merge: "Combined",
  typing: "Typing…",
  expandList: (n) => `Split into ${n}`,
  collapse: "Collapse",
  mergedCount: (n) => `Combined (${n})`,
  mainBranch: "Main",
  family: "Family",
  merged: "Combined",
  modelSees: (n) => `The AI sees only this branch: ${countWord(n, "en", ["", "", ""], ["message", "messages"])} from the start.`,
  forcedTitle: "This card already has a continuation. Type a message and it will start a new branch",
  forcedNote: "This card already has a continuation, your message will start a new branch",
  newBranchNote: "New branch from this card",
  branch: "New branch",
  branchSend: "Create branch",
  combine: "Combine",
  send: "Send",
  branchPlaceholder: "Message for the new branch…",
  continuePlaceholder: "Continue this branch…",
  backToTree: "Back to tree",
  chats: "Chats",
  mergeHint: (b, avail, chosen) => `On the canvas, select the branches to combine with "${b}": ${avail} available, ${chosen} selected`,
  mergeBtn: (n) => (n > 0 ? `Combine ${n + 1} branches` : "Combine"),
  cancel: "Cancel",
  startTitle: "Start a conversation",
  startText: "You can continue any answer or start a new branch from it, so you can explore several directions of one question without losing the thread.",
  startPlaceholder: "Ask a question…",
  ideasCap: "For example",
  ideas: [
    "How do I plan a new product launch?",
    "Explain inflation and what drives it",
    "Help me choose a university major",
  ],
  examples: "Example questions",
  welcomeBack: "Welcome back",
  createAccount: "Create an account",
  signInSub: "Sign in to continue your chats.",
  signUpSub: "So your chats are saved across devices.",
  start: "Start",
  canvasHint: "Click a card to open its branch. The AI only sees the path from the first message to that card.",
  treeDirection: "Tree direction",
  loadingChats: "Loading your chats…",
  loading: "Loading…",
  authSub: "Tree-shaped chats with branches. Sign in to keep your chats.",
  email: "Email",
  password: "Password",
  wait: "Please wait…",
  signIn: "Sign in",
  signUp: "Sign up",
  toSignUp: "No account? Sign up",
  toSignIn: "Already have an account? Sign in",
  checkMail: "We sent you a link. Confirm your email, then sign in.",
  errBadLogin: "Wrong email or password.",
  errExists: "This email is already registered. Please sign in.",
  errShort: "The password is too short: at least 6 characters.",
  errNotConfirmed: "Email not confirmed: open the confirmation email and follow the link.",
  errRate: "Too many attempts. Wait a minute and try again.",
  errEmail: "Check the email address.",
  errNetwork: "No connection to the server. Check your internet.",
  errSignIn: "Couldn't sign in.",
  errTimeout: "The server didn't answer within 60 seconds.",
  errConnect: () => "Couldn't reach the server. Please try again in a minute.",
  errStatus: (code) => `The server returned error ${code}.`,
  errEmpty: "The server returned an empty answer.",
  errReply: "Couldn't get an answer.",
  mergeText: (names) => `Combined branches: ${names}.`,
  mergeBranch: "Combined",
  imageMsg: "Image",
  imageNote: "(an image was attached to this message)",
  attach: "Attach an image",
  removeImage: "Remove image",
  openImage: "Open image",
  imgType: "Only images can be attached.",
  imgSize: "The image is larger than 20 MB.",
  imgMax: "At most 3 images per message.",
  imgDecode: "Couldn't open this image. Try JPG or PNG, for example a screenshot.",
  imgLoading: "Processing the image…",
  rename: "Rename",
  delete: "Delete",
  deleteAsk: "Delete this chat permanently?",
  chatActions: "Chat actions",
  chatName: "Chat name",
  google: "Continue with Google",
  code: "code",
  copy: "Copy",
  copied: "Copied",
  resizePanel: "Drag to resize. Double-click to reset",
  splitQuestion: (n: number, item: string) =>
    `Let's go through point ${n} in detail: "${item}". What are the options here, what matters most and where should I start?`,
  or: "or with email",
};

const DICTS: Record<Lang, Dict> = { ru, en };

/** Словарь для текущего языка вне React (запросы, сообщения об ошибках). */
export function tr(lang: Lang = current): Dict {
  return DICTS[lang];
}

/** Словарь в компоненте; перерисовывается при смене языка. */
export function useT(): Dict {
  return DICTS[useLang()];
}

/** Названия, которые сайт создаёт сам (а не ИИ), показываем на текущем языке. */
export function displayTitle(title: string, lang: Lang): string {
  return title === ru.newChat || title === en.newChat ? DICTS[lang].newChat : title;
}

export function displayBranch(branch: string, lang: Lang): string {
  return branch === ru.mainBranch ? DICTS[lang].mainBranch : branch;
}
