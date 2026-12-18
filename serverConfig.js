// serverConfig.js — Shared TypeScript/JavaScript LSP configuration & options resolver.
// Imported by both main.js (sandboxed extension) and built-in extension registration.

/** Language IDs handled by one TypeScript language server (Web Worker or terminal TLS). */
export const TS_JS_LANGS = ['typescript', 'typescriptreact', 'javascript', 'javascriptreact'];

/**
 * Pinned versions for external terminal mode (Alpine proot + native Termux):
 * Classic TS 5.8 ships lib/tsserver.js; typescript-language-server 4.3.3 has full LSP + inlay hints.
 */
export const TYPESCRIPT_VERSION = '5.8.3';
export const TS_LANGUAGE_SERVER_VERSION = '4.3.3';

/** Mobile-safe default memory cap (MB) for tsserver on Android/tablet devices. */
export const DEFAULT_MAX_TSSERVER_MEMORY = 1024;

export const TS_CHECK_CMD =
  'command -v typescript-language-server >/dev/null 2>&1 && ' +
  '(test -f "${PREFIX:-/usr}/lib/node_modules/typescript/lib/tsserver.js" || ' +
  'test -f "/usr/local/lib/node_modules/typescript/lib/tsserver.js" || ' +
  'test -f "$(npm root -g 2>/dev/null)/typescript/lib/tsserver.js")';

export const TS_POST_INSTALL = [
  'TS_PREFIX="${PREFIX:-$(npm prefix -g 2>/dev/null || echo /usr)}" && ' +
    'npm uninstall -g --prefix "$TS_PREFIX" typescript 2>/dev/null || true',
  `TS_PREFIX="\${PREFIX:-\$(npm prefix -g 2>/dev/null || echo /usr)}" && ` +
    `npm install -g --prefix "$TS_PREFIX" "typescript@${TYPESCRIPT_VERSION}" "typescript-language-server@${TS_LANGUAGE_SERVER_VERSION}"`,
  'TS_ROOT="$(npm root -g 2>/dev/null || echo "${PREFIX:-/usr}/lib/node_modules")" && ' +
    'echo "[TS-ext] installed tsserver at: $TS_ROOT/typescript/lib/tsserver.js" && ' +
    'test -f "$TS_ROOT/typescript/lib/tsserver.js" && command -v typescript-language-server >/dev/null 2>&1',
];

function buildFormatOptions(get, prefix) {
  return {
    insertSpaceAfterCommaDelimiter: get(`${prefix}.format.insertSpaceAfterCommaDelimiter`, true),
    insertSpaceAfterSemicolonInForStatements: get(
      `${prefix}.format.insertSpaceAfterSemicolonInForStatements`,
      true,
    ),
    insertSpaceBeforeAndAfterBinaryOperators: get(
      `${prefix}.format.insertSpaceBeforeAndAfterBinaryOperators`,
      true,
    ),
    insertSpaceAfterKeywordsInControlFlowStatements: get(
      `${prefix}.format.insertSpaceAfterKeywordsInControlFlowStatements`,
      true,
    ),
    insertSpaceAfterFunctionKeywordForAnonymousFunctions: get(
      `${prefix}.format.insertSpaceAfterFunctionKeywordForAnonymousFunctions`,
      true,
    ),
    insertSpaceBeforeFunctionParenthesis: get(
      `${prefix}.format.insertSpaceBeforeFunctionParenthesis`,
      false,
    ),
    insertSpaceAfterOpeningAndBeforeClosingNonemptyParenthesis: get(
      `${prefix}.format.insertSpaceAfterOpeningAndBeforeClosingNonemptyParenthesis`,
      false,
    ),
    insertSpaceAfterOpeningAndBeforeClosingNonemptyBrackets: get(
      `${prefix}.format.insertSpaceAfterOpeningAndBeforeClosingNonemptyBrackets`,
      false,
    ),
    insertSpaceAfterOpeningAndBeforeClosingNonemptyBraces: get(
      `${prefix}.format.insertSpaceAfterOpeningAndBeforeClosingNonemptyBraces`,
      true,
    ),
    insertSpaceAfterOpeningAndBeforeClosingTemplateStringBraces: get(
      `${prefix}.format.insertSpaceAfterOpeningAndBeforeClosingTemplateStringBraces`,
      false,
    ),
    placeOpenBraceOnNewLineForFunctions: get(
      `${prefix}.format.placeOpenBraceOnNewLineForFunctions`,
      false,
    ),
    placeOpenBraceOnNewLineForControlBlocks: get(
      `${prefix}.format.placeOpenBraceOnNewLineForControlBlocks`,
      false,
    ),
    semicolons: get(`${prefix}.format.semicolons`, 'ignore'),
    indentSize: get(`${prefix}.format.indentSize`, 2),
    convertTabsToSpaces: get(`${prefix}.format.convertTabsToSpaces`, true),
  };
}

