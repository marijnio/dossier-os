export type ScenarioLocale = string;
export type AssetScope = 'root' | 'locale';

export interface ScenarioIndexEntry {
  id: string;
  title?: string;
}

export interface Contact {
  id: string;
  name: string;
  role: string;
  email: string;
  avatarColor: string;
  avatarInitials: string;
  pinned?: boolean;
  status?: 'online' | 'away' | 'offline';
  hiddenByDefault?: boolean;
}

export type FolderName = 'Documents' | 'Images' | 'Voice Notes' | 'Downloads';
export type FileKind = 'markdown' | 'image' | 'audio' | 'text';

export interface FileCatalogEntry {
  path: string;
  name: string;
  folder: FolderName;
  kind: FileKind;
  sizeLabel?: string;
  duration?: string;
  transcript?: string;
  unlockedByDefault?: boolean;
  assetScope?: AssetScope;
  localAsset?: boolean;
}

export interface ScenarioTheme {
  osName?: string;
  osVersion?: string;
  windowTitle?: string;
  wallpaperColor?: string;
  wallpaperImage?: string;
  wallpaperAssetScope?: AssetScope;
}

export interface PlayerPromptConfig {
  enabled?: boolean;
  variableName?: string;
  label?: string;
  placeholder?: string;
  helperText?: string;
  defaultValue?: string;
  required?: boolean;
}

export interface ScenarioTimeFormats {
  date?: string;
  time?: string;
  timeSec?: string;
  dateTime?: string;
  dateTimeSec?: string;
}

export interface InitialNoteEntry {
  id?: string;
  title: string;
  content: string;
  updatedAt?: string;
}

export type ScenarioContactOverride = Partial<Contact> & { id: string };
export type ScenarioFileOverride = Partial<FileCatalogEntry> & { path: string };

export interface ScenarioLocaleOverlay {
  title?: string;
  subtitle?: string;
  description?: string;
  startTime?: string;
  startDate?: string;
  liveClock?: boolean;
  timeFormats?: ScenarioTimeFormats;
  dayLabel?: string;
  storyFile?: string;
  stringsFile?: string | false;
  theme?: ScenarioTheme;
  playerPrompt?: PlayerPromptConfig;
  showChatWaitingHints?: boolean;
  contacts?: ScenarioContactOverride[];
  files?: ScenarioFileOverride[];
  initialNotes?: InitialNoteEntry[];
}

export interface ScenarioManifest {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  locale?: ScenarioLocale;
  defaultLocale?: ScenarioLocale;
  locales?: ScenarioLocale[];
  resolvedLocale?: ScenarioLocale;
  isMultilingualOverlay?: boolean;
  storyScope?: AssetScope;
  stringsFile?: string;
  startTime: string;
  startDate?: string;
  liveClock?: boolean;
  timeFormats?: ScenarioTimeFormats;
  dayLabel: string;
  storyFile: string;
  theme?: ScenarioTheme;
  playerPrompt?: PlayerPromptConfig;
  showChatWaitingHints?: boolean;
  contacts: Contact[];
  files: FileCatalogEntry[];
  initialNotes?: InitialNoteEntry[];
}
