#!/usr/bin/env node
// scripts/ts-settings-gap.mjs
// Audits ts-mscode settings.json & serverConfig.js against VS Code's standard TS/JS settings catalog.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const settings = JSON.parse(fs.readFileSync(path.join(rootDir, 'settings.json'), 'utf8'));
const serverConfigSrc = fs.readFileSync(path.join(rootDir, 'serverConfig.js'), 'utf8');

const VSCODE_TS_JS_CATALOG = [
  // Core & Server
  'typescript.validate.enable',
  'javascript.validate.enable',
  'typescript.tsdk',
  'typescript.tsserver.log',
  'typescript.tsserver.maxTsServerMemory',
  'typescript.tsserver.watchOptions',
  'typescript.tsserver.experimental.enableProjectDiagnostics',
  'typescript.locale',
  'typescript.disableAutomaticTypeAcquisition',
  'typescript.npm',
  // Suggest
  'typescript.suggest.enabled',
  'javascript.suggest.enabled',
  'typescript.suggest.autoImports',
  'javascript.suggest.autoImports',
  'typescript.suggest.completeFunctionCalls',
  'javascript.suggest.completeFunctionCalls',
  'typescript.suggest.classMemberSnippets.enabled',
  'typescript.suggest.objectLiteralMethodSnippets.enabled',
  'typescript.suggest.includeCompletionsForImportStatements',
  'typescript.suggest.paths',
  'javascript.suggest.paths',
  'typescript.suggest.jsdoc.generateReturns',
  'javascript.suggest.jsdoc.generateReturns',
  // Preferences
  'typescript.preferences.importModuleSpecifier',
  'javascript.preferences.importModuleSpecifier',
  'typescript.preferences.importModuleSpecifierEnding',
  'javascript.preferences.importModuleSpecifierEnding',
  'typescript.preferences.includePackageJsonAutoImports',
  'typescript.preferences.quoteStyle',
  'javascript.preferences.quoteStyle',
  'typescript.preferences.jsxAttributeCompletionStyle',
  'javascript.preferences.jsxAttributeCompletionStyle',
  'typescript.preferences.renameShorthandProperties',
  'typescript.preferences.useAliasesForRenames',
  'typescript.preferences.autoImportFileExcludePatterns',
  // Hover & Auto-closing
  'typescript.hover.enabled',
  'javascript.hover.enabled',
  'typescript.autoClosingTags',
  'javascript.autoClosingTags',
  // Inlay hints
  'typescript.inlayHints.parameterNames.enabled',
  'typescript.inlayHints.parameterNames.suppressWhenArgumentMatchesName',
  'typescript.inlayHints.parameterTypes.enabled',
  'typescript.inlayHints.variableTypes.enabled',
  'typescript.inlayHints.variableTypes.suppressWhenTypeMatchesName',
  'typescript.inlayHints.propertyDeclarationTypes.enabled',
  'typescript.inlayHints.functionLikeReturnTypes.enabled',
  'typescript.inlayHints.enumMemberValues.enabled',
  'javascript.inlayHints.parameterNames.enabled',
  'javascript.inlayHints.parameterTypes.enabled',
  'javascript.inlayHints.variableTypes.enabled',
  'javascript.inlayHints.functionLikeReturnTypes.enabled',
  // Format (TS & JS)
  'typescript.format.enable',
  'javascript.format.enable',
  'typescript.format.insertSpaceAfterCommaDelimiter',
  'javascript.format.insertSpaceAfterCommaDelimiter',
  'typescript.format.insertSpaceAfterSemicolonInForStatements',
  'javascript.format.insertSpaceAfterSemicolonInForStatements',
  'typescript.format.insertSpaceBeforeAndAfterBinaryOperators',
  'javascript.format.insertSpaceBeforeAndAfterBinaryOperators',
  'typescript.format.insertSpaceAfterKeywordsInControlFlowStatements',
  'javascript.format.insertSpaceAfterKeywordsInControlFlowStatements',
  'typescript.format.insertSpaceAfterFunctionKeywordForAnonymousFunctions',
  'javascript.format.insertSpaceAfterFunctionKeywordForAnonymousFunctions',
  'typescript.format.insertSpaceBeforeFunctionParenthesis',
  'javascript.format.insertSpaceBeforeFunctionParenthesis',
  'typescript.format.placeOpenBraceOnNewLineForFunctions',
  'javascript.format.placeOpenBraceOnNewLineForFunctions',
  'typescript.format.placeOpenBraceOnNewLineForControlBlocks',
  'javascript.format.placeOpenBraceOnNewLineForControlBlocks',
  'typescript.format.semicolons',
  'javascript.format.semicolons',
  // CodeLens
  'typescript.referencesCodeLens.enabled',
  'typescript.referencesCodeLens.showOnAllFunctions',
  'typescript.implementationsCodeLens.enabled',
  'typescript.implementationsCodeLens.showOnInterfaceMethods',
  // Implicit project config
  'typescript.implicitProjectConfig.checkJs',
  'typescript.implicitProjectConfig.experimentalDecorators',
  'typescript.implicitProjectConfig.strictNullChecks',
  'typescript.implicitProjectConfig.strictFunctionTypes',
  'typescript.implicitProjectConfig.target',
  'typescript.implicitProjectConfig.module',
  // Refactor & Diagnostics
  'typescript.updateImportsOnFileMove.enabled',
  'javascript.updateImportsOnFileMove.enabled',
  'typescript.reportStyleChecksAsWarnings',
];

const missingInSchema = VSCODE_TS_JS_CATALOG.filter((k) => !(k in settings));
const memoryDefault = settings['typescript.tsserver.maxTsServerMemory']?.default;

console.log(`Catalog keys checked: ${VSCODE_TS_JS_CATALOG.length}`);
console.log(`Schema coverage: ${VSCODE_TS_JS_CATALOG.length - missingInSchema.length}/${VSCODE_TS_JS_CATALOG.length}`);
console.log(`maxTsServerMemory default: ${memoryDefault} MB`);
console.log(`resolveTsOptions wires implicitProjectConfiguration: ${serverConfigSrc.includes('implicitProjectConfiguration')}`);

if (missingInSchema.length > 0) {
  console.error('Missing settings in settings.json:\n  - ' + missingInSchema.join('\n  - '));
  process.exit(1);
}
if (memoryDefault > 1536) {
  console.error(`Expected mobile-safe maxTsServerMemory <= 1536 MB, got ${memoryDefault}`);
  process.exit(1);
}
console.log('PASS: 100% VS Code TS/JS parity catalog covered.');