function buildPreferences(get, prefix, inlayEnabled) {
  const isJs = prefix === 'javascript';
  return {
    includeCompletionsForModuleExports: get(`${prefix}.suggest.autoImports`, true),
    includeCompletionsForImportStatements: get(
      `${prefix}.suggest.includeCompletionsForImportStatements`,
      get('typescript.suggest.includeCompletionsForImportStatements', true),
    ),
    includeCompletionsWithSnippetText: get(`${prefix}.suggest.completeFunctionCalls`, true),
    includeAutomaticOptionalChainCompletions: get(`${prefix}.suggest.enabled`, true),
    includeCompletionsWithInsertText: true,
    includeCompletionsWithClassMemberSnippets: get(
      `${prefix}.suggest.classMemberSnippets.enabled`,
      get('typescript.suggest.classMemberSnippets.enabled', true),
    ),
    includeCompletionsWithObjectLiteralMethodSnippets: get(
      `${prefix}.suggest.objectLiteralMethodSnippets.enabled`,
      get('typescript.suggest.objectLiteralMethodSnippets.enabled', true),
    ),
    includePackageJsonAutoImports: get(
      `${prefix}.preferences.includePackageJsonAutoImports`,
      get('typescript.preferences.includePackageJsonAutoImports', 'auto'),
    ),
    importModuleSpecifierPreference: get(
      `${prefix}.preferences.importModuleSpecifier`,
      get('typescript.preferences.importModuleSpecifier', 'shortest'),
    ),
    importModuleSpecifierEnding: get(
      `${prefix}.preferences.importModuleSpecifierEnding`,
      get('typescript.preferences.importModuleSpecifierEnding', 'auto'),
    ),
    jsxAttributeCompletionStyle: get(
      `${prefix}.preferences.jsxAttributeCompletionStyle`,
      get('typescript.preferences.jsxAttributeCompletionStyle', 'auto'),
    ),
    autoImportFileExcludePatterns: get(
      `${prefix}.preferences.autoImportFileExcludePatterns`,
      get('typescript.preferences.autoImportFileExcludePatterns', []),
    ),
    allowIncompleteCompletions: true,
    allowTextChangesInNewFiles: true,
    providePrefixAndSuffixTextForRename: get(
      `${prefix}.preferences.renameShorthandProperties`,
      get('typescript.preferences.renameShorthandProperties', true),
    ),
    useAliasesForRenames: get(
      `${prefix}.preferences.useAliasesForRenames`,
      get('typescript.preferences.useAliasesForRenames', true),
    ),
    allowRenameOfImportPath: true,
    includeInlayParameterNameHints: inlayEnabled
      ? get(`${prefix}.inlayHints.parameterNames.enabled`, 'all')
      : 'none',
    includeInlayParameterNameHintsWhenArgumentMatchesName: !get(
      `${prefix}.inlayHints.parameterNames.suppressWhenArgumentMatchesName`,
      get('typescript.inlayHints.parameterNames.suppressWhenArgumentMatchesName', true),
    ),
    includeInlayFunctionParameterTypeHints:
      inlayEnabled && get(`${prefix}.inlayHints.parameterTypes.enabled`, !isJs),
    includeInlayVariableTypeHints:
      inlayEnabled && get(`${prefix}.inlayHints.variableTypes.enabled`, !isJs),
    includeInlayVariableTypeHintsWhenTypeMatchesName: !get(
      `${prefix}.inlayHints.variableTypes.suppressWhenTypeMatchesName`,
      get('typescript.inlayHints.variableTypes.suppressWhenTypeMatchesName', true),
    ),
    includeInlayPropertyDeclarationTypeHints:
      inlayEnabled &&
      get(
        `${prefix}.inlayHints.propertyDeclarationTypes.enabled`,
        !isJs && get('typescript.inlayHints.propertyDeclarationTypes.enabled', true),
      ),
    includeInlayFunctionLikeReturnTypeHints:
      inlayEnabled && get(`${prefix}.inlayHints.functionLikeReturnTypes.enabled`, !isJs),
    includeInlayEnumMemberValueHints:
      inlayEnabled &&
      get(
        `${prefix}.inlayHints.enumMemberValues.enabled`,
        !isJs && get('typescript.inlayHints.enumMemberValues.enabled', true),
      ),
    quotePreference: get(
      `${prefix}.preferences.quoteStyle`,
      get('typescript.preferences.quoteStyle', 'auto'),
    ),
    useLabelDetailsInCompletionEntries: true,
    generateReturnInDocTemplate: get(
      `${prefix}.suggest.jsdoc.generateReturns`,
      get('typescript.suggest.jsdoc.generateReturns', true),
    ),
  };
}

/**
 * Build initialization / feature options from workspace settings.
 * Used identically by BOTH Web Worker mode and terminal typescript-language-server mode.
 */
