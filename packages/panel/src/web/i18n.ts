/**
 * The panel's copy, in every language it speaks.
 *
 * Kept in TypeScript rather than inside the page's script for one reason that
 * matters: `Record<Locale, Strings>` makes a missing translation a compile
 * error. The page's script lives inside a template literal, where a missing key
 * would be a silent `undefined` rendered as text — the same blind spot that let
 * a syntax error ship. The table is serialised into the page as JSON.
 *
 * English is the default because this is a public catalogue and its
 * contributors are not all Spanish speakers. Spanish is neutral and
 * professional rather than regional, so it reads the same to anyone.
 */
export const LOCALES = ["en", "es"] as const;
export type Locale = (typeof LOCALES)[number];

export interface Strings {
  // Chrome
  readonly title: string;
  /** How this language names itself, for the picker. Never translated. */
  readonly nativeName: string;
  readonly pontixUpdate: {
    readonly bar: string;
    readonly whatsNew: string;
    readonly dismiss: string;
    readonly title: string;
    readonly close: string;
    readonly noNotes: string;
    readonly notesLabel: string;
    readonly stepsDocker: string;
    readonly stepsSource: string;
    readonly pinned: string;
    readonly restart: string;
  };
  readonly nav: {
    readonly modules: string;
    readonly activity: string;
    readonly catalog: string;
    readonly connect: string;
    readonly files: string;
    readonly mcp: string;
  };
  readonly language: string;
  readonly licence: string;
  readonly source: string;

  // Sign-in
  readonly signIn: string;
  readonly signInWhy: string;
  readonly passphrase: string;
  readonly unlock: string;
  readonly passphraseHint: string;
  readonly passphraseRejected: string;
  // The first-run and account screens of the gate
  readonly gateSetupTitle: string;
  readonly gateSetupWhy: string;
  readonly gateCodeLabel: string;
  readonly gateCodeWhat: string;
  readonly gateCodeDocker: string;
  readonly gateCodeTerminal: string;
  readonly gateCodeCommand: string;
  readonly gateUsernameLabel: string;
  readonly gatePasswordLabel: string;
  readonly gatePasswordRule: string;
  readonly gateRepeatLabel: string;
  readonly gateShow: string;
  readonly gateHide: string;
  readonly gateShowLabel: string;
  readonly gateHideLabel: string;
  readonly gateCreate: string;
  readonly gateCreating: string;
  readonly gateSigningIn: string;
  readonly gateAccountHint: string;
  readonly gateAlreadySetUp: string;
  readonly gateErrCodeEmpty: string;
  readonly gateErrWrongCode: string;
  readonly gateErrUsernameEmpty: string;
  readonly gateErrUsernameLong: string;
  readonly gateErrUsernameChars: string;
  readonly gateErrPasswordShort: string;
  readonly gateErrPasswordLong: string;
  readonly gateErrMismatch: string;
  readonly gateErrCredentials: string;
  readonly gateErrNetwork: string;
  readonly gateErrUnknown: string;
  readonly gateUnreachable: string;
  readonly gateRetry: string;
  readonly gateRetrying: string;
  readonly signOut: string;
  readonly credentialsNote: string;

  // Modules
  readonly modulesTitle: string;
  readonly modulesReadyOf: string;
  readonly modulesEmpty: string;
  readonly modulesSub: string;
  readonly configUnreadable: string;
  /** One note per enabled connector that is not installed: `{a}` is its id, `{b}` the reason. */
  readonly startupInstall: { readonly installing: string; readonly waiting: string; readonly failed: string; readonly needsInstall: string; readonly registryOff: string; readonly unchecked: string; readonly uncheckedGaveUp: string };
  readonly tokens: {
    readonly title: string;
    readonly intro: string;
    readonly baseUrl: string;
    readonly baseUrlDefault: string;
    readonly proxyNote: string;
    readonly guide: string;
    readonly copy: string;
    readonly copyExample: string;
    readonly loading: string;
    readonly loadFailed: string;
    readonly unreadable: string;
    readonly problemsOne: string;
    readonly problemsMany: string;
    readonly empty: string;
    readonly list: string;
    readonly reach: string;
    readonly reachAll: string;
    readonly scopeItemTools: string;
    readonly scopeItemAccounts: string;
    readonly scopeItemBoth: string;
    readonly accessRead: string;
    readonly accessWrite: string;
    readonly accessWriteNone: string;
    readonly scopeNothing: string;
    readonly staleList: string;
    readonly modulesUnavailable: string;
    readonly retry: string;
    readonly createdOn: string;
    readonly expiresOn: string;
    readonly expiredOn: string;
    readonly neverExpires: string;
    readonly revoke: string;
    readonly revokeAria: string;
    readonly create: string;
    readonly creating: string;
    readonly cancel: string;
    readonly formTitle: string;
    readonly nameLabel: string;
    readonly nameHint: string;
    readonly reachLegend: string;
    readonly reachChosen: string;
    readonly reachEverything: string;
    readonly modulesLegend: string;
    readonly noModules: string;
    readonly kindServer: string;
    readonly toolsLegend: string;
    readonly toolsHint: string;
    readonly toolChanges: string;
    readonly accountsLegend: string;
    readonly accountsHint: string;
    readonly mainAccount: string;
    readonly writesLabel: string;
    readonly writesWarn: string;
    readonly writesPermissions: string;
    readonly expiryLabel: string;
    readonly expiry30: string;
    readonly expiry90: string;
    readonly expiry365: string;
    readonly expiryNever: string;
    readonly expiryNeverWarn: string;
    readonly summaryTitle: string;
    readonly summaryNoReach: string;
    readonly summaryNoModules: string;
    readonly summaryAll: string;
    readonly summaryReach: string;
    readonly summaryReadOnly: string;
    readonly summaryWrites: string;
    readonly summaryWritesNone: string;
    readonly summaryExpires: string;
    readonly summaryNever: string;
    readonly errName: string;
    readonly errReach: string;
    readonly errModules: string;
    readonly errGone: string;
    readonly errBusy: string;
    readonly errUnreadable: string;
    readonly errGeneric: string;
    readonly errUnknown: string;
    readonly secretTitle: string;
    readonly secretOnce: string;
    readonly secretLabel: string;
    readonly copied: string;
    readonly exampleTitle: string;
    readonly exampleHint: string;
    readonly done: string;
    readonly revokeTitle: string;
    readonly revokeBody: string;
    readonly revokeConfirm: string;
    readonly revoked: string;
    readonly revokeGone: string;
    readonly revokeFailed: string;
    readonly viaApi: string;
    readonly viaApiNoToken: string;
  };
  readonly permissions: {
    readonly colAccess: string;
    readonly account: string;
    readonly allAccounts: string;
    readonly scopeLabel: string;
    readonly blocked: string;
    readonly blockedOn: string;
    readonly blockedWasOpen: string;
    readonly available: string;
    readonly writeOff: string;
    readonly writeUnknown: string;
    readonly writeOnGrant: string;
    readonly writeOnAccounts: string;
    readonly writeOnFlag: string;
    readonly flagNote: string;
    readonly block: string;
    readonly unblock: string;
    readonly allow: string;
    readonly revoke: string;
    readonly remove: string;
    readonly otherRule: string;
    readonly chooseAccount: string;
    readonly quickTitle: string;
    readonly blockWrites: string;
    readonly unblockWrites: string;
    readonly blockThirdParty: string;
    readonly unblockThirdParty: string;
    readonly blockReads: string;
    readonly unblockReads: string;
    readonly rulesTitle: string;
    readonly rulesNone: string;
    readonly ruleAll: string;
    readonly ruleWrites: string;
    readonly ruleReads: string;
    readonly ruleThirdParty: string;
    readonly ruleTool: string;
    readonly ruleToolWhen: string;
    readonly whenWrites: string;
    readonly whenReads: string;
    readonly whenThirdParty: string;
    readonly ruleOn: string;
    readonly ruleNoTool: string;
    readonly blockedByRule: string;
    readonly thirdPartyOff: string;
    readonly thirdPartyStale: string;
    readonly thirdPartyOn: string;
    readonly thirdPartyFlag: string;
    readonly grantRule: string;
    readonly grantDate: string;
    readonly unreadable: string;
    readonly locked: string;
    readonly allowTitle: string;
    readonly allowFor: string;
    readonly allowWarn: string;
    readonly allowDescription: string;
    readonly allowConfirm: string;
    readonly reopenTitle: string;
    readonly reopenBody: string;
    readonly reopenConfirm: string;
    readonly cancel: string;
    readonly saved: string;
    readonly failed: string;
    readonly removeAria: string;
  };
  readonly stateOff: string;
  readonly stateNeedsCredentials: string;
  readonly stateEnabled: string;
  readonly notConfigured: string;
  readonly saveCredentials: string;
  /** Accounts of one connector. `{a}` is the account name where present. */
  readonly account: string;
  readonly primaryAccount: string;
  readonly newAccountName: string;
  readonly addAccount: string;
  readonly accountNameHint: string;
  readonly draftHint: string;
  readonly draftConnectHint: string;
  readonly renameAccount: string;
  readonly renamePrompt: string;
  readonly renameSave: string;
  readonly renameCancel: string;
  readonly removeAccount: string;
  readonly removeConfirm: string;
  readonly accountReady: string;
  readonly accountRenamed: string;
  readonly accountRemoved: string;
  readonly accountBadName: string;
  readonly accountExists: string;
  readonly accountIsPrimary: string;
  readonly accountFailed: string;
  readonly checkNow: string;
  readonly checking: string;
  readonly checkOk: string;
  readonly checkFailed: string;
  /**
   * Browser sign-in. `{a}` is the connector's own display name in all of these:
   * the same wording serves every service that offers it, so none of it may
   * name a provider.
   */
  readonly signInWith: string;
  readonly signInStarting: string;
  readonly signInOpened: string;
  readonly signInBlocked: string;
  readonly signInOpenLink: string;
  /** `{a}` is the variable to save first, as the table above it names it. */
  readonly signInClientMissing: string;
  readonly signInFailed: string;
  /** Browser login run by the panel host for custom-scheme connectors. */
  readonly loginHint: string;
  readonly loginRunning: string;
  readonly loginWindowOpen: string;
  readonly loginDone: string;
  readonly loginFailed: string;
  readonly loginBusy: string;
  readonly connectStarting: string;
  readonly connectCancel: string;
  readonly connectClose: string;
  readonly connectAccept: string;
  readonly connectDecline: string;
  readonly connectSend: string;
  readonly connectScan: string;
  readonly connectDone: string;
  readonly connectFailed: string;
  readonly connectBusy: string;
  /** A connector for a self-hosted service needs its server address saved before it can sign in. */
  readonly connectNeedsServerUrl: string;
  /** Why a server address was refused, by the code core gives; `generic` covers any code this page does not know. */
  readonly serverUrlProblem: {
    readonly generic: string;
    readonly empty: string;
    readonly not_url: string;
    readonly not_https: string;
    readonly userinfo: string;
    readonly query: string;
    readonly fragment: string;
    readonly bad_path: string;
    readonly too_long: string;
  };
  readonly connectLost: string;
  readonly connectAnswerFailed: string;
  /** Docker: the sign-in browser runs beside the panel, so the page says where to look. */
  readonly loginViewHint: string;
  /** The notice on a connector whose site wants the owner to pass a human check. `{a}` is its name. */
  readonly humanCheckNotice: string;
  readonly humanCheckButton: string;
  readonly humanCheckWaiting: string;
  /** `{a}` is the connector's name. */
  readonly humanCheckDone: string;
  readonly humanCheckTimeout: string;
  readonly humanCheckCancelled: string;
  readonly humanCheckFailed: string;
  readonly humanCheckBusy: string;
  readonly humanCheckUnsupported: string;
  readonly humanCheckLost: string;
  /** A connection test found no session on a connector that reads the owner's own. `{a}` is its name. */
  readonly sessionSignInWaiting: string;
  /** `{a}` is the connector's name. */
  readonly sessionSignInUnsupported: string;
  readonly sessionSignInFailed: string;
  /** 5 minutes: `SESSION_SIGN_IN_TIMEOUT_MS` in session-sign-in.ts. */
  readonly sessionSignInTimeout: string;
  readonly sessionSignInClosed: string;
  readonly loginViewOpen: string;
  readonly setByConnect: string;
  readonly setBySignIn: string;
  readonly connected: string;
  readonly notConnected: string;
  readonly moreOptions: string;
  readonly missingFields: string;
  readonly missingSignIn: string;
  readonly missingConnect: string;
  readonly fieldsComplete: string;
  readonly colField: string;
  /** Names a person reads for the credential keys connectors commonly declare. */
  readonly fieldLabels: Readonly<Record<string, string>>;
  readonly reconnectButton: string;
  /** Per error code, because the fix for each is a different thing entirely. */
  readonly checkWhy: {
    readonly auth_failed: string;
    /** Only when nothing was sent. A rejection reads as `auth_failed` here. */
    readonly auth_required: string;
    readonly upstream_unavailable: string;
    readonly upstream_changed: string;
    /** The site wants the owner to pass a human check in the Pontix browser. */
    readonly human_check_required: string;
    readonly other: string;
  };
  readonly saving: string;
  readonly saved: string;
  /** The server address changed, so these saved values (`{a}`) were removed with it. */
  readonly savedDiscarded: string;
  readonly saveFailed: string;
  readonly storedHere: string;
  readonly inEnvironment: string;
  /** Placeholder for a box whose field already has a value somewhere. */
  readonly replaceValue: string;
  /** Placeholder for a box whose field has no value yet. */
  readonly enterValue: string;
  readonly clearToForget: string;
  readonly noStore: string;
  readonly environment: string;
  readonly colVariable: string;
  readonly colNeed: string;
  readonly colState: string;
  readonly colPermissions: string;
  readonly required: string;
  readonly optional: string;
  readonly secret: string;
  readonly isSet: string;
  readonly notSet: string;
  readonly tools: string;
  readonly readOnly: string;
  readonly writes: string;
  readonly verified: string;
  readonly unverified: string;
  readonly unverifiedWhy: string;
  readonly confirmedLocal: string;
  readonly confirmedOnConnect: string;
  readonly confirmFailed: string;
  readonly confirming: string;
  readonly updateAvailable: string;
  readonly updateCheckout: string;
  readonly updateContainer: string;
  readonly updateNpm: string;
  readonly updateRestart: string;
  readonly updateButton: string;
  readonly updateRunning: string;
  readonly updateConfirm: string;
  readonly updateDone: string;
  readonly updateRestartNow: string;
  readonly updateFailed: string;
  readonly updateContainerOff: string;
  readonly updateLayer: string;
  readonly updateLayerConfirm: string;
  readonly updateLayerDone: string;
  readonly layerRunning: string;
  /** The discreet link under the running version; `{a}` is the running version, `{b}` the kept one. */
  readonly rollbackLink: string;
  readonly rollbackConfirm: string;
  readonly rollbackRunning: string;
  readonly rollbackDone: string;
  readonly rollbackFailed: string;
  readonly uninstallButton: string;
  readonly uninstallConfirm: string;
  readonly uninstallRunning: string;
  readonly uninstallDone: string;
  readonly uninstallFailed: string;
  readonly downloadSaved: string;
  readonly downloadMissing: string;
  readonly downloadFailed: string;
  /** Why an in-place install or rollback was refused, by the server's refusal code; `other` is the fallback. */
  readonly layerRefusals: Readonly<Record<string, string>>;
  readonly othersData: string;
  readonly othersDataWhy: string;
  readonly consentAllow: string;
  readonly consentRevoke: string;
  readonly consentSaved: string;
  readonly consentRevoked: string;
  readonly consentFailed: string;
  readonly allowThirdPartyDataNotice: string;
  readonly enableAria: string;
  readonly switchedOn: string;
  readonly switchedOff: string;
  readonly switchFailed: string;

  // Connect a client
  readonly connectTitle: string;
  readonly connectSub: string;
  readonly connectLoading: string;
  readonly connectUnreadable: string;
  /** Panel running outside Docker: how to start the HTTP server instead. */
  readonly connectStandalone: string;
  readonly connectStandaloneHow: string;
  /** The server's token is not stored where the panel can read it. */
  readonly connectNoToken: string;
  readonly connectEndpoint: string;
  readonly connectToken: string;
  readonly connectShow: string;
  readonly connectHide: string;
  readonly connectCopy: string;
  readonly connectCopied: string;
  readonly connectCopyFailed: string;
  readonly connectMasked: string;
  readonly connectClients: string;
  readonly connectTerminal: string;
  /** `{a}` is a file path. */
  readonly connectFile: string;
  readonly connectPlatform: string;
  readonly connectPlatformNames: Readonly<Record<"macos" | "linux" | "windows", string>>;
  /** Above the Claude Code command, in order: run it, give it the token, check it. */
  readonly connectStepRun: string;
  readonly connectStepTokenMac: string;
  readonly connectStepTokenLinux: string;
  /** Where the token ends up. */
  readonly connectKeychainMac: string;
  readonly connectKeychainLinux: string;
  /** Followed by the address the command points to. */
  readonly connectCommandTarget: string;
  readonly connectCheckClaude: string;
  readonly connectCursorEnv: string;
  readonly connectDesktopFile: string;
  readonly connectWindowsEnv: string;
  readonly connectWindowsShell: string;
  readonly connectVscodeHint: string;
  readonly connectCodexEnv: string;
  readonly connectDesktopNode: string;
  readonly connectCloud: string;

