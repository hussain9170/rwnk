// Practical mailbox validation: rejects common typos without guessing fixes.
export function isValidEmail(email: string): boolean {
  const value = email.trim()
  if (value.length > 254 || !/^[^\s@<>"(),;:\\]+@[^\s@]+\.[^\s@]+$/.test(value)) return false
  const [local, domain] = value.split('@')
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
    domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) &&
    domain.split('.').at(-1)!.length >= 2
}
