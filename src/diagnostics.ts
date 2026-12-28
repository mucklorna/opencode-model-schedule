/** Prefix a diagnostic with the plugin name. */
export function formatDiagnostic(text: string): string {
  return `model-schedule: ${text}`;
}