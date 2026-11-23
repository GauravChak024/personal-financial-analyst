import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offersModel } from '../src/providers/test.js';

test('offersModel matches ids with or without the "models/" prefix', () => {
  assert.ok(offersModel(['models/gemini-3.5-flash-lite'], 'gemini-3.5-flash-lite'));      // Gemini lists with prefix
  assert.ok(offersModel(['openai/gpt-oss-120b'], 'openai/gpt-oss-120b'));                  // Groq: exact
  assert.ok(offersModel(['gemini-x'], 'models/gemini-x'));
  assert.ok(!offersModel(['models/gemini-3.5-flash'], 'gemini-3.5-flash-lite'));          // no prefix-of matching
});
