export type Role = "user" | "assistant";

export interface Message {
  id: string;
  parents: string[]; // обычно один родитель; несколько — только у узла-слияния
  role: Role;
  branch: string; // имя ветки
  text: string;
  /** картинки (только у сообщений пользователя): путь в хранилище или data:URL, пока не загружена */
  images?: string[];
  /** ветка создана кнопкой «Разложить»: ИИ работает только над этим пунктом */
  focus?: string;
  pending?: boolean;
  /** ответ не удалось получить: текст — сообщение об ошибке, в контекст ИИ не попадает */
  error?: boolean;
}

export interface ChatTree {
  id: string;
  title: string;
  createdAt: number;
  messages: Message[];
  /** названия «семей» по смыслу: id родителя -> короткое название (приходит от ИИ) */
  familyTitles?: Record<string, string>;
}

/** Как растёт дерево: слева направо или сверху вниз. */
export type Orientation = "horizontal" | "vertical";

export type Theme = "light" | "dark";
