// Older runs can contain service names in generated diagnostics.
export function reviewCopy(text: string) {
  return text
    .replace(/\b(?:google[ /])?gemini(?:-[\w.-]+)?\b/gi, 'video analysis')
    .replace(/\bwhisper(?:-[\w.-]+)?\b/gi, 'speech transcription')
    .replace(/\b(?:groq|openai[ /])?(?:gpt[- ]oss(?:-[\w.-]+)?)\b|\bgroq\b/gi, 'analysis service')
    .replace(/\bff(?:probe|mpeg)\b/gi, 'media processing');
}
