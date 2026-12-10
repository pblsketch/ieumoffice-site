// Keeps one row per answered question in the owner's Google Sheet, through an
// Apps Script web app (QA_LOG_URL, guarded by QA_LOG_SECRET). The sheet deletes
// rows older than 90 days by itself. No IP or browser details are sent, and
// anything that looks like an email, phone, resident or card number is masked
// first. Without the two variables nothing is logged.

import { saysNoAnswer } from './no-answer.js'

const PATTERNS = [
  /[\w.+-]+@[\w-]+(\.[\w-]+)+/g, // email
  /\d{6}\s?-\s?[1-8]\d{6}/g, // resident registration number
  /\b(?:\d{4}[\s-]?){3}\d{4}\b/g, // card number
  /\b0\d{1,2}[\s.-]?\d{3,4}[\s.-]?\d{4}\b/g, // phone number
  // API keys and tokens people paste while asking about AI settings
  /\b(?:nvapi|sk|pplx|xai)-[\w-]{20,}/g, // NVIDIA, OpenAI/Anthropic/OpenRouter, Perplexity, xAI
  /\bAIza[\w-]{30,}/g, // Google
  /\b(?:gsk|hf|gh[pousr])_\w{20,}|\bgithub_pat_\w{20,}/g, // Groq, Hugging Face, GitHub
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key ID
  /\bBearer\s+[\w.~+/-]{20,}=*/gi, // Authorization header
]

export function mask(text) {
  return PATTERNS.reduce((out, pattern) => out.replace(pattern, '***'), String(text ?? ''))
}

/** "답함", "자료에 없음", or the error code when no answer came out */
export function outcome(answer, errorCode) {
  if (!answer) return `답 못 함(${errorCode ?? 'failed'})`
  return saysNoAnswer(answer) ? '자료에 없음' : '답함'
}

export async function logTurn({ question, answer, sources, version, turn, errorCode, env }) {
  const sourceEnv = env ?? (typeof process !== 'undefined' ? process.env : {})
  const url = sourceEnv.QA_LOG_URL
  const secret = sourceEnv.QA_LOG_SECRET
  if (!url || !secret) return
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret,
        question: mask(question),
        answer: mask(answer),
        outcome: outcome(answer, errorCode),
        sources: sources.map((s) => s.title).join('\n'),
        version,
        turn,
      }),
      signal: AbortSignal.timeout(10000),
    })
  } catch (error) {
    // a missed row must never cost the user an answer
    console.error('log failed', error?.name)
  }
}
