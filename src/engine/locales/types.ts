import type { AppId } from '../../types/os';
import type { FileKind, FolderName } from '../../types/scenario';

export type AppLocale = 'en' | 'nl';

export interface AppLocaleMeta {
  code: AppLocale;
  nativeName: string;
  shortLabel: string;
}

export interface UiTranslations {
  apps: Record<AppId, string>;
  folders: Record<FolderName, string>;
  fileKinds: Record<FileKind, string>;
  timeOfDay: {
    morning: string;
    midday: string;
    afternoon: string;
    evening: string;
    night: string;
  };
  desktop: {
    loadingWorkspace: string;
    scenarioLoadError: string;
    retryScenario: string;
    dismissNotification: string;
  };
  window: {
    minimize: (title: string) => string;
    restore: string;
    maximize: string;
    close: (title: string) => string;
  };
  messages: {
    contacts: string;
    pinned: string;
    colleagues: string;
    internalChat: string;
    voiceMessagePreview: string;
    attachmentPreview: string;
    noMessagesWith: (name: string) => string;
    chooseReply: string;
    typeReply: string;
    inputPlaceholder: string;
    sendButton: string;
    isTyping: (name: string) => string;
    hookAudio: string;
    hookEmail: string;
    hookNote: string;
    hookFile: string;
    waitingInMail: string;
    waitingInChat: (name: string) => string;
    replyBadge: string;
    activeInOtherThread: string;
    noReplyNeeded: string;
    selectContact: string;
  };
  mail: {
    inbox: string;
    unreadBadge: (count: number) => string;
    searchPlaceholder: string;
    clearSearch: string;
    filters: {
      all: string;
      unread: string;
      flagged: string;
    };
    emptyInbox: string;
    noMatchingEmails: string;
    toggleFlag: string;
    flag: string;
    flagged: string;
    toLabel: string;
    you: string;
    staff: string;
    attachments: (count: number) => string;
    sentReply: string;
    sendingReply: string;
    syncingInbox: string;
    replyActions: string;
    send: string;
    selectEmail: string;
  };
  explorer: {
    thisDesk: string;
    searchPlaceholder: string;
    clearSearch: string;
    listView: string;
    gridView: string;
    searchingAllFolders: (count: number) => string;
    noMatchingFiles: string;
    emptyFolder: string;
    workspace: string;
    expand: string;
    expandPreview: string;
    selectFile: string;
    zoomIn: string;
    zoomOut: string;
    fitToWindow: string;
    fitLabel: string;
    closePreview: string;
  };
  notes: {
    headerTitle: string;
    newButton: string;
    newNoteButton: string;
    newNoteTooltip: string;
    noNotes: string;
    untitledNote: string;
    deleteNoteLabel: (title: string) => string;
    noteTitlePlaceholder: string;
    stampTime: (time: string) => string;
    stampTimeTitle: string;
    contentPlaceholder: string;
    updatedAt: (time: string) => string;
    stats: (words: number, lines: number) => string;
    emptyState: string;
    defaultNoteTitle: string;
    newNoteTitle: (count: number) => string;
  };
  startMenu: {
    defaultSubtitle: string;
    signedInAs: (name: string) => string;
    applications: string;
    scenario: string;
    returnToStartScreen: string;
    switchScenario: string;
    directorInspector: string;
    language: string;
    on: string;
    off: string;
    signOut: string;
  };
  taskbar: {
    startMenuTooltip: (osName: string) => string;
    startMenuAria: (osName: string) => string;
    directorShort: string;
    pendingReply: string;
  };
  systemTray: {
    unmuteAudio: string;
    muteAudio: string;
    notifications: string;
    clearUnread: string;
    noNotifications: string;
  };
  notifications: {
    newFileTitle: string;
    newFileBody: (name: string, folderLabel: string) => string;
    newEmailTitle: (senderName: string) => string;
    noSubject: string;
    followUpSubject: string;
    voiceNotePreview: (duration: string) => string;
    sentAttachment: string;
    newNoteTitle: string;
    groupedMessages: (count: number) => string;
  };
  shared: {
    open: string;
    openFile: string;
    simulated: string;
    hide: string;
    transcript: string;
    autoTranscript: string;
    pauseVoiceNote: string;
    playVoiceNote: string;
    audioProgress: string;
    loadingDocument: string;
    copyToClipboard: string;
    copied: string;
  };
  selector: {
    initializing: string;
    workstationTitle: string;
    accessRestricted: string;
    enterPasswordPrompt: string;
    accessPassword: string;
    enterPasswordPlaceholder: string;
    hidePassword: string;
    showPassword: string;
    verifying: string;
    unlockWorkstation: string;
    selectScenarioPrompt: string;
    scenarioCount: (count: number) => string;
    backToStart: string;
    signOut: string;
    retry: string;
    noScenariosFound: string;
    availableScenarios: string;
    inProgress: string;
    savedSessionAvailable: string;
    signedInAsPrefix: string;
    resumeSession: string;
    resetProgress: string;
    resetConfirmPrompt: string;
    cancel: string;
    reset: string;
    required: string;
    launching: string;
    startScenario: string;
    loadingScenario: string;
  };
  startScreen: {
    subtitle: string;
    welcomePrompt: string;
    lastSession: string;
    resumeSession: string;
    selectScenario: string;
    resuming: string;
  };
  scenarioSetup: {
    badge: string;
    promptSubtitle: string;
    backToScenarios: string;
    enterWorkstation: string;
    entering: string;
  };
  language: {
    appLanguageLabel: string;
    switchLanguageAria: string;
    scenarioLanguageLabel: string;
    availableLanguages: (count: number) => string;
    singleLanguageOnly: (langName: string) => string;
    localeMismatchError: (importedLocale: string, activeLocale: string) => string;
  };
}