  // Files
  readonly activitySourceMcp: string;
  readonly activitySourceConnector: string;
  readonly mcp: {
    readonly title: string;
    readonly explain: string;
    readonly notSandbox: string;
    readonly loading: string;
    readonly loadFailed: string;
    readonly installedTitle: string;
    readonly catalogAdded: string;
    readonly empty: string;
    readonly statusUnavailable: string;
    readonly invalidTitle: string;
    readonly invalidWhy: string;
    readonly invalidReason: string;
    readonly edit: string;
    readonly test: string;
    readonly remove: string;
    readonly removeAria: string;
    readonly enableAria: string;
    readonly stateReady: string;
    readonly stateStarting: string;
    readonly stateUnavailable: string;
    readonly stateStopped: string;
    readonly stateOff: string;
    readonly stateNotReported: string;
    readonly toolsOne: string;
    readonly toolsMany: string;
    readonly needsConsent: string;
    readonly listingProblem: string;
    readonly fUrl: string;
    readonly fUrlHint: string;
    readonly fHeaders: string;
    readonly fHeadersHint: string;
    readonly hNone: string;
    readonly hAdd: string;
    readonly hRemoveAria: string;
    readonly hPrefix: string;
    readonly hPrefixPlaceholder: string;
    readonly hPrefixIs: string;
    readonly urlChangeNote: string;
    readonly fTransportHintRemote: string;
    readonly remoteWarnTitle: string;
    readonly remoteWarn: string;
    readonly remoteAckLabel: string;
    readonly stateSignInRequired: string;
    readonly signedIn: string;
    readonly signIn: string;
    readonly signInAgain: string;
    readonly signInAria: string;
    readonly signInAgainAria: string;
    readonly signInFailed: string;
    readonly signInClientNeeded: string;
    readonly signInDiscoveryFailed: string;
    readonly signInAddressUnknown: string;
    readonly testSignInRequired: string;
    readonly testStoreUnwritable: string;
    readonly fAuth: string;
    readonly authHeaders: string;
    readonly authOauth: string;
    readonly authOauthHint: string;
    readonly fOauthScope: string;
    readonly fOauthScopeHint: string;
    readonly fOauthClientId: string;
    readonly fOauthClientIdHint: string;
    readonly fOauthSecret: string;
    readonly catOauthHint: string;
    readonly fOauthSecretHint: string;
    readonly errHeaderOauth: string;
    readonly errAckRemote: string;
    readonly errUrl: string;
    readonly errUrlSecret: string;
    readonly errUrlQuery: string;
    readonly errUrlScheme: string;
    readonly errHeaderName: string;
    readonly errHeaderReserved: string;
    readonly errHeaderDuplicate: string;
    readonly errHeaderSecretName: string;
    readonly errHeaderSecretShared: string;
    readonly errInvalidServer: string;
    readonly testFailedDetail: string;
    readonly testMissingSecret: string;
    readonly testInvalidHeader: string;
    readonly testRedirected: string;
    readonly testAuthFailed: string;
    readonly testTimeout: string;
    readonly testUnavailable: string;
    readonly testCouldNot: string;
    readonly formAddTitle: string;
    readonly formEditTitle: string;
    readonly fId: string;
    readonly fIdHint: string;
    readonly fTransport: string;
    readonly transportStdio: string;
    readonly transportHttp: string;
    readonly fPackage: string;
    readonly fVersion: string;
    readonly fVersionHint: string;
    readonly fBin: string;
    readonly fPackageHint: string;
    readonly fBinHint: string;
    readonly fTransportHint: string;
    readonly fEnvHint: string;
    readonly fEnv: string;
    readonly envNone: string;
    readonly envAdd: string;
    readonly envName: string;
    readonly envKind: string;
    readonly envKindValue: string;
    readonly envKindSecret: string;
    readonly envValue: string;
    readonly envValueOf: string;
    readonly envNewSecretOf: string;
    readonly envRemove: string;
    readonly envRemoveAria: string;
    readonly envReplace: string;
    readonly envReplaceAria: string;
    readonly envClear: string;
    readonly envClearAria: string;
    readonly envIsSet: string;
    readonly envNotSet: string;
    readonly envWillRemove: string;
    readonly envUndo: string;
    readonly versionChangeNote: string;
    readonly codeWarnTitle: string;
    readonly codeWarn: string;
    readonly ackLabel: string;
    readonly save: string;
    readonly saving: string;
    readonly cancel: string;
    readonly saved: string;
    readonly removed: string;
    readonly errId: string;
    readonly errPackage: string;
    readonly errVersion: string;
    readonly errBin: string;
    readonly errAck: string;
    readonly errEnvName: string;
    readonly errEnvDuplicate: string;
    readonly errEnvSecret: string;
    readonly errCollision: string;
    readonly errExists: string;
    readonly errUnknownField: string;
    readonly errNoStore: string;
    readonly errSecretName: string;
    readonly errConfigUnreadable: string;
    readonly errConnectors: string;
    readonly errNetwork: string;
    readonly errSignedOut: string;
    readonly errNoDataDir: string;
    readonly errNoTest: string;
    readonly errGeneric: string;
    readonly testRunning: string;
    readonly testStop: string;
    readonly testStopped: string;
    readonly testServer: string;
    readonly testFailed: string;
    readonly integrity: string;
    readonly integrityPinned: string;
    readonly integrityObserved: string;
    readonly testNodeMismatch: string;
    readonly pin: string;
    readonly pinned: string;
    readonly pickerTitle: string;
    readonly pickerWhy: string;
    readonly search: string;
    readonly readOnlyOnly: string;
    readonly badgeRead: string;
    readonly badgeWrites: string;
    readonly badgeDestructive: string;
    readonly toolAria: string;
    readonly rowNeedsConfirm: string;
    readonly rowConfirm: string;
    readonly pickerEmpty: string;
    readonly pickerSummary: string;
    readonly groupOther: string;
    readonly groupCount: string;
    readonly groupOn: string;
    readonly groupOff: string;
    readonly groupOnAria: string;
    readonly groupOffAria: string;
    readonly saveTools: string;
    readonly noChanges: string;
    readonly pickerSaved: string;
    readonly pickerRetest: string;
    readonly consentTitle: string;
    readonly consentWarn: string;
    readonly consentDescription: string;
    readonly consentAnnotations: string;
    readonly consentNone: string;
    readonly consentConfirm: string;
    readonly removeTitle: string;
    readonly removeBody: string;
    readonly removeInvalidBody: string;
    readonly chooserTitle: string;
    readonly chooserHint: string;
    readonly catalogSearch: string;
    readonly catalogSearchPlaceholder: string;
    readonly catalogNoMatch: string;
    readonly chooserPick: string;
    readonly chooserPickAria: string;
    readonly chooserSource: string;
    readonly chooserCustom: string;
    readonly chooserCustomWhy: string;
    readonly chooserCustomOpen: string;
    readonly catFormTitle: string;
    readonly catOptional: string;
    readonly errRequired: string;
  };
  readonly filesTitle: string;
  readonly filesSub: string;
  readonly filesLoading: string;
  readonly filesLoadFailed: string;
  readonly filesFolder: string;
  /** Why the folder is only shown here. */
  readonly filesFolderWhy: string;
  /** `{used}` and `{total}` are sizes. */
  readonly filesUsage: string;
  /** `{max}` is a size, `{days}` a number. */
  readonly filesLimits: string;
  readonly filesUploadTitle: string;
  readonly filesUploadWhy: string;
  readonly filesUploadConnector: string;
  readonly filesUploadFile: string;
  readonly filesUploadButton: string;
  readonly filesUploading: string;
  readonly filesUploadNone: string;
  readonly filesEmpty: string;
  readonly filesColName: string;
  readonly filesColSize: string;
  readonly filesColCreated: string;
  readonly filesColExpires: string;
  readonly filesNever: string;
  readonly filesFromConnector: string;
  readonly filesFromYou: string;
  readonly filesDownload: string;
  readonly filesDelete: string;
  /** `{a}` is the file's name. */
  readonly filesDeleteConfirm: string;
  readonly filesDeleted: string;
  readonly filesDeleteFailed: string;
  /** `{a}` is the file's name. */
  readonly filesUploaded: string;
  readonly filesPickFirst: string;
  /** `{max}` is a size. */
  readonly filesTooLarge: string;
  readonly filesStoreFull: string;
  readonly filesEmptyFile: string;
  readonly filesUnknownArea: string;
  readonly filesUploadFailed: string;
  /** An upload whose answer could not be read: it may have been stored. */
  readonly filesUploadUnclear: string;
  /** What an upload that was interrupted is called in the list. */
  readonly filesIncomplete: string;

  // Activity
  readonly activityTitle: string;
  readonly activitySub: string;
  readonly callsOne: string;
  readonly callsMany: string;
  readonly nothingRecorded: string;
  readonly serving: string;
  readonly notServing: string;
  readonly notServingWhy: string;
  readonly noCalls: string;
  readonly driftTitle: string;
  readonly driftWhy: string;
  readonly driftKeys: string;
  readonly everyCall: string;
  readonly colTool: string;
  readonly colOutcome: string;
  readonly colDetail: string;

  // Catalog
  readonly catalogTitle: string;
  readonly catalogSub: string;
  readonly waitingOne: string;
  readonly waitingMany: string;
  readonly categoryOne: string;
  readonly categoryMany: string;
  readonly allInstalled: string;
  readonly catalogFoot: string;
  /** Every member of AdapterCategory, so nothing renders as a raw slug. */
  readonly categories: {
    readonly supermarket: string;
    readonly marketplace: string;
    readonly sport: string;
    readonly telco: string;
    readonly delivery: string;
    readonly utility: string;
    readonly transport: string;
    readonly calendar: string;
    readonly messaging: string;
    readonly jobs: string;
    readonly developer: string;
    readonly infrastructure: string;
    readonly search: string;
    readonly productivity: string;
    readonly other: string;
  };
  readonly sourceKinds: {
    readonly official_api: string;
    readonly authorized_export: string;
    readonly private_api: string;
    readonly browser_automation: string;
  };
  readonly statusPlanned: string;
  readonly statusInstallable: string;
  readonly catalogAdd: string;
  readonly catalogRemove: string;
  readonly catalogAdded: string;
  readonly catalogAvailable: string;
  readonly catalogSearch: string;
  readonly catalogSearchPlaceholder: string;
  readonly catalogFilterBy: string;
  readonly catalogAll: string;
  readonly catalogGroupAdded: string;
  readonly catalogGroupAvailable: string;
  readonly catalogGroupPlanned: string;
  readonly catalogActive: string;
  readonly catalogEmpty: string;
  readonly catalogEmptyHint: string;
  readonly catalogInstall: string;
  readonly catalogInstalling: string;
  readonly catalogInstallRuns: string;
  readonly catalogInstalledRestart: string;
  readonly catalogInstallDone: string;
  readonly catalogInstallFailed: string;
  /** Tooltip of the code beside Install when the module layer adds the connector: `package@version`. */
  readonly catalogInstallLayer: string;
  /** Toast after a connector was installed live; the next step is to switch it on. */
  readonly catalogInstallLive: string;
  readonly catalogManual: string;
  readonly catalogUnfit: { readonly registry_unavailable: string; readonly no_compatible_version: string; readonly core_unknown: string };
  readonly catalogOffline: string;
  readonly catalogOutput: string;

  // Failures
  readonly noAnswer: string;
  readonly cannotRead: string;

  // Relative time
  readonly agoSeconds: string;
  readonly agoMinutes: string;
  readonly agoHours: string;
  readonly agoDays: string;
  readonly colWhen: string;
  readonly lastCall: string;

  /** Step 2 of the first-run guide. */
  readonly guideConnect: {
    readonly title: string;
    readonly sub: string;
    readonly waiting: string;
    readonly waitingHint: string;
    readonly connected: string;
    /** `{a}` is the name the client gave itself, which is not verified. */
    readonly connectedAs: string;
    readonly unsupported: string;
    readonly exampleIntro: string;
    readonly exampleGeneral: string;
    readonly finish: string;
    readonly back: string;
    readonly finishNote: string;
  };

  // First-run guide
  readonly guide: {
    readonly title: string;
    readonly what: string;
    /** `{a}` is the step, `{b}` how many there are. */
    readonly stepOf: string;
    readonly skip: string;
    readonly skipLabel: string;
    readonly language: string;
    readonly step1Title: string;
    readonly step1Sub: string;
    readonly connectors: Readonly<Record<"fuel" | "renfe", { readonly what: string; readonly example: string }>>;
    /** `{a}` is an example question. */
    readonly example: string;
    readonly install: string;
    readonly installing: string;
    readonly installHint: string;
    readonly continueWithout: string;
    readonly continueOn: string;
    readonly catalogLink: string;
    readonly catalogNote: string;
    readonly offline: string;
    readonly rowInstalled: string;
    readonly rowOff: string;
    readonly rowUnfit: string;
    readonly rowManual: string;
    readonly rowOffline: string;
    readonly rowMissing: string;
    readonly statusWaiting: string;
    readonly statusInstalling: string;
    readonly statusEnabling: string;
    readonly statusDone: string;
    readonly statusRestart: string;
    /** `{a}` is the reason, already in plain words. */
    readonly statusFailed: string;
    readonly retry: string;
    readonly errors: Readonly<Record<"registry_unavailable" | "no_compatible_version" | "unknown_connector" | "network" | "enable" | "other", string>>;
    /** `{a}` is the connector's name. */
    readonly announceInstalling: string;
    readonly announceDone: string;
    readonly announceRestart: string;
    readonly announceFailed: string;
    readonly announceSummary: string;
    readonly saveFailed: string;
  };
}

/**
 * Placeholders are `{n}` and `{a}`/`{b}`, substituted in the page. Named rather
 * than positional so a translation can reorder them, which Spanish needs.
 */
