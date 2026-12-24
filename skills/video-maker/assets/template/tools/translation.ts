/** Translated narration of an edit: translations/<lang>.json, or translations/<short>.<lang>.json for a native short. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {Word} from '../src/types';
import {editName, fail, readJson, saveJson} from './common';

export type TranslatedScene = {
  /** original sentence, to translate from */
  source: string;
  /** roughly how many characters fit in the scene */
  room?: number;
  text: string;
  file?: string;
  duration?: number;
  words?: Word[];
  hash?: string;
  generatedText?: string;
};

export type Translation = {
  language: string;
  /** overrides project.narration: a pronunciation map or a voice for this language */
  narration?: {engine?: string; voice?: string; model?: string; settings?: Record<string, number | boolean>; pronunciation?: Record<string, string>};
  scenes: Record<string, TranslatedScene>;
};

export function translationFile(root: string, language: string): string {
  if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language)) fail(`--lang: '${language}' is not a language code (en, pt, es, pt-BR…)`);
  return path.join(root, 'translations', `${[editName(root), language].filter(Boolean).join('.')}.json`);
}

export function readTranslation(root: string, language: string): Translation {
  const file = translationFile(root, language);
  if (!fs.existsSync(file)) fail(`${path.relative(root, file)} does not exist. Create it with: node --import tsx tools/generate_narration.ts --lang ${language}`);
  return readJson<Translation>(file);
}

export function saveTranslation(root: string, translation: Translation): void {
  saveJson(translationFile(root, translation.language), translation);
}