export function resolveTsOptions(settings) {
  const s = settings || {};
  const get = (key, fallback) => (s[key] !== undefined && s[key] !== null ? s[key] : fallback);

  const inlayEnabled = get('typescript.inlayHints.enabled', true);
  const serverMode = get('typescript.server.mode', 'web-worker');

  const preferences = buildPreferences(get, 'typescript', inlayEnabled);
  const jsPreferences = buildPreferences(get, 'javascript', inlayEnabled);
  const formatOptions = buildFormatOptions(get, 'typescript');
  const jsFormatOptions = buildFormatOptions(get, 'javascript');

  const implicitProjectConfiguration = {
    checkJs: get('js/ts.implicitProjectConfig.checkJs', get('typescript.implicitProjectConfig.checkJs', false)),
    experimentalDecorators: get(
      'js/ts.implicitProjectConfig.experimentalDecorators',
      get('typescript.implicitProjectConfig.experimentalDecorators', false),
    ),
    strictNullChecks: get(
      'js/ts.implicitProjectConfig.strictNullChecks',
      get('typescript.implicitProjectConfig.strictNullChecks', true),
    ),
    strictFunctionTypes: get(
      'js/ts.implicitProjectConfig.strictFunctionTypes',
      get('typescript.implicitProjectConfig.strictFunctionTypes', true),
    ),
    target: get('js/ts.implicitProjectConfig.target', get('typescript.implicitProjectConfig.target', 'ES2022')),
    module: get('js/ts.implicitProjectConfig.module', get('typescript.implicitProjectConfig.module', 'ESNext')),
  };

  const codeLens = {
    references: get('typescript.referencesCodeLens.enabled', false),
    referencesAllFunctions: get('typescript.referencesCodeLens.showOnAllFunctions', false),
    implementations: get('typescript.implementationsCodeLens.enabled', false),
    implementationsInterfaceMethods: get(
      'typescript.implementationsCodeLens.showOnInterfaceMethods',
      false,
    ),
  };

  const maxTsServerMemory = get('typescript.tsserver.maxTsServerMemory', DEFAULT_MAX_TSSERVER_MEMORY);
  const rawPluginPaths = get('typescript.tsserver.pluginPaths', []);
  const pluginPaths = Array.isArray(rawPluginPaths)
    ? rawPluginPaths.filter((p) => typeof p === 'string' && p.trim().length > 0)
    : [];

  return {
    mode: serverMode === 'terminal' ? 'terminal' : 'web-worker',

    // Feature gates for LspService providers
    signatureHelp: get('typescript.suggest.enabled', true),
    completion: get('typescript.suggest.enabled', true),
    hover: get('typescript.hover.enabled', true),
    inlayHints: inlayEnabled && get('lsp.typescript.inlayHints', true),
    codeActions: get('typescript.suggest.enabled', true),
    codeLens: codeLens.references || codeLens.implementations,
    semanticTokens: true,
    semanticHighlighting: true,
    onTypeFormatting: get('typescript.format.enable', true),

    hostInfo: 'mscode',
    preferences,
    formatOptions,
    javascript: {
      preferences: jsPreferences,
      formatOptions: jsFormatOptions,
      suggestPaths: get('javascript.suggest.paths', true),
      autoClosingTags: get('javascript.autoClosingTags', true),
    },
    typescript: {
      preferences,
      formatOptions,
      suggestPaths: get('typescript.suggest.paths', true),
      autoClosingTags: get('typescript.autoClosingTags', true),
      codeLens,
    },
    implicitProjectConfiguration,

    initializationOptions: {
      preferences,
      formatOptions,
      implicitProjectConfiguration,
      ...(pluginPaths.length > 0
        ? {
            plugins: pluginPaths.map((location) => ({ name: location, location })),
          }
        : {}),
      tsserver: {
        ...(get('typescript.tsdk', '') ? { path: get('typescript.tsdk', '') } : {}),
        ...(pluginPaths.length > 0 ? { pluginPaths } : {}),
        logVerbosity: get('typescript.tsserver.log', 'off'),
        maxTsServerMemory,
      },
    },

    validate: {
      typescript: get('typescript.validate.enable', true),
      javascript: get('javascript.validate.enable', true),
    },

    format: {
      typescript: get('typescript.format.enable', true),
      javascript: get('javascript.format.enable', true),
    },

    reportStyleChecksAsWarnings: get('typescript.reportStyleChecksAsWarnings', true),
    locale: get('typescript.locale', 'auto'),
    disableAutomaticTypeAcquisition: get('typescript.disableAutomaticTypeAcquisition', false),
    npm: get('typescript.npm', ''),
    tsdk: get('typescript.tsdk', ''),
  };
}

export function buildServerConfig() {
  return {
    packages: ['nodejs', 'npm'],
    prootPackages: ['nodejs', 'npm'],
    postInstall: [...TS_POST_INSTALL],
    checkCmd: TS_CHECK_CMD,
    serverCmd: 'typescript-language-server --stdio',
    workerId: 'typescript',
    serverModeSetting: 'typescript.server.mode',
    defaultMode: 'web-worker',
    resolveOptions: resolveTsOptions,
  };
}