export const STRINGS: Record<Locale, Strings> = {
  en: {
    title: "Pontix Switchboard",
    nativeName: "English",
    pontixUpdate: {
      bar: "A new version of Pontix is available",
      whatsNew: "What's new",
      dismiss: "Dismiss",
      title: "A new version of Pontix",
      close: "Close",
      noNotes: "No release notes.",
      notesLabel: "Release notes",
      stepsDocker: "Update the container:",
      stepsSource: "Update the checkout:",
      pinned: "If your deployment pins the image by digest, update by changing the pinned digest instead.",
      restart: "The panel never updates itself. Run this yourself, then restart your MCP client.",
    },
    nav: { modules: "Modules", activity: "Activity", catalog: "Catalog", connect: "Connect", files: "Files", mcp: "MCP servers" },
    language: "Language",
    licence: "AGPL-3.0",
    source: "Source code",

    signIn: "Sign in",
    signInWhy: "This panel decides which connectors run, so it asks first.",
    passphrase: "Panel passphrase",
    unlock: "Unlock",
    passphraseHint: "Set with PONTIX_PANEL_PASSPHRASE. Sessions survive a restart.",
    passphraseRejected: "That passphrase was not accepted.",
    gateSetupTitle: "Create your account",
    gateSetupWhy: "This is the first start of Pontix here. Create the account you will use to sign in from now on.",
    gateCodeLabel: "Setup code",
    gateCodeWhat: "Pontix prints this code in its log when it starts. It proves that you have access to the machine it runs on, and it changes every time Pontix restarts.",
    gateCodeDocker: "With Docker, find it by running:",
    gateCodeTerminal: "Without Docker, it is in the terminal where you started the panel.",
    gateCodeCommand: "docker compose logs pontix",
    gateUsernameLabel: "Username",
    gatePasswordLabel: "Password",
    gatePasswordRule: "At least 12 characters.",
    gateRepeatLabel: "Repeat password",
    gateShow: "Show",
    gateHide: "Hide",
    gateShowLabel: "Show password",
    gateHideLabel: "Hide password",
    gateCreate: "Create account",
    gateCreating: "Creating the account…",
    gateSigningIn: "Signing in…",
    gateAccountHint: "Use the username and password you created when you set up Pontix. Sessions survive a restart.",
    gateAlreadySetUp: "This panel already has an account. Sign in with it.",
    gateErrCodeEmpty: "Enter the setup code from Pontix's log.",
    gateErrWrongCode: "That code is not right. Pontix creates a new one every time it restarts, so copy the most recent one from its log.",
    gateErrUsernameEmpty: "Enter a username.",
    gateErrUsernameLong: "That username is too long. Use 64 characters or fewer.",
    gateErrUsernameChars: "The username contains a character that is not allowed, such as a line break. Use letters, numbers or common symbols.",
    gateErrPasswordShort: "That password is too short. Use at least 12 characters.",
    gateErrPasswordLong: "That password is too long. Use 1,024 characters or fewer.",
    gateErrMismatch: "The two passwords do not match. Type the same password in both boxes.",
    gateErrCredentials: "That username or password is not right.",
    gateErrNetwork: "Pontix did not answer. Check that it is running and your connection works, then try again.",
    gateErrUnknown: "Something went wrong. Try again, and check Pontix's log if it keeps happening.",
    gateUnreachable: "Pontix is not answering",
    gateRetry: "Try again",
    gateRetrying: "Trying…",
    signOut: "Sign out",
    credentialsNote:
      "Switching a module writes only which ids are enabled. Credentials stay in the environment file pontix serve reads — the panel never holds one.",

    modulesTitle: "Modules",
    modulesReadyOf: "{a} of {b} ready",
    modulesEmpty: "Nothing added yet. Pick a connector in the Catalog.",
    configUnreadable: "{a} can't be read, so changes are not saved. Fix the file or remove it, then reload.",
    startupInstall: {
      installing: "{a} is enabled but not installed yet. Pontix is installing it from npm; reload in a moment.",
      waiting: "{a} is enabled but could not be installed: {b} Pontix will try again on its own.",
      failed: "{a} is enabled but could not be installed: {b} Pontix tries again the next time it starts.",
      needsInstall: "{a} is enabled but not installed, and installing in place is off. Install it, or rebuild the image with it.",
      registryOff: "{a} is enabled but not installed, and registry requests are off (PONTIX_PANEL_UPDATE_CHECK=off). Install it, or rebuild the image with it.",
      unchecked: "Pontix could not check which enabled connectors are installed, so none was installed. It will try again on its own.",
      uncheckedGaveUp: "Pontix could not check which enabled connectors are installed, and has stopped trying. Restart the container or check the logs.",
    },
    tokens: {
      title: "API access",
      intro: "For your own scripts and automations, which speak plain HTTP instead of MCP. AI clients connect with the address and token above. The API has its own tokens, and each one can be limited to what it needs.",
      baseUrl: "API address",
      baseUrlDefault: "This is the address when you start Pontix with pontix serve --http. Behind a proxy or in Docker, use the address your scripts really reach.",
      proxyNote: "Behind a proxy with one address, send /api/v1 to port 7800 (the server), not to the panel's port: the panel answers other /api/ paths itself.",
      guide: "Read the API guide",
      copy: "Copy",
      copyExample: "Copy example",
      loading: "Loading tokens…",
      loadFailed: "Could not load the API tokens. Reload the page to try again.",
      unreadable: "{a} cannot be read, so no API token works and none can be made or revoked here. Fix or remove the file, then reload the page.",
      problemsOne: "One entry in the token file was not understood. It is ignored, so no token works for it, and it is kept as it is.",
      problemsMany: "{n} entries in the token file were not understood. They are ignored, so no token works for them, and they are kept as they are.",
      empty: "No API tokens yet. A script cannot use the API until you make one.",
      list: "API tokens",
      reach: "Reaches",
      reachAll: "Everything",
      scopeItemTools: "{a}, only {b}",
      scopeItemAccounts: "{a}, only on {b}",
      scopeItemBoth: "{a}, only {b}, only on {c}",
      accessRead: "Read only",
      accessWrite: "Can change data",
      accessWriteNone: "Writes allowed, but none of its tools changes data",
      scopeNothing: "{a}, nothing allowed",
      staleList: "The list may be out of date: it could not be refreshed just now.",
      modulesUnavailable: "The connectors cannot be listed right now, so a new token cannot be made. The tokens below can still be revoked.",
      retry: "Try again",
      createdOn: "Created {a}",
      expiresOn: "Expires {a}",
      expiredOn: "Expired {a}",
      neverExpires: "Never expires",
      revoke: "Revoke",
      revokeAria: "Revoke {a}",
      create: "Create token",
      creating: "Creating…",
      cancel: "Cancel",
      formTitle: "New API token",
      nameLabel: "Name",
      nameHint: "What it is for, so you can tell it apart later. For example: home automation.",
      reachLegend: "What can it reach?",
      reachChosen: "Only the connectors I choose",
      reachEverything: "Everything: every connector and MCP server, also the ones you add later",
      modulesLegend: "Connectors and MCP servers",
      noModules: "No connector or MCP server is switched on, so there is nothing to choose yet.",
      kindServer: "MCP server",
      toolsLegend: "Only these tools of {a}",
      toolsHint: "Leave all unticked to allow every tool.",
      toolChanges: "changes data",
      accountsLegend: "Only these accounts of {a}",
      accountsHint: "Leave all unticked to allow every account.",
      mainAccount: "main account",
      writesLabel: "Allow writes",
      writesWarn: "Off unless you turn it on. With it on, whoever holds this token can use tools that change things at the services: send messages, add favourites, place orders.",
      writesPermissions: "What you blocked, or did not allow to change data, in each connector's permissions still applies. This token cannot open it.",
      expiryLabel: "Expires",
      expiry30: "In 30 days",
      expiry90: "In 90 days (recommended)",
      expiry365: "In 1 year",
      expiryNever: "Never",
      expiryNeverWarn: "A token that never expires works until you revoke it. If it leaks, it leaks for good.",
      summaryTitle: "What this token will be able to do",
      summaryNoReach: "You have not chosen what it can reach yet.",
      summaryNoModules: "You have not chosen any connector yet.",
      summaryAll: "It can use every connector and MCP server, also the ones you add later.",
      summaryReach: "It can use: {a}.",
      summaryReadOnly: "It can only read: it cannot change anything.",
      summaryWrites: "It can also change data at the services, where your permissions allow it.",
      summaryWritesNone: "Changing data is allowed, but none of the tools chosen changes data.",
      summaryExpires: "It stops working on {a}.",
      summaryNever: "It never expires.",
      errName: "Give the token a name of up to 80 characters.",
      errReach: "Choose what the token can reach.",
      errModules: "Choose at least one connector or MCP server.",
      errGone: "A connector, tool or account you chose is no longer available. Reload the page and choose again.",
      errBusy: "Another Pontix process is changing the tokens right now, so nothing was changed. Try again in a moment.",
      errUnreadable: "The token file cannot be read, so nothing was changed. Fix or remove it and try again.",
      errGeneric: "The token was not created. Reload the page and try again.",
      errUnknown: "The panel did not answer, so it is not known whether the token “{a}” was made. Look at the list once it is up to date: if a token with this name is there, revoke it (its secret is lost) and make another.",
      secretTitle: "Your new token",
      secretOnce: "Copy it now. It will not be shown again: Pontix keeps only a fingerprint of it. If you lose it, revoke the token and make another.",
      secretLabel: "Token “{a}”",
      copied: "Token copied",
      exampleTitle: "Try it",
      exampleHint: "Put the token in a variable called PONTIX_API_TOKEN first. The example does not contain it.",
      done: "Done, I have copied it",
      revokeTitle: "Revoke “{a}”?",
      revokeBody: "It stops working on the next request, and anything that uses it starts getting 401 errors. This cannot be undone: you would have to make a new token.",
      revokeConfirm: "Revoke token",
      revoked: "Token revoked",
      revokeGone: "That token was already gone.",
      revokeFailed: "The token was not revoked. Try again.",
      viaApi: "API: {a}",
      viaApiNoToken: "API",
    },
    permissions: {
      colAccess: "Access",
      account: "Account",
      allAccounts: "All accounts",
      scopeLabel: "Account these controls are about",
      blocked: "Blocked",
      blockedOn: "Blocked on {a}",
      blockedWasOpen: "It was allowed to change data and will run again if you unblock it.",
      available: "Available",
      writeOff: "Off: it cannot change data until you allow it",
      writeUnknown: "Not known: the server did not say whether --allow-writes opens it",
      writeOnGrant: "Allowed to change data",
      writeOnAccounts: "Allowed to change data on {a}",
      writeOnFlag: "Allowed to change data by the server's --allow-writes option",
      flagNote: "You can block it here, but not revoke it: change the server's --allow-writes option.",
      block: "Block",
      unblock: "Unblock",
      allow: "Allow changes",
      revoke: "Remove permission to change",
      remove: "Remove",
      otherRule: "Blocked by another rule. See the rules below.",
      chooseAccount: "To allow it, choose an account.",
      quickTitle: "Quick blocks for {a}",
      blockWrites: "Block all that change data",
      unblockWrites: "Unblock all that change data",
      blockThirdParty: "Block all that return other people's data",
      unblockThirdParty: "Unblock all that return other people's data",
      blockReads: "Block all that only read",
      unblockReads: "Unblock all that only read",
      rulesTitle: "Rules for {a}",
      rulesNone: "No rules yet.",
      ruleAll: "Everything is blocked",
      ruleWrites: "All tools that change data are blocked",
      ruleReads: "All tools that only read are blocked",
      ruleThirdParty: "All tools that return other people's data are blocked",
      ruleTool: "{a} is blocked",
      ruleToolWhen: "{a} is blocked when it {b}",
      whenWrites: "changes data",
      whenReads: "only reads",
      whenThirdParty: "returns other people's data",
      ruleOn: "{a} (account {b})",
      blockedByRule: "Blocked by this rule: {a}",
      thirdPartyOff: "Off: it returns other people's data and you have not allowed it yet",
      thirdPartyStale: "Off: it now returns more kinds of other people's data, so it needs your permission again",
      thirdPartyOn: "Allowed to return other people's data",
      thirdPartyFlag: "Allowed to return other people's data by the server's --allow-third-party-data option",
      ruleNoTool: "It names a tool this connector does not have, so it matches nothing.",
      grantRule: "{a} may change data on {b}",
      grantDate: "{a}, confirmed {b}",
      unreadable: "Pontix cannot read the rules for {a} in panel.json, so every tool of this connector is blocked. Fix or remove its \"permissions\" entry in that file and reload this page. You cannot change rules here until then.",
      locked: "The rules for {a} in panel.json have a shape this page cannot change without replacing part of it, so changes are off here. Edit the file by hand.",
      allowTitle: "Let the AI run {a}?",
      allowFor: "Connector {a}, account {b}",
      allowWarn: "The AI will be able to run this tool, and it may change or delete data in this account.",
      allowDescription: "What the tool does",
      allowConfirm: "Allow this tool",
      reopenTitle: "Let the AI run these again?",
      reopenBody: "Unblocking this lets the AI run {a} again. You allowed it before, or the server's --allow-writes option does, and it may change or delete data.",
      reopenConfirm: "Unblock",
      cancel: "Cancel",
      saved: "Rules saved",
      failed: "Could not save. Reloading.",
      removeAria: "Remove: {a}",
    },
    modulesSub: "credentials apply while pontix runs · adding or removing a connector needs a restart",
    stateOff: "off",
    stateNeedsCredentials: "needs credentials",
    stateEnabled: "enabled",
    notConfigured: "Enabled but not configured. Set {a} in the environment file.",
    saveCredentials: "Save",
    account: "Account",
    primaryAccount: "primary",
    newAccountName: "new account name",
    addAccount: "Add account",
    accountNameHint:
      "Name it after whose it is: lowercase letters and digits, starting with a letter (for example maria).",
    draftHint: "The account exists once you save a credential for it.",
    draftConnectHint: "The account exists once it is connected.",
    renameAccount: "Rename",
    renamePrompt: "Name for the primary account (lowercase letters and digits):",
    renameSave: "Save",
    renameCancel: "Cancel",
    removeAccount: "Remove",
    removeConfirm: "Remove account {a} and forget every credential stored for it?",
    accountReady: "Account {a} is ready: save a credential for it to create it.",
    accountRenamed: "The primary account is now called {a}.",
    accountRemoved: "Account {a} removed.",
    accountBadName: "Not a valid name: use lowercase letters and digits, starting with a letter. \"default\" is reserved.",
    accountExists: "There is already an account with that name.",
    accountIsPrimary: "That is the name of the primary account.",
    accountFailed: "Could not change the account.",
    checkNow: "Test the connection",
    checking: "signing in…",
    checkOk: "signed in — this connector will start",
    checkFailed: "could not sign in",
    signInWith: "Sign in with {a}",
    signInStarting: "opening…",
    signInOpened: "Finish signing in to {a} in the new tab, then come back here.",
    signInBlocked: "Your browser blocked the new tab.",
    signInOpenLink: "Open the {a} sign-in page",
    signInClientMissing: "Save {a} first, then sign in.",
    signInFailed: "could not start the sign-in",
    loginHint: "or paste a refresh token below",
    loginRunning: "Opening a browser — complete the sign-in there…",
    loginWindowOpen: "Finish signing in in the window that opened…",
    loginDone: "signed in — the refresh token is stored",
    loginFailed: "the sign-in did not complete",
    loginBusy: "A sign-in for this account is already open. Finish it in the sign-in browser, or wait for it to time out.",
    connectStarting: "Starting…",
    connectCancel: "Cancel",
    connectClose: "Close",
    connectAccept: "Accept",
    connectDecline: "Decline",
    connectSend: "Send",
    connectScan: "Scan this code with the app on your phone.",
    connectDone: "Connected",
    connectFailed: "The connection did not complete.",
    connectBusy: "A connection for this account is already running.",
    connectNeedsServerUrl: "Save the server address above first, then connect.",
    serverUrlProblem: {
      generic: "That server address cannot be used. Nothing was saved.",
      empty: "Enter the address of your server, for example https://ci.example.com.",
      not_url: "That is not an address. Enter it in full, for example https://ci.example.com.",
      not_https: "The address must start with https://. Plain http is not supported.",
      userinfo: "The address must not contain a user name or password.",
      query: "The address must not contain a query (?...).",
      fragment: "The address must not contain a fragment (#...).",
      bad_path: "The path in that address is not allowed: no empty segments, . or .., backslashes, encoded slashes or encoded dots.",
      too_long: "That address is too long.",
    },
    connectLost: "The connection is no longer running.",
    connectAnswerFailed: "That answer was not accepted. Try sending it again.",
    loginViewHint: "The sign-in opens in its own browser. Complete it there:",
    humanCheckNotice:
      "{a}'s site is asking the Pontix browser to confirm a person is there. You tick the box yourself, once, and Pontix closes the window when it is done.",
    humanCheckButton: "Confirm you're human",
    humanCheckWaiting: "Waiting for you to tick the box in the Pontix browser…",
    humanCheckDone: "Done. {a} can run again.",
    // 5 minutes = CHECK_TIMEOUT_MS in ../human-check.ts; keep the two in step.
    humanCheckTimeout: "The check was not passed within 5 minutes. Try again when you can.",
    humanCheckCancelled: "The check window was closed before it was passed.",
    humanCheckFailed: "The check did not complete.",
    humanCheckBusy: "A check for this connector is already running.",
    humanCheckUnsupported: "This needs the Pontix browser service, which is not set up here.",
    humanCheckLost: "The check is no longer running. Reload the page.",
    // 5 minutes = SESSION_SIGN_IN_TIMEOUT_MS in ./session-sign-in.ts; keep the two in step.
    sessionSignInWaiting: "Sign in to {a} in the Pontix browser that just opened. The test runs again once you're signed in.",
    sessionSignInUnsupported: "{a} reads your own session from the Pontix browser, which is not set up here. Set up the browser service first, then test again.",
    sessionSignInFailed: "The Pontix browser could not be opened. Check that its service is running, then press “Test the connection” again.",
    sessionSignInTimeout: "No sign-in within 5 minutes, so the test stopped waiting. Press “Test the connection” to try again.",
    sessionSignInClosed: "The Pontix browser window was closed before you signed in. Press “Test the connection” to try again.",
    loginViewOpen: "Open the sign-in browser",
    setByConnect: "Set by Connect",
    setBySignIn: "Set by signing in with {a}",
    connected: "Connected",
    notConnected: "Not connected",
    moreOptions: "More options",
    missingFields: "Missing: {a}",
    missingSignIn: "Sign in with {a} to finish",
    missingConnect: "Connect to finish",
    fieldsComplete: "Ready",
    colField: "Field",
    fieldLabels: {
      email: "Email",
      password: "Password",
      baseUrl: "Base URL",
      egymBaseUrl: "eGym base URL",
      clientId: "Client ID",
      clientSecret: "Client secret",
      refreshToken: "Sign-in token",
      apiKey: "API key",
      apiId: "API ID",
      apiHash: "API hash",
      session: "Session",
    },
    reconnectButton: "Sign in again with {a}",
    checkWhy: {
      auth_failed: "the service rejected these credentials",
      auth_required: "a required field is still empty",
      upstream_unavailable: "the service did not answer — try again in a moment",
      upstream_changed: "the login worked but its response changed shape; the connector needs an update",
      human_check_required: "the site wants you to confirm you are human in the Pontix browser",
      other: "the connector could not start",
    },
    saving: "Saving…",
    saved: "Saved. A running pontix picks it up within a few seconds.",
    savedDiscarded: "Saved. Because the server address changed, {a} saved for the old server was removed. Sign in again.",
    saveFailed: "Could not save.",
    storedHere: "stored here",
    inEnvironment: "in the environment",
    replaceValue: "type to replace",
    enterValue: "type to save",
    clearToForget: "Leave a box empty to keep what is stored; clear a stored value to forget it.",
    noStore:
      "Credentials come from the environment file. Set PONTIX_SECRET_KEY to manage them here instead.",
    environment: "Environment",
    colVariable: "Variable",
    colNeed: "Need",
    colState: "State",
    colPermissions: "Permissions",
    required: "required",
    optional: "optional",
    secret: "secret",
    isSet: "set",
    notSet: "not set",
    tools: "Tools",
    readOnly: "read-only",
    writes: "writes",
    verified: "field names confirmed {a}",
    unverified: "field names unconfirmed",
    unverifiedWhy:
      "No live account has confirmed this connector's field names, so a first call may answer that the service changed shape. Use Test the connection to confirm them with your account.",
    confirmedLocal: "Field names confirmed with your account on {a}",
    confirmedOnConnect: "Field names are confirmed when you connect an account",
    confirming: "Confirming field names…",
    confirmFailed:
      "Your account did not confirm this connector's field names: {a}. The connector may need an update.",
    updateAvailable: "Update available: v{a} → v{b}",
    updateCheckout: "Update from the repository:",
    updateContainer: "This panel runs in a container. Rebuild the image and recreate the container to update.",
    updateNpm: "Installed from npm. Pontix will run:",
    updateRestart: "The new version applies once your MCP client restarts the pontix server.",
    updateButton: "Update",
    updateRunning: "Updating…",
    updateConfirm: "Update {a} from v{b} to v{c}? Pontix will run {d}. Restart your MCP client afterwards.",
    updateDone: "Updated to v{a}.",
    updateRestartNow: "Restart your MCP client to use it.",
    updateFailed: "The update failed:",
    updateContainerOff:
      "This panel runs in a container and in-place connector updates are turned off, so there is no Update button here. Rebuild the image and recreate the container to update.",
    updateLayer: "Pontix will download the verified official package for v{a} into the data volume and apply it live.",
    updateLayerConfirm:
      "Update {a} from v{b} to v{c}? Pontix downloads the official package, verifies it was built by the Pontix release workflow, and applies it live. No restart needed.",
    updateLayerDone: "Updated to v{a}; applied live, no restart needed.",
    layerRunning: "Running v{a}.",
    rollbackLink: "Trouble with v{a}? Go back to v{b}",
    rollbackConfirm: "Take {a} back to v{b}? It applies live, no restart needed. You can come back to the current version the same way.",
    rollbackRunning: "Going back…",
    rollbackDone: "Back to the previous version; applied live, no restart needed.",
    rollbackFailed: "Going back failed:",
    uninstallButton: "Uninstall",
    uninstallConfirm:
      "Uninstall {a}? Pontix removes it and switches it off, live, no restart needed. Its saved credentials stay.",
    uninstallRunning: "Uninstalling…",
    uninstallDone: "Uninstalled; applied live, no restart needed.",
    uninstallFailed: "The uninstall failed:",
    downloadSaved: "Downloaded {a}",
    downloadMissing: "That file is no longer available. Stored files are deleted after a few days.",
    downloadFailed: "The file could not be downloaded.",
    layerRefusals: {
      verifier_unavailable: "The signature checker could not be loaded, so nothing was installed.",
      identity_mismatch: "The package was not signed by the Pontix release workflow, so it was refused.",
      no_provenance: "The package has no build provenance, so it was refused.",
      provenance_invalid: "The package's build provenance did not verify, so it was refused.",
      integrity_mismatch: "The downloaded package does not match the registry's checksum, so it was refused.",
      core_incompatible: "This version needs a newer Pontix core than this image has. Pull a new image.",
      dependency_changed: "This version changes a dependency the image bundles. Pull a new image.",
      deps_manifest_missing: "This connector needs libraries, but this release does not pin them. Install a newer release of the connector, or pull a new image.",
      deps_manifest_invalid: "This connector's list of pinned libraries is not valid, so it was refused.",
      deps_not_covered: "This connector needs a library its pinned list does not cover, so it was refused.",
      dependency_script: "A library of this connector runs a script when it is installed, which Pontix never does, so it was refused.",
      dependency_native: "A library of this connector carries native code (a compiled binary or a build step), which Pontix never installs into the module layer. Pull a new image.",
      network: "Could not reach the registry or the signing trust roots. Try again in a moment.",
      install_timeout: "Installing this connector took too long and was stopped; nothing was changed. Try again in a moment.",
      registry: "The registry did not give a release of this connector. It may be unreachable.",
      unexpected: "The install failed unexpectedly. See the panel log.",
      io: "Could not write to the data volume. Check that it is writable.",
      no_previous: "There is no earlier version of this connector to go back to.",
      busy: "Another install is running. Try again when it has finished.",
      not_installed: "This connector is not installed in the module layer.",
      other: "The package was refused.",
    },
    othersData: "other people's data",
    othersDataWhy:
      "{a}: off until you allow it here, tool by tool. What a tool returns goes to your model provider, and a third party's name cannot be taken back. Starting pontix with --allow-third-party-data allows every tool instead.",
    consentAllow: "Allow other people's data",
    consentRevoke: "Remove permission for other people's data",
    consentSaved: "{a} allowed",
    consentRevoked: "{a} revoked",
    consentFailed: "Could not save. Reloading.",
    allowThirdPartyDataNotice:
      "The server runs with --allow-third-party-data: every tool may send other people's data, whatever is chosen below.",
    enableAria: "Enable {a}",
    switchedOn: "{a} enabled — restart pontix to apply",
    switchedOff: "{a} disabled — restart pontix to apply",
    switchFailed: "Could not save. Reloading.",

    connectTitle: "Connect a client",
    connectSub: "point your AI app at this pontix",
    connectLoading: "Loading…",
    connectUnreadable: "Could not read the connection details.",
    connectStandalone: "This panel is not running next to an HTTP server, so there is no address or token to show.",
    connectStandaloneHow:
      "To serve MCP over HTTP, set PONTIX_HTTP_TOKEN to at least 24 characters and run pontix serve --http. It listens on http://127.0.0.1:7800/mcp. Or run the Docker image, which does this for you.",
    connectNoToken:
      "The server's token is not stored where the panel can read it, which happens when you set PONTIX_HTTP_TOKEN yourself. Use that value in place of <your token> below.",
    connectEndpoint: "Address",
    connectToken: "Token",
    connectShow: "Show",
    connectHide: "Hide",
    connectCopy: "Copy",
    connectCopied: "Copied",
    connectCopyFailed: "Could not copy. Show the token and select it by hand.",
    connectMasked: "The token is hidden here. Copy puts the real one on your clipboard.",
    connectClients: "Client",
    connectTerminal: "Run in a terminal",
    connectFile: "Add to {a}",
    connectPlatform: "System",
    connectPlatformNames: { macos: "macOS", linux: "Linux", windows: "Windows" },
    connectStepRun: "Copy the command below, paste it in a terminal and press Enter.",
    connectStepTokenMac:
      "macOS asks for “password data for new item”. Come back here, copy the token above and paste it there, not a password of your own. Paste it again when it asks you to retype it. Nothing shows while you paste, which is normal.",
    connectStepTokenLinux:
      "The terminal asks for a password. Come back here, copy the token above and paste it there, not a password of your own, then press Enter. Nothing shows while you paste, which is normal.",
    connectKeychainMac: "The token stays in your system keychain, never in a file.",
    connectKeychainLinux: "The token stays in your system keyring, never in a file.",
    connectCommandTarget: "This command connects Claude Code to this address. If you run more than one Pontix, check that it is the one you mean:",
    connectCheckClaude: "To check it worked, type /mcp in Claude Code: pontix should be listed as connected.",
    connectCursorEnv: "Cursor must see PONTIX_AUTH: set it where the app starts, not only in a terminal.",
    connectDesktopFile: "Claude Desktop cannot read the token from elsewhere: it stays in this file. Keep the file private.",
    connectWindowsEnv: "setx stores it for your user; open a new terminal afterwards.",
    connectWindowsShell: "Run the Claude Code command in Command Prompt. In PowerShell, put a backtick before the dollar sign of ${PONTIX_AUTH} so PowerShell does not expand it.",
    connectVscodeHint: "VS Code asks for the token the first time it starts the server and stores it securely.",
    connectCodexEnv: "Codex reads the token from this environment variable, so set it in the shell that starts Codex.",
    connectDesktopNode: "Claude Desktop reaches HTTP servers through mcp-remote, which needs Node.js installed.",
    connectCloud:
      "Claude.ai and ChatGPT web connectors run in the vendor's cloud and cannot reach localhost, so they cannot use this address.",

    activitySourceMcp: "MCP server: {a}",
    activitySourceConnector: "connector",
    mcp: {
      title: "MCP servers",
      explain: "An MCP server gives your AI tools to use a service such as Dokploy or GitHub. It is either a small program that Pontix downloads and runs on this machine, or a server the service itself hosts at a URL, which Pontix connects to. Pontix passes its tools on to your AI. You choose which tools to expose; tools that change things stay off until you confirm each one.",
      notSandbox: "A server you run here is third-party code with your permissions: Pontix pins its version and checks its integrity, but this is not a sandbox, so only add servers you trust. A remote server runs elsewhere, but it receives what your AI sends it, so add only services you trust with that data.",
      loading: "Reading the MCP servers...",
      loadFailed: "Could not read the MCP servers.",
      installedTitle: "Installed",
      catalogAdded: "Added",
      empty: "No MCP servers yet. Add one to offer its tools to your AI.",
      statusUnavailable: "Live status is not available yet: it appears once Pontix is serving.",
      invalidTitle: "Entries that could not be read",
      invalidWhy: "These entries in panel.json do not validate, so they are not used. Fix them by hand or remove them here.",
      invalidReason: "Not used: {a}",
      edit: "Edit",
      test: "Test connection",
      remove: "Remove",
      removeAria: "Remove {a}",
      enableAria: "Turn {a} on or off",
      stateReady: "Ready",
      stateStarting: "Starting",
      stateUnavailable: "Unavailable",
      stateStopped: "Stopped",
      stateOff: "Off",
      stateNotReported: "Not reported yet",
      toolsOne: "{n} tool",
      toolsMany: "{n} tools",
      needsConsent: "Needs your confirmation before it is served: {a}. Open Test connection to review and confirm.",
      listingProblem: "Tool list: {a}",
      fUrl: "Address (URL)",
      fUrlHint: "The MCP address the service publishes, such as https://mcp.example.com/mcp. It must start with https:// (http:// only for this machine) and carry no ? or #: tokens go in headers. A redirect is refused, so give the final address.",
      fHeaders: "Headers",
      fHeadersHint: "Sent with every request, usually a token the service asks for. Mark tokens as Secret: they are stored encrypted and never shown again. Pontix sets headers such as Content-Type itself.",
      hNone: "No headers.",
      hAdd: "Add header",
      hRemoveAria: "Remove header {a}",
      hPrefix: "Prefix",
      hPrefixPlaceholder: "Prefix, e.g. Bearer ",
      hPrefixIs: "prefix: {a}",
      urlChangeNote: "Changing the address clears the last test; test the connection again to review the tools.",
      fTransportHintRemote: "Nothing is installed here: Pontix connects to the address you give it and sends it your AI's calls. Tokens go in headers, never in the address.",
      remoteWarnTitle: "Your data goes to this service.",
      remoteWarn: "Pontix sends your AI's tool calls, with their arguments, to this service, and passes its tool descriptions and results back to your AI. No code from the service runs on this machine. Add only services you trust with that data.",
      remoteAckLabel: "I understand, and I trust this service",
      stateSignInRequired: "Sign-in required",
      signedIn: "Signed in",
      signIn: "Sign in",
      signInAgain: "Sign in again",
      signInAria: "Sign in to {a}",
      signInAgainAria: "Sign in to {a} again",
      signInFailed: "Pontix could not start the sign-in. Try again.",
      signInClientNeeded: "This service does not let Pontix register itself. Add a client ID from the service in Edit.",
      signInDiscoveryFailed: "Pontix could not find how to sign in to this service.",
      signInAddressUnknown: "Pontix does not know the address it is reached at, so the service cannot send you back. Open the panel at its own address and try again.",
      testSignInRequired: "Sign in to this service first.",
      testStoreUnwritable: "Pontix could not save the new sign-in. Check the data folder is writable.",
      fAuth: "Authentication",
      authHeaders: "Headers",
      authOauth: "Sign in with OAuth",
      authOauthHint: "After you save, choose Sign in on the server's card to sign in at the service. Headers still work alongside it, except Authorization, which OAuth sets itself.",
      fOauthScope: "Scope",
      fOauthScopeHint: "Optional. Leave it empty to use what the service offers by default.",
      fOauthClientId: "Client ID",
      fOauthClientIdHint: "Leave the client ID empty to register Pontix with the service automatically.",
      fOauthSecret: "Client secret",
      catOauthHint: "After you add it, choose Sign in on its card to sign in to {a}. Pontix registers itself with the service; you type no key.",
      fOauthSecretHint: "Only if the service gave you one with the client ID. Stored encrypted; never shown again.",
      errHeaderOauth: "With OAuth, Pontix sends the Authorization header itself. Remove this one.",
      errAckRemote: "Confirm that you trust this service.",
      errUrl: "Enter a full address, such as https://mcp.example.com/mcp.",
      errUrlSecret: "Do not put a user name or password in the address: use a header.",
      errUrlQuery: "The address cannot have ? or #. Put a token in a header instead.",
      errUrlScheme: "Use https://. http:// is only allowed for localhost.",
      errHeaderName: "Use a header name such as Authorization or X-Api-Key.",
      errHeaderReserved: "Pontix sets this header itself. Choose another name.",
      errHeaderDuplicate: "This header is used twice (names ignore case).",
      errHeaderSecretName: "A secret header's name must start with a letter and use only letters, digits, hyphens and underscores.",
      errHeaderSecretShared: "Two secret headers would be stored under the same name (a hyphen counts as an underscore). Rename one.",
      errInvalidServer: "The panel did not accept these settings.",
      testFailedDetail: "{a} ({b})",
      testMissingSecret: "A header's secret is not stored. Edit the server and enter it again.",
      testInvalidHeader: "A header's value cannot be sent as it is (for example, it has a line break). Edit the server and enter it again.",
      testRedirected: "The server redirected Pontix to another address. Pontix does not follow redirects, because that would hand your headers to another site. Edit the server and use the address it redirects to.",
      testAuthFailed: "The service rejected the credentials. Check the token in your headers.",
      testTimeout: "The service did not answer in time.",
      testUnavailable: "The service could not be reached.",
      testCouldNot: "The test could not be completed.",
      formAddTitle: "Add an MCP server",
      formEditTitle: "Edit {a}",
      fId: "Name",
      fIdHint: "A short name you choose, such as dokploy. Its tools appear to your AI as dokploy_<tool>. Lowercase letters, digits and dashes, starting with a letter.",
      fTransport: "Where the MCP program runs",
      transportStdio: "On this machine: Pontix downloads it from npm and runs it",
      transportHttp: "The service hosts its own MCP server at a URL: Pontix connects to it",
      fPackage: "npm package",
      fPackageHint: "The name the program is published under on npmjs.com, such as @dokploy/mcp. The service's documentation gives it.",
      fTransportHint: "This is about the small MCP program, not your service. Your service can live anywhere: the program reaches it over the network, at the URL you give it under Settings below. Almost every MCP server, Dokploy's included, runs on this machine.",
      fVersion: "Exact version",
      fVersionHint: "Such as 1.2.3, from the package's npm page. Pontix never updates it on its own: you change it here when you want a new version.",
      fBin: "Program to run (optional)",
      fBinHint: "Leave it empty. Only needed when the package contains more than one program.",
      fEnv: "Settings (environment variables)",
      fEnvHint: "What the program reads when it starts: usually a URL and an API key. Its documentation lists the names. Mark keys and passwords as Secret: they are stored encrypted and never shown again.",
      envNone: "No variables.",
      envAdd: "Add variable",
      envName: "Name",
      envKind: "Kind",
      envKindValue: "Plain value",
      envKindSecret: "Secret",
      envValue: "Value",
      envValueOf: "Value of {a}",
      envNewSecretOf: "New secret for {a}",
      envRemove: "Remove",
      envRemoveAria: "Remove variable {a}",
      envReplace: "Replace",
      envReplaceAria: "Replace the secret {a}",
      envClear: "Clear",
      envClearAria: "Clear the secret {a}",
      envIsSet: "set",
      envNotSet: "not set",
      envWillRemove: "will be removed when you save",
      envUndo: "Undo",
      versionChangeNote: "Changing the package or version clears the pinned integrity; test the connection again to pin the new one.",
      codeWarnTitle: "Third-party code.",
      codeWarn: "Pontix did not write this program. Once you switch it on, it runs on this machine with the same permissions as Pontix and is not isolated. Add only programs from sources you trust, such as the official server of the service it controls.",
      ackLabel: "I understand, and I trust this package",
      save: "Save",
      saving: "Saving...",
      cancel: "Cancel",
      saved: "Saved.",
      removed: "Removed.",
      errId: "Use lowercase letters, digits and dashes, starting with a letter (40 at most).",
      errPackage: "Enter an npm package name, such as @scope/package.",
      errVersion: "Enter an exact version such as 1.2.3, not a range or a tag.",
      errBin: "Use a plain executable name.",
      errAck: "Confirm that you trust this package.",
      errEnvName: "Use capital letters, digits and underscores, such as API_KEY.",
      errEnvDuplicate: "This name is used twice.",
      errEnvSecret: "A secret cannot be empty.",
      errCollision: "That id belongs to a connector or is reserved. Choose another.",
      errExists: "A server with that id already exists.",
      errUnknownField: "The panel did not accept one of the fields for this kind of server.",
      errNoStore: "This panel cannot store secrets: set PONTIX_SECRET_KEY.",
      errSecretName: "That name cannot be used for a stored secret. Use letters, digits, hyphens and underscores, starting with a letter.",
      errConfigUnreadable: "panel.json cannot be read, so nothing was changed.",
      errConnectors: "Could not check which connectors are installed. Try again.",
      errNetwork: "The panel did not answer.",
      errSignedOut: "Your session ended. Sign in again.",
      errNoDataDir: "This panel has nowhere to install servers: set PONTIX_DATA_DIR.",
      errNoTest: "There is no test result for this server's current version. Test again.",
      errGeneric: "The panel answered with an error ({a}).",
      testRunning: "Testing the connection. The first install of a version can take a minute.",
      testStop: "Stop waiting",
      testStopped: "Stopped waiting. The test keeps running on the server; test again to see its result.",
      testServer: "Server: {a} v{b}",
      testFailed: "The test failed ({a}): {b}",
      integrity: "Integrity",
      integrityPinned: "pinned",
      integrityObserved: "not pinned. Observed {a}",
      testNodeMismatch: "This package declares Node {a}, and Pontix runs Node {b}. It connected and answered, so it works here; if it misbehaves later, this is the first thing to know.",
      pin: "Pin this integrity",
      pinned: "Integrity pinned.",
      pickerTitle: "Tools to expose",
      pickerWhy: "Read-only tools start on. Tools that can write start off, and each one needs your confirmation.",
      search: "Search tools",
      readOnlyOnly: "Read-only only",
      badgeRead: "read-only",
      badgeWrites: "writes",
      badgeDestructive: "destructive",
      toolAria: "Expose {a}",
      rowNeedsConfirm: "On, but needs your confirmation before it is served.",
      rowConfirm: "Review and confirm",
      pickerEmpty: "No tools match.",
      pickerSummary: "{a} of {b} tools on, {c} of them write",
      groupOther: "Other",
      groupCount: "{a} of {b} on",
      groupOn: "Turn on read-only",
      groupOff: "Turn all off",
      groupOnAria: "Turn on the read-only tools in {a}",
      groupOffAria: "Turn off all the tools in {a}",
      saveTools: "Save tools",
      noChanges: "No changes",
      pickerSaved: "Tools saved.",
      pickerRetest: "This tool changed, or its confirmation no longer matches. Test the connection again and confirm what it shows now.",
      consentTitle: "Let the AI run {a}?",
      consentWarn: "The AI will be able to run this tool, and it may change or delete data on the server.",
      consentDescription: "What the server says it does",
      consentAnnotations: "What the server declares about it",
      consentNone: "(nothing)",
      consentConfirm: "Allow this tool",
      removeTitle: "Remove {a}?",
      removeBody: "This deletes its configuration and the secrets stored for it. The installed files stay on disk.",
      removeInvalidBody: "This deletes the unreadable entry from panel.json.",
      chooserTitle: "Choose a server to add",
      catalogSearch: "Search the catalog",
      catalogSearchPlaceholder: "name, description, id or package",
      catalogNoMatch: "No catalog entry matches. Try another word or pick All; you can still add a server by hand below.",
      chooserHint: "Pick a service from the list and fill in only what is yours, such as a URL and a key. Pontix already knows the program and its exact version, or the service's address.",
      chooserPick: "Choose",
      chooserPickAria: "Add {a}",
      chooserSource: "Source and documentation",
      chooserCustom: "Custom (advanced)",
      chooserCustomWhy: "For a server that is not in the list: you give either an npm package (with its exact version) to run here, or a remote server's URL and headers.",
      chooserCustomOpen: "Add a custom server",
      catFormTitle: "Add {a}",
      catOptional: "(optional)",
      errRequired: "This is required.",
    },
    filesTitle: "Files",
    filesSub: "what connectors saved for you, and what you give them to use",
    filesLoading: "Loading the files…",
    filesLoadFailed: "The files could not be read. Reload the page, or sign in again.",
    filesFolder: "Folder",
    filesFolderWhy:
      "Set by PONTIX_FILES_DIR, which the server and the panel must both see. To keep the files in a folder of your own, mount it into the container and point that variable at it; changing it needs a restart, so it is not changed from this page.",
    filesUsage: "{used} of {total} used, uploads included.",
    filesLimits:
      "Largest file: {max}. A file a connector saves is deleted after {days} days; a file you upload stays until you delete it.",
    filesUploadTitle: "Give a connector a file",
    filesUploadWhy:
      "The connector you choose can read it, and only that connector (and account). Nothing is sent anywhere until a connector uses it.",
    filesUploadConnector: "Connector",
    filesUploadFile: "File",
    filesUploadButton: "Upload",
    filesUploading: "Uploading…",
    filesUploadNone: "Add a connector first: a file is uploaded for one of them.",
    filesEmpty: "No files yet.",
    filesColName: "Name",
    filesColSize: "Size",
    filesColCreated: "Added (UTC)",
    filesColExpires: "Deleted on (UTC)",
    filesNever: "never",
    filesFromConnector: "saved by the connector",
    filesFromYou: "uploaded by you",
    filesDownload: "Download",
    filesDelete: "Delete",
    filesDeleteConfirm: "Delete {a}? This cannot be undone.",
    filesDeleted: "File deleted.",
    filesDeleteFailed: "The file could not be deleted. It may already be gone.",
    filesUploaded: "{a} uploaded.",
    filesPickFirst: "Choose a file first.",
    filesTooLarge: "That file is over the {max} limit.",
    filesStoreFull: "The file store is full. Delete something, or raise PONTIX_FILES_MAX_TOTAL_BYTES.",
    filesEmptyFile: "That file is empty.",
    filesUnknownArea: "That connector is not installed here.",
    filesUploadFailed: "The upload failed. Nothing was kept.",
    filesUploadUnclear: "The server's answer could not be read, so the upload may have worked. Check the list below.",
    filesIncomplete: "Interrupted upload (not usable; delete it to free the space)",

    activityTitle: "Activity",
    activitySub: "the latest calls (up to 200), kept across restarts",
    callsOne: "{n} call",
    callsMany: "{n} calls",
    nothingRecorded: "No call has been recorded yet. Calls appear here when your AI uses a tool; pontix serve runs from your MCP client.",
    serving: "serving",
    notServing: "not serving",
    notServingWhy:
      "Your AI client starts and stops pontix; this panel cannot. Check the MCP server list there.",
    noCalls: "No call has been recorded yet. Calls appear here when your AI uses a tool.",
    driftTitle: "Upstream drift",
    driftWhy:
      "A response no longer matches what the mapper expects. These are the keys the service actually sent — the fix is to teach the mapper those keys.",
    driftKeys: "keys received",
    everyCall: "Latest calls, most recent first",
    colTool: "Tool",
    colOutcome: "Outcome",
    colDetail: "Detail",

    catalogTitle: "Catalog",
    catalogSub: "everything pontix knows about · adding one makes it appear under Modules",
    waitingOne: "{n} waiting",
    waitingMany: "{n} waiting",
    categoryOne: "category",
    categoryMany: "categories",
    allInstalled: "Every connector this project knows about is installed.",
    catalogFoot:
      "The MCP entry in your client never changes, whatever you add here — one server, every connector.",
    sourceKinds: {
      official_api: "Official API", authorized_export: "Authorized export",
      private_api: "Private API", browser_automation: "Browser automation",
    },
    categories: {
      supermarket: "supermarket", marketplace: "marketplace", sport: "sport",
      telco: "telco", delivery: "delivery", utility: "utility",
      transport: "transport", calendar: "calendar", messaging: "messaging", jobs: "jobs", developer: "developer", infrastructure: "infrastructure",
      search: "search", productivity: "productivity", other: "other",
    },
    statusPlanned: "requests captured, adapter not built",
    statusInstallable: "built, not installed — add it with:",
    catalogAdd: "Add",
    catalogRemove: "Remove",
    catalogAdded: "added",
    catalogAvailable: "installed, not added",
    catalogSearch: "Search connectors",
    catalogSearchPlaceholder: "id, name, category or description",
    catalogFilterBy: "Filter by category",
    catalogAll: "All",
    catalogGroupAdded: "Added",
    catalogGroupAvailable: "Available",
    catalogGroupPlanned: "Planned",
    catalogActive: "active",
    catalogEmpty: "No connector matches.",
    catalogEmptyHint: "Try another word, or clear the search and pick All.",
    catalogInstall: "Install",
    catalogInstalling: "Installing…",
    catalogInstallRuns: "Pontix will run:",
    catalogInstalledRestart: "installed — restart your MCP client to load it",
    catalogInstallDone: "Installed {a}.",
    catalogInstallFailed: "The install failed:",
    catalogInstallLayer: "Pontix will download this verified official package into its module layer:",
    catalogInstallLive: "Installed {a}. A server that follows the panel's choice loads it within seconds, so switch it on to use it; one started with fixed modules serves it after a restart.",
    catalogManual: "Install it yourself:",
    catalogUnfit: {
      registry_unavailable: "The npm registry could not be reached; try again later.",
      no_compatible_version: "No published version fits this image: it needs a newer Pontix image.",
      core_unknown: "This image's core version could not be read, so nothing can be installed.",
    },
    catalogOffline: "This list may be incomplete: npm could not be reached.",
    catalogOutput: "Output",

    noAnswer: "The panel did not answer.",
    cannotRead: "The panel could not read its state.",

    agoSeconds: "{n}s ago",
    agoMinutes: "{n}m ago",
    agoHours: "{n}h ago",
    agoDays: "{n}d ago",
    colWhen: "When",
    lastCall: "last call {a}",

    guideConnect: {
      title: "Connect your AI",
      sub: "Choose the AI app you use and follow the steps below.",
      waiting: "Waiting for your AI to connect…",
      waitingHint: "This changes by itself once your AI app connects. You can finish at any time.",
      connected: "Connected",
      connectedAs: "Connected (it calls itself “{a}”)",
      unsupported: "This version of Pontix cannot tell you when your AI connects. Follow the steps, check in your AI app, then press Finish.",
      exampleIntro: "Try asking your AI:",
      exampleGeneral: "What can you do with Pontix?",
      finish: "Finish",
      back: "Back",
      finishNote: "You can come back to these steps at any time from Connect.",
    },

    guide: {
      title: "Welcome to Pontix",
      what: "Pontix lets your AI assistant use real services, such as fuel prices or train times, through connectors you choose.",
      stepOf: "Step {a} of {b}",
      skip: "Skip",
      skipLabel: "Skip this guide and go to Pontix",
      language: "Language",
      step1Title: "What do you want to connect?",
      step1Sub: "These two need no account, no password and no sign-in. Nothing is installed until you press Install.",
      connectors: {
        fuel: {
          what: "Finds the cheapest fuel near a place in Spain, and the prices at one petrol station.",
          example: "Where is the cheapest diesel near Valencia?",
        },
        renfe: {
          what: "Looks up Renfe train times, fares and how a train is running.",
          example: "Which trains go from Madrid to Seville tomorrow morning?",
        },
      },
      example: "You could ask: “{a}”",
      install: "Install",
      installing: "Installing…",
      installHint: "Tick the ones you want, or continue without installing.",
      continueWithout: "Continue without installing",
      continueOn: "Continue",
      catalogLink: "See all connectors",
      catalogNote: "This ends the guide and opens the Catalog.",
      offline: "Pontix cannot reach the connector catalog right now, so it cannot install anything. You can continue and add connectors later from the Catalog.",
      rowInstalled: "Already installed and on.",
      rowOff: "Already installed, not turned on yet. Install will turn it on.",
      rowUnfit: "No version of this connector works with this Pontix yet.",
      rowManual: "Pontix cannot install this one for you. Use the Catalog to see how.",
      rowOffline: "Not available while the catalog is offline.",
      rowMissing: "Not available in the catalog right now.",
      statusWaiting: "Waiting…",
      statusInstalling: "Installing…",
      statusEnabling: "Turning it on…",
      statusDone: "Installed and on.",
      statusRestart: "Installed. Restart Pontix to turn it on.",
      statusFailed: "Could not finish: {a}",
      retry: "Try again",
      errors: {
        registry_unavailable: "Pontix could not reach the connector catalog. Check your internet connection.",
        no_compatible_version: "No version of this connector works with this Pontix yet.",
        unknown_connector: "This connector is not in the catalog.",
        network: "Pontix did not answer.",
        enable: "It was installed, but turning it on failed.",
        other: "Something went wrong while installing it.",
      },
      announceInstalling: "Installing {a}…",
      announceDone: "{a} is installed and on.",
      announceRestart: "{a} is installed. Restart Pontix to turn it on.",
      announceFailed: "{a} could not be installed.",
      announceSummary: "{a} of {b} done.",
      saveFailed: "Could not save that you finished the guide. It may appear again.",
    },
  },

  es: {
    title: "Panel de control Pontix",
    nativeName: "Español",
    pontixUpdate: {
      bar: "Hay una nueva versión de Pontix",
      whatsNew: "Novedades",
      dismiss: "Descartar",
      title: "Una nueva versión de Pontix",
      close: "Cerrar",
      noNotes: "Sin notas de la versión.",
      notesLabel: "Notas de la versión (en inglés)",
      stepsDocker: "Actualiza el contenedor:",
      stepsSource: "Actualiza el repositorio:",
      pinned: "Si tu despliegue fija la imagen por digest, actualiza cambiando el digest fijado.",
      restart: "El panel nunca se actualiza solo. Ejecuta esto tú y reinicia tu cliente MCP.",
    },
    nav: { modules: "Módulos", activity: "Actividad", catalog: "Catálogo", connect: "Conectar", files: "Archivos", mcp: "Servidores MCP" },
    language: "Idioma",
    licence: "AGPL-3.0",
    source: "Código fuente",

    signIn: "Iniciar sesión",
    signInWhy: "Este panel decide qué conectores se ejecutan, por eso pregunta primero.",
    passphrase: "Contraseña del panel",
    unlock: "Entrar",
    passphraseHint: "Se define con PONTIX_PANEL_PASSPHRASE. La sesión sobrevive a un reinicio.",
    passphraseRejected: "No se aceptó esa contraseña.",
    gateSetupTitle: "Crea tu cuenta",
    gateSetupWhy: "Es el primer inicio de Pontix en este equipo. Crea la cuenta con la que iniciarás sesión a partir de ahora.",
    gateCodeLabel: "Código de configuración",
    gateCodeWhat: "Pontix muestra este código en su registro al arrancar. Sirve para comprobar que tienes acceso al equipo donde se ejecuta, y cambia cada vez que Pontix se reinicia.",
    gateCodeDocker: "Con Docker, búscalo ejecutando:",
    gateCodeTerminal: "Sin Docker, aparece en la terminal donde iniciaste el panel.",
    gateCodeCommand: "docker compose logs pontix",
    gateUsernameLabel: "Usuario",
    gatePasswordLabel: "Contraseña",
    gatePasswordRule: "Al menos 12 caracteres.",
    gateRepeatLabel: "Repite la contraseña",
    gateShow: "Mostrar",
    gateHide: "Ocultar",
    gateShowLabel: "Mostrar contraseña",
    gateHideLabel: "Ocultar contraseña",
    gateCreate: "Crear cuenta",
    gateCreating: "Creando la cuenta…",
    gateSigningIn: "Iniciando sesión…",
    gateAccountHint: "Usa el usuario y la contraseña que creaste al configurar Pontix. La sesión sobrevive a un reinicio.",
    gateAlreadySetUp: "Este panel ya tiene una cuenta. Inicia sesión con ella.",
    gateErrCodeEmpty: "Escribe el código de configuración del registro de Pontix.",
    gateErrWrongCode: "Ese código no es correcto. Pontix crea uno nuevo cada vez que se reinicia, así que copia el más reciente de su registro.",
    gateErrUsernameEmpty: "Escribe un nombre de usuario.",
    gateErrUsernameLong: "Ese nombre de usuario es demasiado largo. Usa 64 caracteres o menos.",
    gateErrUsernameChars: "El nombre de usuario contiene un carácter no permitido, como un salto de línea. Usa letras, números o símbolos comunes.",
    gateErrPasswordShort: "Esa contraseña es demasiado corta. Usa al menos 12 caracteres.",
    gateErrPasswordLong: "Esa contraseña es demasiado larga. Usa 1.024 caracteres o menos.",
    gateErrMismatch: "Las dos contraseñas no coinciden. Escribe la misma contraseña en ambos campos.",
    gateErrCredentials: "Ese usuario o contraseña no es correcto.",
    gateErrNetwork: "Pontix no respondió. Comprueba que está en marcha y que la conexión funciona, e inténtalo de nuevo.",
    gateErrUnknown: "Algo salió mal. Inténtalo de nuevo y, si se repite, revisa el registro de Pontix.",
    gateUnreachable: "Pontix no responde",
    gateRetry: "Reintentar",
    gateRetrying: "Reintentando…",
    signOut: "Cerrar sesión",
    credentialsNote:
      "Activar un módulo solo guarda qué identificadores están habilitados. Las credenciales viven en el archivo de entorno que lee pontix serve — el panel nunca guarda ninguna.",

    modulesTitle: "Módulos",
    modulesReadyOf: "{a} de {b} listos",
    modulesEmpty: "Todavía no has añadido nada. Elige un conector en el Catálogo.",
    configUnreadable: "No se puede leer {a}, así que los cambios no se guardan. Corrige el archivo o elimínalo y recarga la página.",
    startupInstall: {
      installing: "{a} está activado pero todavía no instalado. Pontix lo está instalando desde npm; recarga en un momento.",
      waiting: "{a} está activado pero no se pudo instalar: {b} Pontix lo volverá a intentar por su cuenta.",
      failed: "{a} está activado pero no se pudo instalar: {b} Pontix lo vuelve a intentar la próxima vez que arranque.",
      needsInstall: "{a} está activado pero no instalado, y la instalación en el sitio está desactivada. Instálalo o reconstruye la imagen con él.",
      registryOff: "{a} está activado pero no instalado, y las consultas al registro están desactivadas (PONTIX_PANEL_UPDATE_CHECK=off). Instálalo o reconstruye la imagen con él.",
      unchecked: "Pontix no pudo comprobar qué conectores activados están instalados, así que no instaló ninguno. Lo volverá a intentar por su cuenta.",
      uncheckedGaveUp: "Pontix no pudo comprobar qué conectores activados están instalados y ha dejado de intentarlo. Reinicia el contenedor o revisa los registros.",
    },
    tokens: {
      title: "Acceso por API",
      intro: "Para tus propios scripts y automatizaciones, que hablan HTTP normal en lugar de MCP. Los clientes de IA se conectan con la dirección y el token de arriba. La API tiene sus propios tokens, y cada uno se puede limitar a lo que necesita.",
      baseUrl: "Dirección de la API",
      baseUrlDefault: "Es la dirección cuando arrancas Pontix con pontix serve --http. Detrás de un proxy o en Docker, usa la dirección a la que llegan de verdad tus scripts.",
      proxyNote: "Detrás de un proxy con una sola dirección, envía /api/v1 al puerto 7800 (el servidor), no al del panel: el panel responde él mismo a las demás rutas /api/.",
      guide: "Leer la guía de la API",
      copy: "Copiar",
      copyExample: "Copiar ejemplo",
      loading: "Cargando tokens…",
      loadFailed: "No se pudieron cargar los tokens de la API. Recarga la página para intentarlo de nuevo.",
      unreadable: "No se puede leer {a}, así que ningún token de la API funciona y aquí no se puede crear ni revocar ninguno. Arregla o borra el archivo y recarga la página.",
      problemsOne: "Una entrada del archivo de tokens no se entendió. Se ignora, así que ningún token funciona con ella, y se conserva tal cual.",
      problemsMany: "{n} entradas del archivo de tokens no se entendieron. Se ignoran, así que ningún token funciona con ellas, y se conservan tal cual.",
      empty: "Aún no hay tokens de la API. Un script no puede usar la API hasta que crees uno.",
      list: "Tokens de la API",
      reach: "Alcanza",
      reachAll: "Todo",
      scopeItemTools: "{a}, solo {b}",
      scopeItemAccounts: "{a}, solo en {b}",
      scopeItemBoth: "{a}, solo {b}, solo en {c}",
      accessRead: "Solo lectura",
      accessWrite: "Puede cambiar datos",
      accessWriteNone: "Permite escribir, pero ninguna de sus herramientas cambia datos",
      scopeNothing: "{a}, nada permitido",
      staleList: "La lista puede estar desactualizada: no se pudo actualizar ahora mismo.",
      modulesUnavailable: "Ahora mismo no se pueden listar los conectores, así que no se puede crear un token nuevo. Los tokens de abajo se pueden revocar igualmente.",
      retry: "Reintentar",
      createdOn: "Creado el {a}",
      expiresOn: "Caduca el {a}",
      expiredOn: "Caducó el {a}",
      neverExpires: "No caduca",
      revoke: "Revocar",
      revokeAria: "Revocar {a}",
      create: "Crear token",
      creating: "Creando…",
      cancel: "Cancelar",
      formTitle: "Nuevo token de la API",
      nameLabel: "Nombre",
      nameHint: "Para qué sirve, para distinguirlo después. Por ejemplo: domótica.",
      reachLegend: "¿A qué puede llegar?",
      reachChosen: "Solo a los conectores que yo elija",
      reachEverything: "A todo: todos los conectores y servidores MCP, también los que añadas más adelante",
      modulesLegend: "Conectores y servidores MCP",
      noModules: "No hay ningún conector ni servidor MCP activado, así que todavía no hay nada que elegir.",
      kindServer: "servidor MCP",
      toolsLegend: "Solo estas herramientas de {a}",
      toolsHint: "Déjalas todas sin marcar para permitir todas las herramientas.",
      toolChanges: "cambia datos",
      accountsLegend: "Solo estas cuentas de {a}",
      accountsHint: "Déjalas todas sin marcar para permitir todas las cuentas.",
      mainAccount: "cuenta principal",
      writesLabel: "Permitir escritura",
      writesWarn: "Desactivada salvo que la actives. Con ella activa, quien tenga este token puede usar herramientas que cambian cosas en los servicios: enviar mensajes, añadir favoritos, hacer pedidos.",
      writesPermissions: "Lo que bloqueaste, o no permitiste que cambie datos, en los permisos de cada conector sigue valiendo. Este token no puede abrirlo.",
      expiryLabel: "Caduca",
      expiry30: "En 30 días",
      expiry90: "En 90 días (recomendado)",
      expiry365: "En 1 año",
      expiryNever: "Nunca",
      expiryNeverWarn: "Un token que no caduca funciona hasta que lo revocas. Si se filtra, se filtra para siempre.",
      summaryTitle: "Lo que podrá hacer este token",
      summaryNoReach: "Todavía no has elegido a qué puede llegar.",
      summaryNoModules: "Todavía no has elegido ningún conector.",
      summaryAll: "Puede usar todos los conectores y servidores MCP, también los que añadas más adelante.",
      summaryReach: "Puede usar: {a}.",
      summaryReadOnly: "Solo puede leer: no puede cambiar nada.",
      summaryWrites: "También puede cambiar datos en los servicios, donde tus permisos lo permitan.",
      summaryWritesNone: "Se permite cambiar datos, pero ninguna de las herramientas elegidas cambia datos.",
      summaryExpires: "Dejará de funcionar el {a}.",
      summaryNever: "No caduca nunca.",
      errName: "Ponle al token un nombre de hasta 80 caracteres.",
      errReach: "Elige a qué puede llegar el token.",
      errModules: "Elige al menos un conector o servidor MCP.",
      errGone: "Un conector, una herramienta o una cuenta que elegiste ya no está disponible. Recarga la página y elige de nuevo.",
      errBusy: "Otro proceso de Pontix está cambiando los tokens ahora mismo, así que no se cambió nada. Inténtalo de nuevo en un momento.",
      errUnreadable: "No se puede leer el archivo de tokens, así que no se cambió nada. Arréglalo o bórralo e inténtalo de nuevo.",
      errGeneric: "No se creó el token. Recarga la página e inténtalo de nuevo.",
      errUnknown: "El panel no respondió, así que no se sabe si el token «{a}» llegó a crearse. Mira la lista cuando esté actualizada: si ves un token con ese nombre, revócalo (su secreto se perdió) y crea otro.",
      secretTitle: "Tu nuevo token",
      secretOnce: "Cópialo ahora. No se volverá a mostrar: Pontix solo guarda una huella suya. Si lo pierdes, revoca el token y crea otro.",
      secretLabel: "Token «{a}»",
      copied: "Token copiado",
      exampleTitle: "Pruébalo",
      exampleHint: "Primero guarda el token en una variable llamada PONTIX_API_TOKEN. El ejemplo no lo contiene.",
      done: "Listo, ya lo copié",
      revokeTitle: "¿Revocar «{a}»?",
      revokeBody: "Deja de funcionar en la siguiente petición, y todo lo que lo use empezará a recibir errores 401. No se puede deshacer: tendrías que crear un token nuevo.",
      revokeConfirm: "Revocar token",
      revoked: "Token revocado",
      revokeGone: "Ese token ya no existía.",
      revokeFailed: "No se revocó el token. Inténtalo de nuevo.",
      viaApi: "API: {a}",
      viaApiNoToken: "API",
    },
    permissions: {
      colAccess: "Acceso",
      account: "Cuenta",
      allAccounts: "Todas las cuentas",
      scopeLabel: "Cuenta a la que se refieren estos controles",
      blocked: "Bloqueada",
      blockedOn: "Bloqueada en {a}",
      blockedWasOpen: "Estaba permitida para cambiar datos y volverá a funcionar si la desbloqueas.",
      available: "Disponible",
      writeOff: "Apagada: no puede cambiar datos hasta que la permitas",
      writeUnknown: "No se sabe: el servidor no indica si --allow-writes la abre",
      writeOnGrant: "Permitida para cambiar datos",
      writeOnAccounts: "Permitida para cambiar datos en {a}",
      writeOnFlag: "Permitida para cambiar datos por la opción --allow-writes del servidor",
      flagNote: "Aquí puedes bloquearla, pero no revocarla: cambia la opción --allow-writes del servidor.",
      block: "Bloquear",
      unblock: "Desbloquear",
      allow: "Permitir cambios",
      revoke: "Quitar permiso de cambios",
      remove: "Quitar",
      otherRule: "Bloqueada por otra regla. Mira las reglas de abajo.",
      chooseAccount: "Para permitirla, elige una cuenta.",
      quickTitle: "Bloqueos rápidos para {a}",
      blockWrites: "Bloquear todas las que cambian datos",
      unblockWrites: "Desbloquear todas las que cambian datos",
      blockThirdParty: "Bloquear todas las que devuelven datos de otras personas",
      unblockThirdParty: "Desbloquear todas las que devuelven datos de otras personas",
      blockReads: "Bloquear todas las que solo leen",
      unblockReads: "Desbloquear todas las que solo leen",
      rulesTitle: "Reglas de {a}",
      rulesNone: "Todavía no hay reglas.",
      ruleAll: "Todo está bloqueado",
      ruleWrites: "Están bloqueadas todas las herramientas que cambian datos",
      ruleReads: "Están bloqueadas todas las herramientas que solo leen",
      ruleThirdParty: "Están bloqueadas todas las herramientas que devuelven datos de otras personas",
      ruleTool: "{a} está bloqueada",
      ruleToolWhen: "{a} está bloqueada cuando {b}",
      whenWrites: "cambia datos",
      whenReads: "solo lee",
      whenThirdParty: "devuelve datos de otras personas",
      ruleOn: "{a} (cuenta {b})",
      blockedByRule: "Bloqueada por esta regla: {a}",
      thirdPartyOff: "Apagada: devuelve datos de otras personas y aún no lo permites",
      thirdPartyStale: "Apagada: ahora devuelve más tipos de datos de otras personas y necesita tu permiso otra vez",
      thirdPartyOn: "Permitida para devolver datos de otras personas",
      thirdPartyFlag: "Permitida para devolver datos de otras personas por la opción --allow-third-party-data del servidor",
      ruleNoTool: "Nombra una herramienta que este conector no tiene, así que no afecta a nada.",
      grantRule: "{a} puede cambiar datos en {b}",
      grantDate: "{a}, confirmado el {b}",
      unreadable: "Pontix no puede leer las reglas de {a} en panel.json, así que todas las herramientas de este conector están bloqueadas. Corrige o elimina su entrada \"permissions\" en ese archivo y recarga la página. Hasta entonces no puedes cambiar reglas aquí.",
      locked: "Las reglas de {a} en panel.json tienen una forma que esta página no puede cambiar sin reemplazar una parte, así que aquí los cambios están desactivados. Edita el archivo a mano.",
      allowTitle: "¿Dejar que la IA ejecute {a}?",
      allowFor: "Conector {a}, cuenta {b}",
      allowWarn: "La IA podrá ejecutar esta herramienta y puede cambiar o borrar datos en esta cuenta.",
      allowDescription: "Qué hace la herramienta",
      allowConfirm: "Permitir esta herramienta",
      reopenTitle: "¿Dejar que la IA las ejecute otra vez?",
      reopenBody: "Al desbloquear esto, la IA podrá ejecutar de nuevo {a}. Lo permitiste antes, o lo permite la opción --allow-writes del servidor, y puede cambiar o borrar datos.",
      reopenConfirm: "Desbloquear",
      cancel: "Cancelar",
      saved: "Reglas guardadas",
      failed: "No se pudo guardar. Recargando.",
      removeAria: "Quitar: {a}",
    },
    modulesSub: "las credenciales se aplican con pontix en marcha · añadir o quitar un conector sí necesita reinicio",
    stateOff: "inactivo",
    stateNeedsCredentials: "faltan credenciales",
    stateEnabled: "activo",
    notConfigured: "Activo pero sin configurar. Define {a} en el archivo de entorno.",
    saveCredentials: "Guardar",
    account: "Cuenta",
    primaryAccount: "principal",
    newAccountName: "nombre de la cuenta nueva",
    addAccount: "Añadir cuenta",
    accountNameHint:
      "Ponle el nombre de su dueño: letras minúsculas y dígitos, empezando por una letra (por ejemplo maria).",
    draftHint: "La cuenta existe cuando guardes una credencial para ella.",
    draftConnectHint: "La cuenta existe cuando esté conectada.",
    renameAccount: "Renombrar",
    renamePrompt: "Nombre de la cuenta principal (letras minúsculas y dígitos):",
    renameSave: "Guardar",
    renameCancel: "Cancelar",
    removeAccount: "Quitar",
    removeConfirm: "¿Quitar la cuenta {a} y olvidar todas sus credenciales guardadas?",
    accountReady: "La cuenta {a} está lista: guarda una credencial para crearla.",
    accountRenamed: "La cuenta principal ahora se llama {a}.",
    accountRemoved: "Cuenta {a} quitada.",
    accountBadName: "Nombre no válido: usa letras minúsculas y dígitos, empezando por una letra. \"default\" está reservado.",
    accountExists: "Ya existe una cuenta con ese nombre.",
    accountIsPrimary: "Ese es el nombre de la cuenta principal.",
    accountFailed: "No se pudo cambiar la cuenta.",
    checkNow: "Probar la conexión",
    checking: "entrando…",
    checkOk: "sesión iniciada — este conector va a arrancar",
    checkFailed: "no se pudo iniciar sesión",
    signInWith: "Iniciar sesión con {a}",
    signInStarting: "abriendo…",
    signInOpened: "Termina de iniciar sesión en {a} en la pestaña nueva y vuelve aquí.",
    signInBlocked: "El navegador bloqueó la pestaña nueva.",
    signInOpenLink: "Abrir el inicio de sesión de {a}",
    signInClientMissing: "Guarda primero {a} y vuelve a intentarlo.",
    signInFailed: "no se pudo comenzar el inicio de sesión",
    loginHint: "o pega un refresh token abajo",
    loginRunning: "Abriendo un navegador: completa ahí el inicio de sesión…",
    loginWindowOpen: "Completa el inicio de sesión en la ventana que se abrió…",
    loginDone: "sesión iniciada: el refresh token está guardado",
    loginFailed: "el inicio de sesión no se completó",
    loginBusy: "Ya hay un inicio de sesión abierto para esta cuenta. Termínalo en el navegador de inicio de sesión o espera a que caduque.",
    connectStarting: "Iniciando…",
    connectCancel: "Cancelar",
    connectClose: "Cerrar",
    connectAccept: "Aceptar",
    connectDecline: "Rechazar",
    connectSend: "Enviar",
    connectScan: "Escanea este código con la aplicación de tu teléfono.",
    connectDone: "Conectado",
    connectFailed: "La conexión no se completó.",
    connectBusy: "Ya hay una conexión en curso para esta cuenta.",
    connectNeedsServerUrl: "Guarda primero la dirección del servidor, arriba, y luego conecta.",
    serverUrlProblem: {
      generic: "No se puede usar esa dirección de servidor. No se guardó nada.",
      empty: "Escribe la dirección de tu servidor, por ejemplo https://ci.ejemplo.com.",
      not_url: "Eso no es una dirección. Escríbela completa, por ejemplo https://ci.ejemplo.com.",
      not_https: "La dirección debe empezar por https://. No se admite http sin cifrar.",
      userinfo: "La dirección no puede incluir usuario ni contraseña.",
      query: "La dirección no puede incluir parámetros (?...).",
      fragment: "La dirección no puede incluir un fragmento (#...).",
      bad_path: "La ruta de esa dirección no está permitida: sin segmentos vacíos, ni . ni .., ni barras invertidas, barras codificadas o puntos codificados.",
      too_long: "Esa dirección es demasiado larga.",
    },
    connectLost: "La conexión ya no está en curso.",
    connectAnswerFailed: "No se aceptó esa respuesta. Inténtalo de nuevo.",
    loginViewHint: "El inicio de sesión se abre en su propio navegador. Complétalo allí:",
    humanCheckNotice:
      "El sitio de {a} le pide al navegador de Pontix que confirme que hay una persona. Marcá la casilla vos, una sola vez, y Pontix cierra la ventana cuando termina.",
    humanCheckButton: "Confirmá que sos una persona",
    humanCheckWaiting: "Esperando que marqués la casilla en el navegador de Pontix…",
    humanCheckDone: "Listo. {a} ya puede volver a funcionar.",
    // 5 minutos = CHECK_TIMEOUT_MS en ../human-check.ts; mantenelos juntos.
    humanCheckTimeout: "No se superó la comprobación en 5 minutos. Probá de nuevo cuando puedas.",
    humanCheckCancelled: "Se cerró la ventana de la comprobación antes de superarla.",
    humanCheckFailed: "La comprobación no se completó.",
    humanCheckBusy: "Ya hay una comprobación en curso para este conector.",
    humanCheckUnsupported: "Esto necesita el servicio de navegador de Pontix, que no está configurado acá.",
    humanCheckLost: "La comprobación ya no está en curso. Recargá la página.",
    // 5 minutos = SESSION_SIGN_IN_TIMEOUT_MS en ./session-sign-in.ts; mantén los dos juntos.
    sessionSignInWaiting: "Inicia sesión en {a} en el navegador de Pontix que se acaba de abrir. La prueba se repetirá sola cuando hayas iniciado sesión.",
    sessionSignInUnsupported: "{a} usa tu propia sesión del navegador de Pontix, que no está configurado aquí. Configura primero el servicio de navegador y vuelve a probar.",
    sessionSignInFailed: "No se pudo abrir el navegador de Pontix. Comprueba que su servicio esté en marcha y vuelve a pulsar «Probar la conexión».",
    sessionSignInTimeout: "No iniciaste sesión en 5 minutos, así que la prueba dejó de esperar. Pulsa «Probar la conexión» para intentarlo de nuevo.",
    sessionSignInClosed: "Se cerró la ventana del navegador de Pontix antes de iniciar sesión. Pulsa «Probar la conexión» para intentarlo de nuevo.",
    loginViewOpen: "Abrir el navegador de inicio de sesión",
    setByConnect: "Se establece con Conectar",
    setBySignIn: "Se establece al iniciar sesión con {a}",
    connected: "Conectado",
    notConnected: "Sin conectar",
    moreOptions: "Más opciones",
    missingFields: "Falta: {a}",
    missingSignIn: "Falta iniciar sesión con {a}",
    missingConnect: "Falta conectar",
    fieldsComplete: "Listo",
    colField: "Campo",
    fieldLabels: {
      email: "Email",
      password: "Contraseña",
      baseUrl: "URL base",
      egymBaseUrl: "URL base de eGym",
      clientId: "Client ID",
      clientSecret: "Client secret",
      refreshToken: "Token de sesión",
      apiKey: "Clave de API",
      apiId: "API ID",
      apiHash: "API hash",
      session: "Sesión",
    },
    reconnectButton: "Volver a iniciar sesión con {a}",
    checkWhy: {
      auth_failed: "el servicio rechazó estas credenciales",
      auth_required: "falta un campo obligatorio",
      upstream_unavailable: "el servicio no respondió — probá de nuevo en un momento",
      upstream_changed: "el login funcionó pero su respuesta cambió de forma; el conector necesita una actualización",
      human_check_required: "el sitio quiere que confirmés que sos una persona, en el navegador de Pontix",
      other: "el conector no pudo arrancar",
    },
    saving: "Guardando…",
    saved: "Guardado. Un pontix en marcha lo recoge en unos segundos.",
    savedDiscarded: "Guardado. Como la dirección del servidor cambió, se eliminó lo guardado para el servidor anterior: {a}. Vuelve a iniciar sesión.",
    saveFailed: "No se pudo guardar.",
    storedHere: "guardada aquí",
    inEnvironment: "en el entorno",
    replaceValue: "escribe para reemplazar",
    enterValue: "escribe para guardar",
    clearToForget:
      "Deja una casilla vacía para conservar lo guardado; borra un valor guardado para olvidarlo.",
    noStore:
      "Las credenciales vienen del archivo de entorno. Define PONTIX_SECRET_KEY para gestionarlas aquí.",
    environment: "Entorno",
    colVariable: "Variable",
    colNeed: "Necesidad",
    colState: "Estado",
    colPermissions: "Permisos",
    required: "obligatoria",
    optional: "opcional",
    secret: "secreta",
    isSet: "definida",
    notSet: "sin definir",
    tools: "Herramientas",
    readOnly: "solo lectura",
    writes: "escribe",
    verified: "nombres de campo confirmados el {a}",
    unverified: "nombres de campo sin confirmar",
    unverifiedWhy:
      "Ninguna cuenta real ha confirmado los nombres de campo de este conector, así que una primera llamada puede responder que el servicio cambió de forma. Usa Probar la conexión para confirmarlos con tu cuenta.",
    confirmedLocal: "Nombres de campo confirmados con tu cuenta el {a}",
    confirmedOnConnect: "Los nombres de campo se confirman al conectar una cuenta",
    confirming: "Confirmando los nombres de campo…",
    confirmFailed:
      "Tu cuenta no confirmó los nombres de campo de este conector: {a}. Puede que el conector necesite una actualización.",
    updateAvailable: "Actualización disponible: v{a} → v{b}",
    updateCheckout: "Actualiza desde el repositorio:",
    updateContainer: "Este panel corre en un contenedor. Reconstruye la imagen y recrea el contenedor para actualizar.",
    updateNpm: "Instalado desde npm. Pontix ejecutará:",
    updateRestart: "La nueva versión se aplica cuando tu cliente MCP reinicie el servidor pontix.",
    updateButton: "Actualizar",
    updateRunning: "Actualizando…",
    updateConfirm: "¿Actualizar {a} de v{b} a v{c}? Pontix ejecutará {d}. Reinicia tu cliente MCP después.",
    updateDone: "Actualizado a v{a}.",
    updateRestartNow: "Reinicia tu cliente MCP para usarlo.",
    updateFailed: "La actualización falló:",
    updateContainerOff:
      "Este panel corre en un contenedor y las actualizaciones de conectores en el mismo contenedor están desactivadas, así que aquí no hay botón de actualizar. Reconstruye la imagen y recrea el contenedor para actualizar.",
    updateLayer: "Pontix descargará el paquete oficial verificado de v{a} al volumen de datos y lo aplicará en vivo.",
    updateLayerConfirm:
      "¿Actualizar {a} de v{b} a v{c}? Pontix descarga el paquete oficial, verifica que lo construyó el flujo de publicación de Pontix y lo aplica en vivo. No hace falta reiniciar.",
    updateLayerDone: "Actualizado a v{a}; aplicado en vivo, sin reiniciar.",
    layerRunning: "Ejecutando v{a}.",
    rollbackLink: "¿Problemas con la v{a}? Volver a la v{b}",
    rollbackConfirm: "¿Volver {a} a la v{b}? Se aplica en vivo, sin reiniciar. Se puede regresar a la versión actual de la misma manera.",
    rollbackRunning: "Volviendo…",
    rollbackDone: "De vuelta a la versión anterior; aplicado en vivo, sin reiniciar.",
    rollbackFailed: "No se pudo volver atrás:",
    uninstallButton: "Desinstalar",
    uninstallConfirm:
      "¿Desinstalar {a}? Pontix lo elimina y lo apaga, en vivo, sin reiniciar. Las credenciales guardadas se conservan.",
    uninstallRunning: "Desinstalando…",
    uninstallDone: "Desinstalado; aplicado en vivo, sin reiniciar.",
    uninstallFailed: "No se pudo desinstalar:",
    downloadSaved: "Descargado {a}",
    downloadMissing: "Ese archivo ya no está disponible. Los archivos guardados se borran a los pocos días.",
    downloadFailed: "No se pudo descargar el archivo.",
    layerRefusals: {
      verifier_unavailable: "No se pudo cargar el verificador de firmas, así que no se instaló nada.",
      identity_mismatch: "El paquete no está firmado por el flujo de publicación de Pontix, así que se rechazó.",
      no_provenance: "El paquete no tiene procedencia de compilación, así que se rechazó.",
      provenance_invalid: "La procedencia de compilación del paquete no se pudo verificar, así que se rechazó.",
      integrity_mismatch: "El paquete descargado no coincide con la suma de comprobación del registro, así que se rechazó.",
      core_incompatible: "Esta versión necesita un núcleo de Pontix más nuevo que el de esta imagen. Descarga una imagen nueva.",
      dependency_changed: "Esta versión cambia una dependencia que incluye la imagen. Descarga una imagen nueva.",
      deps_manifest_missing: "Este conector necesita librerías, pero esta versión no las fija. Instala una versión más nueva del conector, o descarga una imagen nueva.",
      deps_manifest_invalid: "La lista de librerías fijadas de este conector no es válida, así que se rechazó.",
      deps_not_covered: "Este conector necesita una librería que su lista fijada no cubre, así que se rechazó.",
      dependency_script: "Una librería de este conector ejecuta un script al instalarse, algo que Pontix nunca hace, así que se rechazó.",
      dependency_native: "Una librería de este conector trae código nativo (un binario compilado o un paso de compilación), algo que Pontix nunca instala en la capa de módulos. Descarga una imagen nueva.",
      network: "No se pudo contactar con el registro ni con las raíces de confianza de firma. Inténtalo de nuevo en un momento.",
      install_timeout: "La instalación de este conector tardó demasiado y se detuvo; no se cambió nada. Inténtalo de nuevo en un momento.",
      registry: "El registro no dio ninguna versión de este conector. Puede que no esté accesible.",
      unexpected: "La instalación falló de forma inesperada. Consulta el registro del panel.",
      io: "No se pudo escribir en el volumen de datos. Comprueba que sea escribible.",
      no_previous: "No hay una versión anterior de este conector a la que volver.",
      busy: "Hay otra instalación en curso. Inténtalo de nuevo cuando termine.",
      not_installed: "Este conector no está instalado en la capa de módulos.",
      other: "Se rechazó el paquete.",
    },
    othersData: "datos de otras personas",
    othersDataWhy:
      "{a}: desactivada hasta que la permitas aquí, herramienta por herramienta. Lo que devuelve una herramienta va a tu proveedor de IA, y el nombre de un tercero no se puede recuperar. Arrancar pontix con --allow-third-party-data permite todas las herramientas en su lugar.",
    consentAllow: "Permitir datos de otras personas",
    consentRevoke: "Quitar permiso de datos de otras personas",
    consentSaved: "{a} permitida",
    consentRevoked: "{a} revocada",
    consentFailed: "No se pudo guardar. Recargando.",
    allowThirdPartyDataNotice:
      "El servidor se ejecuta con --allow-third-party-data: cualquier herramienta puede enviar datos de otras personas, sea cual sea la elección de abajo.",
    enableAria: "Activar {a}",
    switchedOn: "{a} activado — reinicia pontix para aplicar",
    switchedOff: "{a} desactivado — reinicia pontix para aplicar",
    switchFailed: "No se pudo guardar. Recargando.",

    connectTitle: "Conectar un cliente",
    connectSub: "apunta tu app de IA a este pontix",
    connectLoading: "Cargando…",
    connectUnreadable: "No se pudieron leer los datos de conexión.",
    connectStandalone: "Este panel no se está ejecutando junto a un servidor HTTP, así que no hay dirección ni token que mostrar.",
    connectStandaloneHow:
      "Para servir MCP por HTTP, define PONTIX_HTTP_TOKEN con al menos 24 caracteres y ejecuta pontix serve --http. Escucha en http://127.0.0.1:7800/mcp. O usa la imagen de Docker, que lo hace por ti.",
    connectNoToken:
      "El token del servidor no está guardado donde el panel pueda leerlo, algo que ocurre cuando defines PONTIX_HTTP_TOKEN tú mismo. Usa ese valor en lugar de <your token> más abajo.",
    connectEndpoint: "Dirección",
    connectToken: "Token",
    connectShow: "Mostrar",
    connectHide: "Ocultar",
    connectCopy: "Copiar",
    connectCopied: "Copiado",
    connectCopyFailed: "No se pudo copiar. Muestra el token y selecciónalo a mano.",
    connectMasked: "El token está oculto aquí. Copiar pone el real en tu portapapeles.",
    connectClients: "Cliente",
    connectTerminal: "Ejecuta en una terminal",
    connectFile: "Añade a {a}",
    connectPlatform: "Sistema",
    connectPlatformNames: { macos: "macOS", linux: "Linux", windows: "Windows" },
    connectStepRun: "Copia el comando de abajo, pégalo en una terminal y pulsa Intro.",
    connectStepTokenMac:
      "macOS pide «password data for new item» (los datos de la contraseña). Vuelve aquí, copia el token de arriba y pégalo allí, no una contraseña tuya. Pégalo otra vez cuando te pida repetirlo. No se ve nada mientras pegas, y es normal.",
    connectStepTokenLinux:
      "La terminal pide una contraseña. Vuelve aquí, copia el token de arriba y pégalo allí, no una contraseña tuya, y pulsa Intro. No se ve nada mientras pegas, y es normal.",
    connectKeychainMac: "El token se queda en el llavero del sistema, nunca en un archivo.",
    connectKeychainLinux: "El token se queda en el llavero del sistema, nunca en un archivo.",
    connectCommandTarget: "Este comando conecta Claude Code a esta dirección. Si usas más de un Pontix, comprueba que es el que quieres:",
    connectCheckClaude: "Para comprobar que funcionó, escribe /mcp en Claude Code: pontix debería aparecer como conectado.",
    connectCursorEnv: "Cursor debe ver PONTIX_AUTH: defínela donde se inicia la aplicación, no solo en una terminal.",
    connectDesktopFile: "Claude Desktop no puede leer el token de otro sitio: se queda en este archivo. Mantén el archivo privado.",
    connectWindowsEnv: "setx la guarda para tu usuario; abre una terminal nueva después.",
    connectWindowsShell: "Ejecuta el comando de Claude Code en el Símbolo del sistema. En PowerShell, pon una tilde invertida antes del signo de dólar de ${PONTIX_AUTH} para que PowerShell no la expanda.",
    connectVscodeHint: "VS Code pide el token la primera vez que inicia el servidor y lo guarda de forma segura.",
    connectCodexEnv: "Codex lee el token de esta variable de entorno, así que defínela en la shell que inicia Codex.",
    connectDesktopNode: "Claude Desktop llega a los servidores HTTP mediante mcp-remote, que necesita Node.js instalado.",
    connectCloud:
      "Los conectores web de Claude.ai y ChatGPT se ejecutan en la nube del proveedor y no pueden llegar a localhost, así que no pueden usar esta dirección.",

    activitySourceMcp: "Servidor MCP: {a}",
    activitySourceConnector: "conector",
    mcp: {
      title: "Servidores MCP",
      explain: "Un servidor MCP da a tu IA herramientas para usar un servicio como Dokploy o GitHub. Puede ser un pequeño programa que Pontix descarga y ejecuta en esta máquina, o un servidor que el propio servicio aloja en una URL y al que Pontix se conecta. Pontix pasa sus herramientas a tu IA. Tú eliges qué herramientas exponer; las que cambian cosas quedan apagadas hasta que confirmes cada una.",
      notSandbox: "Un servidor que ejecutas aquí es código de terceros con tus permisos: Pontix fija su versión y comprueba su integridad, pero no es un entorno aislado, así que añade solo servidores de confianza. Un servidor remoto se ejecuta en otro sitio, pero recibe lo que tu IA le envía: añade solo servicios en los que confíes con esos datos.",
      loading: "Leyendo los servidores MCP...",
      loadFailed: "No se pudieron leer los servidores MCP.",
      installedTitle: "Instalados",
      catalogAdded: "Añadido",
      empty: "Aún no hay servidores MCP. Añade uno para ofrecer sus herramientas a tu IA.",
      statusUnavailable: "El estado en vivo aún no está disponible: aparece cuando Pontix está sirviendo.",
      invalidTitle: "Entradas que no se pudieron leer",
      invalidWhy: "Estas entradas de panel.json no son válidas, así que no se usan. Corrígelas a mano o quítalas aquí.",
      invalidReason: "No se usa: {a}",
      edit: "Editar",
      test: "Probar conexión",
      remove: "Quitar",
      removeAria: "Quitar {a}",
      enableAria: "Activar o desactivar {a}",
      stateReady: "Listo",
      stateStarting: "Arrancando",
      stateUnavailable: "No disponible",
      stateStopped: "Detenido",
      stateOff: "Apagado",
      stateNotReported: "Sin informar todavía",
      toolsOne: "{n} herramienta",
      toolsMany: "{n} herramientas",
      needsConsent: "Necesita tu confirmación antes de servirse: {a}. Abre Probar conexión para revisarlas y confirmarlas.",
      listingProblem: "Lista de herramientas: {a}",
      fUrl: "Dirección (URL)",
      fUrlHint: "La dirección MCP que publica el servicio, como https://mcp.example.com/mcp. Debe empezar por https:// (http:// solo para esta máquina) y no llevar ? ni #: los tokens van en cabeceras. Se rechaza cualquier redirección, así que da la dirección final.",
      fHeaders: "Cabeceras",
      fHeadersHint: "Se envían con cada petición, normalmente un token que pide el servicio. Marca los tokens como Secreto: se guardan cifrados y no se vuelven a mostrar. Pontix pone él mismo cabeceras como Content-Type.",
      hNone: "Sin cabeceras.",
      hAdd: "Añadir cabecera",
      hRemoveAria: "Quitar la cabecera {a}",
      hPrefix: "Prefijo",
      hPrefixPlaceholder: "Prefijo, p. ej. Bearer ",
      hPrefixIs: "prefijo: {a}",
      urlChangeNote: "Al cambiar la dirección se borra la última prueba; prueba la conexión de nuevo para revisar las herramientas.",
      fTransportHintRemote: "No se instala nada aquí: Pontix se conecta a la dirección que le des y le envía las llamadas de tu IA. Los tokens van en cabeceras, nunca en la dirección.",
      remoteWarnTitle: "Tus datos van a este servicio.",
      remoteWarn: "Pontix envía a este servicio las llamadas de tu IA a sus herramientas, con sus argumentos, y devuelve a tu IA las descripciones de herramientas y los resultados que el servicio responde. Ningún código del servicio se ejecuta en esta máquina. Añade solo servicios en los que confíes con esos datos.",
      remoteAckLabel: "Lo entiendo y confío en este servicio",
      stateSignInRequired: "Inicio de sesión necesario",
      signedIn: "Sesión iniciada",
      signIn: "Iniciar sesión",
      signInAgain: "Iniciar sesión de nuevo",
      signInAria: "Iniciar sesión en {a}",
      signInAgainAria: "Iniciar sesión de nuevo en {a}",
      signInFailed: "Pontix no pudo iniciar el inicio de sesión. Inténtalo de nuevo.",
      signInClientNeeded: "Este servicio no deja que Pontix se registre solo. Añade en Editar un ID de cliente que te dé el servicio.",
      signInDiscoveryFailed: "Pontix no pudo averiguar cómo iniciar sesión en este servicio.",
      signInAddressUnknown: "Pontix no sabe en qué dirección se accede a él, así que el servicio no puede devolverte. Abre el panel en su propia dirección e inténtalo de nuevo.",
      testSignInRequired: "Inicia sesión en este servicio primero.",
      testStoreUnwritable: "Pontix no pudo guardar el nuevo inicio de sesión. Comprueba que la carpeta de datos permita escribir.",
      fAuth: "Autenticación",
      authHeaders: "Cabeceras",
      authOauth: "Iniciar sesión con OAuth",
      authOauthHint: "Tras guardar, elige Iniciar sesión en la tarjeta del servidor para entrar en el servicio. Las cabeceras siguen funcionando a su lado, salvo Authorization, que pone OAuth.",
      fOauthScope: "Ámbito (scope)",
      fOauthScopeHint: "Opcional. Déjalo vacío para usar lo que el servicio ofrece por defecto.",
      fOauthClientId: "ID de cliente",
      fOauthClientIdHint: "Deja el ID de cliente vacío para que Pontix se registre solo en el servicio.",
      fOauthSecret: "Secreto de cliente",
      catOauthHint: "Tras añadirlo, elige Iniciar sesión en su tarjeta para entrar en {a}. Pontix se registra solo en el servicio; no escribes ninguna clave.",
      fOauthSecretHint: "Solo si el servicio te dio uno con el ID de cliente. Se guarda cifrado y no se vuelve a mostrar.",
      errHeaderOauth: "Con OAuth, Pontix envía él mismo la cabecera Authorization. Quita esta.",
      errAckRemote: "Confirma que confías en este servicio.",
      errUrl: "Escribe una dirección completa, como https://mcp.example.com/mcp.",
      errUrlSecret: "No pongas usuario ni contraseña en la dirección: usa una cabecera.",
      errUrlQuery: "La dirección no puede llevar ? ni #. Pon el token en una cabecera.",
      errUrlScheme: "Usa https://. http:// solo se permite para localhost.",
      errHeaderName: "Usa un nombre de cabecera como Authorization o X-Api-Key.",
      errHeaderReserved: "Pontix pone esta cabecera él mismo. Elige otro nombre.",
      errHeaderDuplicate: "Esta cabecera está repetida (los nombres no distinguen mayúsculas).",
      errHeaderSecretName: "El nombre de una cabecera secreta debe empezar por una letra y usar solo letras, dígitos, guiones y guiones bajos.",
      errHeaderSecretShared: "Dos cabeceras secretas se guardarían con el mismo nombre (un guion cuenta como guion bajo). Cambia el nombre de una.",
      errInvalidServer: "El panel no aceptó estos ajustes.",
      testFailedDetail: "{a} ({b})",
      testMissingSecret: "Falta guardar el secreto de una cabecera. Edita el servidor y escríbelo de nuevo.",
      testInvalidHeader: "El valor de una cabecera no se puede enviar tal cual (por ejemplo, tiene un salto de línea). Edita el servidor y escríbelo de nuevo.",
      testRedirected: "El servidor redirigió a Pontix a otra dirección. Pontix no sigue redirecciones, porque entregaría tus cabeceras a otro sitio. Edita el servidor y usa la dirección a la que redirige.",
      testAuthFailed: "El servicio rechazó las credenciales. Revisa el token de tus cabeceras.",
      testTimeout: "El servicio no respondió a tiempo.",
      testUnavailable: "No se pudo llegar al servicio.",
      testCouldNot: "No se pudo completar la prueba.",
      formAddTitle: "Añadir un servidor MCP",
      formEditTitle: "Editar {a}",
      fId: "Nombre",
      fIdHint: "Un nombre corto que eliges, como dokploy. Tu IA verá sus herramientas como dokploy_<herramienta>. Minúsculas, dígitos y guiones, empezando por una letra.",
      fTransport: "Dónde se ejecuta el programa MCP",
      transportStdio: "En esta máquina: Pontix lo descarga de npm y lo ejecuta",
      transportHttp: "El servicio aloja su propio servidor MCP en una URL: Pontix se conecta a él",
      fPackage: "Paquete de npm",
      fPackageHint: "El nombre con el que el programa está publicado en npmjs.com, como @dokploy/mcp. Lo indica la documentación del servicio.",
      fTransportHint: "Se refiere al pequeño programa MCP, no a tu servicio. Tu servicio puede estar en cualquier sitio: el programa lo alcanza por la red, en la URL que le das en Configuración, más abajo. Casi todos los servidores MCP, incluido el de Dokploy, se ejecutan en esta máquina.",
      fVersion: "Versión exacta",
      fVersionHint: "Como 1.2.3, de la página del paquete en npm. Pontix nunca la actualiza por su cuenta: la cambias aquí cuando quieras una versión nueva.",
      fBin: "Programa a ejecutar (opcional)",
      fBinHint: "Déjalo vacío. Solo hace falta si el paquete trae más de un programa.",
      fEnv: "Configuración (variables de entorno)",
      fEnvHint: "Lo que el programa lee al arrancar: normalmente una URL y una clave de API. Su documentación da los nombres. Marca claves y contraseñas como Secreto: se guardan cifradas y no se vuelven a mostrar.",
      envNone: "Sin variables.",
      envAdd: "Añadir variable",
      envName: "Nombre",
      envKind: "Tipo",
      envKindValue: "Valor normal",
      envKindSecret: "Secreto",
      envValue: "Valor",
      envValueOf: "Valor de {a}",
      envNewSecretOf: "Nuevo secreto para {a}",
      envRemove: "Quitar",
      envRemoveAria: "Quitar la variable {a}",
      envReplace: "Reemplazar",
      envReplaceAria: "Reemplazar el secreto {a}",
      envClear: "Borrar",
      envClearAria: "Borrar el secreto {a}",
      envIsSet: "guardado",
      envNotSet: "sin guardar",
      envWillRemove: "se quitará al guardar",
      envUndo: "Deshacer",
      versionChangeNote: "Cambiar el paquete o la versión borra la integridad fijada; prueba la conexión de nuevo para fijar la nueva.",
      codeWarnTitle: "Código de terceros.",
      codeWarn: "Pontix no escribió este programa. Cuando lo enciendas, se ejecuta en esta máquina con los mismos permisos que Pontix y no está aislado. Añade solo programas de fuentes de confianza, como el servidor oficial del servicio que controla.",
      ackLabel: "Lo entiendo y confío en este paquete",
      save: "Guardar",
      saving: "Guardando...",
      cancel: "Cancelar",
      saved: "Guardado.",
      removed: "Quitado.",
      errId: "Usa letras minúsculas, dígitos y guiones, empezando por una letra (40 como máximo).",
      errPackage: "Escribe el nombre de un paquete de npm, como @ambito/paquete.",
      errVersion: "Escribe una versión exacta como 1.2.3, no un rango ni una etiqueta.",
      errBin: "Usa un nombre de ejecutable sencillo.",
      errAck: "Confirma que confías en este paquete.",
      errEnvName: "Usa mayúsculas, dígitos y guiones bajos, como API_KEY.",
      errEnvDuplicate: "Este nombre está repetido.",
      errEnvSecret: "Un secreto no puede estar vacío.",
      errCollision: "Ese id es de un conector o está reservado. Elige otro.",
      errExists: "Ya existe un servidor con ese id.",
      errUnknownField: "El panel no aceptó uno de los campos para este tipo de servidor.",
      errNoStore: "Este panel no puede guardar secretos: define PONTIX_SECRET_KEY.",
      errSecretName: "Ese nombre no se puede usar para un secreto guardado. Usa letras, dígitos, guiones y guiones bajos, empezando por una letra.",
      errConfigUnreadable: "No se puede leer panel.json, así que no se cambió nada.",
      errConnectors: "No se pudo comprobar qué conectores están instalados. Inténtalo de nuevo.",
      errNetwork: "El panel no respondió.",
      errSignedOut: "Tu sesión terminó. Vuelve a iniciarla.",
      errNoDataDir: "Este panel no tiene dónde instalar servidores: define PONTIX_DATA_DIR.",
      errNoTest: "No hay resultado de prueba para la versión actual de este servidor. Prueba de nuevo.",
      errGeneric: "El panel respondió con un error ({a}).",
      testRunning: "Probando la conexión. La primera instalación de una versión puede tardar un minuto.",
      testStop: "Dejar de esperar",
      testStopped: "Has dejado de esperar. La prueba sigue en el servidor; prueba de nuevo para ver su resultado.",
      testServer: "Servidor: {a} v{b}",
      testFailed: "La prueba falló ({a}): {b}",
      integrity: "Integridad",
      integrityPinned: "fijada",
      integrityObserved: "sin fijar. Observada {a}",
      testNodeMismatch: "Este paquete declara Node {a} y Pontix ejecuta Node {b}. Se conectó y respondió, así que aquí funciona; si más adelante falla, esto es lo primero que debes saber.",
      pin: "Fijar esta integridad",
      pinned: "Integridad fijada.",
      pickerTitle: "Herramientas a exponer",
      pickerWhy: "Las herramientas de solo lectura empiezan activadas. Las que pueden escribir empiezan apagadas y cada una necesita tu confirmación.",
      search: "Buscar herramientas",
      readOnlyOnly: "Solo lectura",
      badgeRead: "solo lectura",
      badgeWrites: "escribe",
      badgeDestructive: "destructiva",
      toolAria: "Exponer {a}",
      rowNeedsConfirm: "Activada, pero necesita tu confirmación antes de servirse.",
      rowConfirm: "Revisar y confirmar",
      pickerEmpty: "Ninguna herramienta coincide.",
      pickerSummary: "{a} de {b} herramientas activas, {c} de ellas escriben",
      groupOther: "Otras",
      groupCount: "{a} de {b} activas",
      groupOn: "Activar solo lectura",
      groupOff: "Desactivar todas",
      groupOnAria: "Activar las herramientas de solo lectura de {a}",
      groupOffAria: "Desactivar todas las herramientas de {a}",
      saveTools: "Guardar herramientas",
      noChanges: "Sin cambios",
      pickerSaved: "Herramientas guardadas.",
      pickerRetest: "Esta herramienta cambió, o su confirmación ya no coincide. Prueba la conexión de nuevo y confirma lo que muestra ahora.",
      consentTitle: "¿Dejar que la IA ejecute {a}?",
      consentWarn: "La IA podrá ejecutar esta herramienta, y puede cambiar o borrar datos en el servidor.",
      consentDescription: "Lo que el servidor dice que hace",
      consentAnnotations: "Lo que el servidor declara sobre ella",
      consentNone: "(nada)",
      consentConfirm: "Permitir esta herramienta",
      removeTitle: "¿Quitar {a}?",
      removeBody: "Esto borra su configuración y los secretos guardados para él. Los archivos instalados se quedan en disco.",
      removeInvalidBody: "Esto borra la entrada ilegible de panel.json.",
      chooserTitle: "Elige un servidor para añadir",
      catalogSearch: "Buscar en el catálogo",
      catalogSearchPlaceholder: "nombre, descripción, id o paquete",
      catalogNoMatch: "Ninguna entrada del catálogo coincide. Prueba con otra palabra o elige Todos; abajo puedes añadir un servidor a mano.",
      chooserHint: "Elige un servicio de la lista y rellena solo lo tuyo, como una URL y una clave. Pontix ya conoce el programa y su versión exacta, o la dirección del servicio.",
      chooserPick: "Elegir",
      chooserPickAria: "Añadir {a}",
      chooserSource: "Código y documentación",
      chooserCustom: "Personalizado (avanzado)",
      chooserCustomWhy: "Para un servidor que no está en la lista: indicas un paquete de npm (con su versión exacta) para ejecutarlo aquí, o la URL y las cabeceras de un servidor remoto.",
      chooserCustomOpen: "Añadir un servidor personalizado",
      catFormTitle: "Añadir {a}",
      catOptional: "(opcional)",
      errRequired: "Este campo es obligatorio.",
    },
    filesTitle: "Archivos",
    filesSub: "lo que los conectores guardaron para ti y lo que les das para usar",
    filesLoading: "Cargando los archivos…",
    filesLoadFailed: "No se pudieron leer los archivos. Recarga la página o vuelve a iniciar sesión.",
    filesFolder: "Carpeta",
    filesFolderWhy:
      "La fija PONTIX_FILES_DIR, que el servidor y el panel deben ver los dos. Para guardar los archivos en una carpeta tuya, móntala en el contenedor y apunta esa variable a ella; cambiarla exige un reinicio, así que no se cambia desde esta página.",
    filesUsage: "{used} de {total} en uso, subidas incluidas.",
    filesLimits:
      "Archivo máximo: {max}. Un archivo que guarda un conector se borra a los {days} días; uno que subes tú se queda hasta que lo borres.",
    filesUploadTitle: "Dar un archivo a un conector",
    filesUploadWhy:
      "El conector que elijas podrá leerlo, y solo ese conector (y cuenta). No se envía nada a ninguna parte hasta que un conector lo use.",
    filesUploadConnector: "Conector",
    filesUploadFile: "Archivo",
    filesUploadButton: "Subir",
    filesUploading: "Subiendo…",
    filesUploadNone: "Añade primero un conector: el archivo se sube para uno de ellos.",
    filesEmpty: "Todavía no hay archivos.",
    filesColName: "Nombre",
    filesColSize: "Tamaño",
    filesColCreated: "Añadido (UTC)",
    filesColExpires: "Se borra el (UTC)",
    filesNever: "nunca",
    filesFromConnector: "guardado por el conector",
    filesFromYou: "subido por ti",
    filesDownload: "Descargar",
    filesDelete: "Borrar",
    filesDeleteConfirm: "¿Borrar {a}? No se puede deshacer.",
    filesDeleted: "Archivo borrado.",
    filesDeleteFailed: "No se pudo borrar el archivo. Puede que ya no esté.",
    filesUploaded: "{a} subido.",
    filesPickFirst: "Elige primero un archivo.",
    filesTooLarge: "Ese archivo supera el límite de {max}.",
    filesStoreFull: "El almacén de archivos está lleno. Borra algo o sube PONTIX_FILES_MAX_TOTAL_BYTES.",
    filesEmptyFile: "Ese archivo está vacío.",
    filesUnknownArea: "Ese conector no está instalado aquí.",
    filesUploadFailed: "La subida falló. No se guardó nada.",
    filesUploadUnclear: "No se pudo leer la respuesta del servidor, así que la subida puede haber funcionado. Mira la lista de abajo.",
    filesIncomplete: "Subida interrumpida (no se puede usar; bórrala para liberar el espacio)",

    activityTitle: "Actividad",
    activitySub: "las últimas llamadas (hasta 200), conservadas entre reinicios",
    callsOne: "{n} llamada",
    callsMany: "{n} llamadas",
    nothingRecorded:
      "Todavía no se ha registrado ninguna llamada. Las llamadas aparecen aquí cuando tu IA usa una herramienta; pontix serve se ejecuta desde tu cliente MCP.",
    serving: "sirviendo",
    notServing: "no está sirviendo",
    notServingWhy:
      "Pontix lo arranca y lo para tu cliente de IA; este panel no puede. Míralo en su lista de servidores MCP.",
    noCalls: "Todavía no se ha registrado ninguna llamada. Las llamadas aparecen aquí cuando tu IA usa una herramienta.",
    driftTitle: "Cambio en el servicio",
    driftWhy:
      "Una respuesta ya no coincide con lo que espera el mapeador. Estas son las claves que el servicio envió realmente — la solución es enseñarle al mapeador esas claves.",
    driftKeys: "claves recibidas",
    everyCall: "Últimas llamadas, la más reciente primero",
    colTool: "Herramienta",
    colOutcome: "Resultado",
    colDetail: "Detalle",

    catalogTitle: "Catálogo",
    catalogSub: "todo lo que pontix conoce · al añadir uno aparece en Módulos",
    waitingOne: "{n} pendiente",
    waitingMany: "{n} pendientes",
    categoryOne: "categoría",
    categoryMany: "categorías",
    allInstalled: "Todos los conectores que este proyecto conoce están instalados.",
    catalogFoot:
      "La entrada MCP de tu cliente no cambia nunca, añadas lo que añadas aquí — un solo servidor, todos los conectores.",
    sourceKinds: {
      official_api: "API oficial", authorized_export: "Exportación autorizada",
      private_api: "API privada", browser_automation: "Automatización del navegador",
    },
    categories: {
      supermarket: "supermercado", marketplace: "compraventa", sport: "deporte",
      telco: "telecomunicaciones", delivery: "reparto", utility: "suministros",
      transport: "transporte", calendar: "calendario", messaging: "mensajería", jobs: "empleo", developer: "desarrollo", infrastructure: "infraestructura",
      search: "búsqueda", productivity: "productividad", other: "otros",
    },
    statusPlanned: "peticiones capturadas, adaptador sin construir",
    statusInstallable: "construido, sin instalar — añádelo con:",
    catalogAdd: "Añadir",
    catalogRemove: "Quitar",
    catalogAdded: "añadido",
    catalogAvailable: "instalado, sin añadir",
    catalogSearch: "Buscar conectores",
    catalogSearchPlaceholder: "id, nombre, categoría o descripción",
    catalogFilterBy: "Filtrar por categoría",
    catalogAll: "Todos",
    catalogGroupAdded: "Añadidos",
    catalogGroupAvailable: "Disponibles",
    catalogGroupPlanned: "Próximamente",
    catalogActive: "activo",
    catalogEmpty: "Ningún conector coincide.",
    catalogEmptyHint: "Prueba con otra palabra, o borra la búsqueda y elige Todos.",
    catalogInstall: "Instalar",
    catalogInstalling: "Instalando…",
    catalogInstallRuns: "Pontix ejecutará:",
    catalogInstalledRestart: "instalado — reinicia tu cliente MCP para cargarlo",
    catalogInstallDone: "Instalado {a}.",
    catalogInstallFailed: "La instalación falló:",
    catalogInstallLayer: "Pontix descargará este paquete oficial verificado en su capa de módulos:",
    catalogInstallLive: "Instalado {a}. Un servidor que sigue la elección del panel lo carga en unos segundos, así que enciéndelo para usarlo; uno iniciado con módulos fijos lo sirve tras reiniciar.",
    catalogManual: "Instálalo tú:",
    catalogUnfit: {
      registry_unavailable: "No se pudo contactar con el registro de npm; inténtalo más tarde.",
      no_compatible_version: "Ninguna versión publicada encaja con esta imagen: necesita una imagen de Pontix más reciente.",
      core_unknown: "No se pudo leer la versión del núcleo de esta imagen, así que no se puede instalar nada.",
    },
    catalogOffline: "Esta lista puede estar incompleta: no se pudo contactar con npm.",
    catalogOutput: "Salida",

    noAnswer: "El panel no respondió.",
    cannotRead: "El panel no pudo leer su estado.",

    agoSeconds: "hace {n}s",
    agoMinutes: "hace {n}min",
    agoHours: "hace {n}h",
    agoDays: "hace {n}d",
    colWhen: "Cuándo",
    lastCall: "última llamada {a}",

    guideConnect: {
      title: "Conecta tu IA",
      sub: "Elige la aplicación de IA que usas y sigue los pasos de abajo.",
      waiting: "Esperando a que tu IA se conecte…",
      waitingHint: "Esto cambia solo cuando tu aplicación de IA se conecta. Puedes terminar en cualquier momento.",
      connected: "Conectado",
      connectedAs: "Conectado (se llama a sí mismo «{a}»)",
      unsupported: "Esta versión de Pontix no puede avisarte cuando tu IA se conecta. Sigue los pasos, compruébalo en tu aplicación de IA y pulsa Terminar.",
      exampleIntro: "Prueba a preguntarle a tu IA:",
      exampleGeneral: "¿Qué puedes hacer con Pontix?",
      finish: "Terminar",
      back: "Atrás",
      finishNote: "Puedes volver a estos pasos cuando quieras desde Conectar.",
    },

    guide: {
      title: "Te damos la bienvenida a Pontix",
      what: "Pontix permite que tu asistente de IA use servicios reales, como los precios de los combustibles o los horarios de trenes, mediante los conectores que elijas.",
      stepOf: "Paso {a} de {b}",
      skip: "Saltar",
      skipLabel: "Saltar esta guía e ir a Pontix",
      language: "Idioma",
      step1Title: "¿Qué quieres conectar?",
      step1Sub: "Estos dos no necesitan cuenta, contraseña ni inicio de sesión. No se instala nada hasta que pulses Instalar.",
      connectors: {
        fuel: {
          what: "Encuentra el combustible más barato cerca de un lugar de España y los precios de una gasolinera.",
          example: "¿Dónde está el diésel más barato cerca de Valencia?",
        },
        renfe: {
          what: "Consulta horarios y tarifas de trenes de Renfe y cómo va un tren.",
          example: "¿Qué trenes hay de Madrid a Sevilla mañana por la mañana?",
        },
      },
      example: "Podrías preguntar: «{a}»",
      install: "Instalar",
      installing: "Instalando…",
      installHint: "Marca los que quieras, o continúa sin instalar.",
      continueWithout: "Continuar sin instalar",
      continueOn: "Continuar",
      catalogLink: "Ver todos los conectores",
      catalogNote: "Esto termina la guía y abre el Catálogo.",
      offline: "Pontix no puede llegar ahora al catálogo de conectores, así que no puede instalar nada. Puedes continuar y añadir conectores más tarde desde el Catálogo.",
      rowInstalled: "Ya está instalado y activado.",
      rowOff: "Ya está instalado, pero aún no está activado. Instalar lo activará.",
      rowUnfit: "Todavía no hay una versión de este conector que funcione con este Pontix.",
      rowManual: "Pontix no puede instalar este por ti. Mira en el Catálogo cómo hacerlo.",
      rowOffline: "No disponible mientras el catálogo no responde.",
      rowMissing: "No disponible en el catálogo en este momento.",
      statusWaiting: "En espera…",
      statusInstalling: "Instalando…",
      statusEnabling: "Activándolo…",
      statusDone: "Instalado y activado.",
      statusRestart: "Instalado. Reinicia Pontix para activarlo.",
      statusFailed: "No se pudo terminar: {a}",
      retry: "Intentar de nuevo",
      errors: {
        registry_unavailable: "Pontix no pudo llegar al catálogo de conectores. Revisa tu conexión a internet.",
        no_compatible_version: "Todavía no hay una versión de este conector que funcione con este Pontix.",
        unknown_connector: "Este conector no está en el catálogo.",
        network: "Pontix no respondió.",
        enable: "Se instaló, pero no se pudo activar.",
        other: "Algo salió mal al instalarlo.",
      },
      announceInstalling: "Instalando {a}…",
      announceDone: "{a} está instalado y activado.",
      announceRestart: "{a} está instalado. Reinicia Pontix para activarlo.",
      announceFailed: "No se pudo instalar {a}.",
      announceSummary: "{a} de {b} listos.",
      saveFailed: "No se pudo guardar que terminaste la guía. Puede que vuelva a aparecer.",
    },
  },
};

/**
 * Substitutes named placeholders: `fmt("{a} of {b}", {a: 1, b: 3})`.
 *
 * Named rather than positional so a translation may reorder them, which Spanish
 * needs. Lives here, and is injected into the page through `${}` interpolation
 * rather than written inside the page's template literal: literal text in a
 * template literal has its backslashes eaten, so a regexp written there arrives
 * in the browser stripped — `/\{(\w+)\}/` became `/{(w+)}/` and silently
 * substituted nothing. Interpolated values are inserted verbatim, so this stays
 * the code it was written as, and stays unit-testable.
 */
export function format(template: string, values: Record<string, string | number>): string {
  return String(template).replace(/\{(\w+)\}/g, (_, key: string) =>
    values[key] === undefined ? "" : String(values[key]),
  );
}
